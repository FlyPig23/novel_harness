/**
 * 流水线：由程序决定每一步做什么，模型只做范围很小的单次任务。
 *   续写一场：规划 → 写作 → 代码查重 → 称呼检查（可选）→ 一致性检查（不合格就带着问题重写）→ 提取状态变化 → 核对 → 保存
 *   导入旧稿：分块 → 提取状态变化 → 核对 → 保存
 */
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { addressCheck, buildFamily, callGuide, kinGuard, type AddressFinding, type AddressResult } from './address.js';
import { type Book, type Config, type State, StateSchema, sceneRevision } from './book.js';
import { CHECK_RULES, LIMITS, Sections, fill, loadPrompt } from './context.js';
import { LlmError, type Llm } from './llm.js';
import { JudgeSchema, countIssues, type Check, type Issue } from './metrics.js';
import { authoredLines, findCharacter, mergeCharacters, mergeRelations, type MergeNote } from './relations.js';
import { Memory, namesIn, recentStart, type Query } from './retrieve.js';
import {
  clip, clipWhole, countChars, leakedNotes, numbersGrounded, quoteFound, repetition, singleSpaced, tailParagraphs, type RepetitionReport,
} from './text.js';

export const PlanSchema = z.object({
  goal: z.string(),
  beats: z.array(z.string()).min(1),
  characters: z.array(z.string()),
  newCharacter: z.string(),
  advanceHooks: z.array(z.string()),
  mustAvoid: z.array(z.string()),
  ending: z.string(),
});
export type Plan = z.infer<typeof PlanSchema>;

/** 每条悬念和事实都要带一句原文依据，由代码核对依据是否真的在原文里。 */
const ClaimSchema = z.object({ text: z.string(), evidence: z.string() });
export const ExtractSchema = z.object({
  summary: z.string(),
  characters: z.array(z.object({ name: z.string(), aliases: z.array(z.string()).default([]), status: z.string(), traits: z.string() })),
  newHooks: z.array(ClaimSchema),
  resolvedHooks: z.array(z.string()),
  facts: z.array(ClaimSchema),
  /** a 是 b 的 relation。加入人物关系之前的提取结果没有这一项 */
  relations: z.array(z.object({ a: z.string(), b: z.string(), relation: z.string(), evidence: z.string() })).default([]),
});
export type Extract = z.infer<typeof ExtractSchema>;

export interface Rejected { kind: string; text: string; reason: string }

export type PipelineEvent =
  | { type: 'step'; text: string }
  | { type: 'delta'; text: string }
  /** 开始写第几版，界面据此新开一段正文 */
  | { type: 'draft'; attempt: number }
  | { type: 'attempt'; attempt: number; chars: number; rep: RepetitionReport; problems: string[] }
  | { type: 'check'; attempt: number; issues: Issue[]; dropped: number }
  | { type: 'rejected'; item: Rejected };

export interface AttemptInfo {
  attempt: number;
  chars: number;
  selfRepeat: number;
  overlapPrev: number;
  /** 和前文连续相同的最长一段有多少字 */
  copyChars: number;
  problems: string[];
  /** 一致性检查计入的矛盾，加上称呼检查查出的叫错的称呼（type 是“称呼”）；代码检查没通过的版本不做这两项检查，没有这一项 */
  issues?: Issue[];
  /** 没过代码检查、写的时候没查，因为分数最低要保存，保存前补查了称呼和矛盾 */
  checkedBeforeSave?: true;
}

