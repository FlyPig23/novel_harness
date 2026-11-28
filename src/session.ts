/**
 * 对话层：把用户的一句话变成一个固定的动作，再由程序执行。终端对话和网页共用这一层。
 * 模型不决定下一步做什么：一句话要么是命令，要么是这一场的方向，要么是一个问题。
 */
import { access } from 'node:fs/promises';
import { relative } from 'node:path';
import { sceneRevision, type Book, type SceneTarget, type Undone } from './book.js';
import { LIMITS, Sections, fill, loadPrompt } from './context.js';
import { checkGenre, genreCheckText, readGenreCheck, summarize as summarizeGenreCheck } from './genre-check.js';
import type { Llm } from './llm.js';
import { focusForPrompt, writeNextScene, type PipelineEvent, type SceneReport } from './pipeline.js';
import { authoredFor, authoredLines } from './relations.js';
import { Memory, namesIn, recentStart } from './retrieve.js';
import { clip, tailParagraphs } from './text.js';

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
  | { type: 'help' };

export const CHAT_HELP = `直接输入这一场的方向，就写下一场，比如“让林晚去灯塔”。以问号结尾就是提问，比如“林晚现在知道哪些事？”
命令：
  /next [方向]      写下一场（不给方向就让模型按前文发挥）
  /rewrite [方向]   撤回最后一场再重写；不给方向就沿用原来的
  /undo            撤回最后一场（正文移到 trash/）
  /ask 问题         根据人物、悬念、事实和摘要回答，不读全文
  /focus 文字       改“当前重点”，之后每一场都会参考
  /genre-check [起-止]  按题材约定检查已经写好的场次、悬念和事实（比如 /genre-check 14-22）；没变的场次沿用上次的结果
  /status          查看人物、悬念、事实和最近几场
  /help            显示这段说明`;

const ALIASES: Record<string, Action['type']> = {
  next: 'next', 写: 'next', 续写: 'next',
  rewrite: 'rewrite', 重写: 'rewrite',
  undo: 'undo', 撤回: 'undo',
  status: 'status', 状态: 'status',
  focus: 'focus', 重点: 'focus',
  ask: 'ask', 问: 'ask',
  'genre-check': 'genreCheck', 题材检查: 'genreCheck',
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
      case 'focus': return arg ? { type: 'focus', text: arg } : { type: 'error', message: '/focus 后面要写新的当前重点' };
      case 'ask': return arg ? { type: 'ask', question: arg } : { type: 'error', message: '/ask 后面要写问题' };
      case 'genreCheck': return parseRange(arg);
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
    case 'status': return '查看状态';
    case 'focus': return `改当前重点：${a.text}`;
    case 'ask': return `提问：${a.question}`;
    case 'genreCheck': return a.from === undefined ? '题材检查' : `题材检查：第 ${a.from}–${a.to ?? '最后'} 场`;
    case 'help': return '帮助';
  }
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
  if (gc) out.push(`${summarizeGenreCheck(gc)}${gc.genre === genre ? '' : '（查完以后题材约定改过，结果可能过时）'}每一条的原文在 genre-check.json 里，网页右边的“意图与重点”里也能看到。`);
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
  const open = s.hooks.filter((h) => h.status === 'open');
  out.push(`\n未解决的悬念（${open.length}，已解决 ${s.hooks.length - open.length}）：`);
  for (const h of open) out.push(`  ${h.id}（第 ${h.opened} 场）：${h.text}`);
  out.push(`\n已确立的事实（最近 8 条，共 ${s.facts.length}）：`);
  for (const f of s.facts.slice(-8)) out.push(`  第 ${f.scene} 场：${f.text}`);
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
  const mem = await Memory.load(book, state, { passages: true, passagesBefore: recentStart(state, LIMITS.recent) });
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
  const recent = await book.recentText(state, LIMITS.recent * 2);
  s.add('recent', recent, tailParagraphs(recent, LIMITS.recent));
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
    case 'next':
    case 'rewrite': {
      let direction = action.direction;
      // 先准备好模型（比如环境变量没设就在这里报错），再撤回
      const llm = await makeLlm();
      let undone: Undone | undefined;
      if (action.type === 'rewrite') {
        const last = (await book.state()).scenes.at(-1);
        if (!last || last.source !== 'generated') throw new Error('最后一场不是写出来的（或者还没有任何一场），没有可以重写的');
        direction ||= last.direction ?? '';
        undone = await book.undo();
        emit({ type: 'info', text: `已撤回第 ${undone.index} 场，开始重写${direction ? `，方向：${direction}` : ''}` });
        emit({ type: 'state' });
      }
      let report: SceneReport;
      try {
        report = await writeNextScene(book, llm, { ...(direction ? { direction } : {}), onEvent: emit });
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
