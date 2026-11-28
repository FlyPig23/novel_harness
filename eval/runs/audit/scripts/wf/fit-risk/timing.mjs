import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const out = {};
for (const exp of readdirSync(root)) {
  const ed = join(root, exp);
  if (!statSync(ed).isDirectory()) continue;
  for (const book of readdirSync(ed)) {
    const rd = join(ed, book, 'runs');
    if (!existsSync(rd)) continue;
    const scenes = []; const step = {};
    for (const r of readdirSync(rd)) {
      if (!r.includes('scene')) continue;
      const f = join(rd, r, 'calls.json'); if (!existsSync(f)) continue;
      const rep = join(rd, r, 'report.json');
      const calls = JSON.parse(readFileSync(f, 'utf8'));
      let tot = 0;
      for (const c of calls) {
        tot += c.ms;
        const k = c.step.replace(/-\d+$/, '');
        (step[k] ??= []).push([c.ms, c.inputTokens, c.outputTokens]);
      }
      scenes.push(tot);
    }
    if (!scenes.length) continue;
    const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
    const st = Object.fromEntries(Object.entries(step).map(([k, v]) => [k, `${v.length}x med ${Math.round(med(v.map(x=>x[0]))/1000)}s in${med(v.map(x=>x[1]))} out${med(v.map(x=>x[2]))}`]));
    out[`${exp}/${book}`] = { scenes: scenes.length, medScene_s: Math.round(med(scenes) / 1000), st };
  }
}
for (const [k, v] of Object.entries(out)) console.log(k, v.scenes, 'scene_med', v.medScene_s + 's', JSON.stringify(v.st));
