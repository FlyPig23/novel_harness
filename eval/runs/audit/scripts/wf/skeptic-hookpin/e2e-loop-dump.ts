/**
 * Fresh end-to-end reproduction through the real writeNextScene (real Llm class + pi-ai faux provider, no network).
 * Draft = a REAL scene from the eval runs that the real model wrote to advance an old hook, and that the real extract
 * marked as resolving it. Target hook = that real hook's text. Book = N scenes, open hooks = that book's real open hooks
 * plus other real hook texts (same story world) as padding. Target is made the oldest open hook (so plan sees it via oldest:3).
 * Fake extract = ideal: resolves the target iff the target's id is listed in its 【还没解决的悬念】 section.
 */
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { Index, pick, buildQuery, hookLine, bigrams } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { leakedNotes } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
type H = { id: string; text: string; evidence?: string; opened: number; status: 'open' | 'resolved'; resolved?: number };
const pool = new Map<string, H>();
(function walk(d: string) {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const f = join(d, e.name);
    if (e.isDirectory()) walk(f);
    else if (e.name.endsWith('.json') && (e.name === 'state.json' || d.endsWith('history'))) {
      try { const s = JSON.parse(readFileSync(f, 'utf8')); for (const h of s.hooks ?? []) if (!pool.has(h.text.trim())) pool.set(h.text.trim(), h); } catch {}
    }
  }
})(root);
const poolList = [...pool.values()];

type Case = { tag: string; scene: string; pre: any; target: H; plan: any };
const cases: Case[] = [];
const seen = new Set<string>();
for (const run of readdirSync(root)) for (const b of readdirSync(join(root, run), { withFileTypes: true })) {
  if (!b.isDirectory()) continue;
  const bookDir = join(root, run, b.name); const rd = join(bookDir, 'runs');
  if (!existsSync(rd)) continue;
  for (const r of readdirSync(rd)) {
    const dir = join(rd, r);
    if (!['calls.json', 'extract.json', 'report.json'].every((f) => existsSync(join(dir, f)))) continue;
    const report = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')); if (!report.plan) continue;
    const ex = JSON.parse(readFileSync(join(dir, 'extract.json'), 'utf8'));
    const ec = JSON.parse(readFileSync(join(dir, 'calls.json'), 'utf8')).find((c: any) => c.step === 'extract'); if (!ec) continue;
    const scene: string | undefined = ec.prompt.split('【这段正文】\n')[1]?.split('\n\n要求：')[0];
    if (!scene || seen.has(scene)) continue; seen.add(scene);
    const hist = join(bookDir, 'history', `${String(report.index).padStart(4, '0')}.json`); if (!existsSync(hist)) continue;
    const pre = JSON.parse(readFileSync(hist, 'utf8'));
    const res = new Set((ex.resolvedHooks as string[]).map((x) => x.trim()));
    for (const id of report.plan.advanceHooks) {
      const t = pre.hooks.find((h: H) => h.id === id && h.status === 'open');
      if (t && res.has(id) && t.opened <= report.index - 3 && leakedNotes(scene).length === 0) cases.push({ tag: `${run}/${b.name}/${r} ${id}`, scene, pre, target: t, plan: report.plan });
    }
  }
}

function rng(seed: number) { let s = seed; return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648; }

async function buildBook(c: Case, N: number, totalOpen: number, seed: number) {
  const r = rng(seed);
  const dir = await mkdtemp(join(tmpdir(), 'nh-skeptic-'));
  const book = await Book.create(dir, '长书', { sceneChars: 1200 });
  const own: H[] = c.pre.hooks.filter((h: H) => h.status === 'open' && h.id !== c.target.id);
  const ownTexts = new Set([c.target.text, ...own.map((h) => h.text)].map((t) => t.trim()));
  const tb = new Set(bigrams(c.target.text)); const jac = (s: string) => { const a = new Set(bigrams(s)); let i = 0; for (const x of a) if (tb.has(x)) i++; return i / Math.max(1, a.size + tb.size - i); }; const pad = poolList.filter((h) => !ownTexts.has(h.text.trim()) && jac(h.text) < 0.25).map((h) => [r(), h] as const).sort((a, b) => a[0] - b[0]).map(([, h]) => h);
  const others = [...own, ...pad].slice(0, Math.max(0, totalOpen - 1));
  const hooks: H[] = [{ ...c.target, id: 'H1', opened: 1, status: 'open' }];
  others.forEach((h, k) => hooks.push({ id: `H${k + 2}`, text: h.text, ...(h.evidence ? { evidence: h.evidence } : {}), opened: 2 + Math.floor(r() * (N - 2)), status: 'open' }));
  const names: string[] = c.pre.characters.map((x: any) => x.name);
  const filler = (i: number) => Array.from({ length: 8 }, (_, k) => `${names[(i + k) % names.length]}在第${i}天的傍晚走过一条安静的街，路边的店铺编号${i * 10 + k}。`).join('\n');
  for (let i = 1; i < N; i++) await writeFile(book.scenePath(i), filler(i) + '\n', 'utf8');
  const state: State = {
    version: 1,
    scenes: Array.from({ length: N }, (_, k) => ({ index: k + 1, source: 'generated' as const, chars: filler(k + 1).length, summary: `第${k + 1}天，${names[k % names.length]}照常度过。`, createdAt: '2026-11-24T00:00:00Z' })),
    characters: c.pre.characters.map((x: any) => ({ ...x, lastScene: Math.min(N, Math.max(1, x.lastScene)) })),
    hooks, facts: [], relations: [], nextHookId: hooks.length + 1,
  } as any;
  await book.commit(filler(N), state);
  await book.setControlDoc('genre', '写实的悬疑故事。');
  return book;
}

