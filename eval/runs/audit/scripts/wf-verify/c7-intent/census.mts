import { readFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { chunkParagraphs } = await import(`${P}/src/retrieve.ts`);
const { clip } = await import(`${P}/src/text.ts`);

const files = execSync(`find ${P}/eval -name '[0-9][0-9][0-9][0-9].txt' -path '*scenes*'`, { encoding: 'utf8' })
  .split('\n').filter((f) => f && !f.includes('xiaoyi'));
// dedupe identical scene texts (eval runs copy books)
const seen = new Set<string>();
let chunks = 0, over = 0, singleLong = 0, tailAppended = 0, hiddenChars = 0, scenesN = 0;
const overLens: number[] = [];
for (const f of files) {
  const t = (await readFile(f, 'utf8')).trim();
  if (seen.has(t)) continue;
  seen.add(t);
  scenesN++;
  for (const c of chunkParagraphs(t)) {
    chunks++;
    if (c.length > 200) {
      over++;
      overLens.push(c.length);
      const shown = clip(c, 200).replace(/……$/, '');
      hiddenChars += c.length - shown.length;
      if (!c.includes('\n')) singleLong++;
      else tailAppended++;
    }
  }
}
overLens.sort((a, b) => a - b);
console.log({ files: files.length, uniqueScenes: scenesN, chunks, over200: over, pct: (100 * over / chunks).toFixed(1) + '%', singleParagraph: singleLong, multiParagraph: tailAppended, avgHidden: (hiddenChars / Math.max(over, 1)).toFixed(0), medianOverLen: overLens[Math.floor(overLens.length / 2)], maxOverLen: overLens.at(-1) });
