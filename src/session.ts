/**
 * 对话层：把用户的一句话变成一个固定的动作，再由程序执行。终端对话和网页共用这一层。
 * 模型不决定下一步做什么：一句话要么是命令，要么是这一场的方向，要么是一个问题。
 */
import { relative } from 'node:path';
import type { Book } from './book.js';
import {
  LIMITS, Sections, characterLines, factLines, fill, hookLines, loadPrompt, summaryText,
} from './context.js';
import type { Llm } from './llm.js';
import { writeNextScene, type PipelineEvent, type SceneReport } from './pipeline.js';
import { clip, tailParagraphs } from './text.js';

export type Action =
  | { type: 'next'; direction: string }
  /** 撤回最后一场，再按新方向（没给就沿用原来的方向）重写 */
  | { type: 'rewrite'; direction: string }
  | { type: 'undo' }
  | { type: 'status' }
  | { type: 'focus'; text: string }
  | { type: 'ask'; question: string }
  | { type: 'help' };

export const CHAT_HELP = `直接输入这一场的方向，就写下一场，比如“让林晚去灯塔”。以问号结尾就是提问，比如“林晚现在知道哪些事？”
命令：
  /next [方向]      写下一场（不给方向就让模型按前文发挥）
  /rewrite [方向]   撤回最后一场再重写；不给方向就沿用原来的
  /undo            撤回最后一场（正文移到 trash/）
  /ask 问题         根据人物、悬念、事实和摘要回答，不读全文
  /focus 文字       改“当前重点”，之后每一场都会参考
  /status          查看人物、悬念、事实和最近几场
  /help            显示这段说明`;

const ALIASES: Record<string, Action['type']> = {
  next: 'next', 写: 'next', 续写: 'next',
  rewrite: 'rewrite', 重写: 'rewrite',
  undo: 'undo', 撤回: 'undo',
  status: 'status', 状态: 'status',
  focus: 'focus', 重点: 'focus',
  ask: 'ask', 问: 'ask',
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
      default: return { type: 'error', message: `不认识的命令：/${m[1]}。输入 /help 查看可用的命令。` };
    }
  }
  if (/[?？]$/.test(text)) return { type: 'ask', question: text };
  return { type: 'next', direction: text };
}

export function describeAction(a: Action): string {
  switch (a.type) {
    case 'next': return a.direction ? `写下一场：${a.direction}` : '写下一场';
    case 'rewrite': return a.direction ? `重写最后一场：${a.direction}` : '重写最后一场';
    case 'undo': return '撤回最后一场';
    case 'status': return '查看状态';
    case 'focus': return `改当前重点：${a.text}`;
    case 'ask': return `提问：${a.question}`;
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
  out.push(`\n人物（${s.characters.length}）：`);
  for (const c of s.characters) out.push(`  ${c.name}（第 ${c.firstScene}–${c.lastScene} 场）${c.traits ? `：${c.traits}` : ''}${c.status ? `｜现状：${c.status}` : ''}`);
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

/** 根据状态回答问题：输入有上限，不把全文塞进去。 */
export async function askBook(book: Book, llm: Llm, question: string, onDelta?: (d: string) => void): Promise<string> {
  const state = await book.state();
  const s = new Sections()
    .text('intent', await book.controlDoc('intent'), LIMITS.intent)
    .text('focus', await book.controlDoc('focus'), LIMITS.focus)
    .list('characters', characterLines(state), LIMITS.characters)
    .list('hooks', hookLines(state), LIMITS.hooks)
    .list('facts', factLines(state), LIMITS.facts)
    .text('question', question, LIMITS.question);
  const sum = summaryText(state, LIMITS.summaries);
  s.add('summaries', sum.original, sum.used);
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
      await book.setControlDoc('focus', clip(action.text, LIMITS.focus));
      emit({ type: 'info', text: '当前重点已更新，之后每一场都会参考。' });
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
      if (action.type === 'rewrite') {
        const last = (await book.state()).scenes.at(-1);
        if (!last || last.source !== 'generated') throw new Error('最后一场不是写出来的（或者还没有任何一场），没有可以重写的');
        direction ||= last.direction ?? '';
        const r = await book.undo();
        emit({ type: 'info', text: `已撤回第 ${r.index} 场，开始重写${direction ? `，方向：${direction}` : ''}` });
        emit({ type: 'state' });
      }
      const report = await writeNextScene(book, await makeLlm(), { ...(direction ? { direction } : {}), onEvent: emit });
      emit({ type: 'scene', scene: summarize(report) });
      emit({ type: 'state' });
      return;
    }
  }
}