export interface SceneReport {
  index: number;
  revision: string;
  chars: number;
  plan: Plan;
  attempts: AttemptInfo[];
  chosenAttempt: number;
  /** 最终保存的那一版里，一致性检查仍然认为矛盾的地方和称呼检查查出的称呼；没做检查就没有这一项 */
  issues?: Issue[];
  /** 每一版的正文（不写进 report.json，calls.json 里有原始输出） */
  drafts: string[];
  rejected: Rejected[];
  runDir: string;
  ms: number;
  inputTokens: number;
  outputTokens: number;
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const CHARS_PER_TOKEN = 1.6;

/** 把模型提取的变化合并进状态。纯函数：不读写文件、不调用模型，方便测试。 */
export function applyExtract(
  state: State, ex: Extract, sceneText: string, index: number,
  source: 'imported' | 'generated', metrics?: { selfRepeat: number; overlapPrev: number; copyChars?: number; attempts: number; issues?: number },
  /** 记人物关系时，作者在 relations.md 里写定的行；null 表示不记人物关系 */
  relations: { authored: string[] } | null = { authored: [] },
): { next: State; rejected: Rejected[]; merged: MergeNote[] } {
  const next: State = structuredClone(state);
  const rejected: Rejected[] = [];
  const merged: MergeNote[] = [];
  const grounded = (kind: string, c: { text: string; evidence: string }): boolean => {
    if (!numbersGrounded(c.text, sceneText)) {
      rejected.push({ kind, text: c.text, reason: '数字或日期和正文对不上' });
      return false;
    }
    if (!quoteFound(c.evidence, sceneText)) {
      rejected.push({ kind, text: c.text, reason: `给的依据在正文里找不到：“${clip(c.evidence, 30)}”` });
      return false;
    }
    return true;
  };

  if (relations) {
    mergeCharacters(next, ex.characters, sceneText, index, rejected, merged);
    // 亲属关系和已经记下的对不上的不收：记错一条，称呼检查就会给出错的改法，提示词里也自相矛盾
    const guard = ex.relations.length ? kinGuard(next, relations.authored) : undefined;
    mergeRelations(next, ex.relations, sceneText, index, relations.authored, rejected, guard);
  } else {
    for (const c of ex.characters) {
      const name = c.name.trim();
      if (!name || !sceneText.includes(name)) {
        rejected.push({ kind: '人物', text: name, reason: '正文里没有这个名字' });
        continue;
      }
      const status = clip(c.status.trim(), 60);
      const known = next.characters.find((x) => x.name === name);
      if (known) {
        known.lastScene = index;
        if (status) known.status = status;
      } else {
        next.characters.push({ name, traits: clip(c.traits.trim(), 60), status, firstScene: index, lastScene: index });
      }
    }
  }
  for (const h of ex.newHooks) {
    const text = h.text.trim();
    if (text && grounded('新悬念', h)) {
      next.hooks.push({
        id: `H${next.nextHookId++}`, text: clip(text, 60), status: 'open', opened: index, evidence: clip(h.evidence.trim(), 60),
      });
    }
  }
  for (const raw of ex.resolvedHooks) {
    const hook = next.hooks.find((x) => x.id === raw.trim() && x.status === 'open');
    if (hook) {
      hook.status = 'resolved';
      hook.resolved = index;
    } else {
      rejected.push({ kind: '已解决的悬念', text: raw, reason: '没有这个未解决的悬念编号' });
    }
  }
  for (const f of ex.facts.slice(0, 5)) {
    const text = f.text.trim();
    if (text && grounded('事实', f)) next.facts.push({ text: clip(text, 60), scene: index, evidence: clip(f.evidence.trim(), 60) });
  }
  let summary = clip(ex.summary.trim(), 160);
  if (!summary || !numbersGrounded(summary, sceneText)) {
    if (summary) rejected.push({ kind: '摘要', text: summary, reason: '数字或日期和正文对不上，改用正文开头代替' });
    summary = `（未通过核对）${clip(sceneText.replace(/\n/g, ' '), 100)}`;
  }
  next.scenes.push({
    index, source, chars: countChars(sceneText), summary, createdAt: new Date().toISOString(), revision: randomUUID(),
    ...(metrics ? { metrics } : {}),
  });
  return { next: StateSchema.parse(next), rejected, merged };
}

/** 规划结果里只保留合法的人物和悬念编号。 */
export function sanitizePlan(plan: Plan, state: State): { plan: Plan; rejected: Rejected[] } {
  const rejected: Rejected[] = [];
  const open = new Set(state.hooks.filter((h) => h.status === 'open').map((h) => h.id));
  // 规划可能用称呼（“二叔”），换成记下的名字
  const characters = state.characters.length === 0
    ? plan.characters
    : [...new Set(plan.characters.flatMap((n) => {
      const c = findCharacter(state.characters, n.trim());
      if (c) return [c.name];
      rejected.push({ kind: '规划里的人物', text: n, reason: '不是已有人物（新人物只能写在 newCharacter 里）' });
      return [];
    }))];
  const advanceHooks = plan.advanceHooks.filter((id) => {
    if (open.has(id)) return true;
    rejected.push({ kind: '规划里的悬念', text: id, reason: '没有这个未解决的悬念编号' });
    return false;
  });
  // 写作要看的规划里不留悬念编号和场次编号：写作会把它们原样写进正文（“H81的谜团在此刻有了着落”）
  // 悬念的文字也不带“……”：它可能正好在结尾里，写作会照着停在半句。悬念文字里的引号换成单引号，外面再加“”，引号总是配对的。
  // 换进去的悬念文字太长、这一项放不下时，先把悬念文字缩短到 24、12 字，还放不下就不放悬念文字，最后才截规划自己的话
  const hookText = new Map(state.hooks.map((h) => [h.id, h.text.replace(/[“「『]/g, '‘').replace(/[”」』]/g, '’')]));
  const expand = (s: string, n: number) => s
    .replace(/[（(]\s*(?:呼应|推进|对应|回收|关联|涉及)?\s*H\d+(?:\s*[、,，和/／]\s*H\d+)*\s*[）)]/g, '')
    .replace(/(?<![A-Za-z0-9])H\d{1,4}(?!\d)/g, (id) => (hookText.has(id) && n > 0 ? `“${clipWhole(hookText.get(id)!, n)}”` : ''))
    .replace(/第\s*[0-9０-９]+\s*(?:[-–~、至到]\s*[0-9０-９]+\s*)?场/g, '前面')
    .trim();
  const fit = (s: string, max: number) => {
    for (const n of [40, 24, 12, 0]) {
      const x = expand(s, n);
      if (x.length <= max) return x;
    }
    return clipWhole(expand(s, 0), max);
  };
  return {
    // 每一项都截断，保证规划部分合计不超过 LIMITS.plan。只在句末截、不加“……”：
    // 结尾截成“……”，写作就照着停在半句（评测里结尾被截的 104 场有 19 场这样，没截的 86 场只有 1 场）。
    // 上限按评测里存下的 350 份规划定：情节点 99% 在 170 字以内，结尾 99% 在 141 字以内
    plan: {
      ...plan,
      goal: fit(plan.goal, 120),
      beats: plan.beats.slice(0, 5).map((b) => fit(b, 150)),
      characters: characters.slice(0, 8),
      newCharacter: clip(plan.newCharacter, 20),
      advanceHooks,
      ending: fit(plan.ending, 150),
      mustAvoid: plan.mustAvoid.slice(0, 6).map((m) => fit(m, 60)),
    },
    rejected,
  };
}

const openingText = async (book: Book, state: State): Promise<string> =>
  (state.scenes[0] ? (await book.sceneText(state.scenes[0].index)).trim() : '');

/**
 * 题材约定：这本书是什么题材、不能出现什么。作者没写的话，根据作者意图和开头写一句，存进 genre.md，以后都用这一句。
 * 为什么要单独写下来：第三次评测的书没写作者意图，开头是写实悬疑，从第 6 场起一步步变成了超自然。
 * 每一场的规划只比前一场怪一点，“前文铺垫过”就成了再怪一点的理由；一致性检查也按同样的理由放行。
 * 写下来的题材不随前文漂移，规划、写作和检查都以它为准。
 */
export async function ensureGenre(book: Book, llm: Llm, state: State, emit: (e: PipelineEvent) => void = () => {}): Promise<string> {
  return book.withWriteLock((locked) => ensureGenreLocked(locked, llm, state, emit));
}

async function ensureGenreLocked(book: Book, llm: Llm, state: State, emit: (e: PipelineEvent) => void): Promise<string> {
  const current = await book.controlDoc('genre');
  if (current) return current;
  const intent = await book.controlDoc('intent');
  const opening = await openingText(book, state);
  if (!intent && !opening) return '';
  emit({ type: 'step', text: '根据作者意图和开头写题材约定' });
  const rec = await llm.call({
    step: 'genre',
    prompt: fill(await loadPrompt(book, 'genre'), {
      intent: clip(intent, LIMITS.intent) || '（暂无）', opening: clip(opening, LIMITS.opening) || '（暂无）',
    }),
    temperature: 0.2,
    maxTokens: 400,
  });
  const genre = clip(singleSpaced(rec.output).replace(/^\s*【?题材约定】?[：:]?\s*/, '').trim(), LIMITS.genre);
  if (!genre) return '';
  await book.setControlDoc('genre', genre);
  emit({ type: 'step', text: `题材约定：${genre}（可以在 genre.md 或网页右边的“意图与重点”里改）` });
  return genre;
}

/** 这一次调用关心什么：用来检索的查询、必须放进来的人物和悬念。 */
interface Focus {
  query: Query;
  chars: string[];
  /** 人物关系按这些人挑（不给就用 chars） */
  relChars?: string[];
  hooks: string[];
  /** 另外放进来的最早几条未解决悬念（规划时用，让老伏笔有机会被回收） */
  oldestHooks?: number;
  /** 是否附上检索出来的旧场次原文 */
  passages?: boolean;
}

/**
 * 人物、悬念、事实、摘要四段的挑法：先放必须有的和最新的一部分，剩下的名额给和这一场有关的旧内容。
 * 比例是按“最近的事不能丢”定的：事实每场新增三四条，留三成多给最新的，大约是最近三场。
 */
function memorySections(s: Sections, mem: Memory, f: Focus): Sections {
  return s
    .picked('characters', mem.characters, { max: LIMITS.characters, query: f.query, pinned: f.chars, newestShare: 0.4 })
    .picked('relations', mem.relations, { max: LIMITS.relations, query: f.query, pinned: mem.relationPins(f.relChars ?? f.chars) })
    .picked('hooks', mem.hooks, { max: LIMITS.hooks, query: f.query, pinned: f.hooks, newestShare: 0.3, oldest: f.oldestHooks ?? 0 })
    .picked('facts', mem.facts, { max: LIMITS.facts, query: f.query, newestShare: 0.35 })
    .picked('summaries', mem.summaries, { max: LIMITS.summaries, query: f.query, newestShare: 0.6, display: 'oldest' });
}

const passageSection = (s: Sections, mem: Memory, query: Query): Sections =>
  s.picked('passages', mem.passages, { max: LIMITS.passages, query: mem.plotQuery(query), fill: false, minRelative: 0.35, display: 'oldest' });

/**
 * 当前重点里已经做到的行：行里原样包含一条已解决悬念的文字（题材检查的“加到当前重点”按钮写的就是这样的行）。
 * 为什么要标出来：把三件旧怪事写进当前重点以后，规划按“当前重点要求的事这一场就要推进”办，三场就都解释完了，
 * 可当前重点还在，后面三场又反复解释同样的事，还给触须换了一种对不上的解释。
 * 不改 focus.md：撤回一场以后悬念重新打开，标记也跟着消失。
 */
export function focusProgress(focus: string, state: State): { line: string; done?: { id: string; scene: number } }[] {
  const resolved = state.hooks.filter((h) => h.status === 'resolved' && h.resolved !== undefined && h.text.trim().length >= 6);
  return focus.split(/\r?\n/).filter((l) => l.trim()).map((line) => {
    const h = resolved.find((x) => line.includes(x.text.trim()));
    return h ? { line, done: { id: h.id, scene: h.resolved! } } : { line };
  });
}

/**
 * 列表符号：- * · •、1. 1、 1) （1） ① 一、 a. 。“3.5万”“2008.8.8”这种数字不算。
 * 网页上“从草稿里删掉”用的是同一条规则（web/index.html 的 FOCUS_MARKER）
 */
const MARKER = /^[ \t\u3000]*([-*·•]|\d+(?:[、)）]|\.(?!\d))|[（(]\d+[)）]|[①-⑳]|[一二三四五六七八九十]+、|[a-zA-Z][.)](?=\s))/;
/** 缩进有多宽：制表符算 4，全角空格算 2 */
const indentOf = (line: string) => [...line.match(/^[ \t\u3000]*/)![0]].reduce((n, c) => n + (c === '\t' ? 4 : c === '\u3000' ? 2 : 1), 0);
/** 列表符号属于哪一类：同一类的算平级 */
const markerKind = (line: string) => {
  const m = MARKER.exec(line)?.[1];
  return m === undefined ? undefined : /^\d/.test(m) ? 'num' : /^[（(]/.test(m) ? 'paren' : /^[①-⑳]/.test(m) ? 'circle' : /^[一二三四五六七八九十]/.test(m) ? 'cn' : /^[a-zA-Z]/.test(m) ? 'alpha' : m;
};

/**
 * 每一行的缩进。读控制文档时去掉了首尾空白，第一行的缩进也跟着没了：
 * 第一行是列表项、后面有同一类列表符号的行时，按后面那些行里最浅的缩进算，免得把平级的行当成它的子条目
 */
function focusIndents(lines: string[]): number[] {
  const ind = lines.map(indentOf);
  const kind = lines[0] !== undefined ? markerKind(lines[0]) : undefined;
  if (kind !== undefined && ind[0] === 0) {
    const same = lines.slice(1).map((l, i) => (markerKind(l) === kind ? ind[i + 1]! : Infinity));
    const m = Math.min(...same);
    if (Number.isFinite(m)) ind[0] = m;
  }
  return ind;
}

/**
 * 发给模型的当前重点：已经做到的行标上第几场解决的，用来检索的只用还没做到的行。
 * 标注让文字变长：超出 max 时，从前往后去掉已经做到的行，连同它下面缩进更深、以列表符号开头的子条目，直到放得下。
 * 还没做到的行不会单独被去掉，也不会只切掉标注、让做完的事看起来像新要求。顺序不变。
 * 还没做到的行本身就超出 max 时，交给调用的地方照常截断。full 是全部标上以后的样子，用来记下截掉了多少。
 */
export function focusForPrompt(focus: string, state: State, max: number = LIMITS.focus): { text: string; query: string; full: string } {
  const lines = focusProgress(focus, state).map((l) => ({
    ...l, shown: l.done ? `${l.line}（第 ${l.done.scene} 场已经做到了，不要再重复）` : l.line, keep: true,
  }));
  const text = () => lines.filter((l) => l.keep).map((l) => l.shown).join('\n');
  const full = text();
  const ind = focusIndents(lines.map((l) => l.line));
  for (let i = 0; i < lines.length && text().length > max; i++) {
    if (!lines[i]!.done || !lines[i]!.keep) continue;
    lines[i]!.keep = false;
    for (let j = i + 1; j < lines.length && markerKind(lines[j]!.line) !== undefined && ind[j]! > ind[i]!; j++) lines[j]!.keep = false;
  }
  return { text: text(), query: lines.filter((l) => !l.done).map((l) => l.line).join('\n'), full };
}

async function baseSections(book: Book, state: State, cfg: Config, recent: string, mem: Memory, f: Focus) {
  const focus = focusForPrompt(await book.controlDoc('focus'), state);
  const s = new Sections()
    .text('intent', await book.controlDoc('intent'), LIMITS.intent)
    .text('genre', await book.controlDoc('genre'), LIMITS.genre)
    .add('focus', focus.full, clip(focus.text, LIMITS.focus));
  memorySections(s, mem, f);
  if (f.passages) passageSection(s, mem, f.query);
  const usedRecent = tailParagraphs(recent, Math.min(cfg.recentChars, LIMITS.recent));
  s.add('recent', recent, usedRecent);
  // 书的开头固定附上，原文开头滑出“最近的原文”之后，题材和基调也不会丢；全书还很短时不重复放
  const total = state.scenes.reduce((n, x) => n + x.chars, 0);
  const opening = state.scenes.length && total <= countChars(usedRecent) + 20
    ? '（和下面【最近的原文】的开头相同）'
    : await openingText(book, state);
  s.text('opening', opening, LIMITS.opening);
  return s;
}

export interface CheckResult { counted: Issue[]; dropped: Check[]; sections: Sections }

/**
 * 一致性检查：让模型对照前文资料（固定规则、作者意图、开头、人物、事实、摘要）找矛盾。
 * 和评测裁判用同样的规矩：只计入结论是“矛盾”、而且两处引用都能由代码核对上的。
 */
export async function checkScene(
  book: Book, llm: Llm, state: State, scene: string, step = 'check', preferChars: string[] = [],
  mem?: Memory, context = '',
): Promise<CheckResult> {
  const opening = await openingText(book, state);
  mem ??= await Memory.load(book, state, { passages: true, passagesBefore: recentStart(state, LIMITS.recent), skipText: clip(opening, LIMITS.opening) });
  // 查询以新写的这一场为主：要找的是和它说的事情有关的旧资料
  const query = mem.query([{ text: scene, weight: 1 }, { text: context, weight: 1 }]);
  const chars = [...new Set([...preferChars, ...namesIn(state, scene)])];
  const s = new Sections()
    .text('rules', CHECK_RULES, LIMITS.rules)
    .text('genre', await book.controlDoc('genre'), LIMITS.genre)
    .text('intent', await book.controlDoc('intent'), LIMITS.intent)
    .text('opening', opening, LIMITS.opening)
    .picked('characters', mem.characters, { max: LIMITS.characters, query, pinned: chars, newestShare: 0.4 })
    .picked('relations', mem.relations, { max: LIMITS.relations, query, pinned: mem.relationPins(chars) })
    .picked('facts', mem.facts, { max: LIMITS.facts, query, newestShare: 0.35 })
    .picked('summaries', mem.summaries, { max: LIMITS.summaries, query, newestShare: 0.6, display: 'oldest' });
  passageSection(s, mem, query);
  s.text('scene', scene, LIMITS.scene);
  // 裁判引用的“资料”只能来自真正发给它的这几段
  const reference = ['rules', 'genre', 'intent', 'opening', 'characters', 'relations', 'facts', 'summaries', 'passages'].map((k) => s.vars[k]).join('\n');
  const out = await llm.json(
    // 模型有时把每条理由写得很长，1500 token 会被截断成不合法的 JSON
    { step, prompt: fill(await loadPrompt(book, 'check'), s.vars), temperature: 0.1, maxTokens: 3000 },
    JudgeSchema,
  );
  return { ...countIssues(out.checks, scene, reference), sections: s };
}

/**
 * 重写提示：先说要怎么改，再列具体问题，截断时丢的是列表末尾。
 * guide 是这几版查出叫错以后，各人该怎么叫（address.ts 的 callGuide）：这一版没叫错、但因为别的原因重写时也带上，免得改对的又改回去。
 */
function retryNoteFor(problems: string[], rep: RepetitionReport, copied: string, issues: Issue[] | undefined, leaked = false, guide = ''): string {
  // 照抄的那段单独列出；已经包含在里面的重复片段不再重复列
  const snippets = rep.snippets.filter((s) => !copied.includes(s.replace(/…+$/, '')));
  const listed = (xs: Issue[]) => xs.map((i) => `正文“${clip(i.evidence, 30)}”——${clip(i.claim, 40)}`).join('；');
  const address = issues?.filter((i) => i.type === '称呼') ?? [];
  const others = issues?.filter((i) => i.type !== '称呼') ?? [];
  const note = issues?.length
    ? '\n【上一版的问题】'
      // 称呼放前面：这类错提示词里写明了模型也照犯，要点名改哪一句
      + (address.length ? `称呼不对，每个人说到自己的亲人要用自己的叫法（叙述和外人可以用主角的叫法）：${listed(address)}。` : '')
      + (guide ? `${GUIDE_LEAD}${guide}。` : '')
      + (others.length ? `和前文有矛盾，这次重写时要避开，直接改情节和描写，不要在正文里解释，也不要提“资料”“前文”；计划里的情节点如果和前文或题材约定冲突，以前文和题材约定为准。矛盾的地方：${listed(others)}。` : '')
      + '\n'
    : `\n【上一版的问题】${problems.join('；')}。这次换一种写法，不要再出现这些句子。`
      + (leaked ? '小说正文里不能出现悬念编号、场次编号、“前文”“资料”这类写作资料里的说法，也不要加括号解释，直接写成故事里发生的事。' : '')
      + (copied ? `照抄前文的是这一段：“${clip(copied, 60)}”，换成新的写法。` : '')
      + (snippets.length ? `重复的片段有：${snippets.map((s) => `“${s}”`).join('、')}。` : '')
      + (guide ? `${GUIDE_LEAD}${guide}。` : '') + '\n';
  return clip(note, LIMITS.retryNote);
}

/** 只说一个人该怎么改，模型会让别人也跟着改：写明每个人各叫什么 */
const GUIDE_LEAD = '称呼各叫各的，不要跟着别人改：';

/** advanceHooks：规划说这一场要推进的悬念，固定放进去 */
export async function extract(
  book: Book, llm: Llm, state: State, sceneText: string, mem?: Memory, advanceHooks: string[] = [],
): Promise<{ ex: Extract; sections: Sections }> {
  mem ??= await Memory.load(book, state);
  // 用这一场正文去找：正文里出现的人物必须在，被这一场回答了的老悬念也要能看到，才能标成已解决。
  // 规划要推进的悬念固定放进去：书长了、未解决的悬念多了以后，只靠检索常常找不回来，这一场回答了也标不成已解决
  const query = mem.query([{ text: sceneText, weight: 1 }]);
  const names = namesIn(state, sceneText);
  const s = new Sections()
    .picked('characters', mem.characters, { max: LIMITS.characters, query, pinned: names, newestShare: 0.4 })
    // 已知的关系也给它看：没变的就不用再写，变了的才写
    .picked('relations', mem.relations, { max: LIMITS.relations, query, pinned: mem.relationPins(names) })
    .picked('hooks', mem.hooks, { max: LIMITS.hooks, query, pinned: advanceHooks, newestShare: 0.3 })
    .text('scene', sceneText, LIMITS.scene);
  const ex = await llm.json(
    { step: 'extract', prompt: fill(await loadPrompt(book, 'extract'), s.vars), temperature: 0.2, maxTokens: 1500 },
    ExtractSchema,
  );
  return { ex, sections: s };
}

export const relationOptions = async (book: Book, cfg: Config) =>
  (cfg.relations ? { authored: authoredLines(await book.controlDoc('relations')) } : null);

async function saveRun(dir: string, files: Record<string, unknown>): Promise<void> {
  for (const [name, data] of Object.entries(files)) {
    await writeFile(join(dir, name), JSON.stringify(data, null, 2) + '\n', 'utf8');
  }
}

export interface NextOptions { direction?: string; sceneChars?: number; onEvent?: (e: PipelineEvent) => void }

/** 续写一场。成功后正文和状态一起保存；中途失败不会改动书。 */
export async function writeNextScene(book: Book, llm: Llm, opts: NextOptions = {}): Promise<SceneReport> {
  return book.withWriteLock((locked) => writeNextSceneLocked(locked, llm, opts));
}

async function writeNextSceneLocked(book: Book, llm: Llm, opts: NextOptions): Promise<SceneReport> {
  const t0 = performance.now();
  const emit = opts.onEvent ?? (() => {});
  const cfg = await book.config();
  const state = await book.state();
  const orphans = await book.orphanScenes(state);
  if (orphans.length) throw new Error(`scenes/ 里有上次中断留下的文件：${orphans.join('、')}。确认没用后删掉再继续。`);
  const index = (state.scenes.at(-1)?.index ?? 0) + 1;
  const target = opts.sceneChars ?? cfg.sceneChars;
  const firstCall = llm.calls.length;
  await ensureGenre(book, llm, state, emit);
  const recent = await book.recentText(state, LIMITS.recent * 2);
  const previousForRepetition = await book.recentText(state, 8000);
  const rejected: Rejected[] = [];
  const recentUsed = Math.min(cfg.recentChars, LIMITS.recent);
  const mem = await Memory.load(book, state, {
    passages: true, passagesBefore: recentStart(state, recentUsed), skipText: clip(await openingText(book, state), LIMITS.opening),
  });
  const direction = opts.direction?.trim() ?? '';
  // 规划看到的、存下来的（重写时沿用的）都是这一份
  const usedDirection = clipWhole(direction, LIMITS.direction);
  if (direction.length > LIMITS.direction) {
    emit({ type: 'step', text: `本次方向有 ${direction.length} 字，超过 ${LIMITS.direction} 字：规划只看得到前 ${usedDirection.length} 字（到“${usedDirection.slice(-12)}”为止），后面的规划看不到，只用来找前文资料；重写时也只沿用这一部分。要紧的话放在前面；要一直记住的，写进作者意图或当前重点` });
  }
  // 已经做到的当前重点不再拿去找旧资料，免得把解释过的事又翻出来
  const focusDoc = focusForPrompt(await book.controlDoc('focus'), state).query;
  const recentTail = tailParagraphs(recent, 600);

  // 1. 规划：按方向、当前重点和最近原文的结尾去找旧内容；另外放几条最早的未解决悬念
  emit({ type: 'step', text: `规划第 ${index} 场` });
  const planSections = await baseSections(book, state, cfg, recent, mem, {
    query: mem.query([{ text: direction, weight: 3 }, { text: focusDoc, weight: 1 }, { text: recentTail, weight: 1 }]),
    chars: namesIn(state, direction, focusDoc, recentTail),
    hooks: [],
    oldestHooks: 3,
  });
  const rawPlan = await llm.json(
    {
      step: 'plan',
      prompt: fill(await loadPrompt(book, 'plan'), {
        ...planSections.vars, direction: usedDirection || '根据前文合理发挥。', sceneChars: String(target),
      }),
      temperature: 0.7,
      maxTokens: 1200,
    },
    PlanSchema,
  );
  const { plan, rejected: planRejected } = sanitizePlan(rawPlan, state);
  planRejected.forEach((item) => { rejected.push(item); emit({ type: 'rejected', item }); });
  emit({ type: 'step', text: `目标：${plan.goal}` });

  // 2. 写作，代码查重，不合格就带着问题重写，最后选最好的一版
  // 写作：按规划去找，计划里的人物和要推进的悬念必须在
  const planText = [plan.goal, ...plan.beats, plan.ending].join('\n');
  const hookTexts = state.hooks.filter((h) => plan.advanceHooks.includes(h.id)).map((h) => h.text).join('\n');
  const writeSections = await baseSections(book, state, cfg, recent, mem, {
    query: mem.query([
      { text: planText, weight: 2 }, { text: direction, weight: 2 }, { text: hookTexts, weight: 2 },
      { text: plan.characters.join('\n'), weight: 3 }, { text: recentTail, weight: 1 },
    ]),
    chars: plan.characters,
    // 计划里提到的人（“她想起死去的父亲”）也算：不在场的人常常被提起
    relChars: [...new Set([...plan.characters, ...namesIn(state, planText)])],
    hooks: plan.advanceHooks,
    passages: true,
  });
  const found = writeSections.recovered();
  if (Object.keys(found).length) {
    const NAMES: Record<string, string> = { characters: '人物', hooks: '悬念', facts: '事实', summaries: '摘要', passages: '原文' };
    emit({ type: 'step', text: `从前文找回：${Object.entries(found).map(([k, n]) => `${NAMES[k] ?? k} ${n} 条`).join('、')}` });
  }
  const writeTemplate = await loadPrompt(book, 'write');
  const planVars = {
    goal: plan.goal,
    beats: plan.beats.map((b, i) => `${i + 1}. ${b}`).join('\n'),
    planCharacters: clip([...plan.characters, plan.newCharacter.trim()].filter(Boolean).join('、') || '（按情节需要）', 160),
    ending: plan.ending,
    mustAvoid: plan.mustAvoid.map((m) => `- ${m}`).join('\n') || '（无）',
    sceneChars: String(target),
  };
  // 称呼检查：家谱按写这一场之前的人物关系建，每一版都用同一份
  const addrInfo = cfg.addressCheck && cfg.relations ? buildFamily(state, authoredLines(await book.controlDoc('relations'))) : undefined;
  const speakersTemplate = addrInfo ? await loadPrompt(book, 'speakers') : '';
  const addressRuns: (AddressResult & { attempt: number })[] = [];
  /** 这一场前几版查出的叫错，重写提示里的“各人该怎么叫”按它们写 */
  const addrFindings: AddressFinding[] = [];
  const attempts: (AttemptInfo & { text: string; score: number; checked: boolean })[] = [];
  const checks: { attempt: number; counted: Issue[]; dropped: Check[]; error?: string }[] = [];
  let checkSections: Sections | undefined;
  /** 查称呼、做一致性检查。查出的问题和要加的分返回给调用的地方 */
  const deepCheck = async (attempt: number, text: string): Promise<{ issues?: Issue[]; problems: string[]; penalty: number }> => {
    let issues: Issue[] | undefined;
    let addr: AddressResult | undefined;
    const problems: string[] = [];
    let penalty = 0;
    if (addrInfo) {
      addr = await addressCheck(llm, speakersTemplate, state, addrInfo, text, namesIn(state, text), `speakers-${attempt}`);
      addressRuns.push({ attempt, ...addr });
      addrFindings.push(...addr.findings);
      if (addr.error) emit({ type: 'step', text: `标说话人没有拿到合法的结果，这一版没查称呼（${addr.error}）` });
      else if (addr.candidates.length) {
        emit({ type: 'step', text: `查称呼：${addr.candidates.length} 句对话可能叫错，${addr.issues.length ? `叫错 ${addr.issues.length} 处：${addr.issues.map((i) => i.claim).join('；')}` : '都没叫错'}` });
      }
    }
    if (cfg.consistencyCheck) {
      emit({ type: 'step', text: '检查和前文有没有矛盾' });
      try {
        const chk = await checkScene(book, llm, state, text, `check-${attempt}`, plan.characters, mem, planText);
        checkSections = chk.sections;
        issues = chk.counted;
        checks.push({ attempt, counted: chk.counted, dropped: chk.dropped });
        emit({ type: 'check', attempt, issues, dropped: chk.dropped.length });
        if (issues.length) {
          problems.push(`和前文矛盾 ${issues.length} 处`);
          penalty += 0.5 * issues.length;
        }
      } catch (e) {
        // 检查只是把关，拿不到合法结果不该让已经写好的这一版作废：记下来，这一版当作没检查
        if (!(e instanceof LlmError)) throw e;
        checks.push({ attempt, counted: [], dropped: [], error: e.message });
        emit({ type: 'step', text: `一致性检查没有拿到合法的结果，这一版没检查（${e.message}）` });
      }
    }
    if (addr?.issues.length) {
      issues = [...addr.issues, ...(issues ?? [])];
      problems.push(`称呼不对 ${addr.issues.length} 处`);
      penalty += 0.5 * addr.issues.length;
    }
    return { issues, problems, penalty };
  };
  let retryNote = '';
  for (let attempt = 1; attempt <= 1 + cfg.maxRetries; attempt++) {
    emit({ type: 'step', text: attempt === 1 ? '写作' : `重写（第 ${attempt} 版）` });
    emit({ type: 'draft', attempt });
    const rec = await llm.call({
      step: `write-${attempt}`,
      prompt: fill(writeTemplate, { ...writeSections.vars, ...planVars, retryNote }),
      maxTokens: Math.ceil((target / CHARS_PER_TOKEN) * 2) + 300,
      onDelta: (d) => emit({ type: 'delta', text: d }),
    });
    let text = singleSpaced(rec.output);
    const problems: string[] = [];
    if (rec.stopReason === 'length') {
      const end = Math.max(text.lastIndexOf('。'), text.lastIndexOf('！'), text.lastIndexOf('？'), text.lastIndexOf('”'));
      if (end > 0) text = text.slice(0, end + 1);
      problems.push('写到长度上限被截断');
    }
    const rep = repetition(text, previousForRepetition);
    const chars = countChars(text);
    if (rep.selfRepeat > cfg.selfRepeatMax) problems.push(`这一场内部重复 ${pct(rep.selfRepeat)}`);
    if (rep.overlapPrev > cfg.overlapPrevMax) problems.push(`和前文重合 ${pct(rep.overlapPrev)}`);
    const copied = rep.longestCopy.length > cfg.copyCharsMax ? rep.longestCopy : '';
    if (copied) problems.push(`照抄前文连续 ${copied.length} 字`);
    if (chars < target * 0.5) problems.push(`只有 ${chars} 字`);
    const leaks = leakedNotes(text);
    if (leaks.length) problems.push(`正文里出现了写作资料的说法：${leaks.slice(0, 3).map((l) => `“${clip(l.snippet.trim(), 30)}”`).join('、')}`);
    emit({ type: 'attempt', attempt, chars, rep, problems: [...problems] });
    // 分数越低越好：没过代码检查的先加 1，每处矛盾加 0.5，再按重复率细分。
    // 漏了写作资料的版本排在最后：小说里出现“H81的谜团”比一处细节矛盾更伤
    let score = (problems.length ? 1 : 0) + rep.selfRepeat + rep.overlapPrev
      + (chars < target * 0.5 ? 1 : 0) + (rec.stopReason === 'length' ? 0.5 : 0) + (leaks.length ? 2 : 0);

    // 便宜的代码检查通过了，才查称呼、做一致性检查
    const checked = problems.length === 0;
    let issues: Issue[] | undefined;
    if (checked) {
      const d = await deepCheck(attempt, text);
      issues = d.issues;
      problems.push(...d.problems);
      score += d.penalty;
    }
    attempts.push({ attempt, chars, selfRepeat: rep.selfRepeat, overlapPrev: rep.overlapPrev, copyChars: rep.longestCopy.length, problems, ...(issues ? { issues } : {}), text, score, checked });
    if (problems.length === 0) break;
    const guide = addrInfo && addrFindings.length ? callGuide(addrInfo, addrFindings, namesIn(state, text)) : '';
    retryNote = retryNoteFor(problems, rep, copied, issues, leaks.length > 0, guide);
  }
  // 分数一样时取前面的版本
  const lowest = () => attempts.reduce((a, b) => (b.score < a.score ? b : a));
  let best = lowest();
  // 没过代码检查的版本没查称呼和矛盾，分数可能反而比查过的低：要保存它，先补查，再重新比
  while (!best.checked && (addrInfo || cfg.consistencyCheck)) {
    emit({ type: 'step', text: `第 ${best.attempt} 版没过代码检查，没查称呼和矛盾，但分数最低：保存前补查` });
    const d = await deepCheck(best.attempt, best.text);
    best.checked = true;
    best.checkedBeforeSave = true;
    best.problems.push(...d.problems);
    best.score += d.penalty;
    if (d.issues) best.issues = d.issues;
    best = lowest();
  }
  const bestLeaks = leakedNotes(best.text);
  if (bestLeaks.length) emit({ type: 'step', text: `注意：每一版都有写作资料漏进正文，保存的这一版里还有：${bestLeaks.map((l) => `“${l.snippet.trim()}”`).join('、')}，需要自己改` });

  // 3. 提取状态变化并核对
  emit({ type: 'step', text: '提取人物、悬念和事实' });
  const { ex, sections: extractSections } = await extract(book, llm, state, best.text, mem, plan.advanceHooks);
  const { next, rejected: exRejected, merged } = applyExtract(state, ex, best.text, index, 'generated', {
    selfRepeat: best.selfRepeat, overlapPrev: best.overlapPrev, copyChars: best.copyChars, attempts: attempts.length,
    ...(best.issues ? { issues: best.issues.length } : {}),
  }, await relationOptions(book, cfg));
  exRejected.forEach((item) => { rejected.push(item); emit({ type: 'rejected', item }); });
  for (const m of merged) emit({ type: 'step', text: `“${m.from}”和“${m.into}”是同一个人，合成一条：${m.into}` });
  // 存下的和规划看到的一样（不超过上限、不带“……”）：重写时沿用它，不会再提示太长
  if (usedDirection) next.scenes.at(-1)!.direction = usedDirection;

  // 4. 保存正文和状态，并留下这次运行的完整记录
  await book.commit(best.text, next);
  const calls = llm.calls.slice(firstCall);
  const report: SceneReport = {
    index,
    revision: sceneRevision(next.scenes.at(-1)!),
    chars: best.chars,
    plan,
    attempts: attempts.map(({ text: _t, score: _s, checked: _c, ...a }) => a),
    chosenAttempt: best.attempt,
    ...(best.issues ? { issues: best.issues } : {}),
    drafts: attempts.map((a) => a.text),
    rejected,
    runDir: '',
    ms: Math.round(performance.now() - t0),
    inputTokens: calls.reduce((n, c) => n + c.inputTokens, 0),
    outputTokens: calls.reduce((n, c) => n + c.outputTokens, 0),
  };
  // 这一场已经保存了：运行记录写不下来（磁盘满了、没有权限）只提示，不当成失败，
  // 否则重写会以为没写成，去恢复已经被替换掉的旧的一场
  try {
    const dir = await book.newRunDir(`scene-${String(index).padStart(4, '0')}`);
    const { drafts: _d, ...reportFile } = { ...report, runDir: dir };
    await saveRun(dir, {
      'report.json': reportFile,
      'plan-raw.json': rawPlan,
      'extract.json': ex,
      ...(cfg.consistencyCheck ? { 'check.json': checks } : {}),
      ...(addrInfo ? { 'address.json': addressRuns } : {}),
      'context.json': {
        plan: planSections.trace, write: writeSections.trace, extract: extractSections.trace,
        ...(checkSections ? { check: checkSections.trace } : {}),
      },
      'calls.json': calls,
    });
    report.runDir = dir;
  } catch (e) {
    emit({ type: 'step', text: `第 ${index} 场已经保存，但这次运行的记录没能写下来（${e instanceof Error ? e.message : String(e)}）` });
  }
  return report;
}

/** 把已有的小说正文按段落切块导入，逐块提取人物、悬念、事实和摘要。 */
export async function importText(
  book: Book, llm: Llm, text: string, onEvent: (e: PipelineEvent) => void = () => {},
): Promise<{ scenes: number; rejected: Rejected[] }> {
  return book.withWriteLock((locked) => importTextLocked(locked, llm, text, onEvent));
}

async function importTextLocked(book: Book, llm: Llm, text: string, onEvent: (e: PipelineEvent) => void) {
  const cfg = await book.config();
  const paragraphs = singleSpaced(text).split('\n');
  const chunks: string[] = [];
  let cur: string[] = [];
  let n = 0;
  for (const p of paragraphs) {
    cur.push(p);
    n += p.length + 1;
    if (n >= cfg.importChunk) { chunks.push(cur.join('\n')); cur = []; n = 0; }
  }
  if (cur.length) {
    if (chunks.length && n < cfg.importChunk * 0.3) chunks[chunks.length - 1] += '\n' + cur.join('\n');
    else chunks.push(cur.join('\n'));
  }
  const runDir = await book.newRunDir('import');
  const firstCall = llm.calls.length;
  const rejected: Rejected[] = [];
  let state = await book.state();
  for (const [k, chunk] of chunks.entries()) {
    const index = (state.scenes.at(-1)?.index ?? 0) + 1;
    onEvent({ type: 'step', text: `导入第 ${k + 1}/${chunks.length} 块（${countChars(chunk)} 字）` });
    const { ex } = await extract(book, llm, state, chunk);
    const { next, rejected: r, merged } = applyExtract(state, ex, chunk, index, 'imported', undefined, await relationOptions(book, cfg));
    r.forEach((item) => { rejected.push(item); onEvent({ type: 'rejected', item }); });
    for (const m of merged) onEvent({ type: 'step', text: `“${m.from}”和“${m.into}”是同一个人，合成一条：${m.into}` });
    await book.commit(chunk, next);
    state = next;
  }
  // 导入完就定下题材约定，写第一场之前作者可以先看、先改
  await ensureGenre(book, llm, state, onEvent);
  await saveRun(runDir, { 'calls.json': llm.calls.slice(firstCall), 'rejected.json': rejected });
  return { scenes: chunks.length, rejected };
}
