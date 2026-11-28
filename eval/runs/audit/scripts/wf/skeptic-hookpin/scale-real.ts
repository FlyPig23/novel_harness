/**
 * Real-text version of the scale test: for scenes in real eval books, take the hooks the model resolved in that
 * scene (i.e. the scene answered them, and they were visible), and check whether the extract hook picker would
 * still show them if the book had hundreds more open hooks. Distractors = real hook texts from other eval books
 * (same story or the other story), given older order so they only compete for the "relevant" slots.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Index, pick, buildQuery, hookLine, type Candidate } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';

const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const books: { name: string; dir: string; state: any }[] = [];
for (const run of readdirSync(root)) for (const b of readdirSync(join(root, run), { withFileTypes: true })) {
  if (!b.isDirectory()) continue;
  const dir = join(root, run, b.name);
  if (existsSync(join(dir, 'state.json'))) books.push({ name: `${run}/${b.name}`, dir, state: JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) });
}
const story = (s: any) => (s.characters[0]?.name === '林晚' ? 'linwan' : 'shen');
const mode = process.argv[2] ?? 'same'; // same | other | mixed
const targets = (process.argv[3] ?? 'pullback-focus-v3/book,memory-long/base,leak-check/book').split(',');
const sizes = (process.argv[4] ?? "0,150,300,450,600").split(",").map(Number);

function rngf(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

for (const tname of targets) {
  const tb = books.find((b) => b.name === tname)!;
  const own = new Set(tb.state.hooks.map((h: any) => h.text));
  const pool = new Map<string, any>();
  for (const b of books) {
    if (b.name === tname) continue;
    const st = story(b.state), ts = story(tb.state);
    if (mode === 'same' && st !== ts) continue;
    if (mode === 'other' && st === ts) continue;
    for (const h of b.state.hooks) if (!own.has(h.text) && !pool.has(h.text)) pool.set(h.text, h);
  }
  const distr = [...pool.values()];
  const r = rngf(7); distr.sort(() => r() - 0.5);
  const res: Record<number, { shown: number; n: number; ranks: number[] }> = {};
  for (const D of sizes) res[D] = { shown: 0, n: 0, ranks: [] };
  for (const s of tb.state.scenes) {
    const idx = s.index;
    const p = join(tb.dir, 'scenes', String(idx).padStart(4, '0') + '.txt');
    if (!existsSync(p)) continue;
    const text = readFileSync(p, 'utf8');
    const openAt = tb.state.hooks.filter((h: any) => h.opened < idx && (h.status === 'open' || (h.resolved ?? 0) >= idx));
    const answered = tb.state.hooks.filter((h: any) => h.resolved === idx && h.opened < idx - 2); // older hooks answered here
    if (!answered.length) continue;
    const q = buildQuery([{ text, weight: 1 }]);
    for (const D of sizes) {
      if (D > distr.length) continue;
      const cands: Candidate[] = openAt.map((h: any) => ({ key: h.id, line: hookLine(h), text: [h.text, h.evidence ?? ''].join(' '), order: h.opened * 10_000 + Number(h.id.slice(1)) }));
      distr.slice(0, D).forEach((h, k) => {
        const opened = 1 + Math.floor(rngf(k + 99)() * Math.max(1, idx - 3));
        cands.push({ key: `D${k}`, line: `- D${k}（第 ${opened} 场埋下）：${h.text}`, text: [h.text, h.evidence ?? ''].join(' '), order: opened * 10_000 + 5000 + k });
      });
      const index = new Index(cands);
      const picked = pick(index, { max: LIMITS.hooks, query: q, newestShare: 0.3 });
      const scores = index.score(q);
      const ranked = cands.map((c, i) => ({ k: c.key, s: scores[i]!.score })).sort((a, b) => b.s - a.s);
      for (const h of answered) {
        res[D]!.n++;
        if (picked.picks.some((x) => x.key === h.id)) res[D]!.shown++;
        res[D]!.ranks.push(ranked.findIndex((x) => x.k === h.id) + 1);
      }
    }
  }
  console.log(`${tname} (distractors from ${mode}, pool ${distr.length}):`);
  for (const D of sizes) {
    const x = res[D]!; if (!x.n) continue;
    const med = [...x.ranks].sort((a, b) => a - b)[Math.floor(x.ranks.length / 2)];
    console.log(`  +${D} open hooks: answered old hook still shown ${x.shown}/${x.n}; median BM25 rank ${med}`);
  }
}
