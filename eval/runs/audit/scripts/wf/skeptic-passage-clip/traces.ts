/** Real eval traces: of passages actually picked, how many were clipped, and how many had top terms only in the hidden tail? */
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chunkParagraphs, bigrams } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { clip } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
let picks = 0, clippedPicks = 0, tailTermPicks = 0, allTermsTail = 0, missing = 0;
const examples: string[] = [];
for (const run of await readdir(root)) {
  for (const b of await readdir(join(root, run)).catch(() => [] as string[])) {
    const dir = join(root, run, b);
    const runsDir = join(dir, 'runs');
    let rs: string[];
    try { rs = await readdir(runsDir); } catch { continue; }
    const cache = new Map<number, string[]>();
    const chunksOf = async (i: number) => {
      if (!cache.has(i)) {
        try { cache.set(i, chunkParagraphs((await readFile(join(dir, 'scenes', String(i).padStart(4, '0') + '.txt'), 'utf8')).trim())); }
        catch { cache.set(i, []); }
      }
      return cache.get(i)!;
    };
    for (const r of rs) {
      let ctx: any;
      try { ctx = JSON.parse(await readFile(join(runsDir, r, 'context.json'), 'utf8')); } catch { continue; }
      for (const step of Object.keys(ctx)) {
        const sec = (ctx[step] as any[]).find?.((s) => s.name === 'passages');
        if (!sec?.picks) continue;
        for (const p of sec.picks) {
          const m = /^P(\d+)-(\d+)$/.exec(p.key); if (!m) continue;
          const cs = await chunksOf(+m[1]!); const c = cs[+m[2]! - 1];
          if (!c) { missing++; continue; }
          picks++;
          const line = clip(c, 200);
          if (line.replace(/……$/, '').length >= c.length) continue;
          clippedPicks++;
          const shown = new Set(bigrams(line));
          const tail = (p.terms ?? []).filter((t: string) => !shown.has(t));
          if (tail.length) {
            tailTermPicks++;
            if (tail.length === (p.terms ?? []).length) allTermsTail++;
            if (examples.length < 12) examples.push(`${run}/${b}/${r} ${step} ${p.key} len=${c.length} shown=${line.length} terms=${p.terms} hiddenTerms=${tail}`);
          }
        }
      }
    }
  }
}
console.log({ picks, clippedPicks, tailTermPicks, allTermsTail, missing });
console.log(examples.join('\n'));
