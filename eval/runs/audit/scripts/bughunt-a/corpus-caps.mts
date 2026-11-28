/** 只读：真实运行里每次调用的提示词长度，和当前模板算出来的上限比。 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promptCap } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const PROMPTS = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/prompts';
async function* walk(dir: string): AsyncGenerator<string> {
  for (const name of await readdir(dir)) {
    if (/xiaoyi/i.test(name)) continue;
    const p = join(dir, name);
    const s = await stat(p);
    if (s.isDirectory()) yield* walk(p); else yield p;
  }
}
const caps = new Map<string, number>();
for (const n of ['plan', 'write', 'check', 'extract', 'genre', 'speakers']) caps.set(n, promptCap(await readFile(join(PROMPTS, `${n}.md`), 'utf8')));
console.log('上限：', Object.fromEntries(caps));
const max = new Map<string, number>(); let over = 0, n = 0;
for await (const p of walk(ROOT)) {
  if (!p.endsWith('/calls.json')) continue;
  let arr: any[]; try { arr = JSON.parse(await readFile(p, 'utf8')); } catch { continue; }
  for (const c of arr) {
    const base = String(c.step).replace(/-retry\d+$/, '').replace(/-\d+$/, '');
    const cap = caps.get(base); if (!cap) continue;
    n++;
    const key = /retry/.test(c.step) ? `${base}-retry` : base;
    max.set(key, Math.max(max.get(key) ?? 0, c.prompt.length));
    if (c.prompt.length > cap) over++;
  }
}
console.log('调用', n, '次，超过上限的', over, '；各步骤最长：', Object.fromEntries(max));
