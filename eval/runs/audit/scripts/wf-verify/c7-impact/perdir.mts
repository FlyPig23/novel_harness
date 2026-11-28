import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { chunkParagraphs } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const files = execSync(`find ${root} -path '*scenes/*.txt'`).toString().trim().split('\n');
const by = new Map<string, {c:number,o:number,max:number}>();
for (const f of files) {
  const d = f.replace(root + '/', '').split('/scenes/')[0]!;
  const e = by.get(d) ?? {c:0,o:0,max:0};
  for (const c of chunkParagraphs(readFileSync(f,'utf8').trim())) { e.c++; if (c.length>200) e.o++; e.max=Math.max(e.max,c.length); }
  by.set(d, e);
}
for (const [d,e] of [...by].sort()) console.log(d.padEnd(55), e.c, e.o, (100*e.o/e.c).toFixed(1)+'%', 'max', e.max);
