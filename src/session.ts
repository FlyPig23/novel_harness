/**
 * 对话层：把用户的一句话变成一个固定的动作，再由程序执行。终端对话和网页共用这一层。
 * 模型不决定下一步做什么：一句话要么是命令，要么是这一场的方向，要么是一个问题。
 */
import { access } from 'node:fs/promises';
import { relative } from 'node:path';
import { sceneRevision, type Book, type SceneTarget, type State, type Undone } from './book.js';
import { LIMITS, Sections, fill, loadPrompt } from './context.js';
import { checkGenre, genreCheckText, readGenreCheck, summarize as summarizeGenreCheck, genreChanged } from './genre-check.js';
import type { Llm } from './llm.js';
import { loreSection, parseLore } from './lore.js';
import { ASSIST_NAME, blankStart, draftProblem, focusForPrompt, keepText, writeNextScene, type AssistMode, type PipelineEvent, type SceneReport } from './pipeline.js';
import { authoredFor, authoredLines } from './relations.js';
import { findRecords, putBackFact, putBackHook, removeFact, removeHook, type Found } from './removed.js';
import { Memory, namesIn } from './retrieve.js';
import { clip, countChars, normalize, tailParagraphs } from './text.js';

export type Action =
  | { type: 'next'; direction: string }
  /** 撤回最后一场，再按新方向（没给就沿用原来的方向）重写 */
  | { type: 'rewrite'; direction: string; expectedScene?: SceneTarget }
  | { type: 'undo'; expectedScene?: SceneTarget }
  | { type: 'status' }
  | { type: 'focus'; text: string }
  | { type: 'ask'; question: string }
  /** 按题材约定回头检查已经写好的场次、悬念和事实；不给范围就查全书 */
  | { type: 'genreCheck'; from?: number; to?: number }
  /**
   * 辅助创作：作者自己写了下一场。polish 照原稿润色，expand 把框架扩写成一场，keep 原样收下（只记人物、悬念和事实）。
   * draft 是作者写的文字；note 是对这一次润色、扩写的要求。
   * 对话框里一行放不下一场正文：网页把原稿放在请求的 draft 里，终端在 note 的位置写文件名、由终端读进来（见 withDraft）
   */
  | { type: 'assist'; mode: AssistMode | 'keep'; draft: string; note: string; /** 扩写到多少字；不给就按书的每场字数 */ sceneChars?: number }
  /** 找事实和悬念，写着的和删掉的都找；只看不改 */
  | { type: 'find'; text: string }
  /** 删掉记错的事实或悬念：悬念编号，或者这一条里的几个字。只对上一条才删 */
  | { type: 'remove'; text: string }
  /** 把删掉的放回去；text 为空就列出删掉的 */
  | { type: 'putBack'; text: string }
  | { type: 'help' };

export const CHAT_HELP = `直接输入这一场的方向，就写下一场，比如“让林晚去灯塔”。以问号结尾就是提问，比如“林晚现在知道哪些事？”
命令：
  /next [方向]      写下一场（不给方向就让模型按前文发挥）
  /rewrite [方向]   撤回最后一场再重写；不给方向就沿用原来的
  /undo            撤回最后一场（正文移到 trash/）
  /polish 文件 [要求]  你自己写了下一场：照你的原稿润色，只改文字，不改内容
  /expand 文件 [要求]  你写了下一场的框架：照框架扩写成完整的一场，不加框架里没有的情节
  /keep 文件          你自己写的下一场原样收下，只记人物、悬念和事实
                   这三个在网页上用对话框下面的“我来写这一场”；重写（/rewrite）润色、扩写出来的一场，还是照你的原稿来
  /ask 问题         根据人物、悬念、事实和摘要回答，不读全文
  /focus 文字       改“当前重点”，之后每一场都会参考
  /genre-check [起-止]  按题材约定检查已经写好的场次、悬念和事实（比如 /genre-check 14-22）；没变的场次沿用上次的结果
  /status          查看人物、悬念、事实和最近几场
  /find 文字        找事实和悬念，写着的和删掉的都找；也可以写悬念编号（H3）或者“第12场”
  /remove 文字      删掉记错的事实或悬念：写悬念编号，或者这一条里的几个字。只对上一条才删，正文不动
  /putback [文字]   把删掉的放回去，写法同上；不带字就列出删掉的
  /help            显示这段说明`;

