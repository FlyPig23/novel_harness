// 公共部分：把一本书复制到临时目录（只读原书），按 pipeline 的写法重建查询和挑选。
import { cp, mkdtemp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Memory, buildQuery, pick, recentStart, type Query, type Index } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
import { clip, tailParagraphs } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

export const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';

/** 复制 book.json、state.json、scenes/、控制文档到临时目录；返回临时书 */
export async function copyBook(src: string): Promise<Book> {
  const dir = await mkdtemp(join(tmpdir(), 'mem-detail-'));
  for (const f of ['book.json', 'state.json', 'intent.md', 'focus.md', 'genre.md', 'relations.md']) {
    await cp(join(src, f), join(dir, f)).catch(() => {});
  }
  await mkdir(join(dir, 'scenes'), { recursive: true });
  await cp(join(src, 'scenes'), join(dir, 'scenes'), { recursive: true });
  return new Book(dir);
}

export const openingText = async (book: Book, state: State): Promise<string> =>
  (state.scenes[0] ? (await book.sceneText(state.scenes[0].index)).trim() : '');

/** 写作那一步的 Memory（和 writeNextScene 一样） */
export async function writeMemory(book: Book, state: State): Promise<Memory> {
  const cfg = await book.config();
  const recentUsed = Math.min(cfg.recentChars, LIMITS.recent);
  return Memory.load(book, state, {
    passages: true, passagesBefore: recentStart(state, recentUsed), skipText: clip(await openingText(book, state), LIMITS.opening),
  });
}

export interface PlanLike { goal: string; beats: string[]; ending: string; characters: string[]; advanceHooks: string[] }

/** 写作那一步的查询各部分（和 writeNextScene 一样） */
export async function writeQueryParts(book: Book, state: State, plan: PlanLike, direction: string) {
  const recent = await book.recentText(state, LIMITS.recent * 2);
  const recentTail = tailParagraphs(recent, 600);
  const planText = [plan.goal, ...plan.beats, plan.ending].join('\n');
  const hookTexts = state.hooks.filter((h) => plan.advanceHooks.includes(h.id)).map((h) => h.text).join('\n');
  return { planText, hookTexts, recentTail, parts: [
    { text: planText, weight: 2 }, { text: direction, weight: 2 }, { text: hookTexts, weight: 2 },
    { text: plan.characters.join('\n'), weight: 3 }, { text: recentTail, weight: 1 },
  ] };
}

/** 原文段落的挑法：和 passageSection 一样，只是查询由调用的地方给 */
export function pickPassages(mem: Memory, q: Query, max = LIMITS.passages, minRelative = 0.35) {
  return pick(mem.passages, { max, query: q, fill: false, minRelative, display: 'oldest' });
}

/** 某条候选在这个查询下的名次（1 起）和分数，以及门槛 */
export function rankOf(index: Index, q: Query, keys: string[]) {
  const scores = index.score(q);
  const order = index.items.map((c, i) => ({ key: c.key, s: scores[i]!.score, terms: scores[i]!.terms })).sort((a, b) => b.s - a.s);
  const top = order[0]?.s ?? 0;
  return keys.map((k) => {
    const r = order.findIndex((x) => x.key === k);
    return { key: k, rank: r + 1, score: Math.round((order[r]?.s ?? 0) * 10) / 10, rel: top ? Math.round((order[r]!.s / top) * 100) / 100 : 0, terms: order[r]?.terms ?? [] };
  });
}

/** 放宽的过滤：方向、规划、悬念、人物几部分不过滤，只把“最近原文结尾”这一部分按情节词过滤 */
export function looseQuery(mem: Memory, parts: { text: string; weight: number }[], recentTail: string): Query {
  const head = buildQuery(parts.filter((p) => p.text !== recentTail));
  const tail = mem.plotQuery(buildQuery([{ text: recentTail, weight: 1 }]));
  for (const [g, w] of tail) head.set(g, (head.get(g) ?? 0) + w);
  return head;
}

export { buildQuery, LIMITS, clip };
