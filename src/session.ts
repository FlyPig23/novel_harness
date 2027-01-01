/**
 * 对话层：把用户的一句话变成一个固定的动作，再由程序执行。终端对话和网页共用这一层。
 * 模型不决定下一步做什么：一句话要么是命令，要么是这一场的方向，要么是一个问题。
 */
import { access, readFile } from 'node:fs/promises';
import { relative } from 'node:path';
import { locateEdit } from './local-edit.js';
import { discussionContext, timingHint, wantsDiscussion, type Discussion } from './discussion.js';
import { englishNumerals, sceneNumberPattern } from './english-numbers.js';
import { diagnostic, diagnosticText } from './diagnostics.js';
import { CHAT_HELP, englishNotice } from './notices.js';
import { syncAcceptance, acceptanceStats } from './acceptance.js';
import { currentWorld, factLabel } from './world.js';
import { selectFacts } from './selector.js';
import { progressText } from './threads.js';
import { UNANSWERED_NOTE } from './narration.js';
import { answerMotive, asksMotive, motiveInstruction, needsPlotContext, numberedScenes } from './motive-answer.js';
import { answerWithEvidence, directKnowledgeAnswer, locateQuotedSource, unansweredQuery, type AnswerSource } from './knowledge-answer.js';
import { StateSchema, ensureInsideBook, ChangedScene, emptyState, sceneRevision, type Book, type SceneTarget, type State, type Undone } from './book.js';
import { LIMITS, Sections, fill, loadPrompt } from './context.js';
import { checkGenre, genreCheckText, readGenreCheck, summarize as summarizeGenreCheck, genreChanged } from './genre-check.js';
import type { Llm } from './llm.js';
import { loreSection, parseLore } from './lore.js';
import { ASSIST_NAME, REMOVED_BEFORE, blankStart, draftProblem, failedSceneOf, focusForPrompt, keepText, writeNextScene, type AssistMode, type PipelineEvent, type Rejected, type SceneReport } from './pipeline.js';
import { authoredFor, authoredLines, findCharacter, formsOf } from './relations.js';
import { rebase, reanchorRemoved, findRecords, putBackFact, putBackHook, removeFact, removeHook, type Found } from './removed.js';
import { bigrams, Memory, namesIn } from './retrieve.js';
import { chineseInteger, clip, countChars, normalize, tailParagraphs } from './text.js';

export type Action =
  | { type: 'next'; direction: string }
  /** 撤回最后一场，再按新方向（没给就沿用原来的方向）重写 */
  | { type: 'rewrite'; direction: string; expectedScene?: SceneTarget }
  | { type: 'undo'; expectedScene?: SceneTarget }
  | { type: 'status' }
  | { type: 'focus'; text: string }
  | { type: 'style'; text: string }
  | { type: 'ask'; question: string }
  | { type: 'discuss'; request: string; history: Discussion; excerpt?: string }
  | { type: 'end' }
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

export { CHAT_HELP };

const ALIASES: Record<string, Action['type']> = {
  next: 'next', 写: 'next', 续写: 'next',
  rewrite: 'rewrite', 重写: 'rewrite',
  undo: 'undo', 撤回: 'undo',
  polish: 'assist', 润色: 'assist', expand: 'assist', 扩写: 'assist', keep: 'assist', 收下: 'assist', 原样收下: 'assist',
  status: 'status', 状态: 'status',
  focus: 'focus', 重点: 'focus', style: 'style', 写法: 'style',
  ask: 'ask', 问: 'ask',
  discuss: 'discuss', brainstorm: 'discuss', 讨论: 'discuss', 聊: 'discuss', end: 'end', 结束讨论: 'end',
  'genre-check': 'genreCheck', 题材检查: 'genreCheck',
  find: 'find', 找: 'find', 查: 'find', 查找: 'find',
  remove: 'remove', 删: 'remove', 删掉: 'remove', 删除: 'remove',
  putback: 'putBack', 放回: 'putBack', 放回去: 'putBack',
  help: 'help', 帮助: 'help',
};

