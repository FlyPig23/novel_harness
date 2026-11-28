/**
 * Counterfactual on real eval runs: rebuild the exact passage section of each recorded write/check prompt
 * (validated by string equality with the prompt in calls.json), then re-pick with each candidate scored on
 * the text it actually shows (the clipped line) instead of the whole chunk. Picks that disappear were chosen
 * because of the hidden tail. Read-only on the eval books.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Book, StateSchema, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Index, Memory, pick, recentStart, type Candidate } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { clip, tailParagraphs } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
async function findBooks(d: string, out: string[] = []): Promise<string[]> {
  for (const e of await readdir(d, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.includes('xiaoyi')) continue;
    const p = join(d, e.name);
    if (await stat(join(p, 'state.json')).then(() => true, () => false)) out.push(p);
    else await findBooks(p, out);
  }
  return out;
}
const between = (s: string, a: string, b: string) => { const i = s.indexOf(a); if (i < 0) return null; const j = s.indexOf(b, i + a.length); return j < 0 ? null : s.slice(i + a.length, j); };
const shownOf = (c: string) => (c.length > 200 ? clip(c, 200).slice(0, -2) : c);
const OPTS = { max: 800, fill: false, minRelative: 0.35, display: 'oldest' as const };

let isoTested = 0, isoLost = 0, tailTermsElsewhere = 0, tailTermsNowhere = 0; const isoChunks = new Set<string>(); const nowhereEx: string[] = []; const isoSeen = new Set<string>(); const isoEx: string[] = [];
let sections = 0, exact = 0, notExact = 0, withHiddenCand = 0, changed = 0, lost = 0, gained = 0, pickedHidden = 0;
const lostEx: string[] = [];
const dedupe = new Set<string>();
for (const dir of await findBooks(ROOT)) {
  const book = new Book(dir);
  const cfg = await book.config();
  const runs = await readdir(join(dir, 'runs')).catch(() => [] as string[]);
  for (const r of runs) {
    const m = /scene-(\d+)$/.exec(r); if (!m) continue;
    const idx = +m[1]!;
    const calls = await readFile(join(dir, 'runs', r, 'calls.json'), 'utf8').then(JSON.parse, () => null);
    const report = await readFile(join(dir, 'runs', r, 'report.json'), 'utf8').then(JSON.parse, () => null);
    const hist = await readFile(join(dir, 'history', `${String(idx).padStart(4, '0')}.json`), 'utf8').then((t) => StateSchema.parse(JSON.parse(t)), () => null);
    if (!calls || !report?.plan || !hist) continue;
    const state: State = hist;
    const opening = state.scenes[0] ? (await book.sceneText(state.scenes[0].index)).trim() : '';
    const recentUsed = Math.min(cfg.recentChars, 2400);
    const mem = await Memory.load(book, state, { passages: true, passagesBefore: recentStart(state, recentUsed), skipText: clip(opening, 600) });
    const items = mem.passages.items;
    const hasHidden = items.some((c) => c.text.length > 200);
    const visIndex = new Index(items.map((c): Candidate => ({ ...c, text: shownOf(c.text) })));
    const plan = report.plan;
    const planText = [plan.goal, ...plan.beats, plan.ending].join('\n');
    const hookTexts = state.hooks.filter((h) => plan.advanceHooks.includes(h.id)).map((h) => h.text).join('\n');
    const recentTail = tailParagraphs(await book.recentText(state, 2400 * 2), 600);
    for (const c of calls) {
      let got: string | null = null; let q;
      if (/^write-\d+$/.test(c.step)) {
        got = between(c.prompt, '【较早场次里相关的原文（细节以这里为准）】\n', '\n\n【最近的原文】');
        q = mem.query([{ text: planText, weight: 2 }, { text: '', weight: 2 }, { text: hookTexts, weight: 2 }, { text: plan.characters.join('\n'), weight: 3 }, { text: recentTail, weight: 1 }]);
      } else if (/^check-\d+$/.test(c.step)) {
        got = between(c.prompt, '【较早场次里相关的原文】\n', '\n\n【新写的一场】');
        const scene = between(c.prompt, '【新写的一场】\n', '\n\n请对照资料');
        if (scene === null) continue;
        q = mem.query([{ text: scene, weight: 1 }, { text: planText, weight: 1 }]);
      } else continue;
      if (got === null) continue;
      sections++;
      const pq = mem.plotQuery(q);
      const full = pick(mem.passages, { ...OPTS, query: pq });
      const rebuilt = full.lines.join('\n').trim() || '（暂无）';
      if (rebuilt !== got.trim()) { notExact++; continue; }
      exact++;
      if (!hasHidden) continue;
      withHiddenCand++;
      const vis = pick(visIndex, { ...OPTS, query: pq });
      const a = new Set(full.picks.map((p) => p.key)), b = new Set(vis.picks.map((p) => p.key));
      for (const k of a) if (items.find((x) => x.key === k)!.text.length > 200) pickedHidden++;
      // isolated test: only this one chunk scored on its shown line, everything else unchanged
      for (const k of a) {
        const cand = items.find((x) => x.key === k)!;
        if (cand.text.length <= 200) continue;
        const id = `${dir}|${r}|${c.step}|${k}`;
        if (isoSeen.has(id)) continue; isoSeen.add(id);
        isoTested++;
        const one = new Index(items.map((x): Candidate => (x.key === k ? { ...x, text: shownOf(x.text) } : x)));
        const res = pick(one, { ...OPTS, query: pq });
        if (!res.picks.some((p) => p.key === k)) {
          isoLost++;
          const pk = full.picks.find((p) => p.key === k)!;
          const tail = cand.text.slice(shownOf(cand.text).length);
          const tailTerms = [...pq.keys()].filter((g) => tail.includes(g) && !shownOf(cand.text).includes(g));
          isoChunks.add(cand.text);
          // is the info that made it relevant (tail-only query terms) present elsewhere in the reference part of this prompt?
          const head = c.step.startsWith('write') ? c.prompt.split('【较早场次里相关的原文（细节以这里为准）】')[0]! : c.prompt.split('【较早场次里相关的原文】')[0]!;
          const missing = tailTerms.filter((g) => !head.includes(g));
          if (missing.length === 0) tailTermsElsewhere++; else { tailTermsNowhere++; if (nowhereEx.length < 12) nowhereEx.push(`${dir.replace(ROOT + '/', '')} ${r.slice(-10)} ${c.step} ${k} tail-only terms missing from rest of reference: ${JSON.stringify(missing)} | tail: ${tail.replace(/\n/g, '/').slice(0, 38)}`); }
          if (isoEx.length < 0) isoEx.push(`${dir.replace(ROOT + '/', '')} ${r.slice(-10)} ${c.step} ${k} len ${cand.text.length} shown ${shownOf(cand.text).length} score ${pk.score} terms ${JSON.stringify(pk.terms)} tail-only query terms ${JSON.stringify(tailTerms.slice(0, 8))}`);
        }
      }
      const L = [...a].filter((k) => !b.has(k)), G = [...b].filter((k) => !a.has(k));
      if (L.length || G.length) changed++;
      lost += L.length; gained += G.length;
      for (const k of L) {
        const cand = items.find((x) => x.key === k)!;
        const id = `${dir}|${c.step.split('-')[0]}|${r}|${k}`;
        if (dedupe.has(id)) continue; dedupe.add(id);
        const pk = full.picks.find((p) => p.key === k)!;
        if (lostEx.length < 15) lostEx.push(`${dir.replace(ROOT + '/', '')} ${r.slice(-10)} ${c.step} ${k} len ${cand.text.length} shown ${shownOf(cand.text).length} hiddenTail=${cand.text.length > 200} score ${pk.score} terms ${JSON.stringify(pk.terms)} | replaced by ${JSON.stringify(G)}`);
      }
    }
  }
}
console.log(`write/check passage sections found: ${sections}; rebuilt exactly: ${exact}; not exact: ${notExact}`);
console.log(`exact sections whose candidate pool has a >200-char chunk: ${withHiddenCand}; picked hidden-tail chunks in them: ${pickedHidden}`);
console.log(`sections whose picks change when scored on the shown line: ${changed}; picks lost ${lost}, gained ${gained}`);
console.log(`isolated: hidden-tail picks tested ${isoTested} (unique book/run/step/key); no longer picked when only that chunk is scored on its shown line: ${isoLost}`);
console.log(`  distinct chunk texts among them: ${isoChunks.size}`);
console.log(`  tail-only query terms all present elsewhere in the reference sections (facts/summaries/etc): ${tailTermsElsewhere}; some missing: ${tailTermsNowhere}`);
for (const e of nowhereEx) console.log('  missing: ' + e);