const ALIASES: Record<string, Action['type']> = {
  next: 'next', 写: 'next', 续写: 'next',
  rewrite: 'rewrite', 重写: 'rewrite',
  undo: 'undo', 撤回: 'undo',
  polish: 'assist', 润色: 'assist', expand: 'assist', 扩写: 'assist', keep: 'assist', 收下: 'assist', 原样收下: 'assist',
  status: 'status', 状态: 'status',
  focus: 'focus', 重点: 'focus',
  ask: 'ask', 问: 'ask',
  'genre-check': 'genreCheck', 题材检查: 'genreCheck',
  find: 'find', 找: 'find', 查: 'find', 查找: 'find',
  remove: 'remove', 删: 'remove', 删掉: 'remove', 删除: 'remove',
  putback: 'putBack', 放回: 'putBack', 放回去: 'putBack',
  help: 'help', 帮助: 'help',
};

/** 一句话 → 一个动作。纯函数，不调用模型。 */
export function parseInput(line: string): Action | { type: 'error'; message: string } {
  const text = line.trim();
  if (!text) return { type: 'error', message: '输入为空。写下一场请输入方向，或者用 /next。' };
  const m = text.match(/^[/／](\S+)\s*([\s\S]*)$/);
  if (m) {
    const kind = ALIASES[m[1]!.toLowerCase()];
    const arg = m[2]!.trim();
    switch (kind) {
      case 'next': case 'rewrite': return { type: kind, direction: arg };
      case 'undo': case 'status': case 'help': return { type: kind };
      case 'assist': {
        const word = m[1]!.toLowerCase();
        const mode = /^(polish|润色)$/.test(word) ? 'polish' : /^(expand|扩写)$/.test(word) ? 'expand' : 'keep';
        return { type: 'assist', mode, draft: '', note: arg };
      }
      case 'focus': return arg ? { type: 'focus', text: arg } : { type: 'error', message: '/focus 后面要写新的当前重点' };
      case 'ask': return arg ? { type: 'ask', question: arg } : { type: 'error', message: '/ask 后面要写问题' };
      case 'genreCheck': return parseRange(arg);
      case 'find': return arg ? { type: 'find', text: arg } : { type: 'error', message: '/find 后面要写要找的字：事实或悬念里的几个字、悬念编号（H3），或者“第12场”' };
      case 'remove': case 'putBack':
        if (kind === 'putBack' && !arg) return { type: 'putBack', text: '' };
        // 只写一个字太容易对上不相干的一条
        if (normalize(arg).length < 2) return { type: 'error', message: `/${m[1]} 后面要写悬念编号（H3），或者这一条里的几个字（至少两个字）。不记得原话可以先用 /find 找` };
        return { type: kind, text: arg };
      default: return { type: 'error', message: `不认识的命令：/${m[1]}。输入 /help 查看可用的命令。` };
    }
  }
  if (/[?？]$/.test(text)) return { type: 'ask', question: text };
  return { type: 'next', direction: text };
}

/** “14-22”“23-”“23”或者空：要检查的场次范围。 */
export function parseRange(arg: string): Action | { type: 'error'; message: string } {
  if (!arg) return { type: 'genreCheck' };
  const m = arg.match(/^第?\s*(\d+)\s*(?:(-|–|~|到)\s*(\d+)?)?\s*场?$/);
  if (!m) return { type: 'error', message: `看不懂范围“${arg}”。写成 14-22（第 14 到 22 场）、23-（第 23 场到最后）或者 23` };
  const from = Number(m[1]);
  const to = m[2] ? (m[3] ? Number(m[3]) : undefined) : from;
  if (to !== undefined && to < from) return { type: 'error', message: `范围的开头比结尾大：${arg}` };
  return { type: 'genreCheck', from, ...(to !== undefined ? { to } : {}) };
}

