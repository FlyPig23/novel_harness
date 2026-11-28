/**
 * Fresh check on REAL eval data (no synthetic templates):
 * For every real scene where the plan advanced an old hook and the real extract marked it resolved,
 * re-run the exact extract hooks selection (pick with max=LIMITS.hooks, query=scene, newestShare 0.3)
 * after padding the open-hook set with other real hook texts (same story worlds) up to T open hooks.
 * Report: is the answered hook still visible to extract? Its BM25 rank?
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Index, pick, buildQuery, hookLine, bigrams } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';

const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
type H = { id: string; text: string; evidence?: string; opened: number; status: string; resolved?: number };

// pool of all real hook texts
const pool = new Map<string, H>();
function walk(d: string) {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const f = join(d, e.name);
    if (e.isDirectory()) walk(f);
    else if (e.name.endsWith('.json') && (e.name === 'state.json' || d.endsWith('history'))) {
      try { const s = JSON.parse(readFileSync(f, 'utf8')); for (const h of s.hooks ?? []) if (!pool.has(h.text.trim())) pool.set(h.text.trim(), h); } catch {}
    }
  }
}
walk(root);
const poolList = [...pool.values()];
const bg = (s: string) => new Set(bigrams(s));
const jac = (a: Set<string>, b: Set<string>) => { let i = 0; for (const x of a) if (b.has(x)) i++; return i / Math.max(1, a.size + b.size - i); };

function rng(seed: number) { let s = seed; return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648; }

const cases: { tag: string; scene: string; open: H[]; target: H; index: number }[] = [];
const seenScene = new Set<string>();
for (const run of readdirSync(root)) {
  for (const b of readdirSync(join(root, run), { withFileTypes: true })) {
    if (!b.isDirectory()) continue;
    const bookDir = join(root, run, b.name);
    const rd = join(bookDir, 'runs');
    if (!existsSync(rd)) continue;
    for (const r of readdirSync(rd)) {
      const dir = join(rd, r);
      if (!existsSync(join(dir, 'calls.json')) || !existsSync(join(dir, 'extract.json')) || !existsSync(join(dir, 'report.json'))) continue;
      const report = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8'));
      if (!report.plan) continue;
      const ex = JSON.parse(readFileSync(join(dir, 'extract.json'), 'utf8'));
      const calls = JSON.parse(readFileSync(join(dir, 'calls.json'), 'utf8'));
      const ec = calls.find((c: any) => c.step === 'extract');
      if (!ec) continue;
      const scene = ec.prompt.split('【这段正文】\n')[1]?.split('\n\n要求：')[0];
      if (!scene) continue;
      if (seenScene.has(scene)) continue; // eval books copied from each other share early runs
      seenScene.add(scene);
      const hist = join(bookDir, 'history', `${String(report.index).padStart(4, '0')}.json`);
      if (!existsSync(hist)) continue;
      const pre = JSON.parse(readFileSync(hist, 'utf8'));
      const open: H[] = pre.hooks.filter((h: H) => h.status === 'open');
      const resolved = new Set((ex.resolvedHooks as string[]).map((x) => x.trim()));
      for (const id of report.plan.advanceHooks as string[]) {
        const t = open.find((h) => h.id === id);
        if (!t || !resolved.has(id)) continue;
        if (t.opened > report.index - 3) continue; // only old hooks
        cases.push({ tag: `${run}/${b.name}/${r} ${id}`, scene, open, target: t, index: report.index });
      }
    }
  }
}
console.log(`pool of real hook texts: ${poolList.length}; cases (old hook advanced by plan AND resolved by real extract): ${cases.length}`);

const sizes = [0, 150, 300, 450];
for (const excludeNear of [true, false]) {
  console.log(`\n=== padding ${excludeNear ? 'EXCLUDING' : 'including'} near-duplicates of the target (bigram Jaccard >= 0.3) ===`);
  for (const T of sizes) {
    let visible = 0, n = 0; const ranks: number[] = []; const tot: number[] = [];
    for (const [ci, c] of cases.entries()) {
      const r = rng(1000 + ci);
      const tb = bg(c.target.text);
      const own = new Set(c.open.map((h) => h.text.trim()));
      let pad = poolList.filter((h) => !own.has(h.text.trim()) && (!excludeNear || jac(bg(h.text), tb) < 0.3));
      // shuffle
      pad = pad.map((h) => [r(), h] as const).sort((a, b) => a[0] - b[0]).map(([, h]) => h);
      const need = Math.max(0, T - c.open.length);
      const padded: H[] = pad.slice(0, need).map((h, k) => ({ ...h, id: `P${k + 1}`, opened: 1 + Math.floor(r() * Math.max(1, c.index - 1)), status: 'open' }));
      const all = [...c.open, ...padded];
      const items = all.map((h) => ({ key: h.id, line: hookLine(h as any), text: [h.text, h.evidence ?? ''].join(' '), order: h.opened * 10_000 + (Number(h.id.slice(1)) || 0) }));
      const idx = new Index(items);
      const q = buildQuery([{ text: c.scene, weight: 1 }]);
      const res = pick(idx, { max: LIMITS.hooks, query: q, newestShare: 0.3 });
      const vis = res.picks.some((p) => p.key === c.target.id);
      const scores = idx.score(q);
      const ts = scores[items.findIndex((i) => i.key === c.target.id)]!.score;
      const rank = 1 + scores.filter((s) => s.score > ts).length;
      n++; if (vis) visible++; ranks.push(rank); tot.push(all.length);
    }
    ranks.sort((a, b) => a - b);
    const med = ranks[Math.floor(ranks.length / 2)];
    const avgTot = Math.round(tot.reduce((a, b) => a + b, 0) / tot.length);
    console.log(`open hooks ~${avgTot} (target ${T || 'actual'}): answered hook visible to extract in ${visible}/${n} (${Math.round(100 * visible / n)}%); BM25 rank median ${med}, p75 ${ranks[Math.floor(ranks.length * 0.75)]}, max ${ranks.at(-1)}`);
  }
}
