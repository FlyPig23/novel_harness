import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const books = ['address-rerun/with-check','address-rerun/authored-check','address-ext/with-check','address/with-check','relations/with','linwan-r12-genre/harness'];
const agg = {};
let scenes = 0, totalMs = 0;
for (const b of books) {
  const rd = join(root, b, 'runs');
  if (!existsSync(rd)) { console.log('missing', b); continue; }
  for (const d of readdirSync(rd)) {
    const f = join(rd, d, 'calls.json');
    if (!d.includes('scene') || !existsSync(f)) continue;
    const calls = JSON.parse(readFileSync(f, 'utf8'));
    scenes++;
    for (const c of calls) {
      const k = c.step.replace(/-\d+$/, '').replace(/-retry\d+$/, '');
      agg[k] ??= { n: 0, ms: 0, inTok: 0, outTok: 0, inChars: 0 };
      agg[k].n++; agg[k].ms += c.ms; agg[k].inTok += c.inputTokens; agg[k].outTok += c.outputTokens; agg[k].inChars += c.prompt.length;
      totalMs += c.ms;
    }
  }
}
console.log('scenes', scenes, 'avg scene s', (totalMs/scenes/1000).toFixed(0));
for (const [k, v] of Object.entries(agg)) console.log(k, 'n', v.n, 'per-scene', (v.n/scenes).toFixed(2), 'avg s', (v.ms/v.n/1000).toFixed(1), 'inTok', (v.inTok/v.n).toFixed(0), 'outTok', (v.outTok/v.n).toFixed(0), 'inChars', (v.inChars/v.n).toFixed(0));
