import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { chunkParagraphs } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { clip } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const files = execSync(`find ${root} -path '*scenes/*.txt'`).toString().trim().split('\n').filter(f => !/xiaoyi/i.test(f));
let chunks = 0, over = 0, chars = 0, hidden = 0, paras = 0, longParas = 0, tailMerged = 0;
const overBy: number[] = [];
for (const f of files) {
  const t = readFileSync(f, 'utf8').trim();
  for (const p of t.split('\n').map(x=>x.trim()).filter(Boolean)) { paras++; if (p.length > 200) longParas++; }
  for (const c of chunkParagraphs(t)) {
    chunks++; chars += c.length;
    if (c.length > 200) {
      over++;
      const shown = clip(c, 200).replace(/……$/, '');
      hidden += c.length - shown.length;
      overBy.push(c.length - shown.length);
      const ps = c.split('\n');
      if (ps.length > 1 && ps[ps.length-1]!.length < 50 && ps.slice(0,-1).join('\n').length <= 200) tailMerged++;
    }
  }
}
overBy.sort((a,b)=>a-b);
console.log({ files: files.length, paras, longParas, longParaPct: (100*longParas/paras).toFixed(1), chunks, over, overPct: (100*over/chunks).toFixed(1), tailMerged, avgChunk: (chars/chunks).toFixed(0), hiddenCharsPct: (100*hidden/chars).toFixed(1), medianHidden: overBy[Math.floor(overBy.length/2)], p90Hidden: overBy[Math.floor(overBy.length*0.9)] });
