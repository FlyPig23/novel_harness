/**
 * 本地网页：一个只监听 127.0.0.1 的 HTTP 服务，页面在 web/index.html。
 * 每条输入经 parseInput 变成一个固定动作，由 runAction 执行，进度按行写成 JSON 流给页面。
 * 同一时间只执行一个动作；页面断开不会中断正在写的一场，写完照常保存。
 */
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SceneTargetSchema, type Book } from './book.js';
import { LIMITS } from './context.js';
import { readGenreCheck } from './genre-check.js';
import type { Llm } from './llm.js';
import { describeAction, parseInput, runAction } from './session.js';
import { countChars } from './text.js';

const PAGE = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'index.html');
const MAX_BODY = 64 * 1024;

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw Object.assign(new Error('请求太大'), { status: 413 });
    chunks.push(c as Buffer);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw Object.assign(new Error('请求格式不对'), { status: 400 });
  return data as Record<string, unknown>;
}

/** 页面需要的全部状态：书的配置、控制文档、人物、悬念、事实、各场。 */
async function bookInfo(book: Book, busy: string | null) {
  const cfg = await book.config();
  const state = await book.state();
  return {
    title: cfg.title,
    model: cfg.model,
    sceneChars: cfg.sceneChars,
    consistencyCheck: cfg.consistencyCheck,
    intent: await book.controlDoc('intent'),
    genre: await book.controlDoc('genre'),
    focus: await book.controlDoc('focus'),
    relations: await book.controlDoc('relations'),
    /** 关掉人物关系时，写作不记也不用 */
    relationsOn: cfg.relations,
    /** 最近一次题材检查的结果；没查过是 null */
    genreCheck: await readGenreCheck(book, state),
    /** 写作时每份控制文档最多用多少字，超出的部分会被截掉 */
    limits: { intent: LIMITS.intent, genre: LIMITS.genre, focus: LIMITS.focus, relations: LIMITS.relations },
    totalChars: state.scenes.reduce((n, s) => n + s.chars, 0),
    orphans: await book.orphanScenes(state),
    busy,
    state,
  };
}

export interface ServeOptions { makeLlm: () => Promise<Llm> }

export function createBookServer(book: Book, opts: ServeOptions): Server {
  let busy: string | null = null;

  return createServer(async (req, res) => {
    try {
      // 只接受用本机地址访问：挡住借别的域名指向 127.0.0.1 的请求
      const host = req.headers.host ?? '';
      if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host)) return send(res, 403, { error: '只接受本机访问' });
      const url = new URL(req.url ?? '/', `http://${host}`);

      if (req.method === 'GET') {
        if (url.pathname === '/') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          return res.end(await readFile(PAGE));
        }
        if (url.pathname === '/api/book') return send(res, 200, await bookInfo(book, busy));
        const m = url.pathname.match(/^\/api\/scenes\/(\d+)$/);
        if (m) {
          const index = Number(m[1]);
          const meta = (await book.state()).scenes.find((s) => s.index === index);
          if (!meta) return send(res, 404, { error: `没有第 ${index} 场` });
          const text = (await book.sceneText(index)).trim();
          return send(res, 200, { index, text, chars: countChars(text), meta });
        }
        return send(res, 404, { error: '没有这个地址' });
      }

      if (req.method !== 'POST') return send(res, 405, { error: '不支持这个请求方法' });
      // 跨站防护：别的网站在浏览器里发 JSON 要先发预检请求，这里不响应预检；有 Origin 的必须是本页
      if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: '只接受 JSON' });
      const origin = req.headers.origin;
      if (origin && origin !== `http://${host}`) return send(res, 403, { error: '只接受本页发来的请求' });
      const body = await readJson(req);

      if (url.pathname === '/api/doc') {
        if (busy) return send(res, 409, { error: `正在处理“${busy}”，处理完再保存` });
        const which = body.which;
        if (which !== 'intent' && which !== 'genre' && which !== 'focus' && which !== 'relations') return send(res, 400, { error: 'which 只能是 intent、genre、focus 或 relations' });
        await book.setControlDoc(which, String(body.text ?? ''));
        return send(res, 200, { ok: true });
      }

      if (url.pathname === '/api/act') {
        const action = parseInput(String(body.input ?? ''));
        if (action.type === 'error') return send(res, 400, { error: action.message });
        if ('expectedScene' in body) {
          const target = SceneTargetSchema.safeParse(body.expectedScene);
          if (!target.success || (action.type !== 'undo' && action.type !== 'rewrite')) {
            return send(res, 400, { error: '场次操作需要场号和版本。' });
          }
          action.expectedScene = target.data;
        }
        if (busy) return send(res, 409, { error: `正在处理：${busy}` });
        busy = describeAction(action);
        res.writeHead(200, {
          'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
        });
        const write = (e: object) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(e) + '\n'); };
        write({ type: 'action', action, label: busy });
        try {
          await runAction(book, opts.makeLlm, action, write);
          write({ type: 'done' });
        } catch (e) {
          write({ type: 'error', message: e instanceof Error ? e.message : String(e) });
        } finally {
          busy = null;
          res.end();
        }
        return;
      }
      return send(res, 404, { error: '没有这个地址' });
    } catch (e) {
      const status = (e as { status?: number }).status ?? 500;
      if (!res.headersSent) send(res, status, { error: e instanceof Error ? e.message : String(e) });
      else res.end();
    }
  });
}

/** 启动服务，返回实际的地址（port 传 0 时由系统分配）。 */
export async function serve(book: Book, opts: ServeOptions & { port: number }): Promise<{ server: Server; url: string }> {
  const server = createBookServer(book, opts);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : opts.port;
  return { server, url: `http://127.0.0.1:${port}/` };
}
