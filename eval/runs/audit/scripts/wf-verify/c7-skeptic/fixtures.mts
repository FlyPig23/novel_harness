import { readFile } from 'node:fs/promises';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { chunkParagraphs } = await import(`${P}/src/retrieve.ts`);
const { clip } = await import(`${P}/src/text.ts`);
for (const f of ['clean.txt', 'opening.txt', 'repetitive.txt']) {
  const t = (await readFile(`${P}/test/fixtures/${f}`, 'utf8')).trim();
  const paras = t.split('\n').map((x) => x.trim()).filter(Boolean);
  const ch = chunkParagraphs(t);
  const over = ch.filter((c) => c.length > 200);
  const lost = ch.map((c) => c.length - clip(c, 200).replace(/……$/, '').length).filter((n) => n > 0);
  console.log(f, 'paras', paras.length, 'max para', Math.max(...paras.map((p) => p.length)), '| chunks', ch.map((c) => c.length), '| >200:', over.length, '| chars hidden per over-chunk:', lost);
}
