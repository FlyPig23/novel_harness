/** Across real eval runs: of passages actually picked, how many were clipped, and how many were picked on terms only in the hidden tail? */
import { readFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { execSync } from 'node:child_process';
import { chunkParagraphs, bigrams } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { clip } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const files = execSync(`find ${root} -name context.json`).toString().trim().split('\n');
const sceneCache = new Map<string, string | null>();
async function scene(bookDir: string, i: number) {
  const p = join(bookDir, 'scenes', String(i).padStart(4, '0') + '.txt');
  if (!sceneCache.has(p)) sceneCache.set(p, await readFile(p, 'utf8').then((t) => t.trim(), () => null));
  return sceneCache.get(p)!;
}
let picks = 0, clippedPicks = 0, missing = 0, anyHiddenTerm = 0, topHidden = 0, allHidden = 0, relevantPicks = 0;
const hiddenLens: number[] = [];
const examples: string[] = [];
const byStep: Record<string, [number, number, number]> = {};
for (const f of files) {
  const bookDir = dirname(dirname(dirname(f)));
  const ctx = JSON.parse(await readFile(f, 'utf8'));
  for (const [step, secs] of Object.entries(ctx)) {
    if (!Array.isArray(secs)) continue;
    const sec = (secs as any[]).find((s) => s.name === 'passages');
    if (!sec?.picks) continue;
    for (const p of sec.picks) {
      const m = /^P(\d+)-(\d+)$/.exec(p.key); if (!m) continue;
      const t = await scene(bookDir, Number(m[1]));
      if (t == null) { missing++; continue; }
      const chunk = chunkParagraphs(t)[Number(m[2]) - 1];
      if (!chunk) { missing++; continue; }
      picks++;
      if (p.why === 'relevant') relevantPicks++;
      const bs = (byStep[step] ??= [0, 0, 0]); bs[0]++;
      const line = clip(chunk, 200);
      const shown = line.replace(/……$/, '');
      if (shown.length >= chunk.length) continue;
      clippedPicks++; bs[1]++;
      hiddenLens.push(chunk.length - shown.length);
      const shownB = new Set(bigrams(shown));
      const terms: string[] = p.terms ?? [];
      const hid = terms.filter((g) => !shownB.has(g));
      if (hid.length) { anyHiddenTerm++; bs[2]++; }
      if (terms.length && !shownB.has(terms[0]!)) topHidden++;
      if (terms.length && hid.length === terms.length) allHidden++;
      if (terms.length && !shownB.has(terms[0]!)) examples.push(`${f.replace(root + '/', '').split('/runs/')[0]} ${f.split('/').at(-2)} ${step} ${p.key} score=${p.score} terms=${terms.join(',')} hidden=${hid.join(',')} chunkLen=${chunk.length} shownLen=${shown.length}`);
    }
  }
}
hiddenLens.sort((a, b) => a - b);
console.log({ picks, relevantPicks, missing, clippedPicks, anyHiddenTerm, topHidden, allHidden, byStep });
console.log('hidden tail lengths (sorted):', hiddenLens.join(' '));
console.log(examples.join('\n'));
