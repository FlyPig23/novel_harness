// Shared helpers: a fake LLM that answers by recognising which template a prompt came from, and a dumper.
import { mkdir, writeFile, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';

export const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
export const OUT = '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf/prompt-audit/out';

const KINDS: [string, string][] = [
  ['plan', '你是这部小说的作者，正在规划下一场戏'],
  ['write', '你是这部小说的作者。根据下面的资料'],
  ['check', '你是这部小说的编辑，负责检查新写的一场戏'],
  ['extract', '下面是小说的一段正文'],
  ['genre', '下面是一部小说的作者意图和开头'],
  ['speakers', '下面这一场小说里'],
  ['ask', '你是这部小说的写作助手'],
  ['genre-check', '你是这部小说的编辑。下面是这本书的题材约定和已经写好的一场'],
  ['genre-threads', '你是这部小说的编辑。下面是这本书的题材约定，和从正文里整理出来的'],
];
export const kindOf = (p: string) => KINDS.find(([, s]) => p.startsWith(s))?.[0] ?? 'unknown';

export type Out = string | { text: string; stopReason?: 'stop' | 'length' };
export type Responder = Out[] | ((prompt: string, n: number) => Out);

export function fakeLlm(r: Partial<Record<string, Responder>>) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const counts: Record<string, number> = {};
  const step = (ctx: any) => {
    const msgs = ctx.messages;
    const last = msgs[msgs.length - 1];
    const prompt = typeof last.content === 'string' ? last.content : last.content.map((c: any) => c.text ?? '').join('');
    const k = kindOf(prompt);
    const n = counts[k] = (counts[k] ?? 0) + 1;
    const h = r[k];
    let out: Out = '';
    if (Array.isArray(h)) out = h[Math.min(n - 1, h.length - 1)] ?? '';
    else if (h) out = h(prompt, n);
    else out = k === 'write' || k === 'ask' || k === 'genre' ? '（假输出）' : '{}';
    return typeof out === 'string' ? fauxAssistantMessage(out) : fauxAssistantMessage(out.text, { stopReason: out.stopReason ?? 'stop' });
  };
  // enough factories for any scenario
  faux.setResponses(Array.from({ length: 400 }, () => step));
  return new Llm(models as any, faux.getModel() as any, true);
}

export async function dump(name: string, llm: Llm) {
  const dir = join(OUT, name);
  await mkdir(dir, { recursive: true });
  for (const [i, c] of llm.calls.entries()) {
    await writeFile(join(dir, `${String(i + 1).padStart(2, '0')}-${c.step}.txt`), c.prompt);
  }
  return dir;
}

export const tmpBook = () => mkdtemp(join(tmpdir(), 'nh-audit-'));
export const fixture = (n: string) => readFile(join(ROOT, 'test/fixtures', n), 'utf8');

/** text between 【name】\n and the next blank line + 【 / instruction */
export function section(prompt: string, name: string): string | undefined {
  const i = prompt.indexOf(`【${name}】`);
  if (i < 0) return undefined;
  const rest = prompt.slice(i + name.length + 2);
  const end = rest.search(/\n\n(?=【|请|写作要求|按 JSON|作者的问题|只看|要求|只找|要找|写两句话|只根据)/);
  return (end < 0 ? rest : rest.slice(0, end)).replace(/^[^\n]*\n/, '');
}
