/** 只读：report.json 里各版的问题类型分布；同一场里“漏了写作资料”的版本和别的版本怎么比。 */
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
const rel = (p: string) => p.split('/runs/').slice(1).join('/runs/');
const kinds = new Map<string, number>();
let attempts = 0, scenes = 0, allFail = 0;
const leakScenes: string[] = [];
const byIndex = new Map<number, { n: number; attempts: number; fail: number }>();
for await (const p of walk(ROOT)) {
  if (!p.endsWith('/report.json')) continue;
  let r: any; try { r = JSON.parse(await readFile(p, 'utf8')); } catch { continue; }
  if (!r.attempts) continue;
  scenes++;
  const b = byIndex.get(r.index) ?? { n: 0, attempts: 0, fail: 0 };
  b.n++; b.attempts += r.attempts.length;
  if (r.attempts.every((a: any) => a.problems.length)) { allFail++; b.fail++; }
  byIndex.set(r.index, b);
  for (const a of r.attempts) {
    attempts++;
    for (const pr of a.problems) {
      const k = pr.replace(/[\d.]+%?/g, 'N').replace(/：.*$/, '').slice(0, 14);
      kinds.set(k, (kinds.get(k) ?? 0) + 1);
    }
  }
  if (r.attempts.some((a: any) => a.problems.some((x: string) => x.startsWith('正文里出现了写作资料')))) {
    leakScenes.push(`${rel(p).replace('/report.json', '')} 选了第${r.chosenAttempt}版：` + r.attempts.map((a: any) => `${a.attempt}[${a.chars}字 ${a.problems.map((x: string) => x.slice(0, 12)).join('；')}]`).join(' '));
  }
}
console.log({ scenes, attempts, allFail });
console.log(Object.fromEntries([...kinds].sort((a, b) => b[1] - a[1])));
console.log(leakScenes.join('\n'));
console.log('按场次：平均写几版 / 三版都没过的比例');
for (const [i, b] of [...byIndex].sort((a, b) => a[0] - b[0])) console.log(`  第${i}场 n=${b.n} 平均 ${(b.attempts / b.n).toFixed(2)} 版，都没过 ${b.fail}`);
