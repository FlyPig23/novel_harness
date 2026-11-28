// Per-step latency and token stats from eval calls.json files (read-only).
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const books = process.argv.slice(2);
const agg = {};
let scenes = 0, sceneMs = 0;
for (const b of books) {
  const runs = join(root, b, 'runs');
  if (!existsSync(runs)) continue;
  for (const r of readdirSync(runs)) {
    const f = join(runs, r, 'calls.json');
    if (!existsSync(f)) continue;
    const calls = JSON.parse(readFileSync(f, 'utf8'));
    const rep = join(runs, r, 'report.json');
    if (existsSync(rep)) { scenes++; sceneMs += JSON.parse(readFileSync(rep, 'utf8')).ms; }
    for (const c of calls) {
      const k = c.step.replace(/-\d+$/, '');
      const a = (agg[k] ??= { n: 0, ms: 0, in: 0, out: 0, chars: 0 });
      a.n++; a.ms += c.ms; a.in += c.inputTokens; a.out += c.outputTokens; a.chars += c.prompt.length;
    }
  }
}
console.log('scenes', scenes, 'avg scene s', (sceneMs / scenes / 1000).toFixed(0));
for (const [k, a] of Object.entries(agg)) console.log(k, 'n', a.n, 'avg s', (a.ms / a.n / 1000).toFixed(1), 'in', Math.round(a.in / a.n), 'out', Math.round(a.out / a.n), 'promptChars', Math.round(a.chars / a.n));
