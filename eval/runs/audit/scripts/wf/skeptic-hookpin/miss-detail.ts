import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Index, pick, buildQuery, hookLine, type Candidate } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const books: any[] = [];
for (const run of readdirSync(root)) for (const b of readdirSync(join(root, run), { withFileTypes: true })) {
  if (!b.isDirectory()) continue; const dir = join(root, run, b.name);
  if (existsSync(join(dir, 'state.json'))) books.push({ name: `${run}/${b.name}`, dir, state: JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) });
}
const tname = process.argv[2] ?? 'pullback-focus-v3/book'; const D = Number(process.argv[3] ?? 95);
const tb = books.find((b) => b.name === tname)!;
const own = new Set(tb.state.hooks.map((h: any) => h.text));
const story = (s: any) => s.characters[0]?.name;
const pool = new Map<string, any>();
for (const b of books) { if (b.name === tname || story(b.state) !== story(tb.state)) continue; for (const h of b.state.hooks) if (!own.has(h.text) && !pool.has(h.text)) pool.set(h.text, h); }
function rngf(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const distr = [...pool.values()]; const r = rngf(7); distr.sort(() => r() - 0.5);
for (const s of tb.state.scenes) {
  const idx = s.index; const p = join(tb.dir, 'scenes', String(idx).padStart(4, '0') + '.txt'); if (!existsSync(p)) continue;
  const text = readFileSync(p, 'utf8');
  const openAt = tb.state.hooks.filter((h: any) => h.opened < idx && (h.status === 'open' || (h.resolved ?? 0) >= idx));
  const answered = tb.state.hooks.filter((h: any) => h.resolved === idx && h.opened < idx - 2);
  if (!answered.length) continue;
  const q = buildQuery([{ text, weight: 1 }]);
  const cands: Candidate[] = openAt.map((h: any) => ({ key: h.id, line: hookLine(h), text: [h.text, h.evidence ?? ''].join(' '), order: h.opened * 10_000 + Number(h.id.slice(1)) }));
  distr.slice(0, D).forEach((h, k) => { const opened = 1 + Math.floor(rngf(k + 99)() * Math.max(1, idx - 3)); cands.push({ key: `D${k}`, line: `- D${k}（第 ${opened} 场埋下）：${h.text}`, text: [h.text, h.evidence ?? ''].join(' '), order: opened * 10_000 + 5000 + k }); });
  const index = new Index(cands); const picked = pick(index, { max: LIMITS.hooks, query: q, newestShare: 0.3 });
  const scores = index.score(q);
  const ranked = cands.map((c, i) => ({ c, s: scores[i]!.score, t: scores[i]!.terms })).sort((a, b) => b.s - a.s);
  for (const h of answered) {
    if (picked.picks.some((x) => x.key === h.id)) continue;
    const rk = ranked.findIndex((x) => x.c.key === h.id);
    console.log(`scene ${idx}: MISS ${h.id} "${h.text.slice(0, 30)}" rank ${rk + 1} score ${ranked[rk]!.s.toFixed(1)} terms ${ranked[rk]!.t}; shown ${picked.picks.length} (${picked.picks.filter(x=>x.why==='relevant').length} relevant)`);
    for (const x of ranked.slice(0, 5)) console.log(`     ${x.c.key} ${x.s.toFixed(1)} ${x.c.line.slice(0, 45)} [${x.t}]`);
  }
}