export function describeAction(a: Action): string {
  switch (a.type) {
    case 'next': return a.direction ? `写下一场：${a.direction}` : '写下一场';
    case 'rewrite': return a.direction ? `重写最后一场：${a.direction}` : '重写最后一场';
    case 'undo': return '撤回最后一场';
    case 'assist': return `${assistLabel(a.mode)}：${countChars(a.draft)} 字${a.note ? `，要求：${a.note}` : ''}`;
    case 'status': return '查看状态';
    case 'focus': return `改当前重点：${a.text}`;
    case 'ask': return `提问：${a.question}`;
    case 'genreCheck': return a.from === undefined ? '题材检查' : `题材检查：第 ${a.from}–${a.to ?? '最后'} 场`;
    case 'find': return `找事实和悬念：${a.text}`;
    case 'remove': return `删掉事实或悬念：${a.text}`;
    case 'putBack': return a.text ? `放回去：${a.text}` : '查看删掉的事实和悬念';
    case 'help': return '帮助';
  }
}

const assistLabel = (mode: AssistMode | 'keep') => (mode === 'keep' ? '原样收下我写的这一场' : mode === 'polish' ? '润色我写的这一场' : '扩写我写的框架');

/**
 * 辅助创作的动作还没带上原稿时（对话框里只写了命令），把原稿放进去。
 * 终端：note 的第一段是文件名，读进来，后面的才是要求；网页：原稿在请求里单独给。
 */
export function withDraft(action: Action, draft: string, note = action.type === 'assist' ? action.note : ''): Action {
  return action.type === 'assist' ? { ...action, draft, note } : action;
}

export type SceneSummary = Omit<SceneReport, 'drafts' | 'plan' | 'rejected'> & { goal: string; rejected: number };

export type ChatEvent =
  | PipelineEvent
  | { type: 'info'; text: string }
  | { type: 'answer'; text: string }
  | { type: 'scene'; scene: SceneSummary }
  /** 书的状态变了，界面要重新读一遍 */
  | { type: 'state' };

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

/** 人物、悬念、事实和最近几场的文字版，终端的 status 和对话里的 /status 共用。 */
export async function statusText(book: Book): Promise<string> {
  const cfg = await book.config();
  const s = await book.state();
  const total = s.scenes.reduce((n, x) => n + x.chars, 0);
  const out: string[] = [`《${cfg.title}》 模型 ${cfg.model} | ${s.scenes.length} 场，${total} 字`];
  const genre = await book.controlDoc('genre');
  out.push(`题材约定：${genre || '（还没写，下一场之前会根据作者意图和开头自动写一句）'}`);
  const gc = await readGenreCheck(book, s);
  if (gc) out.push(`${summarizeGenreCheck(gc)}${genreChanged(gc, genre) ? '（查完以后题材约定改过，结果可能过时）' : ''}每一条的原文在 genre-check.json 里，网页右边的“意图与重点”里也能看到。`);
  out.push(`\n人物（${s.characters.length}）：`);
  for (const c of s.characters) out.push(`  ${c.name}${c.aliases?.length ? `（也叫${c.aliases.join('、')}）` : ''}（第 ${c.firstScene}–${c.lastScene} 场）${c.traits ? `：${c.traits}` : ''}${c.status ? `｜现状：${c.status}` : ''}`);
  const authored = authoredLines(await book.controlDoc('relations'));
  const current = s.relations.filter((r) => r.until === undefined);
  out.push(`\n人物关系（作者写定 ${authored.length} 条，从正文记下 ${current.length} 条${cfg.relations ? '' : '；book.json 里关掉了，写作时不记也不用'}）：`);
  for (const l of authored) out.push(`  ${l}（作者写定）`);
  for (const r of current) {
    const prev = s.relations.filter((x) => x.until === r.since && x.a === r.a && x.b === r.b);
    const covered = authoredFor(authored, r.a, r.b) ? '；作者写过这两人，写作时用作者的' : '';
    out.push(`  ${r.a}是${r.b}的${r.relation}（第 ${r.since} 场起${prev.length ? `，之前是${prev.map((x) => x.relation).join('、')}` : ''}${covered}）`);
  }
  const lore = parseLore(await book.controlDoc('lore'));
  if (lore.entries.length || lore.problems.length) {
    out.push(`\n词条（${lore.entries.length} 条，提到时才放进提示词）：${lore.entries.map((e) => e.name).join('、')}`);
    for (const p of lore.problems) out.push(`  注意：${p}`);
  }
  const open = s.hooks.filter((h) => h.status === 'open');
  out.push(`\n未解决的悬念（${open.length}，已解决 ${s.hooks.length - open.length}）：`);
  for (const h of open) out.push(`  ${h.id}（第 ${h.opened} 场）：${h.text}`);
  out.push(`\n已确立的事实（最近 8 条，共 ${s.facts.length}）：`);
  for (const f of s.facts.slice(-8)) out.push(`  第 ${f.scene} 场：${f.text}`);
  const gone = s.removed;
  if (gone) out.push(`\n删掉的：事实 ${gone.facts.length} 条，悬念 ${gone.hooks.length} 条（写作和检查不再用；/putback 可以看、可以放回去，网页的“事实”“悬念”里也可以）`);
  out.push('\n最近 5 场：');
  for (const sc of s.scenes.slice(-5)) {
    const m = sc.metrics
      ? `｜重复 ${pct(sc.metrics.selfRepeat)}，重合 ${pct(sc.metrics.overlapPrev)}，写了 ${sc.metrics.attempts} 版`
        + (sc.metrics.issues ? `，仍有 ${sc.metrics.issues} 处可能的矛盾` : '')
      : '｜导入';
    out.push(`  第 ${sc.index} 场（${sc.chars} 字${m}）：${sc.summary}`);
  }
  const orphans = await book.orphanScenes(s);
  if (orphans.length) out.push(`\n注意：scenes/ 里有中断留下的文件：${orphans.join('、')}`);
  return out.join('\n');
}

