/** 只读：真实运行里的重写提示长什么样、有没有被截断；各版问题的分布。 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
async function* walk(dir: string): AsyncGenerator<string> {
  for (const name of await readdir(dir)) {
    if (/xiaoyi/i.test(name)) continue;
    const p = join(dir, name);
    const s = await stat(p);
    if (s.isDirectory()) yield* walk(p); else yield p;
  }
}
const files: string[] = [];
for await (const p of walk(ROOT)) files.push(p);
const rel = (p: string) => p.split('/runs/').slice(1).join('/runs/');

const notes: { p: string; step: string; note: string }[] = [];
for (const p of files.filter((f) => f.endsWith('/calls.json'))) {
  let arr: any[]; try { arr = JSON.parse(await readFile(p, 'utf8')); } catch { continue; }
  for (const c of arr) {
    if (!/^write-[2-9]/.test(c.step)) continue;
    const a = c.prompt.indexOf('\n【上一版的问题】');
    if (a < 0) { notes.push({ p, step: c.step, note: '' }); continue; }
    const b = c.prompt.indexOf('\n写作要求：', a);
    notes.push({ p, step: c.step, note: c.prompt.slice(a + 1, b) });
  }
}
console.log('重写次数', notes.length, '没有提示的', notes.filter((n) => !n.note).length);
const lens = notes.map((n) => n.note.length).sort((a, b) => a - b);
console.log('长度：中位', lens[lens.length >> 1], '最大', lens.at(-1), '被截断（以……结尾）', notes.filter((n) => /……$/.test(n.note.trim())).length);
const kinds = new Map<string, number>();
for (const n of notes) {
  const k = n.note.includes('和前文有矛盾') ? (n.note.includes('称呼不对') ? '称呼+矛盾' : '矛盾') : n.note.includes('称呼不对') ? '称呼' : n.note.includes('这次换一种写法') ? '代码检查' : '其他';
  kinds.set(k, (kinds.get(k) ?? 0) + 1);
}
console.log(Object.fromEntries(kinds));
for (const n of notes.filter((x) => /……$/.test(x.note.trim())).slice(0, 3)) console.log('--- 截断的：', rel(n.p), n.step, '\n', n.note);
for (const n of notes.filter((x) => x.note.includes('这次换一种写法')).slice(0, 6)) console.log('--- 代码检查的：', rel(n.p), n.step, '\n', n.note);
