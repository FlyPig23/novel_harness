/**
 * On the generated eval books: how much original text is scored as a passage (Candidate.text = whole chunk)
 * but never shown (Candidate.line = clip(chunk, 200))? And how often is a scene's closing paragraph invisible?
 */
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chunkParagraphs } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { clip, normalize } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
let scenes = 0, chunks = 0, clipped = 0, hiddenChars = 0, totalChars = 0, lastHidden = 0;
for (const run of await readdir(root)) {
  for (const b of await readdir(join(root, run)).catch(() => [] as string[])) {
    const dir = join(root, run, b);
    let st: any;
    try { st = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8')); } catch { continue; }
    for (const s of st.scenes) {
      const t = (await readFile(join(dir, 'scenes', String(s.index).padStart(4, '0') + '.txt'), 'utf8')).trim();
      scenes++;
      const cs = chunkParagraphs(t);
      const shown = cs.map((c) => clip(c, 200)).join('\n');
      for (const c of cs) {
        chunks++; totalChars += c.length;
        const l = clip(c, 200).replace(/……$/, '');
        if (l.length < c.length) { clipped++; hiddenChars += c.length - l.length; }
      }
      const lastPara = t.split('\n').map((x) => x.trim()).filter(Boolean).at(-1)!;
      if (!normalize(shown).includes(normalize(lastPara))) lastHidden++;
    }
  }
}
console.log(`eval books: ${scenes} scenes, ${chunks} chunks; clipped chunks ${clipped} (${(100 * clipped / chunks).toFixed(1)}%), hidden chars ${hiddenChars}/${totalChars} (${(100 * hiddenChars / totalChars).toFixed(1)}%)`);
console.log(`scenes whose closing paragraph is not visible in any passage line: ${lastHidden}/${scenes} (${(100 * lastHidden / scenes).toFixed(1)}%)`);
