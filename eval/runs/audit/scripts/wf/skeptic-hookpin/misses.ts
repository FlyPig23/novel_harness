/** For the real-eval misses: hook text, final status, which later scenes advanced it, and plan/extract details. */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const cases: [string, string, string][] = [
  ['leak-check/book', 'scene-0030', 'H5'], ['leak-check/book', 'scene-0034', 'H73'],
  ['pullback-focus/book', 'scene-0032', 'H31'], ['pullback-focus/book', 'scene-0036', 'H63'],
  ['pullback-focus-v3/book', 'scene-0034', 'H73'], ['relations/without', 'scene-0014', 'H2'],
  ['pullback/book', 'scene-0030', 'H5'],
];
for (const [b, sc, id] of cases) {
  const st = JSON.parse(await readFile(join(root, b, 'state.json'), 'utf8'));
  const h = st.hooks.find((x: any) => x.id === id);
  const runs = (await readdir(join(root, b, 'runs'))).sort().filter((r) => r.includes('scene-'));
  const adv: string[] = [];
  let openHooks = '?';
  for (const r of runs) {
    try {
      const rep = JSON.parse(await readFile(join(root, b, 'runs', r, 'report.json'), 'utf8'));
      const ex = JSON.parse(await readFile(join(root, b, 'runs', r, 'extract.json'), 'utf8'));
      const ctx = JSON.parse(await readFile(join(root, b, 'runs', r, 'context.json'), 'utf8'));
      const hs = ctx.extract.find((s: any) => s.name === 'hooks');
      const inEx = hs?.picks ? hs.picks.some((p: any) => p.key === id) : 'n/a';
      if (rep.plan.advanceHooks.includes(id) || ex.resolvedHooks.includes(id)) adv.push(`${r.slice(-10)}:adv=${rep.plan.advanceHooks.includes(id)},inEx=${inEx},res=${ex.resolvedHooks.includes(id)}`);
      if (r.endsWith(sc) && hs) openHooks = `${hs.originalChars}->${hs.usedChars}`;
    } catch {}
  }
  console.log(`${b} ${sc} ${id}: "${String(h?.text).slice(0, 40)}" opened ${h?.opened} status ${h?.status}${h?.resolved ? ' resolved@' + h.resolved : ''}; hooks section chars ${openHooks}`);
  console.log('   ' + adv.join(' | '));
}
