import { readFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const files = execSync(`find ${root} -path '*/runs/*' -name report.json`, { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
let total = 0, multi = 0, pattern = 0, anyGap = 0;
const out: string[] = [];
for (const f of files) {
  const r = JSON.parse(await readFile(f, 'utf8'));
  if (!r.attempts) continue;
  total++;
  const a = r.attempts as any[];
  if (a.length >= 3) multi++;
  for (let i = 0; i + 2 < a.length; i++) {
    const contra = (a[i].issues ?? []).filter((x: any) => x.type !== '称呼');
    if (!contra.length) continue;
    // any later attempt whose immediate predecessor did not report these contradictions
    const mid = a[i + 1];
    const midContra = (mid.issues ?? []).filter((x: any) => x.type !== '称呼');
    const midUnchecked = mid.issues === undefined;
    anyGap++;
    if (midUnchecked) pattern++;
    out.push(`${f.replace(root + '/', '')} | att${a[i].attempt}: ${contra.map((c: any) => c.claim.slice(0, 30)).join(' / ')} | att${mid.attempt}: ${mid.problems.join(';')} unchecked=${midUnchecked} midContra=${midContra.length} | att${a[i + 2].attempt}: ${a[i + 2].problems.join(';')} issues=${(a[i + 2].issues ?? []).map((c: any) => c.claim.slice(0, 30)).join(' / ')} chosen=${r.chosenAttempt}`);
  }
}
console.log({ total, multi, contraThenTwoMore: anyGap, midUnchecked: pattern });
console.log(out.join('\n'));
