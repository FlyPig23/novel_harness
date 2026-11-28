/** For every clipped chunk in eval books: hidden tail length, whether it holds plot terms absent from the shown part, and whether those terms also appear in facts/summaries. */
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chunkParagraphs, bigrams } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { clip } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
let chunks = 0, clipped = 0, tailLe2 = 0, withPlot = 0, paras = 0, longParas = 0;
const seen = new Set<string>();
const lens: number[] = [];
for (const run of await readdir(root)) for (const b of await readdir(join(root, run)).catch(() => [] as string[])) {
  const dir = join(root, run, b);
  let st: any; try { st = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8')); } catch { continue; }
  const plot = new Set<string>([
    ...st.characters.flatMap((c: any) => bigrams([c.name, ...(c.aliases ?? []), c.traits, c.status].join(' '))),
    ...st.hooks.filter((h: any) => h.status === 'open').flatMap((h: any) => bigrams([h.text, h.evidence ?? ''].join(' '))),
    ...st.facts.flatMap((f: any) => bigrams([f.text, f.evidence ?? ''].join(' '))),
    ...st.scenes.flatMap((s: any) => bigrams(s.summary)),
  ]);
  for (const s of st.scenes) {
    const t = (await readFile(join(dir, 'scenes', String(s.index).padStart(4, '0') + '.txt'), 'utf8')).trim();
    for (const p of t.split('\n').map((x) => x.trim()).filter(Boolean)) { paras++; if (p.length > 200) longParas++; }
    for (const c of chunkParagraphs(t)) {
      chunks++;
      const shown = clip(c, 200).replace(/……$/, '');
      if (shown.length >= c.length) continue;
      clipped++;
      const tail = c.slice(shown.length);
      lens.push(tail.length);
      if (tail.length <= 2) { tailLe2++; continue; }
      const sb = new Set(bigrams(shown));
      const extra = [...new Set(bigrams(tail))].filter((g) => plot.has(g) && !sb.has(g));
      if (extra.length) { withPlot++; if (!seen.has(tail) && seen.size < 15) { seen.add(tail); console.log(`${run}/${b} s${s.index} tail=${tail.length} plotTermsOnlyInTail=${extra.slice(0, 6).join(',')}`); } }
    }
  }
}
lens.sort((a, b) => a - b);
console.log({ paras, longParas, chunks, clipped, tailLe2, withPlot, medianTail: lens[lens.length >> 1], maxTail: lens.at(-1) });