const recordLine = (x: Found): string => x.kind === 'fact'
  ? `事实，第 ${x.item.scene} 场：${x.item.text}`
  : `悬念 ${x.item.id}（第 ${x.item.opened} 场${x.item.status === 'resolved' ? `，第 ${x.item.resolved} 场已解决` : ''}）：${x.item.text}`;

const LIST_MAX = 30;
function recordLines(found: Found[]): string[] {
  const lines = found.slice(0, LIST_MAX).map((x) => `  ${recordLine(x)}`);
  if (found.length > LIST_MAX) lines.push(`  ……还有 ${found.length - LIST_MAX} 条没列出来，写得再具体一点`);
  return lines;
}

type Records = Pick<State, 'facts' | 'hooks'>;
const NONE: Records = { facts: [], hooks: [] };

/** /find：按文字、悬念编号或者“第12场”找，写着的和删掉的分开列 */
function findText(s: State, query: string): string {
  const scene = /^第\s*(\d+)\s*场$/.exec(query.trim());
  const pick = (r: Records): Found[] => {
    if (!scene) return findRecords(r, query);
    const n = Number(scene[1]);
    return [
      ...r.facts.filter((f) => f.scene === n).map((item): Found => ({ kind: 'fact', item })),
      ...r.hooks.filter((h) => h.opened === n).map((item): Found => ({ kind: 'hook', item })),
    ];
  };
  const now = pick(s);
  const gone = pick(s.removed ?? NONE);
  const what = scene ? `第 ${scene[1]} 场记下的事实和悬念` : `带“${query}”的事实或悬念`;
  if (!now.length && !gone.length) return `没有找到${what}。`;
  const out: string[] = [];
  if (now.length) out.push(`${what}，${now.length} 条：`, ...recordLines(now));
  if (gone.length) out.push(`${now.length ? '' : `${what}，`}删掉的里面有 ${gone.length} 条：`, ...recordLines(gone));
  out.push('删掉用 /remove，放回去用 /putback，后面写悬念编号或者这一条里的几个字。');
  return out.join('\n');
}

/** 没有对上恰好一条时，告诉作者对上了哪些；对上一条就返回它 */
function onlyOne(found: Found[], query: string, nothing: string, done: string): Found | string {
  if (found.length === 1) return found[0]!;
  if (!found.length) return nothing;
  return [`“${query}”对上了 ${found.length} 条，${done}。写得再具体一点：这一条里别的字，或者把整条抄上；悬念可以写编号。`, ...recordLines(found)].join('\n');
}

