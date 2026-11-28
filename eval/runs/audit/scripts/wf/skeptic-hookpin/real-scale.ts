/**
 * Realistic scale test with real hook texts and real scenes (read-only over eval/runs).
 * For every real event where extract marked hook H resolved in scene S of book B, rebuild the open-hook pool
 * B had before S, then inflate it to ~TARGET open hooks with real hook texts (plus their evidence) from the
 * other eval books, all made older than the book's own hooks. Query = scene S text, like extract().
 * Report: is H still picked by pick(max=LIMITS.hooks, newestShare=0.3), and its BM25 rank.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Index, buildQuery, pick, hookLine } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';

const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const TARGET = Number(process.argv[2] ?? 650);
const LINEAGE = process.argv[3] ?? 'all'; // 'linwan' = only books of the same story as B (林晚 vs 沈 family)

type H = { id: string; text: string; evidence?: string; status: string; opened: number; resolved?: number };
const books: { name: string; dir: string; hooks: H[]; story: string }[] = [];
for (const exp of await readdir(root)) {
  for (const b of await readdir(join(root, exp)).catch(() => [] as string[])) {
    const dir = join(root, exp, b);
    try { await stat(join(dir, 'state.json')); } catch { continue; }
    const st = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'));
    const story = st.characters.some((c: any) => c.name === '林晚') ? 'linwan' : 'other';
    books.push({ name: `${exp}/${b}`, dir, hooks: st.hooks, story });
  }
}
// distinct real hooks across all books
const distinct = new Map<string, { text: string; evidence?: string; story: string }>();
for (const b of books) for (const h of b.hooks) if (!distinct.has(h.text)) distinct.set(h.text, { text: h.text, evidence: h.evidence, story: b.story });
console.log(`books ${books.length}, distinct hook texts ${distinct.size} (linwan ${[...distinct.values()].filter((x) => x.story === 'linwan').length})`);

let events = 0, picked = 0, oldEv = 0, oldPicked = 0, oldAdv = 0, oldMissAdv = 0;
const planOf = async (dir: string, S: number): Promise<string[] | undefined> => {
  const runs = (await readdir(join(dir, 'runs')).catch(() => [] as string[])).filter((r) => r.endsWith(`scene-${String(S).padStart(4, '0')}`)).sort();
  if (!runs.length) return undefined;
  try { return JSON.parse(await readFile(join(dir, 'runs', runs.at(-1)!, 'report.json'), 'utf8')).plan.advanceHooks; } catch { return undefined; }
};
const oldMiss: string[] = [];
const ranks: number[] = [];
const seen = new Set<string>();
for (const b of books) {
  for (const h of b.hooks) {
    if (h.status !== 'resolved' || h.resolved === undefined) continue;
    const S = h.resolved;
    let scene: string;
    try { scene = await readFile(join(b.dir, 'scenes', `${String(S).padStart(4, '0')}.txt`), 'utf8'); } catch { continue; }
    const key = h.text + '|' + scene.slice(0, 50);
    if (seen.has(key)) continue;   // copies of the same book share early scenes
    seen.add(key);
    // open pool before scene S
    const own = b.hooks.filter((x) => x.opened < S && (x.status === 'open' || (x.resolved ?? 0) >= S));
    const ownTexts = new Set(own.map((x) => x.text));
    const extra = [...distinct.values()].filter((x) => !ownTexts.has(x.text) && (LINEAGE === 'all' || x.story === b.story));
    const need = Math.max(0, TARGET - own.length);
    const fill: H[] = [];
    for (let k = 0; fill.length < need && extra.length; k++) {
      const x = extra[k % extra.length]!;
      if (k >= extra.length) break; // no duplicates of texts
      fill.push({ id: `X${k + 1}`, text: x.text, evidence: x.evidence, status: 'open', opened: 0 });
    }
    const pool = [...fill, ...own];
    const items = pool.map((x, i) => ({ key: x.id, line: hookLine(x as any), text: [x.text, x.evidence ?? ''].join(' '), order: x.opened * 10_000 + i }));
    const index = new Index(items);
    const q = buildQuery([{ text: scene, weight: 1 }]);
    const r = pick(index, { max: LIMITS.hooks, query: q, newestShare: 0.3 });
    const scores = index.score(q);
    const order = items.map((c, i) => ({ k: c.key, s: scores[i]!.score })).sort((a, b) => b.s - a.s);
    const rank = order.findIndex((x) => x.k === h.id) + 1;
    events++;
    const ok = r.picks.some((p) => p.key === h.id);
    if (ok) picked++;
    const why = r.picks.find((p) => p.key === h.id)?.why;
    if (h.opened <= S - 5) { const adv = (await planOf(b.dir, S))?.includes(h.id); if (adv) oldAdv++; if (adv && !ok) oldMissAdv++; oldEv++; if (ok) oldPicked++; else oldMiss.push(`${b.name} S${S} ${h.id} opened ${h.opened} rank ${rank}/${pool.length}`); }
    ranks.push(rank);
  }
}
ranks.sort((a, b) => a - b);
console.log(`old hooks (opened <= S-5): visible ${oldPicked}/${oldEv}; in plan.advanceHooks ${oldAdv}/${oldEv}; missed-but-advanced (pin would rescue) ${oldMissAdv}/${oldEv - oldPicked}`);
if (process.argv[4]) for (const m of oldMiss) console.log('  miss ' + m);
const med = ranks[Math.floor(ranks.length / 2)];
console.log(`TARGET=${TARGET} lineage=${LINEAGE}: real resolved hooks still visible to extract in ${picked}/${events} (${(100 * picked / events).toFixed(0)}%); BM25 rank median ${med}, p75 ${ranks[Math.floor(ranks.length * 0.75)]}, p90 ${ranks[Math.floor(ranks.length * 0.9)]}, max ${ranks.at(-1)}`);