function fakeLlm(c: Case, targetId: string, log: Record<string, boolean>) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const factory = (ctx: any) => {
    const msg = ctx.messages.at(-1); const p: string = typeof msg.content === 'string' ? msg.content : msg.content.map((x: any) => x.text ?? '').join('');
    let out: string;
    if (p.startsWith('你是这部小说的作者，正在规划')) {
      log.planListsTarget = p.includes(`- ${targetId}（`);
      out = JSON.stringify({ goal: c.plan.goal, beats: c.plan.beats, characters: c.plan.characters, newCharacter: '', advanceHooks: [targetId], mustAvoid: [], ending: c.plan.ending });
    } else if (p.startsWith('你是这部小说的作者。根据下面的资料')) {
      log.writeListsTarget = p.includes(`- ${targetId}（`);
      out = c.scene;
    } else if (p.startsWith('你是这部小说的编辑')) out = JSON.stringify({ checks: [] });
    else if (p.startsWith('下面是小说的一段正文')) {
      const sec = p.split('【还没解决的悬念】')[1]!.split('【这段正文】')[0]!;
      log.extractListsTarget = sec.includes(`- ${targetId}（`);
      out = JSON.stringify({ summary: '这一场回答了一个旧悬念。', characters: [], newHooks: [], resolvedHooks: log.extractListsTarget ? [targetId] : [], facts: [], relations: [] });
    } else throw new Error('unexpected prompt: ' + p.slice(0, 40));
    // keep queue non-empty
    faux.appendResponses([factory]);
    return fauxAssistantMessage(out);
  };
  faux.setResponses([factory]);
  return new Llm(models, faux.getModel(), true);
}

function rankAt(book: State, targetId: string, scene: string) {
  const items = book.hooks.filter((h) => h.status === 'open').map((h) => ({ key: h.id, line: hookLine(h as any), text: [h.text, h.evidence ?? ''].join(' '), order: h.opened * 10_000 + Number(h.id.slice(1)) }));
  const idx = new Index(items); const q = buildQuery([{ text: scene, weight: 1 }]);
  const sc = idx.score(q); const ts = sc[items.findIndex((i) => i.key === targetId)]!.score;
  return { rank: 1 + sc.filter((s) => s.score > ts).length, of: items.length };
}

// choose cases that are hidden at ~480 open hooks by the exact pick logic, plus report all
const N = Number(process.argv[2] ?? 500);
const TOTAL = Number(process.argv[3] ?? 480);
const ROUNDS = 3;
let summary: string[] = [];
const which = (process.argv[4] ?? '').split(',').filter(Boolean).map(Number);
const sel = which.length ? which.map((i) => cases[i]!) : cases;
console.log(`cases available: ${cases.length}; N=${N} scenes, ~${TOTAL} open hooks`);
for (const [ci, c] of sel.entries()) {
  const book = await buildBook(c, N, TOTAL, 77 + ci);
  if (process.env.DUMP) { const st0 = await book.state(); (await import('node:fs')).writeFileSync(process.env.DUMP, JSON.stringify({ scene: c.scene, hooks: st0.hooks, target: 'H1' })); }
  const lines: string[] = [];
  for (let round = 1; round <= ROUNDS; round++) {
    const st = await book.state();
    const target = st.hooks.find((h) => h.id === 'H1')!;
    const { rank, of } = rankAt(st, 'H1', c.scene);
    const log: Record<string, boolean> = {};
    const rep = await writeNextScene(book, fakeLlm(c, 'H1', log), {});
    const after = (await book.state()).hooks.find((h) => h.id === 'H1')!;
    lines.push(`  scene ${rep.index}: plan lists H1=${log.planListsTarget}, write lists H1=${log.writeListsTarget}, extract lists H1=${log.extractListsTarget} (BM25 rank ${rank}/${of}), attempts=${rep.attempts.length}; after save H1 is ${after.status}`);
    if (after.status !== 'open') break;
    void target;
  }
  const looped = lines.length === ROUNDS && lines.every((l) => l.endsWith('open'));
  summary.push(`${looped ? 'LOOP' : 'ok  '} ${c.tag}`);
  console.log(`case ${which.length ? which[ci] : ci}: ${c.tag}  hook="${c.target.text.slice(0, 24)}"\n${lines.join('\n')}`);
}
console.log('\n' + summary.join('\n'));
console.log(`looping: ${summary.filter((s) => s.startsWith('LOOP')).length}/${summary.length}`);
