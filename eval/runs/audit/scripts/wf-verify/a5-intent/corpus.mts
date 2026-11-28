import { readFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const files = execSync(`find ${P}/eval -name check.json`, { encoding: 'utf8' }).trim().split('\n').filter((f) => f && !f.includes('xiaoyi'));
let runs = 0, dupRuns = 0, dupEvRuns = 0, multi = 0, flip = 0;
const examples: string[] = [];
for (const f of files) {
  const arr = JSON.parse(await readFile(f, 'utf8'));
  const byAttempt: Record<number, { raw: number; dedup: number }> = {};
  for (const c of arr) {
    if (!c.counted) continue;
    runs++;
    const keys = c.counted.map((i: any) => i.fact + '\u0000' + i.evidence);
    const evs = c.counted.map((i: any) => i.evidence);
    if (new Set(keys).size < keys.length) { dupRuns++; if (examples.length < 4) examples.push(f.replace(P + '/', '') + ' attempt ' + c.attempt + ' ' + keys.length + '->' + new Set(keys).size); }
    if (new Set(evs).size < evs.length) dupEvRuns++;
    byAttempt[c.attempt] = { raw: keys.length, dedup: new Set(keys).size };
  }
  // try to see if chosen changes: need report.json scores
  const rep = JSON.parse(await readFile(f.replace('check.json', 'report.json'), 'utf8').catch(() => 'null'));
  if (rep && rep.attempts?.length > 1) {
    multi++;
    // approximate score: problems>0 ? 1 : 0 + selfRepeat + overlapPrev + 0.5*issues (ignoring length/leak terms)
    const sc = (a: any, dedup: boolean) => {
      const ck = byAttempt[a.attempt];
      const raw = a.issues?.length ?? 0;
      const addr = (a.issues ?? []).filter((i: any) => i.type === '称呼').length;
      const chkRaw = raw - addr;
      const chk = ck && dedup ? ck.dedup : chkRaw;
      const n = chk + addr;
      return (a.problems.length ? 1 : 0) + a.selfRepeat + a.overlapPrev + 0.5 * n;
    };
    const pick = (dedup: boolean) => rep.attempts.reduce((x: any, y: any) => (sc(y, dedup) < sc(x, dedup) ? y : x)).attempt;
    if (pick(false) !== pick(true)) { flip++; console.log('flip', f.replace(P + '/', ''), pick(false), '->', pick(true), 'chosen', rep.chosenAttempt); }
  }
}
console.log({ files: files.length, runs, dupRuns, dupEvRuns, multi, flip });
console.log(examples.join('\n'));
