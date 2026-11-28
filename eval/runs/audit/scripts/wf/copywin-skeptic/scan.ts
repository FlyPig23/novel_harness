/**
 * Read-only scan of real-model eval runs: for every write-N call, compare the draft against
 *  (a) what the pipeline actually checked (recentText 8000 before that scene),
 *  (b) the 【开头片段】 and 【较早场次里相关的原文】 sections shown in that very prompt.
 * Report drafts whose copy from (b) exceeds 20 chars while (a) did not catch it, and how far the book was.
 */
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { glob } from 'node:fs/promises';
import { longestCopy, normalize } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';

function section(prompt: string, head: string): string {
  const i = prompt.indexOf(head);
  if (i < 0) return '';
  const rest = prompt.slice(i + head.length);
  const j = rest.search(/\n【/);
  return j < 0 ? rest : rest.slice(0, j);
}

let drafts = 0, outsideWindowCases = 0, beyondWindowDrafts = 0;
const rows: string[] = [];
for await (const stateFile of glob(`${ROOT}/**/state.json`)) {
  const bookDir = stateFile.replace(/\/state\.json$/, '');
  let runs: string[] = [];
  try { runs = (await readdir(join(bookDir, 'runs'))).filter((r) => /scene-\d+/.test(r)); } catch { continue; }
  // scene texts in final book (scenes before index N are unchanged once N is written, unless rewound)
  const sceneText = async (i: number) => { try { return (await readFile(join(bookDir, 'scenes', String(i).padStart(4, '0') + '.txt'), 'utf8')).trim(); } catch { return null; } };
  for (const r of runs) {
    const idx = Number(r.match(/scene-(\d+)/)![1]);
    let calls: any[];
    try { calls = JSON.parse(await readFile(join(bookDir, 'runs', r, 'calls.json'), 'utf8')); } catch { continue; }
    // build the 8000-char window before idx
    const parts: string[] = []; let total = 0; let ok = true;
    for (let k = idx - 1; k >= 1 && total < 8000; k--) { const t = await sceneText(k); if (t == null) { ok = false; break; } parts.unshift(t); total += t.length + 1; }
    if (!ok) continue;
    let windowText = parts.join('\n'); if (windowText.length > 8000) windowText = windowText.slice(-8000);
    const allBefore: string[] = []; for (let k = 1; k < idx; k++) { const t = await sceneText(k); if (t) allBefore.push(t); }
    const full = allBefore.join('\n');
    const beyond = full.length > 8000;
    for (const c of calls.filter((c) => /^write-\d/.test(c.step))) {
      drafts++;
      if (beyond) beyondWindowDrafts++;
      const out: string = c.output ?? '';
      const opening = section(c.prompt, '【开头片段（基调和文风的参考）】');
      const passages = section(c.prompt, '【较早场次里相关的原文（细节以这里为准）】');
      const inWin = longestCopy(out, windowText).length;
      const fromOpen = longestCopy(out, opening).length;
      const fromPass = longestCopy(out, passages).length;
      const fromFull = longestCopy(out, full).length;
      if ((fromOpen > 20 || fromPass > 20 || fromFull > 20) && inWin <= 20) {
        outsideWindowCases++;
        rows.push(`${bookDir.replace(ROOT + '/', '')} scene ${idx} ${c.step}: window=${inWin} opening=${fromOpen} passages=${fromPass} fullBook=${fromFull} bookChars=${full.length}`);
      }
    }
  }
}
console.log(`write drafts scanned: ${drafts}; drafts where earlier text exceeded 8000 chars: ${beyondWindowDrafts}`);
console.log(`drafts with >20-char copy from opening/passages/full book that the 8000 window missed: ${outsideWindowCases}`);
rows.forEach((r) => console.log('  ' + r));
void normalize;