/** 重写没写成、又没能放回去时，告诉作者各个文件现在在哪（只列真的在的） */
async function whereUndone(book: Book, u: Undone): Promise<string> {
  const base = u.trashed.replace(/\.txt$/, '');
  const have = (p: string) => access(p).then(() => true, () => false);
  const parts: string[] = [];
  for (const [p, what] of [[u.trashed, '原来的正文'], [`${base}.state.json`, '撤回前的状态'], [`${base}.history.json`, '撤回记录'], [`${base}.failed.txt`, '这次重写没存完的新稿']] as const) {
    if (await have(p)) parts.push(`${what}在 ${relative(book.dir, p)}`);
  }
  const slot = `${String(u.index).padStart(4, '0')}.txt`;
  if ((await book.orphanScenes(await book.state())).includes(slot)) parts.push(`scenes/${slot} 是这次重写没存完的新稿，要先移走它才能接着写`);
  return parts.length ? `${parts.join('；')}。` : '';
}

/** 根据状态回答问题：输入有上限，不把全文塞进去。 */
export async function askBook(book: Book, llm: Llm, question: string, onDelta?: (d: string) => void): Promise<string> {
  const state = await book.state();
  // 按问题去找：问到的人物必须在，和问题有关的旧事实、旧悬念、旧场次原文也放进来
  const recent = await book.recentText(state, LIMITS.recent * 2);
  const usedRecent = tailParagraphs(recent, LIMITS.recent);
  // 已经在【最近的原文】里的段落不重复找；事实带上第几场，回答时才说得出场次
  const mem = await Memory.load(book, state, { passages: true, skipText: usedRecent, factScenes: true });
  const query = mem.query([{ text: question, weight: 1 }]);
  const focus = focusForPrompt(await book.controlDoc('focus'), state);
  const s = new Sections()
    .text('intent', await book.controlDoc('intent'), LIMITS.intent)
    .add('focus', focus.full, clip(focus.text, LIMITS.focus))
    .picked('characters', mem.characters, { max: LIMITS.characters, query, pinned: namesIn(state, question), newestShare: 0.3 })
    .picked('relations', mem.relations, { max: LIMITS.relations, query, pinned: mem.relationPins(namesIn(state, question)) })
    .picked('hooks', mem.hooks, { max: LIMITS.hooks, query, newestShare: 0.3 })
    .picked('facts', mem.facts, { max: LIMITS.facts, query, newestShare: 0.2 })
    .picked('summaries', mem.summaries, { max: LIMITS.summaries, query, newestShare: 0.4, display: 'oldest' })
    .picked('passages', mem.passages, { max: LIMITS.passages, query: mem.plotQuery(query), fill: false, minRelative: 0.35, display: 'oldest' })
    .text('question', question, LIMITS.question);
  s.add('recent', recent, usedRecent);
  // 问到的词条：作者写定的写法也是回答的依据
  const lore = loreSection(parseLore(await book.controlDoc('lore')).entries, [question], LIMITS.lore);
  s.add('lore', lore.allChars, lore.text);
  const rec = await llm.call({
    step: 'ask', prompt: fill(await loadPrompt(book, 'ask'), s.vars), temperature: 0.3, maxTokens: 800,
    ...(onDelta ? { onDelta } : {}),
  });
  return rec.output.trim();
}

function summarize(r: SceneReport): SceneSummary {
  const { drafts: _d, plan, rejected, ...rest } = r;
  return { ...rest, goal: plan.goal, rejected: rejected.length };
}

/** 执行一个动作。所有进度都通过 emit 发出去，终端和网页各自决定怎么显示。 */
export async function runAction(book: Book, makeLlm: () => Promise<Llm>, action: Action, emit: (e: ChatEvent) => void): Promise<void> {
  if (action.type === 'undo' || action.type === 'rewrite') {
    return book.withWriteLock((locked) => runActionInner(locked, makeLlm, action, emit));
  }
  return runActionInner(book, makeLlm, action, emit);
}

