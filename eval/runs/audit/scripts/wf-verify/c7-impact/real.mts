import { readFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { chunkParagraphs, bigrams } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { clip } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const ctxs = execSync(`find ${root} -name context.json`).toString().trim().split('\n');
let picks = 0, clipped = 0, someTermHidden = 0, allTermsHidden = 0, missing = 0;
const examples: string[] = [];
const chunkCache = new Map<string, string[]>();
for (const c of ctxs) {
  const bookDir = dirname(dirname(dirname(c)));
  let d: any; try { d = JSON.parse(readFileSync(c, 'utf8')); } catch { continue; }
  for (const [step, secs] of Object.entries<any>(d)) {
    if (!Array.isArray(secs)) continue;
    for (const s of secs) {
      if (s.name !== 'passages' || !s.picks) continue;
      for (const p of s.picks) {
        const m = /^P(\d+)-(\d+)$/.exec(p.key); if (!m) continue;
        const sp = join(bookDir, 'scenes', String(m[1]).padStart(4, '0') + '.txt');
        if (!existsSync(sp)) { missing++; continue; }
        let ch = chunkCache.get(sp);
        if (!ch) { ch = chunkParagraphs(readFileSync(sp, 'utf8').trim()); chunkCache.set(sp, ch); }
        const chunk = ch[Number(m[2]) - 1]; if (!chunk) { missing++; continue; }
        picks++;
        if (chunk.length <= 200) continue;
        clipped++;
        const shown = clip(chunk, 200);
        const shownG = new Set(bigrams(shown));
        const terms: string[] = p.terms ?? [];
        const hidden = terms.filter(t => !shownG.has(t));
        if (hidden.length) someTermHidden++;
        if (terms.length && hidden.length === terms.length) allTermsHidden++;
        if (hidden.length && examples.length < 6) examples.push(`${c.replace(root+'/','')} ${step} ${p.key} len=${chunk.length} terms=${terms} hidden=${hidden}\n  HIDDEN TEXT: ${chunk.slice(shown.replace(/……$/,'').length)}`);
      }
    }
  }
}
console.log({ contexts: ctxs.length, passagePicks: picks, clippedPicks: clipped, clippedPct: (100*clipped/picks).toFixed(1), someTopTermOnlyInHidden: someTermHidden, allTopTermsOnlyInHidden: allTermsHidden, missing });
console.log(examples.join('\n'));