/** 一句话 → 一个动作。纯函数，不调用模型。 */
export function parseInput(line: string, history?: Discussion): Action | { type: 'error'; message: string } {
  const text = line.trim();
  if (!text) return { type: 'error', message: '输入为空。写下一场请输入方向，或者用 /next。' };
  // 斜杠开头的一律当命令：“/ undo”（多打了一个空格）、单独一个“/”都不能当成方向去写一整场
  const m = text.match(/^[/／]\s*(\S*)\s*([\s\S]*)$/);
  if (m) {
    const word = m[1]!.toLowerCase();
    // 只认表里自己有的名字：“/constructor”“/__proto__”查到的是对象自带的东西，不是命令
    const kind = Object.hasOwn(ALIASES, word) ? ALIASES[word] : undefined;
    const arg = m[2]!.trim();
    switch (kind) {
      case 'next': case 'rewrite': return { type: kind, direction: arg };
      case 'undo': case 'status': case 'help': case 'end': return { type: kind };
      case 'assist': {
        const mode = /^(polish|润色)$/.test(word) ? 'polish' : /^(expand|扩写)$/.test(word) ? 'expand' : 'keep';
        return { type: 'assist', mode, draft: '', note: arg };
      }
      case 'focus': return arg ? { type: 'focus', text: arg } : { type: 'error', message: '/focus 后面要写新的当前重点' };
      case 'style': return { type: 'style', text: arg };
      case 'discuss': return discussionAction(arg, history);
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
  if (history || wantsDiscussion(text)) return discussionAction(text, history);
  if (/[?？]$/.test(text)) return { type: 'ask', question: text };
  return { type: 'next', direction: text };
}

function discussionAction(request: string, history: Discussion = []): Action | { type: 'error'; message: string } {
  if (!request) return { type: 'error', message: diagnostic('请在 /讨论 后面写想商量的事。', 'Write a request after /discuss.') };
  if (request.length > LIMITS.request) return { type: 'error', message: diagnostic(
    `讨论内容超过 ${LIMITS.request} 字，请分开发送。书稿没有改动。`,
    `Please split discussion messages longer than ${LIMITS.request} characters. Your book is unchanged.`) };
  return { type: 'discuss', request, history };
}

/** 范围参数最长多少个字符 */
const RANGE_MAX = 40;

/** “14-22”“23-”“23”或者空：要检查的场次范围。 */
export function parseRange(arg: string): Action | { type: 'error'; message: string } {
  if (!arg) return { type: 'genreCheck' };
  // 范围写不到这么长。先挡掉：以前的写法里几处可有可无的空白挨在一起，一条带十万个空格的输入要算好几秒，这期间整个服务都不动。
  // 现在的写法空白只出现在必须跟着别的字的位置，不会反复重试；上限是第二道保险
  const m = arg.length > RANGE_MAX ? null : arg.match(/^(?:第|scenes?)?\s*#?(\d+)(?:\s*(-|–|~|到|to|through)(?:\s*#?(\d+))?)?\s*场?$/i);
  if (!m) {
    const shown = arg.length > RANGE_MAX ? `${arg.slice(0, 20).replace(/\s+/g, ' ').replace(/[\ud800-\udbff]$/, '')}……` : arg;
    return { type: 'error', message: `看不懂范围“${shown}”。写成 14-22（第 14 到 22 场）、23-（第 23 场到最后）或者 23` };
  }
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
    case 'style': return a.text ? '添加本书写法' : '查看本书写法';
    case 'focus': return `改当前重点：${a.text}`;
    case 'discuss': return '讨论 · 不写入书稿';
    case 'end': return '结束讨论';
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
  | { type: 'answer'; text: string; source?: AnswerSource; quoteNotLocated?: boolean }
  | { type: 'scene'; scene: SceneSummary }
  /** 书的状态变了，界面要重新读一遍 */
  | { type: 'state' };

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

/** 人物、悬念、事实和最近几场的文字版，终端的 status 和对话里的 /status 共用。 */
export async function statusText(book: Book): Promise<string> {
  const cfg = await book.config();
  const s = await book.state();
  const total = s.scenes.reduce((n, x) => n + x.chars, 0);
  const stats = acceptanceStats(s.scenes);
  const authored = authoredLines(await book.controlDoc('relations'));
  const genre = await book.controlDoc('genre');
  const gc = await readGenreCheck(book, s);
  const current = s.relations.filter((r) => r.until === undefined);
  const lore = parseLore(await book.controlDoc('lore'));
  const open = s.hooks.filter((h) => h.status === 'open');
  const world = s.facts.filter(currentWorld);
  const perspectives = s.facts.filter((f) => !f.until && !currentWorld(f));
  const gone = s.removed;
  const orphans = await book.orphanScenes(s);
  const parts = [
    [cfg.title + ' | ' + cfg.model + ' | ' + s.scenes.length + (s.scenes.length === 1 ? ' scene, ' : ' scenes, ') + total + ' non-space characters',
      'Accepted ' + stats.accepted + (stats.accepted === 1 ? ' scene, retained ' : ' scenes, retained ') + stats.retained + ' after five scenes.',
      'Genre: ' + (genre || '(not set)'),
      ...(gc ? [summarizeGenreCheck({ ...gc, language: 'en' }) + (genreChanged(gc, genre) ? ' Genre rules have changed since this review.' : '') + ' See genre-check.json for quotes.'] : [])],
    [`Cast (${s.characters.length})`, ...s.characters.map((c) => [c.name, c.aliases?.join(', '), `scenes ${c.firstScene}–${c.lastScene}`, c.traits, c.status].filter(Boolean).join(' | '))],
    [`Relationships (${authored.length} by author, ${current.length} from scenes)` + (cfg.relations ? '' : ' — disabled in book.json'),
      ...authored.map((line) => line + ' (author)'),
      ...current.map((r) => {
        const prev = s.relations.filter((x) => x.until === r.since && x.a === r.a && x.b === r.b);
        return `${r.a} is ${r.b}’s ${r.relation} (scene ${r.since})`
          + (prev.length ? ' | previously ' + prev.map((p) => p.relation).join(', ') : '')
          + (authoredFor(authored, r.a, r.b, s) ? ' | author notes take precedence' : '');
      })],
    ...(lore.entries.length || lore.problems.length ? [['Glossary — ' + lore.entries.map((e) => e.name).join(', '), ...lore.problems.map(englishNotice)]] : []),
    [`Open threads (${open.length} open, ${s.hooks.length - open.length} resolved)`, ...open.map((h) => `${h.id} (scene ${h.opened}) ${h.text} ${progressText(h, 'en')}`)],
    [`Current facts (last 8 of ${world.length})`, ...world.slice(-8).map((f) => 'Scene ' + f.scene + ' | ' + f.text)],
    ['Perspectives', ...perspectives.slice(-8).map((f) => 'Scene ' + f.scene + ' | ' + factLabel(f, 'en') + ' | ' + f.text)],
    ...(gone ? [[`Removed ${gone.facts.length} facts and ${gone.hooks.length} threads. Use /putback to review or restore them.`]] : []),
    ['Recent scenes', ...s.scenes.slice(-5).map((sc) => {
      const m = sc.metrics;
      const details = m ? `, repetition ${pct(m.selfRepeat)}, overlap ${pct(m.overlapPrev)}, ${m.attempts} drafts`
        + (m.issues ? `, ${m.issues} possible conflicts` : '') : sc.source === 'imported' ? ', imported' : '';
      return `Scene ${sc.index} (${sc.chars} characters${details}) | ${sc.summary}`;
    })],
  ];
  if (orphans.length) parts.push(['Unattached files in scenes/', ...orphans]);
  const out: string[] = [`《${cfg.title}》 模型 ${cfg.model} | ${s.scenes.length} 场，${total} 字`];
  if (stats.accepted) out.push('作者采纳 ' + stats.accepted + ' 场，其中五场后仍保留 ' + stats.retained + ' 场。');
  out.push(`题材约定：${genre || '（还没写，下一场之前会根据作者意图和开头自动写一句）'}`);
  if (gc) out.push(`${summarizeGenreCheck({ ...gc, language: 'zh' })}${genreChanged(gc, genre) ? '（查完以后题材约定改过，结果可能过时）' : ''}每一条的原文在 genre-check.json 里，网页右边的“意图与重点”里也能看到。`);
  out.push(`\n人物（${s.characters.length}）：`);
  for (const c of s.characters) out.push(`  ${c.name}${c.aliases?.length ? `（也叫${c.aliases.join('、')}）` : ''}（第 ${c.firstScene}–${c.lastScene} 场）${c.traits ? `：${c.traits}` : ''}${c.status ? `｜现状：${c.status}` : ''}`);
  out.push(`\n人物关系（作者写定 ${authored.length} 条，从正文记下 ${current.length} 条${cfg.relations ? '' : '；book.json 里关掉了，写作时不记也不用'}）：`);
  for (const l of authored) out.push(`  ${l}（作者写定）`);
  for (const r of current) {
    const prev = s.relations.filter((x) => x.until === r.since && x.a === r.a && x.b === r.b);
    const covered = authoredFor(authored, r.a, r.b, s) ? '；作者写过这两人，写作时用作者的' : '';
    out.push(`  ${r.a}是${r.b}的${r.relation}（第 ${r.since} 场起${prev.length ? `，之前是${prev.map((x) => x.relation).join('、')}` : ''}${covered}）`);
  }
  if (lore.entries.length || lore.problems.length) {
    out.push(`\n词条（${lore.entries.length} 条，提到时才放进提示词）：${lore.entries.map((e) => e.name).join('、')}`);
    for (const p of lore.problems) out.push(`  注意：${p}`);
  }
  out.push(`\n未解决的悬念（${open.length}，已解决 ${s.hooks.length - open.length}）：`);
  for (const h of open) out.push('  ' + h.id + '（第 ' + h.opened + ' 场）：' + h.text + (progressText(h) ? '｜' + progressText(h) : ''));
  out.push('\n已确立的事实（最近 8 条，共 ' + world.length + '）：');
  for (const f of world.slice(-8)) out.push('  第 ' + f.scene + ' 场：' + f.text);
  if (perspectives.length) out.push('\n人物认知与未确认的线索：', ...perspectives.slice(-8).map((f) => '  第 ' + f.scene + ' 场 ' + factLabel(f) + '：' + f.text));
  if (gone) out.push(`\n删掉的：事实 ${gone.facts.length} 条，悬念 ${gone.hooks.length} 条（写作和检查不再用；/putback 可以看、可以放回去，网页的“事实”“悬念”里也可以）`);
  out.push('\n最近 5 场：');
  for (const sc of s.scenes.slice(-5)) {
    const m = sc.metrics
      ? `｜重复 ${pct(sc.metrics.selfRepeat)}，重合 ${pct(sc.metrics.overlapPrev)}，写了 ${sc.metrics.attempts} 版`
        + (sc.metrics.issues ? `，仍有 ${sc.metrics.issues} 处可能的矛盾` : '')
      // 没有查重数据的不都是导入的：写出来的场次改稿以后重新整理过，也没有这些数字
      : sc.source === 'imported' ? '｜导入' : '';
    out.push(`  第 ${sc.index} 场（${sc.chars} 字${m}）：${sc.summary}`);
  }
  if (orphans.length) out.push(`\n注意：scenes/ 里有中断留下的文件：${orphans.join('、')}`);
  return diagnostic(out.join('\n'), parts.map((lines) => lines.join('\n')).join('\n\n'), cfg.language);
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
function findText(s: State, query: string, en = false): string {
  const scene = /^(?:第\s*|scene\s*#?)(\d+)(?:\s*场)?$/i.exec(query.trim());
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
  if (en) {
    const lines = (items: Found[]) => items.slice(0, LIST_MAX).map(({ kind, item }) => kind === 'fact'
      ? 'Fact, scene ' + item.scene + ' — ' + item.text
      : item.id + ', scene ' + item.opened + ' (' + item.status + (item.resolved ? ' in scene ' + item.resolved : '') + ') — ' + item.text);
    if (!now.length && !gone.length) return 'No matching records.';
    const list = (items: Found[]) => [...lines(items), ...(items.length > LIST_MAX ? [`${items.length - LIST_MAX} more. Narrow the search to see them.`] : [])];
    return ['Records (' + now.length + ')', ...list(now),
      ...(gone.length ? ['Removed (' + gone.length + ')', ...list(gone)] : [])].join('\n');
  }
  const what = scene ? `第 ${scene[1]} 场记下的事实和悬念` : `带“${query}”的事实或悬念`;
  if (!now.length && !gone.length) return `没有找到${what}。`;
  const out: string[] = [];
  if (now.length) out.push(`${what}，${now.length} 条：`, ...recordLines(now));
  if (gone.length) out.push(`${now.length ? '' : `${what}，`}删掉的里面有 ${gone.length} 条：`, ...recordLines(gone));
  out.push('删掉用 /remove，放回去用 /putback，后面写悬念编号或者这一条里的几个字。');
  return out.join('\n');
}

/** “第12场 欠款”：前面的场次，后面的字 */
const SCENE_PREFIX = /^第\s*(\d+)\s*场[\s:：，,]*([\s\S]+)$/;
const sceneOf = (x: Found) => (x.kind === 'fact' ? x.item.scene : x.item.opened);

/**
 * /remove、/putback 指一条记录。和 findRecords 一样按文字或悬念编号找；两场里文字一样的事实只凭文字分不开，
 * 所以前面可以写“第N场”，只在那一场记下的里面找（事实看记下它的场次，悬念看埋下的场次，和列出来的场号一致）。
 * 有的记录本身就以“第N场”开头，所以整句也照原样找一遍；两种读法各对上不同的一条时都交出去，由 onlyOne 列给作者挑，不替作者选。
 */
function pickRecords(records: Records, query: string): Found[] {
  const literal = findRecords(records, query);
  const m = SCENE_PREFIX.exec(query.trim()) ?? /^scene\s*#?(\d+)[\s:,]+([\s\S]+)$/i.exec(query.trim());
  // 场次后面也要至少两个字（和 parseInput 对整句的要求一样）：只剩一个字时不按场次找，只留整句的读法
  if (!m || normalize(m[2]!).length < 2) return literal;
  const n = Number(m[1]);
  const inScene = findRecords({ facts: records.facts.filter((f) => f.scene === n), hooks: records.hooks.filter((h) => h.opened === n) }, m[2]!);
  return [...inScene, ...literal.filter((x) => !inScene.some((y) => y.item === x.item))];
}

/** 没有对上恰好一条时，告诉作者对上了哪些；对上一条就返回它 */
function onlyOne(found: Found[], query: string, nothing: string, done: string): Found | string {
  if (found.length === 1) return found[0]!;
  if (!found.length) return nothing;
  // 文字一样的两条，再怎么“写具体一点”也分不开：告诉作者可以写场次（见 pickRecords）。
  // 例子要照着写就能指到列出来的第一条：已经写了场次还对上几条的，例子里用那一条的原话，不把作者刚写的再抄一遍
  const first = found[0]!;
  const words = SCENE_PREFIX.test(query.trim()) || /^scene\s*#?\d+[\s:,]/i.test(query.trim()) ? first.item.text : query;
  return [
    `“${query}”对上了 ${found.length} 条，${done}。写得再具体一点：这一条里别的字，或者把整条抄上；悬念可以写编号。`,
    ...recordLines(found),
    `文字一样、分不开的，在前面写上是哪一场的，比如：第${sceneOf(first)}场 ${words}`,
  ].join('\n');
}

/**
 * 重写第 n 场时，这一场的删除记录是留着的（挡住从同一句原文再提取出来的那一条）。重写有了结果以后收拾一下：
 * - text 是存好的新正文：依据还在新正文里的留着；依据不在了的去掉，那句话没有了，记录指不到任何东西。
 *   没有依据的旧记录没法判断，留着。
 *   例外：这次提取里实际挡住过东西的事实记录（blocked）留着，依据换成新正文里被挡住那一条引的那一句。事实只要文字一样就挡、
 *   不看依据（removed.ts 的 matchesClaim），新稿换了说法时旧依据不在了；这时清掉记录的话，刚告诉作者“删掉过、没有收”，
 *   下一次改稿重新提取这一场，那条事实又自己回来，/putback 的清单里也没有它了。
 * - text 是 undefined（第 n 场现在不在书里：没写成，也没放回去）：这一场的记录都不留，和普通撤回一样。
 * 没有要改的就原样返回。
 */
function settleRemoved(state: State, n: number, text: string | undefined, blocked: Rejected[] = []): State {
  if (!state.removed) return state;
  const before = state;
  const removed = structuredClone(state.removed);
  state = { ...state, removed };
  const scene = state.scenes.find((s) => s.index === n);
  if (scene && text !== undefined) reanchorRemoved(state, { text, index: n, offset: 0, revision: sceneRevision(scene) });
  const body = text === undefined ? undefined : normalize(text);
  const live = (scene: number, evidence?: string) => body === undefined ? scene < n : scene !== n || body.includes(normalize(evidence ?? ''));
  /** 这次被挡住的事实：去掉标点的文字（和 applyExtract 比的是同一个样子）→ 它在新正文里的依据 */
  const held = new Map<string, string | undefined>();
  if (body !== undefined) for (const r of blocked) if (r.kind === '事实' && r.reason === REMOVED_BEFORE) held.set(normalize(clip(r.text.trim(), 100)), r.evidence);
  const facts = removed.facts.flatMap((f) => {
    if (live(f.scene, f.evidence)) return [f];
    const key = normalize(f.text);
    if (f.scene !== n || !held.has(key)) return [];
    const evidence = held.get(key);
    return [evidence ? { ...f, evidence, kind: 'uncertain' as const, origin: undefined } : f];
  });
  const hooks = removed.hooks.filter((h) => live(h.opened, h.evidence));
  if (JSON.stringify({ facts, hooks }) === JSON.stringify(before.removed)) return before;
  // 没删着的东西时不留空的 removed（和 removed.ts 一样）
  const { removed: _old, ...rest } = state;
  return facts.length || hooks.length ? { ...rest, removed: { facts, hooks } } : rest;
}

/** 引用一段文字的末尾给作者看：最多 12 个字，换行压成空格；两头如果切在一个字的中间（占两个码元的字），把那半个去掉 */
const quoteTail = (text: string) =>
  text.replace(/\s+/g, ' ').trim().slice(-12).replace(/^[\udc00-\udfff]/, '').replace(/[\ud800-\udbff]$/, '');

/** 撤回时那一场的正文文件本来就不在：说清楚只恢复了状态，备份在哪 */
const textWasMissing = (book: Book, u: Undone) =>
  diagnostic(`第 ${u.index} 场的正文文件本来就不在 scenes/ 里，只恢复了状态；撤回前的状态备份在 ${relative(book.dir, u.backups[0]!)}`,
    `The manuscript file for scene ${u.index} was missing. Only memory was restored. The pre-undo backup is at ${relative(book.dir, u.backups[0]!)}.`);

/** 按书现在的样子收拾第 n 场的删除记录（见 settleRemoved）；blocked 是新的一场提取时没收的条目。没有要改的就不写文件。调用方持有写锁 */
async function settleRewrite(book: Book, n: number, blocked: Rejected[] = []): Promise<void> {
  const state = await book.state();
  const text = state.scenes.at(-1)?.index === n ? await book.sceneText(n) : undefined;
  if (settleRemoved(state, n, text, blocked) !== state) await book.updateState((s) => settleRemoved(s, n, text, blocked));
}

/** keep 收下的算作者自己交的稿子（记成导入的，没有方向），之后 /rewrite 不认它。劝人收下留底时要先交代，不然收下以后才发现 */
export const KEPT_IS_YOURS = '（收下以后算你自己交的稿子，不能再让模型重写）';

/**
 * 提取这一步出的错会把新写的那一版留底（pipeline.ts 的 withFailedScene），报错里只说存在哪。
 * 书里没有要让位的旧场时（写下一场、润色、扩写；或者重写时旧的一场没能放回去），把它原样收下就行：这是那句话，没有留底就是空的。
 */
const keepStash = (e: unknown): string => {
  const stash = failedSceneOf(e);
  return stash === undefined ? '' : diagnostic(`新写的那一版留了底（${stash}）：想用它，可以用 nh keep 把它原样收下${KEPT_IS_YOURS}；不想用就再写一次`,
    `A copy was saved at ${stash}. Run nh keep to import it as your own draft, or try writing again. Imported scenes cannot be regenerated with /rewrite.`);
};

/** 重写没写成、又没能放回去时，告诉作者各个文件现在在哪（只列真的在的） */
async function whereUndone(book: Book, u: Undone, en = false): Promise<string> {
  const base = u.trashed.replace(/\.txt$/, '');
  const have = (p: string) => access(p).then(() => true, () => false);
  const parts: string[] = [];
  for (const [p, what, name] of [
    [u.trashed, '原来的正文', 'Original scene'],
    [`${base}.state.json`, '撤回前的状态', 'State before undo'],
    [`${base}.history.json`, '撤回记录', 'Undo history'],
    [`${base}.failed.txt`, '这次重写没存完的新稿', 'Incomplete draft'],
  ] as const) {
    if (await have(p)) parts.push(`${en ? name + ' —' : what + '在'} ${relative(book.dir, p)}`);
  }
  const slot = `${String(u.index).padStart(4, '0')}.txt`;
  if ((await book.orphanScenes(await book.state())).includes(slot)) parts.push(en ? `Move the incomplete draft at scenes/${slot} before continuing` : `scenes/${slot} 是这次重写没存完的新稿，要先移走它才能接着写`);
  if (en) return parts.join('\n');
  return parts.length ? `${parts.join('；')}。` : '';
}

/** 只解释本次选中的有效记录。“不知道”是有出处的角色状态，和没有交代过这件事分开回答。 */
function questionScope(state: State, s: Sections, parts: string[]) {
  const shown = s.trace.find((t) => t.name === 'perspectives')?.picks ?? [];
  const selected = shown.flatMap(({ key }) => {
    if (!key.startsWith('F')) return [];
    const f = state.facts[Number(key.slice(1))];
    return f?.origin && !f.until ? [f] : [];
  });
  const asks = /知道|知情|知晓|得知|获悉|听[到见清]|看[到见清]|察觉|发现|认出/gu;
  // 人物没得到明确答复时，更容易被重合一两个词的旁白、别人的想法带偏。
  // 先请模型查传递途径。没有交代与明确不知情仍是两种不同结论。
  if (s.vars.summaries?.includes(UNANSWERED_NOTE) && parts.some((part) => part.match(asks) || /确认|证实/u.test(part))) {
    return '\n4. 只凭提问不能判断提问者知道答案。核对信息如何传到本人：先引用他获知消息、直接看到或原本就知道的那句原文，再下结论。'
      + '对方未回答时，后面的旁白是读者看到的，不是人物听到的。找不到独立证据就答“资料里没有交代他是否知道”，不要猜测。'
      + '原文明确写了不知情时才答不知道。另有问题分别回答。';
  }
  if (!selected.length) return '';
  const knowledge = selected.some((f) => {
    if (!f.holder || (f.kind !== 'knows' && f.kind !== 'unaware')) return false;
    const names = formsOf(findCharacter(state.characters, f.holder) ?? { name: f.holder });
    return parts.some((part) => {
      if (!part.match(asks) || !names.some((n) => part.includes(n))) return false;
      const topic = names.reduce((line, n) => line.replaceAll(n, ' '), part.replace(asks, ' '));
      return bigrams(topic).some((term) => f.text.includes(term));
    });
  });
  const sources = selected.flatMap((f) => {
    if (f.kind !== 'dream' && f.kind !== 'belief' && f.kind !== 'claim') return [];
    const limit = { dream: '做过这个梦', belief: '人物这样想', claim: '有人这样说过' }[f.kind];
    return [{ f, limit }];
  });
  if (!sources.length && !knowledge) return '';
  const names = new Set(state.characters.flatMap((c) => [c.name, ...(c.aliases ?? [])].flatMap((n) => bigrams(n))));
  const rule = '\n4. 核对以下各问。若问的是现实中有无此事，先引用一条独立的现实依据，再给结论。'
    + '肯定和否定都找不到现实依据时，这一问直接答“资料里没有交代，无法判断”，再说明现有线索的性质。';
  let out = '';
  for (const part of parts) {
    const terms = [...new Set(bigrams(part))].filter((g) => !names.has(g));
    const best = sources.map(({ f, limit }) => ({ f, limit, score: terms.filter((g) => f.text.includes(g)).length }))
      .sort((a, b) => b.score - a.score)[0];
    if (!best?.score) continue;
    const { f, limit } = best;
    const row = '\n“' + part.trim() + '？”的这条线索只能证明' + limit
      + '（第' + f.scene + '场）：' + f.text;
    if (rule.length + out.length + row.length <= LIMITS.scope) out += row;
  }
  const scope = out ? rule + out : '';
  const hint = '\n' + (scope ? '5' : '4') + '. 先回答人物当时知道什么，再回答如何得知。'
    + '同一人对同一件事有明确的“不知情”记录时，直接答这个人不知道什么并注明场号。不要用“资料里没有”代替，也不要假定对方已经得知。';
  return knowledge && scope.length + hint.length <= LIMITS.scope ? scope + hint : scope;
}

// Resolve one explicit story-time boundary before retrieval. A final state with future
// facts filtered out would still leak later summaries, names and solved mysteries.
const sceneBoundary = new RegExp(
  '\\b((?:as of|by|at)(?: the (?:start|beginning|end) of)?|before(?: the (?:start|beginning) of)?'
  + '|up to(?: and including)?|through|in|(?:immediately |right |just )?after|during)\\s+scene\\s*#?(' + sceneNumberPattern + ')\\b', 'gi');
const sceneOrdinals = 'first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth'.split(' ');
function englishCutoff(question: string) {
  // "By the end of the first scene" and "by the end of scene one".
  question = question.replace(/\b(?:the\s+)?(?:([a-z]+)|(\d+)(?:st|nd|rd|th))\s+scene\b/gi, (phrase, word, digits) => {
    const number = digits ? Number(digits) : sceneOrdinals.indexOf(word.toLowerCase()) + 1;
    return number ? 'scene ' + number : phrase;
  });
  const refs = [...question.matchAll(sceneBoundary)];
  if (refs.length !== 1 || /\b(?:later|afterwards|since|next scene|from then on)\b/i.test(question)) return;
  const [, when, n] = refs[0]!;
  if (when!.toLowerCase() === 'after') return;
  const match = refs[0]!;
  return {
    through: Number(englishNumerals(n!, true)) - Number(/\b(?:before|start|beginning)\b/i.test(when!)),
    question: (question.slice(0, match.index).trimEnd() + question.slice(match.index! + match[0].length)).replace(/^[,\s]+/, ''),
  };
}

// Scope the entire prompt, including recent text, summaries and discussion
// history. Filtering only the facts still gives the model tomorrow's reveal.
function chineseCutoff(question: string) {
  const refs = [...question.matchAll(/第\s*([0-9０-９零〇一二两三四五六七八九十百千万]+)\s*场/gu)];
  if (refs.length !== 1) return;
  const match = refs[0]!;
  const before = question.slice(0, match.index).trimEnd();
  const after = question.slice(match.index! + match[0].length).trimStart();
  // A later consequence, a range or a match/performance needs broader context.
  if (/^(?:(?:结束|完结)?(?:之|以)?后(?!为止)|比赛|演出|演唱会|考试|大雨|雪|戏剧|球赛)/u.test(after)
    || /后来|后续|往后|接下来|下一场|从那以后|之后的|此后/u.test(after)) return;
  if (!/(?:截至|截止|直到|看完|写到|到|在|于|至)$/u.test(before)
      && !/^(?:[，,。？！?!、：:\s]|$|[里中]|那时|当时|(?:之|以)?前|为止|开始|刚开始|开头|开场|结尾|末尾|结束)/u.test(after)) return;
  const n = match[1]!.normalize('NFKC');
  const scene = /^\d+$/.test(n) ? Number(n) : Number(chineseInteger(n));
  if (!Number.isSafeInteger(scene) || scene < 1) return;
  const earlier = /^(?:的)?(?:开始|刚开始|开头|开场|(?:之|以)?前)/u.test(after);
  const stripped = before.replace(/(?:截至|截止|直到|看完|写到|到|在|于|至)$/u, '')
    + after.replace(/^(?:的)?(?:开始前|开头|开场|开始|刚开始|结尾|结束|末尾|中|里|(?:之|以)?前|那时|当时)?(?:为止)?[，,：:\s]*/u, '');
  return { through: scene - Number(earlier), question: stripped };
}

async function beforeScene(book: Book, current: State, cut: number): Promise<State> {
  if (cut <= 0) return emptyState();
  const file = book.historyPath(cut + 1);
  try {
    await ensureInsideBook(book.dir, file);
    const snapshot = StateSchema.parse(JSON.parse(await readFile(file, 'utf8')));
    if (snapshot.scenes.length === cut && snapshot.scenes.every((s, i) => s.index === i + 1
      && sceneRevision(s) === sceneRevision(current.scenes[i]!) && s.contentHash === current.scenes[i]!.contentHash)) {
      snapshot.scenes.forEach((s, i) => syncAcceptance(s, current.scenes[i]));
      return rebase(snapshot, current.removed, cut + 1);
    }
  } catch (e) {
    if (!(e instanceof SyntaxError) && (e as NodeJS.ErrnoException).code !== 'ENOENT' && (e as Error).name !== 'ZodError') throw e;
  }
  // Legacy books without a compatible undo snapshot can still be searched verbatim.
  return { ...emptyState(), scenes: current.scenes.slice(0, cut).map(({ index, source, chars, createdAt }) =>
    ({ index, source, chars, createdAt, summary: '' })) };
}

/** 根据状态回答问题：输入有上限，不把全文塞进去。 */
export async function askBook(book: Book, llm: Llm, question: string, onDelta?: (d: string) => void, discussion?: Discussion,
  excerpt?: string, cite?: (source: AnswerSource) => void): Promise<string> {
  let state = await book.state();
  const cfg = await book.config();
  const en = cfg.language === 'en';
  const at = en ? englishCutoff(question) : chineseCutoff(question);
  const cut = at?.through;
  // Even at the current last scene, notes may describe a future reveal.
  const scoped = cut !== undefined;
  if (scoped && cut < state.scenes.length) state = await beforeScene(book, state, cut);
  // 按问题去找：问到的人物必须在，和问题有关的旧事实、旧悬念、旧场次原文也放进来
  const { text: recent, sources } = await book.recentExcerpt(state, LIMITS.recent * 2);
  const usedRecent = tailParagraphs(recent, LIMITS.recent);
  // 已经在【最近的原文】里的段落不重复找；事实带上第几场，回答时才说得出场次
  const options = { passages: true, skipText: usedRecent, factScenes: true, omitAuthored: scoped };
  let mem: Memory;
  let notice = '';
  try {
    mem = await Memory.load(book, state, options);
  } catch (e) {
    if (!(e instanceof ChangedScene)) throw e;
    // 书外改动可能影响后面所有摘要、身份和因果。仍可查原文，暂不借用任何派生结论。
    notice = en ? 'The manuscript changed outside the editor. Answering from the current text only.\n\n' : e.message + ' 本次问答只检索当前原文和作者设定。\n\n';
    onDelta?.(notice);
    state = { ...emptyState(), scenes: state.scenes.map(({ index, source, chars, createdAt }) =>
      ({ index, source, chars, createdAt, summary: '' })) };
    mem = await Memory.load(book, state, options);
  }
  if (!discussion && (cut === undefined || cut === state.scenes.length)) {
    const answer = await directKnowledgeAnswer(book, state, at?.question ?? question, cite);
    if (answer) {
      onDelta?.(answer);
      return notice + answer;
    }
  }
  const history = discussion && !scoped ? discussionContext(discussion, en) : '';
  // The author can attach a passage for discussion. It is never indexed as
  // manuscript text or reused on unconnected questions.
  const attached = discussion && excerpt ? clip(excerpt, LIMITS.excerpt) : '';
  const query = mem.query([{ text: question, weight: 1 }, ...(history ? [{ text: history, weight: 0.25 }] : []),
    ...(attached && !scoped ? [{ text: attached, weight: 0.4 }] : [])]);
  const ask = discussion ? question : clip(question, LIMITS.question);
  const parts = ask.split(/[。！？?；;\n]/u).map((v) => v.trim()).filter(Boolean);
  const pins = mem.questionPins(parts);
  const selectedFacts = await selectFacts(book, cfg, mem, ask, llm);
  // Draft plans can contain the exact solution to an unresolved mystery.
  // Include them for brainstorming or a question about the author's notes.
  const plans = !scoped && (discussion !== undefined || /作者意图|当前重点|我的(?:笔记|计划|大纲|设想)|我(?:想|打算|计划)怎么|\b(?:author['’]s? (?:intent|notes?|plans?)|current focus|my (?:notes?|plans?|outline|intent)|did I plan)\b/iu.test(question));
  const focus = focusForPrompt(plans ? await book.controlDoc('focus') : '', state);
  const s = new Sections(cfg.language)
    .text('intent', plans ? await book.controlDoc('intent') : '', LIMITS.intent)
    .add('focus', focus.full, clip(focus.text, LIMITS.focus))
    .picked('characters', mem.characters, { max: LIMITS.characters, query, pinned: namesIn(state, question), newestShare: 0.3 })
    .picked('relations', mem.relations, { max: LIMITS.relations, query, pinned: mem.relationPins(namesIn(state, question)) })
    .picked('hooks', mem.hooks, { max: LIMITS.hooks, query, newestShare: 0.3 })
    .picked('facts', mem.facts, { max: LIMITS.facts, query, pinned: [...new Set([...selectedFacts, ...pins.facts])], newestShare: 0.2 })
    .picked('summaries', mem.summaries, { max: LIMITS.summaries, query, newestShare: 0.4, display: 'oldest' })
    .story(mem, query, pins.perspectives);
  if (notice) s.picked('passages', mem.passages, { max: LIMITS.passages, query, pinned: pins.passages, fill: false });
  else s.passages(mem, query, ask, pins.passages);
  s.text('question', question, LIMITS.question);
  s.add('recent', recent, usedRecent);
  // 问到的词条：作者写定的写法也是回答的依据
  const lore = loreSection(parseLore(scoped ? '' : await book.controlDoc('lore')).entries, [question], LIMITS.lore, cfg.language);
  s.add('lore', lore.allChars, lore.text);
  if (discussion) {
    // Unlike factual Q&A, this turn can explore counterfactuals. Do not run
    // extraction, create genre notes, or attach proposed events to the book.
    s.text('genre', scoped ? '' : await book.controlDoc('genre'), LIMITS.genre)
      .text('discussion', history, LIMITS.discussion)
      .text('excerpt', attached, LIMITS.excerpt)
      .text('request', question, LIMITS.request);
    if (!scoped) s.vars.style = clip(await book.controlDoc('style'), LIMITS.style);
    const timing = timingHint(question, en);
    if (timing) s.text('puzzle', timing, LIMITS.puzzle);
    const reply = await llm.call({
      step: 'discuss', prompt: fill(await loadPrompt(book, 'discuss'), s.vars), temperature: 0.65, maxTokens: 1200,
      ...(onDelta ? { onDelta } : {}),
    });
    return notice + reply.output.trim();
  }
  const pending = unansweredQuery(state, mem, s, parts);
  if (pending) {
    const scope = pending.language === 'en' ? 'Return only JSON with status (knows, unaware, unknown), scene and evidence. A question without a reply does not establish knowledge. For explicit evidence copy one continuous passage up to 100 characters with the name and topic. Otherwise return unknown, 0 and an empty string.' : '\n4. 核对信息如何传到本人。只按 JSON 返回 status、scene、evidence。区分明确知道、明确不知道和未交代。'
      + '只提问或没收到答复不能判断知情。旁白和他人的想法没有说给提问者听。'
      + '若有独立证据，scene 填场号，evidence 从原文连续摘录一句含本人姓名和知情内容的叙述，最多100字。否则填“未交代”、0和空字符串。';
    const answer = await answerWithEvidence(book, llm, state, s, pending, fill(await loadPrompt(book, 'ask'), { ...s.vars, scope }), cite);
    onDelta?.(answer);
    return notice + answer;
  }
  const scope = en ? (scoped ? 'Use evidence through scene ' + cut + ' only.' : '') : questionScope(state, s, parts);
  const motive = !notice && !plans && asksMotive(parts, en);
  if (motive && !needsPlotContext(s, mem)) {
    // A similar open thread can point to a completely different action.
    // Source-only questions should see the words they can actually quote.
    s.replace('recent', recent, numberedScenes(usedRecent, sources, en));
    const template = await loadPrompt(book, 'motive');
    const answer = await answerMotive(book, llm, state, s, fill(template, { ...s.vars, scope: scope + '\n' + motiveInstruction(en) }), cite);
    onDelta?.(answer);
    return answer;
  }
  const template = await loadPrompt(book, 'ask');
  const trace = !motive ? '' : en
    ? '\nTrace the chain back to its earliest verified cause. Give the scene number for each link. Leave any missing link open.'
    : '\n沿已核对的因果逐步追溯到最早的起因，标出每一环的场号。中间缺了一环就留空。';
  const rec = await llm.call({
    step: 'ask', prompt: fill(template, { ...s.vars, scope: scope + trace }), temperature: 0.3, maxTokens: 800,
    ...(onDelta ? { onDelta } : {}),
  });
  if (cite && !notice) {
    const source = await locateQuotedSource(book, state, rec.output);
    if (source) cite(source);
  }
  return notice + rec.output.trim();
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
      throw new Error(`第 ${index} 场的这个版本已撤回、已重写，或后面已有新场次，这一步没有执行。请先在各场列表里看一下现在的最后一场，再来一次。`);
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
      emit({ type: 'info', text: r.textMissing
        ? diagnostic(`已撤回第 ${r.index} 场。${diagnosticText(textWasMissing(book, r), 'zh')}`,
          `Undid scene ${r.index}. ${diagnosticText(textWasMissing(book, r), 'en')}`)
        : `已撤回第 ${r.index} 场，正文移到了 ${relative(book.dir, r.trashed)}` });
      emit({ type: 'state' });
      return;
    }
    case 'style': {
      const language = (await book.config()).language ?? 'zh';
      if (!action.text.trim()) {
        emit({ type: 'info', text: await book.controlDoc('style') || diagnostic(
          '还没有本书写法。用 /写法 后接一条偏好，或编辑 style.md。', 'No style notes yet. Use /style followed by a preference, or edit style.md.', language) });
        return;
      }
      await book.withWriteLock(async locked => {
        const current = await locked.controlDoc('style');
        const line = action.text.trim();
        if (current.split(/\r?\n/).includes(line)) return;
        const notes = [current, line].filter(Boolean).join('\n');
        if (notes.length > LIMITS.style) throw new Error(diagnostic(
          `本书写法最多 ${LIMITS.style} 字，请在 style.md 中精简。`, `Limit style.md to ${LIMITS.style} characters.`, language));
        await locked.setControlDoc('style', notes);
      });
      emit({ type: 'info', text: diagnostic('本书写法已保存。可在 style.md 中修改或删除。', 'Style saved for this book. Edit or remove it in style.md.', language) });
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
    case 'find': {
      const state = await book.state();
      emit({ type: 'info', text: diagnostic(findText(state, action.text), findText(state, action.text, true), (await book.config()).language) });
      return;
    }
    case 'remove': {
      const s = await book.state();
      const already = pickRecords(s.removed ?? NONE, action.text);
      const it = onlyOne(pickRecords(s, action.text), action.text, already.length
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
      const it = onlyOne(pickRecords(gone, action.text), action.text, `删掉的里面没有带“${action.text}”的事实或悬念，什么都没改。/putback 不带字可以列出删掉的。`, '什么都没放回去');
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
      const genre = await book.controlDoc('genre');
      emit({ type: 'info', text: diagnostic(genreCheckText({ ...r, language: 'zh' }, genre), genreCheckText({ ...r, language: 'en' }, genre), r.language) });
      emit({ type: 'state' });
      return;
    }
    case 'end':
      emit({ type: 'info', text: diagnostic('已结束讨论。下一条方向会写入书稿。', 'Discussion ended. Your next direction will write a scene.') });
      return;
    case 'discuss': {
      const answer = await askBook(book, await makeLlm(), action.request, (text) => emit({ type: 'delta', text }), action.history, action.excerpt);
      emit({ type: 'answer', text: answer });
      return;
    }
    case 'ask': {
      // 问题有上限（提示词的大小是固定的），超出的部分模型看不到。不说的话，模型只照前半截回答，作者还以为它看了全部。
      // 发给模型的和检索用的都不变，这里只是说明
      if (action.question.length > LIMITS.question) {
        const seen = clip(action.question, LIMITS.question).replace(/……$/, '');
        emit({ type: 'info', text: `问题有 ${action.question.length} 字，超过 ${LIMITS.question} 字：模型只看得到前面的部分（到“${quoteTail(seen)}”为止）。要问的话放在最前面。` });
      }
      let source: AnswerSource | undefined;
      const answer = await askBook(book, await makeLlm(), action.question, (d) => emit({ type: 'delta', text: d }),
        undefined, undefined, link => { source = link; });
      const quoted = /(?:第\s*\d+\s*场|原文|\bscene\s*#?\d+\b)/iu.test(answer)
        && /“[^”\n]{4,}”|「[^」\n]{4,}」|"[^"\n]{4,}"/u.test(answer);
      emit({ type: 'answer', text: answer, ...(source ? { source } : quoted ? { quoteNotLocated: true } : {}) });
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
      const llm = await makeLlm();
      let report: SceneReport;
      try {
        report = await writeNextScene(book, llm, {
          assist: { mode: action.mode, draft: action.draft }, ...(action.note ? { direction: action.note } : {}),
          ...(action.sceneChars ? { sceneChars: action.sceneChars } : {}), onEvent: emit,
        });
      } catch (e) {
        const hint = keepStash(e);
        if (hint) emit({ type: 'info', text: hint });
        throw e;
      }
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
        // A targeted follow-up refers to the version the author just read,
        // unless the author explicitly points back to the original draft.
        if (direction && !/原稿|最初的稿|original (?:draft|text|version)/i.test(direction)) {
          const draft = await book.sceneText(last.index).catch((err: NodeJS.ErrnoException) => {
            if (err.code !== 'ENOENT') throw err;
            return '';
          });
          if (locateEdit(draft, direction, (await book.config()).language ?? 'zh')) assist = { mode: 'polish', draft };
        }
        direction ||= last.direction ?? '';
        if (!assist && last.assist) {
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
        // 告诉 undo 这是重写：它会留一个标记，写新稿的这几分钟里程序没了，下次打开时据此把这一场放回去
        undone = await book.undo({ rewriting: true });
        emit({ type: 'info', text: assist
          ? `已撤回第 ${undone.index} 场，照你的原稿重新${ASSIST_NAME[assist.mode]}${direction ? `，要求：${direction}` : ''}`
          : `已撤回第 ${undone.index} 场，开始重写${direction ? `，方向：${direction}` : ''}` });
        if (undone.textMissing) emit({ type: 'info', text: textWasMissing(book, undone) });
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
            // 放回去了，或者下面说清了为什么没放回：标记用不着了。放回去时出错的话标记留着，下次打开这本书时再试一次
            await book.clearRewriteMark();
            // 提取这一步出的错会把新写的那一版留底，报错里只说存在哪。怎么用它要在这里说：
            // 重写时原来的第 n 场已经放回去了，直接 keep 会把新的一版接在它后面，成了内容重复的第 n+1 场
            const stash = failedSceneOf(e);
            const useNew = stash !== undefined
              ? `。新写的那一版留了底（${stash}）：想改用它，要先撤回第 ${n} 场，再把这份留底原样收下${KEPT_IS_YOURS}；直接收下的话它会接在第 ${n} 场后面`
              : '';
            // 旧的一场没放回去：书里没有要让位的第 n 场，留底的那一版直接收下就行
            const keepNew = keepStash(e);
            text = r.restored
              ? `没有写成，第 ${n} 场已经放回去了${r.leftover ? `；没存完的新稿移到了 ${relative(book.dir, r.leftover)}` : ''}${useNew}`
              // 正文本来就不在的那种：它没进过 trash/，不能照 restore 的说法讲“已经不在 trash/ 里了”
              : `没有写成；${undone.textMissing ? `第 ${n} 场的正文文件本来就不在 scenes/ 里，没有可以放回去的正文` : diagnosticText(r.reason ?? '', 'zh')}，第 ${n} 场没有自动放回去。${await whereUndone(book, undone)}${keepNew ? `\n${diagnosticText(keepNew, 'zh')}` : ''}`;
            const reason = undone.textMissing ? 'The original scene file was already missing.' : diagnosticText(r.reason ?? '', 'en');
            text = diagnostic(text, r.restored
              ? `Rewrite failed. Restored scene ${n}.`
                + (r.leftover ? ` Moved the incomplete draft to ${relative(book.dir, r.leftover)}.` : '')
                + (stash ? ` To use ${stash} instead, undo scene ${n} first, then import the copy with nh keep. Otherwise it will be appended. Imported scenes cannot be regenerated with /rewrite.` : '')
              : [`Rewrite failed. Could not restore scene ${n}. ${reason}`, await whereUndone(book, undone, true), diagnosticText(keepNew, 'en')].filter(Boolean).join('\n'));
            // 没放回去：为重写留着的删除记录收拾掉，不然它们指着一场已经不在（或者已经换了正文）的场次
            if (!r.restored) await settleRewrite(book, n).catch(() => {});
          } catch (re) {
            const reason = re instanceof Error ? re.message : String(re);
            text = diagnostic(`没有写成，把第 ${n} 场放回去时也出错了（${diagnosticText(reason, 'zh')}）。${await whereUndone(book, undone)}`,
              `Rewrite and recovery of scene ${n} failed (${diagnosticText(reason, 'en')}). ${await whereUndone(book, undone, true)}`);
          }
          emit({ type: 'info', text });
          emit({ type: 'state' });
        } else {
          // 写下一场：书里没有要让位的旧场
          const hint = keepStash(e);
          if (hint) emit({ type: 'info', text: hint });
        }
        throw e;
      }
      if (undone) {
        // 新的一场已经存好：去掉重写的标记（它自己不抛错，删不掉也不算这次重写失败）
        await book.clearRewriteMark();
        // 收拾这一场的删除记录。单独接住：这一步出错不能把已经存好的一场报成没写成，更不能触发上面的放回
        await settleRewrite(book, report.index, report.rejected).catch(() => {});
      }
      emit({ type: 'scene', scene: summarize(report) });
      emit({ type: 'state' });
      return;
    }
  }
}
