/** read-only: duplicate counted issues in eval/runs check.json, and whether dedupe changes the chosen draft using the real score. */
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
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
let runs = 0, runsWithCounted = 0, dupPairRuns = 0, dupPairExtra = 0, dupEvRuns = 0, dupTripleRuns = 0, dupExactRuns = 0;
const examples: string[] = [];
let changedReal = 0, multiChecked = 0, reportsSeen = 0;
const changedEx: string[] = [];
for await (const p of walk(ROOT)) {
  if (!p.endsWith('/check.json')) continue;
  let arr: any[]; try { arr = JSON.parse(await readFile(p, 'utf8')); } catch { continue; }
  if (!Array.isArray(arr)) continue;
  const dupByAttempt = new Map<number, number>();
  for (const c of arr) {
    if (!c.counted) continue;
    runs++;
    const issues = c.counted.filter((i: any) => i.type !== '称呼');
    if (issues.length) runsWithCounted++;
    const pairs = new Set(issues.map((i: any) => normalize(i.fact) + '|' + normalize(i.evidence)));
    const exact = new Set(issues.map((i: any) => JSON.stringify([i.fact, i.evidence, i.claim])));
    const evs = new Set(issues.map((i: any) => normalize(i.evidence)));
    if (exact.size < issues.length) dupExactRuns++;
    if (pairs.size < issues.length) {
      dupPairRuns++; dupPairExtra += issues.length - pairs.size;
      if (issues.length - pairs.size >= 2) dupTripleRuns++;
      if (examples.length < 12) examples.push(`${rel(p)} a${c.attempt}: counted ${issues.length}, distinct pairs ${pairs.size}, distinct ev ${evs.size}\n` + issues.map((i: any) => `   fact「${i.fact.slice(0, 30)}」 ev「${i.evidence.slice(0, 30)}」 claim「${i.claim.slice(0, 40)}」`).join('\n'));
    }
    if (evs.size < issues.length) dupEvRuns++;
    dupByAttempt.set(c.attempt, issues.length - pairs.size);
  }
  // use report.json real score reconstruction if available
  const rp = join(dirname(p), 'report.json');
  let rep: any; try { rep = JSON.parse(await readFile(rp, 'utf8')); } catch { continue; }
  reportsSeen++;
  if (!rep.attempts || rep.attempts.length < 2) continue;
  multiChecked++;
  if (![...dupByAttempt.values()].some((x) => x > 0)) continue;
  // We don't have exact score; report what chosen attempt and per-attempt issue counts were.
  changedEx.push(`${rel(rp)} chosen=${rep.chosenAttempt} attempts=` + rep.attempts.map((a: any) => `a${a.attempt}{sr=${a.selfRepeat?.toFixed?.(3)},op=${a.overlapPrev?.toFixed?.(3)},probs=${JSON.stringify(a.problems)},iss=${a.issues?.length},dup=${dupByAttempt.get(a.attempt) ?? '-'}}`).join(' '));
}
console.log({ runs, runsWithCounted, dupExactRuns, dupPairRuns, dupPairExtra, dupTripleRuns, dupEvRuns, reportsSeen, multiChecked });
console.log(examples.join('\n'));
console.log('--- multi-attempt scenes with a duplicated pair in some attempt:');
console.log(changedEx.join('\n'));
