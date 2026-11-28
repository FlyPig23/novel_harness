import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const bp = process.argv[2];
const state = JSON.parse(readFileSync(join(bp, 'state.json'), 'utf8'));
const hooks = new Map(state.hooks.map((h) => [h.id, h]));
const whyCount = {};
for (const r of readdirSync(join(bp, 'runs')).sort()) {
  const m = r.match(/scene-(\d+)$/); if (!m) continue;
  const idx = Number(m[1]);
  const ctxp = join(bp, 'runs', r, 'context.json'); if (!existsSync(ctxp)) continue;
  const ctx = JSON.parse(readFileSync(ctxp, 'utf8'));
  const calls = JSON.parse(readFileSync(join(bp, 'runs', r, 'calls.json'), 'utf8'));
  const plan = calls.find((c) => c.step === 'plan');
  let p; try { p = JSON.parse(plan.output.match(/\{[\s\S]*\}/)[0]); } catch { continue; }
  const ex = ctx.extract?.find((s) => s.name === 'hooks');
  if (!ex || !ex.picks) { continue; }
  const relevant = ex.picks.filter((x) => x.why === 'relevant');
  const out = (p.advanceHooks ?? []).map((id) => {
    const pk = ex.picks.find((x) => x.key === id);
    const h = hooks.get(id);
    const why = pk ? pk.why + (pk.score ? `@${pk.score}` : '') : 'MISSING';
    whyCount[pk ? pk.why : 'MISSING'] = (whyCount[pk ? pk.why : 'MISSING'] ?? 0) + 1;
    return `${id}(opened ${h?.opened}, ${h?.status}${h?.resolved ? '@' + h.resolved : ''}) ${why}`;
  });
  console.log(`scene ${idx}: shown ${ex.picks.length} of orig ${ex.originalChars}ch; relevant scores ${relevant.map(x=>x.score).slice(0,3).join('/')}..${relevant.at(-1)?.score}; adv: ${out.join(' | ')}`);
}
console.log(whyCount);
