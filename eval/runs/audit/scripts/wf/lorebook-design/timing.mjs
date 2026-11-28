import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const by = {};
function walk(d, depth) {
  if (depth > 5) return;
  for (const e of readdirSync(d)) {
    const p = join(d, e);
    if (e === 'calls.json') {
      try { for (const c of JSON.parse(readFileSync(p, 'utf8'))) { const k = c.step.replace(/-\d+$/, ''); (by[k] ??= []).push(c); } } catch {}
    } else if (statSync(p).isDirectory()) walk(p, depth + 1);
  }
}
walk(root, 0);
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
for (const [k, cs] of Object.entries(by)) {
  console.log(k.padEnd(14), 'n=', cs.length, 'ms med', med(cs.map(c => c.ms)), 'in med', med(cs.map(c => c.inputTokens)), 'out med', med(cs.map(c => c.outputTokens)), 'firstTok med', med(cs.map(c => c.firstTokenMs ?? 0)));
}
// per-scene total calls
