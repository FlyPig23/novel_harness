/**
 * 流水线和命令行回归测试（audit-pipeline、audit-cli）共用的帮手。都不联网，不调用真的模型：
 *   fakeLlm          按顺序回复的假模型（和别的测试文件开头的写法一样）
 *   fakeModelServer  只监听 127.0.0.1 随机端口的假 OpenAI 兼容服务，给子进程里的命令行用
 *   runCli           在子进程里跑 src/cli.ts（cli.ts 一导入就执行 main，没法在测试进程里直接调）
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { Llm } from '../../src/llm.js';

export function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}

/** 假服务收到的一次请求。step：llm.json 把这一步的名字当成 schema 的名字发过来；普通的文字调用是 'text' */
export interface Seen { step: string; prompt: string; maxTokens: number | undefined }
/** 回一段文字；或者回一个 HTTP 错误 */
export type Reply = string | { status: number; message: string };

const chunk = (delta: object, finish: string | null) => `data: ${JSON.stringify({
  id: 'x', object: 'chat.completion.chunk', created: 0, model: 'fake', choices: [{ index: 0, delta, finish_reason: finish }],
})}\n\n`;

/** 起一个假模型服务。书的 book.json 里把 baseUrl 指到 url，命令行就连到这里；用完要 close */
export async function fakeModelServer(reply: (seen: Seen, n: number) => Reply) {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      let body: { messages?: { content?: unknown }[]; response_format?: { json_schema?: { name?: string } }; max_tokens?: number } = {};
      try { body = JSON.parse(raw); } catch { /* 当成空请求 */ }
      const one: Seen = {
        step: body.response_format?.json_schema?.name ?? 'text',
        prompt: (body.messages ?? []).map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n'),
        maxTokens: body.max_tokens,
      };
      seen.push(one);
      let r: Reply;
      try { r = reply(one, seen.length); } catch (e) { r = { status: 500, message: String(e) }; }
      if (typeof r !== 'string') {
        res.writeHead(r.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: r.message }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      const size = Math.max(1, Math.ceil(r.length / 3));
      for (let i = 0; i < r.length; i += size) res.write(chunk({ role: 'assistant', content: r.slice(i, i + size) }, null));
      res.write(chunk({}, 'stop'));
      res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'fake', choices: [], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    seen,
    close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }),
  };
}

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

export interface CliResult { status: number | null; stdout: string; stderr: string }

/**
 * 在子进程里跑命令行，等它退出。用异步的 spawn：假模型服务就在测试进程里，spawnSync 会把它也卡住。
 * before：命令行开始之前先在同一个子进程里执行的一段代码（比如把默认的模型地址换成假服务的）。
 * until：stderr 里出现这段字就结束子进程并返回（serve 不会自己退出）。
 */
export function runCli(args: string[], o: { input?: string; env?: Record<string, string>; before?: string; until?: string } = {}): Promise<CliResult> {
  const argv = o.before === undefined
    ? ['--import', 'tsx', 'src/cli.ts', ...args]
    // --eval 的时候 process.argv 是 [node, ...后面的参数]：垫一个参数，cli.ts 的 argv.slice(2) 才是命令
    : ['--import', 'tsx', '--input-type=module', '--eval', `${o.before}\nawait import('./src/cli.ts');`, 'nh', ...args];
  const child = spawn(process.execPath, argv, { cwd: ROOT, env: { ...process.env, ...o.env }, stdio: 'pipe' });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; });
  child.stderr.setEncoding('utf8').on('data', (d: string) => {
    stderr += d;
    if (o.until !== undefined && stderr.includes(o.until)) child.kill();
  });
  child.stdin.end(o.input ?? '');
  // 出了意外也不能让测试一直挂着
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
  return new Promise((done, fail) => {
    child.on('error', fail);
    child.on('close', (status) => { clearTimeout(timer); done({ status, stdout, stderr }); });
  });
}
