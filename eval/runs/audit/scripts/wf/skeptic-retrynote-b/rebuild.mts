// Rebuild, with the current note format and LIMITS.retryNote, the retry notes of every historical retry that had issues,
// to see whether the current 500 limit would still clip and lose the contradiction list. Read-only over eval/runs.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { clip } = await import(`${P}/src/text.ts`);
const { LIMITS } = await import(`${P}/src/context.ts`);
const ROOT = `${P}/eval/runs`;
const GUIDE_LEAD = '称呼各叫各的，不要跟着别人改：';
type Issue = { type: string; claim: string; evidence: string };
// copy of retryNoteFor's issues branch (src/pipeline.ts:347-365)
function noteFor(issues: Issue[], guide: string): string {
  const listed = (xs: Issue[]) => xs.map((i) => `正文“${clip(i.evidence, 30)}”——${clip(i.claim, 40)}`).join('；');
  const address = issues.filter((i) => i.type === '称呼');
  const others = issues.filter((i) => i.type !== '称呼');
  return '\n【上一版的问题】'
    + (address.length ? `称呼不对，每个人说到自己的亲人要用自己的叫法（叙述和外人可以用主角的叫法）：${listed(address)}。` : '')
    + (guide ? `${GUIDE_LEAD}${guide}。` : '')
    + (others.length ? `和前文有矛盾，这次重写时要避开，直接改情节和描写，不要在正文里解释，也不要提“资料”“前文”；计划里的情节点如果和前文或题材约定冲突，以前文和题材约定为准。矛盾的地方：${listed(others)}。` : '')
    + '\n';
}
async function* walk(dir: string): AsyncGenerator<string> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name.toLowerCase().includes('xiaoyi')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name === 'report.json' && dir.includes('/runs/') && /scene-\d+$/.test(dir)) yield p;
  }
}
const GUIDE44 = '说'.repeat(44);
let total = 0, mixed = 0;
const stats = { clippedNoGuide: 0, lostListNoGuide: 0, clippedGuide44: 0, lostListGuide44: 0, partialGuide44: 0 };
const examples: unknown[] = [];
for await (const f of walk(ROOT)) {
  let r: { attempts?: { attempt: number; issues?: Issue[]; problems: string[] }[] };
  try { r = JSON.parse(await readFile(f, 'utf8')); } catch { continue; }
  const atts = r.attempts ?? [];
  for (let k = 0; k < atts.length - 1; k++) {
    const iss = atts[k]!.issues;
    if (!iss?.length) continue;
    total++;
    const hasAddr = iss.some((i) => i.type === '称呼');
    const others = iss.filter((i) => i.type !== '称呼');
    if (hasAddr && others.length) mixed++;
    for (const [g, tag] of [['', 'NoGuide'], [hasAddr ? GUIDE44 : '', 'Guide44']] as const) {
      const full = noteFor(iss, g);
      const c = clip(full, LIMITS.retryNote);
      if (c !== full) {
        (stats as Record<string, number>)[`clipped${tag}`]++;
        const lost = others.length && !c.includes('矛盾的地方');
        const partial = others.length && c.includes('矛盾的地方') && !others.every((o) => c.includes(clip(o.claim, 40)));
        if (lost) (stats as Record<string, number>)[`lostList${tag}`]++;
        if (partial && tag === 'Guide44') stats.partialGuide44++;
        if (tag === 'Guide44') examples.push({ f: f.replace(ROOT + '/', ''), afterAttempt: atts[k]!.attempt, addr: iss.length - others.length, others: others.length, fullLen: full.length, lost, partial });
      }
    }
  }
}
console.log('LIMITS.retryNote', LIMITS.retryNote, { retriesWithIssues: total, mixedAddrAndContradiction: mixed, ...stats });
console.log(JSON.stringify(examples, null, 1));
