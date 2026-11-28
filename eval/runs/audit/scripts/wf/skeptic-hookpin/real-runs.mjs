// Real eval books: for each generated scene, did the plan advance hooks, were they listed in the extract prompt,
// and were they resolved in that scene / later? Also how often the same hook is advanced repeatedly.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
let tot = 0, listed = 0, resolvedSame = 0, resolvedSameUnlisted = 0, notListedResolvedLater = 0, notListed = 0;
const perBook = [];
for (const run of readdirSync(root)) {
  const rp = join(root, run);
  for (const b of readdirSync(rp, { withFileTypes: true })) {
    if (!b.isDirectory()) continue;
    const bp = join(rp, b.name);
    if (!existsSync(join(bp, 'state.json')) || !existsSync(join(bp, 'runs'))) continue;
    const state = JSON.parse(readFileSync(join(bp, 'state.json'), 'utf8'));
    const hooks = new Map(state.hooks.map((h) => [h.id, h]));
    const adv = new Map();
    let bt = 0, bl = 0, br = 0, maxOpen = 0, extractHooksShown = [];
    for (const r of readdirSync(join(bp, 'runs')).sort()) {
      const m = r.match(/scene-(\d+)$/); if (!m) continue;
      const idx = Number(m[1]);
      const cp = join(bp, 'runs', r, 'calls.json'); if (!existsSync(cp)) continue;
      const calls = JSON.parse(readFileSync(cp, 'utf8'));
      const plan = calls.find((c) => c.step === 'plan'); const ex = calls.find((c) => c.step === 'extract');
      if (!plan || !ex) continue;
      let p; try { p = JSON.parse(plan.output.replace(/^```json|```$/g, '')); } catch { const mm = plan.output.match(/\{[\s\S]*\}/); try { p = JSON.parse(mm[0]); } catch { continue; } }
      const exSec = ex.prompt.split('【还没解决的悬念】')[1]?.split('【这段正文】')[0] ?? '';
      const shown = [...exSec.matchAll(/- (H\d+)（/g)].map((x) => x[1]);
      extractHooksShown.push(shown.length);
      let exOut; try { exOut = JSON.parse(ex.output.match(/\{[\s\S]*\}/)[0]); } catch { exOut = { resolvedHooks: [] }; }
      for (const id of (p.advanceHooks ?? [])) {
        const h = hooks.get(id); if (!h) continue;
        adv.set(id, (adv.get(id) ?? 0) + 1);
        tot++; bt++;
        const isListed = shown.includes(id);
        if (isListed) { listed++; bl++; } else notListed++;
        const resSame = (exOut.resolvedHooks ?? []).includes(id) && h.resolved === idx;
        if (resSame) { resolvedSame++; br++; if (!isListed) resolvedSameUnlisted++; }
        if (!isListed && h.status === 'resolved' && h.resolved > idx) notListedResolvedLater++;
      }
    }
    const repeats = [...adv.entries()].filter(([, n]) => n >= 3).map(([id, n]) => `${id}x${n}(${hooks.get(id)?.status})`);
    const avgShown = extractHooksShown.length ? (extractHooksShown.reduce((a, b) => a + b, 0) / extractHooksShown.length).toFixed(1) : '-';
    perBook.push(`${run}/${b.name}: scenes=${state.scenes.length} openNow=${state.hooks.filter(h=>h.status==='open').length} advanced=${bt} listedInExtract=${bl} resolvedSameScene=${br} avgExtractHooksShown=${avgShown} repeatedAdv>=3: ${repeats.join(',')}`);
  }
}
console.log(perBook.join('\n'));
console.log({ tot, listed, notListed, resolvedSame, resolvedSameUnlisted, notListedResolvedLater });
