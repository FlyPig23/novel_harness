import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
let resolvedTotal = 0, resolvedAdvanced = 0, resolvedOld = 0, resolvedOldAdvanced = 0, oldest3Adv = 0, oldest3AdvResolved = 0;
for (const run of readdirSync(root)) for (const b of readdirSync(join(root, run), { withFileTypes: true })) {
  if (!b.isDirectory()) continue; const bp = join(root, run, b.name);
  if (!existsSync(join(bp, 'runs'))) continue;
  const state = JSON.parse(readFileSync(join(bp, 'state.json'), 'utf8'));
  const hooks = new Map(state.hooks.map((h) => [h.id, h]));
  // latest run per scene index (rewrites/undo produce duplicates)
  const byIdx = new Map();
  for (const r of readdirSync(join(bp, 'runs')).sort()) { const m = r.match(/scene-(\d+)$/); if (m) byIdx.set(Number(m[1]), r); }
  for (const [idx, r] of byIdx) {
    const cp = join(bp, 'runs', r, 'calls.json'); if (!existsSync(cp)) continue;
    const calls = JSON.parse(readFileSync(cp, 'utf8'));
    const plan = calls.find((c) => c.step === 'plan'); if (!plan) continue;
    let p; try { p = JSON.parse(plan.output.match(/\{[\s\S]*\}/)[0]); } catch { continue; }
    const adv = new Set(p.advanceHooks ?? []);
    const planSec = plan.prompt.split('【还没解决的悬念】')[1]?.split('【已经确立的事实】')[0] ?? '';
    const res = state.hooks.filter((h) => h.resolved === idx);
    for (const h of res) {
      resolvedTotal++; if (adv.has(h.id)) resolvedAdvanced++;
      if (h.opened < idx - 2) { resolvedOld++; if (adv.has(h.id)) resolvedOldAdvanced++; }
    }
    // oldest-3 hooks (opened earliest among open) that were advanced
    const openAt = state.hooks.filter((h) => h.opened < idx && (h.status === 'open' || (h.resolved ?? 0) >= idx)).sort((a, b) => a.opened - b.opened || Number(a.id.slice(1)) - Number(b.id.slice(1))).slice(0, 3).map((h) => h.id);
    for (const id of adv) if (openAt.includes(id)) { oldest3Adv++; if (hooks.get(id)?.resolved === idx) oldest3AdvResolved++; }
  }
}
console.log({ resolvedTotal, resolvedAdvanced, resolvedOld, resolvedOldAdvanced, oldest3Adv, oldest3AdvResolved });
