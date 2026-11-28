import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const [bp, ...ids] = process.argv.slice(2);
const state = JSON.parse(readFileSync(join(bp, 'state.json'), 'utf8'));
for (const id of ids) { const h = state.hooks.find((x) => x.id === id); console.log(id, JSON.stringify(h)); }
for (const r of readdirSync(join(bp, 'runs')).sort()) {
  const m = r.match(/scene-(\d+)$/); if (!m) continue;
  const calls = JSON.parse(readFileSync(join(bp, 'runs', r, 'calls.json'), 'utf8'));
  const plan = calls.find((c) => c.step === 'plan'); const ex = calls.find((c) => c.step === 'extract');
  if (!plan || !ex) continue;
  let p; try { p = JSON.parse(plan.output.match(/\{[\s\S]*\}/)[0]); } catch { continue; }
  const exSec = ex.prompt.split('【还没解决的悬念】')[1]?.split('【这段正文】')[0] ?? '';
  const planSec = plan.prompt.split('【还没解决的悬念】')[1]?.split('【已经确立的事实】')[0] ?? '';
  for (const id of ids) {
    const inPlan = planSec.includes(`- ${id}（`);
    const adv = (p.advanceHooks ?? []).includes(id);
    if (adv) console.log(`${r}: ${id} inPlan=${inPlan} advanced=${adv} inExtract=${exSec.includes(`- ${id}（`)} goal=${(p.goal||'').slice(0,40)}`);
  }
}
