/** 只读：check.json 里同一版计入的矛盾有没有重复的（同一句正文、或者同一对引用）；每版计入几处的分布。 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { normalize } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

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
let runs = 0, withDupPair = 0, withDupEvidence = 0, extraByPair = 0, extraByEvidence = 0;
const dist = new Map<number, number>();
const ex: string[] = [];
let changed = 0, reportsWithChecks = 0;
for await (const p of walk(ROOT)) {
  if (!p.endsWith('/check.json')) continue;
  let arr: any[]; try { arr = JSON.parse(await readFile(p, 'utf8')); } catch { continue; }
  if (!Array.isArray(arr)) continue;
  const perAttempt: { attempt: number; n: number; uniq: number }[] = [];
  for (const c of arr) {
    if (!c.counted) continue;
    runs++;
    const issues = c.counted.filter((i: any) => i.type !== '称呼');
    dist.set(issues.length, (dist.get(issues.length) ?? 0) + 1);
    const pairs = new Set(issues.map((i: any) => normalize(i.fact) + '|' + normalize(i.evidence)));
    const evs = new Set(issues.map((i: any) => normalize(i.evidence)));
    if (pairs.size < issues.length) { withDupPair++; extraByPair += issues.length - pairs.size; }
    if (evs.size < issues.length) {
      withDupEvidence++; extraByEvidence += issues.length - evs.size;
      if (ex.length < 6) ex.push(`${rel(p)} 第${c.attempt}版：计入 ${issues.length} 处，正文引用不同的只有 ${evs.size} 处：` + issues.map((i: any) => `「${i.evidence.slice(0, 18)}」`).join(' '));
    }
    perAttempt.push({ attempt: c.attempt, n: issues.length, uniq: evs.size });
  }
  if (perAttempt.length > 1) {
    reportsWithChecks++;
    const pick = (k: 'n' | 'uniq') => perAttempt.reduce((a, b) => (b[k] < a[k] ? b : a)).attempt;
    if (pick('n') !== pick('uniq')) changed++;
  }
}
console.log({ runs, withDupPair, extraByPair, withDupEvidence, extraByEvidence });
console.log('每版计入几处：', Object.fromEntries([...dist].sort((a, b) => a[0] - b[0])));
console.log(ex.join('\n'));
console.log('多版都查过的场次', reportsWithChecks, '；按“去重后的处数”挑，最少的那一版会变的', changed);