async function runActionInner(book: Book, makeLlm: () => Promise<Llm>, action: Action, emit: (e: ChatEvent) => void): Promise<void> {
  if ((action.type === 'undo' || action.type === 'rewrite') && action.expectedScene) {
    const { index, revision } = action.expectedScene;
    const last = (await book.state()).scenes.at(-1);
    if (!last || last.index !== index || sceneRevision(last) !== revision) {
      throw new Error(`第 ${index} 场的这个版本已撤回、已重写，或后面已有新场次。请从各场列表打开当前最后一场。`);
    }
  }
  switch (action.type) {
    case 'help':
      emit({ type: 'info', text: CHAT_HELP });
      return;
    case 'status':
      emit({ type: 'info', text: await statusText(book) });
      return;
    case 'undo': {
      const r = await book.undo();
      emit({ type: 'info', text: `已撤回第 ${r.index} 场，正文移到了 ${relative(book.dir, r.trashed)}` });
      emit({ type: 'state' });
      return;
    }
    case 'focus': {
      // 原样保存，和网页上编辑一样：超出上限只是规划看不全，作者写的字不丢
      const text = action.text.trim();
      await book.setControlDoc('focus', text);
      emit({ type: 'info', text: text.length > LIMITS.focus
        ? `当前重点已更新，有 ${text.length} 字，超过 ${LIMITS.focus} 字：规划会先去掉已经做到的行，还放不下就截掉末尾。`
        : '当前重点已更新，之后每一场都会参考。' });
      emit({ type: 'state' });
      return;
    }
    case 'find':
      emit({ type: 'info', text: findText(await book.state(), action.text) });
      return;
    case 'remove': {
      const s = await book.state();
      const already = findRecords(s.removed ?? NONE, action.text);
      const it = onlyOne(findRecords(s, action.text), action.text, already.length
        ? [`“${action.text}”已经删掉了，什么都没改：`, ...recordLines(already)].join('\n')
        : `没有找到带“${action.text}”的事实或悬念，什么都没删。可以先用 /find 找。`, '什么都没删');
      if (typeof it === 'string') { emit({ type: 'info', text: it }); return; }
      await book.updateState((st) => (it.kind === 'fact' ? removeFact(st, it.item) : removeHook(st, it.item)));
      emit({ type: 'info', text: `已删掉${recordLine(it)}\n之后的规划、写作和检查不再用它，正文没有动。删错了用 /putback ${it.kind === 'hook' ? it.item.id : '加这一条里的几个字'} 放回去。` });
      emit({ type: 'state' });
      return;
    }
    case 'putBack': {
      const gone = (await book.state()).removed ?? NONE;
      if (!action.text) {
        const all: Found[] = [...gone.facts.map((item): Found => ({ kind: 'fact', item })), ...gone.hooks.map((item): Found => ({ kind: 'hook', item }))];
        emit({ type: 'info', text: all.length
          ? [`删掉的有 ${all.length} 条（写作和检查不再用）。放回去：/putback 加悬念编号或者这一条里的几个字。`, ...recordLines(all)].join('\n')
          : '没有删掉的事实和悬念。' });
        return;
      }
      const it = onlyOne(findRecords(gone, action.text), action.text, `删掉的里面没有带“${action.text}”的事实或悬念，什么都没改。/putback 不带字可以列出删掉的。`, '什么都没放回去');
      if (typeof it === 'string') { emit({ type: 'info', text: it }); return; }
      if (it.kind === 'fact') {
        await book.updateState((st) => putBackFact(st, it.item));
        emit({ type: 'info', text: `已放回去：${recordLine(it)}` });
      } else {
        let id = it.item.id;
        await book.updateState((st) => {
          const r = putBackHook(st, it.item);
          id = r.id;
          return r.state;
        });
        emit({ type: 'info', text: `已放回去：${recordLine({ kind: 'hook', item: { ...it.item, id } })}`
          + (id === it.item.id ? '' : `\n编号从 ${it.item.id} 换成了 ${id}：撤回或改稿以后编号重新发过，原来的编号不能再用。`) });
      }
      emit({ type: 'state' });
      return;
    }
    case 'genreCheck': {
      const r = await checkGenre(book, await makeLlm(), {
        ...(action.from !== undefined ? { from: action.from } : {}),
        ...(action.to !== undefined ? { to: action.to } : {}),
        emit,
      });
      emit({ type: 'info', text: genreCheckText(r, await book.controlDoc('genre')) });
      emit({ type: 'state' });
      return;
    }
    case 'ask': {
      const answer = await askBook(book, await makeLlm(), action.question, (d) => emit({ type: 'delta', text: d }));
      emit({ type: 'answer', text: answer });
      return;
    }
    case 'assist': {
      if (action.mode === 'keep') {
        if (!countChars(action.draft)) throw new Error('没有收到原稿：要收下的文字是空的。');
        const r = await keepText(book, await makeLlm(), action.draft, emit);
        const scenes = r.added;
        emit({ type: 'info', text: `已原样收下：${scenes.length === 1 ? `第 ${scenes[0]!.index} 场` : `第 ${scenes[0]!.index}–${scenes.at(-1)!.index} 场（太长，分成了 ${scenes.length} 场）`}，`
          + `共 ${scenes.reduce((n, x) => n + x.chars, 0)} 字，正文一个字没改。记下了人物、悬念和事实${r.rejected.length ? `，有 ${r.rejected.length} 条没通过核对、没有记` : ''}。` });
        emit({ type: 'state' });
        return;
      }
      // 原稿不能用的话，先说清楚，不去准备模型
      const bad = draftProblem(action.mode, action.draft);
      if (bad) throw new Error(bad);
      const report = await writeNextScene(book, await makeLlm(), {
        assist: { mode: action.mode, draft: action.draft }, ...(action.note ? { direction: action.note } : {}),
        ...(action.sceneChars ? { sceneChars: action.sceneChars } : {}), onEvent: emit,
      });
      emit({ type: 'scene', scene: summarize(report) });
      emit({ type: 'state' });
      return;
    }
    case 'next':
    case 'rewrite': {
      let direction = action.direction;
      const scenes = (await book.state()).scenes;
      /** 重写润色、扩写出来的一场：还是照作者的原稿来 */
      let assist: { mode: AssistMode; draft: string } | undefined;
      let sceneChars: number | undefined;
      if (action.type === 'rewrite') {
        const last = scenes.at(-1);
        if (!last || last.source !== 'generated') throw new Error('最后一场不是写出来的（或者还没有任何一场），没有可以重写的');
        direction ||= last.direction ?? '';
        if (last.assist) {
          const draft = await book.readDraft(last.assist.draft).catch(() => '');
          if (!draft) throw new Error(`第 ${last.index} 场是照你的原稿${ASSIST_NAME[last.assist.mode]}出来的，但原稿（drafts/${last.assist.draft}）找不到了，没法照它重写。这一场没有动。把原稿再交一次就行`);
          assist = { mode: last.assist.mode, draft };
          sceneChars = last.assist.sceneChars;
        }
      }
      // 空书上什么都没交代：先提醒，不调用模型；重写的话也不撤回
      const blank = assist ? '' : await blankStart(book, scenes.length - (action.type === 'rewrite' ? 1 : 0), direction, action.type === 'rewrite');
      if (blank) { emit({ type: 'info', text: blank }); return; }
      // 先准备好模型（比如环境变量没设就在这里报错），再撤回
      const llm = await makeLlm();
      let undone: Undone | undefined;
      if (action.type === 'rewrite') {
        undone = await book.undo();
        emit({ type: 'info', text: assist
          ? `已撤回第 ${undone.index} 场，照你的原稿重新${ASSIST_NAME[assist.mode]}${direction ? `，要求：${direction}` : ''}`
          : `已撤回第 ${undone.index} 场，开始重写${direction ? `，方向：${direction}` : ''}` });
        emit({ type: 'state' });
      }
      let report: SceneReport;
      try {
        report = await writeNextScene(book, llm, { ...(direction ? { direction } : {}), ...(assist ? { assist, sceneChars } : {}), onEvent: emit });
      } catch (e) {
        // 重写没写成：把撤回的那一场放回去，书和重写之前一样
        if (undone) {
          const n = undone.index;
          let text: string;
          try {
            const r = await book.restore(undone);
            text = r.restored
              ? `没有写成，第 ${n} 场已经放回去了${r.leftover ? `；没存完的新稿移到了 ${relative(book.dir, r.leftover)}` : ''}`
              : `没有写成；${r.reason}，第 ${n} 场没有自动放回去。${await whereUndone(book, undone)}`;
          } catch (re) {
            text = `没有写成，把第 ${n} 场放回去时也出错了（${re instanceof Error ? re.message : String(re)}）。${await whereUndone(book, undone)}`;
          }
          emit({ type: 'info', text });
          emit({ type: 'state' });
        }
        throw e;
      }
      emit({ type: 'scene', scene: summarize(report) });
      emit({ type: 'state' });
      return;
    }
  }
}
