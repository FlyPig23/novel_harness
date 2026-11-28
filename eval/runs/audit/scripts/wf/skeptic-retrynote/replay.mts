import { readFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { clip } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
type Issue = { type: string; claim: string; evidence: string; fact?: string };
const GUIDE_LEAD = '称呼各叫各的，不要跟着别人改：';
function note(issues: Issue[], guide: string) {
  const listed = (xs: Issue[]) => xs.map((i) => `正文“${clip(i.evidence, 30)}”——${clip(i.claim, 40)}`).join('；');
  const address = issues.filter((i) => i.type === '称呼');
  const others = issues.filter((i) => i.type !== '称呼');
  return '\n【上一版的问题】'
    + (address.length ? `称呼不对，每个人说到自己的亲人要用自己的叫法（叙述和外人可以用主角的叫法）：${listed(address)}。` : '')
    + (guide ? `${GUIDE_LEAD}${guide}。` : '')
    + (others.length ? `和前文有矛盾，这次重写时要避开，直接改情节和描写，不要在正文里解释，也不要提“资料”“前文”；计划里的情节点如果和前文或题材约定冲突，以前文和题材约定为准。矛盾的地方：${listed(others)}。` : '')
    + '\n';
}
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const reps = execSync(`find ${root}/eval/runs -name report.json -path "*/runs/*" -not -path "*xiaoyi*"`).toString().trim().split('\n');
let total = 0, withBoth = 0, over500 = 0, contraLost = 0, contraFullyLost = 0;
const addrDist: Record<number, number> = {};
const rows: any[] = [];
for (const r of reps) {
  let rep: any; try { rep = JSON.parse(readFileSync(r, 'utf8')); } catch { continue; }
  if (!Array.isArray(rep.attempts)) continue;
  const atts = rep.attempts;
  for (let k = 0; k < atts.length - 1; k++) {
    const a = atts[k]; if (!a.issues?.length) continue;
    total++;
    const nA = a.issues.filter((i: Issue) => i.type === '称呼').length;
    const nO = a.issues.length - nA;
    addrDist[nA] = (addrDist[nA] ?? 0) + 1;
    // worst-case guide: 44 chars when address issues exist (max seen per address-ext report); also try 90
    for (const glen of [0, 44, 90]) {
      const g = nA ? '说'.repeat(glen) : '';
      const raw = note(a.issues, g);
      const c = clip(raw, LIMITS.retryNote);
      if (glen === 44) {
        if (nA && nO) withBoth++;
        if (raw.length > LIMITS.retryNote) over500++;
        const others = a.issues.filter((i: Issue) => i.type !== '称呼');
        const shown = others.filter((i: Issue) => c.includes(clip(i.claim, 40))).length;
        if (nO && shown < nO) contraLost++;
        if (nO && !c.includes('矛盾的地方')) contraFullyLost++;
        if (raw.length > 420) rows.push({ run: r.replace(root + '/eval/runs/', '').replace('/report.json', ''), att: a.attempt, nA, nO, raw: raw.length, shownContraClaims: `${shown}/${nO}` });
      }
    }
  }
}
console.log({ LIMIT: LIMITS.retryNote, retriesWithIssues: total, withBoth, over500_guide44: over500, contraClaimLost_guide44: contraLost, contraListFullyLost_guide44: contraFullyLost });
console.log('address-issue count distribution per retried draft:', addrDist);
for (const x of rows) console.log(JSON.stringify(x));
