/**
 * 上下文编译：把书的状态整理成大小固定的几个段落，再填进提示词模板。
 * 每个段落都有字数上限，所以无论书写到多长，单次调用的输入都不会超过一个固定值。
 */
import { readFile, access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Book, State } from './book.js';
import { clip, tailParagraphs } from './text.js';

/** 各段落的字数上限。合计约 8 千字，加上模板约 5 千多 token，远低于 32K。 */
export const LIMITS = {
  intent: 600,
  /** 书的开头片段：题材、基调和文风的固定参考 */
  opening: 600,
  focus: 400,
  characters: 1200,
  hooks: 700,
  facts: 600,
  summaries: 1500,
  recent: 2400,
  /** 规划的各项（目标、情节点、出场人物、结尾、需要避免的）合计 */
  plan: 1200,
  scene: 6000,
  /** 用户给的本次方向、重写时附带的问题说明 */
  direction: 200,
  retryNote: 400,
  /** 一致性检查里的固定规则 */
  rules: 200,
  /** 对话里向书提的问题 */
  question: 200,
} as const;

/** 一致性检查的固定规则。也是裁判可以引用的“资料”之一，所以放在代码里，核对引用时一起算。 */
export const CHECK_RULES = '- 题材和基调以【开头片段】为准：前文没有铺垫过的题材元素都算矛盾，比如写实故事里突然出现的超自然现象。';

const PLAN_VARS = ['goal', 'beats', 'planCharacters', 'ending', 'mustAvoid'];

/**
 * 用这个模板时，单次调用的提示词最多有多少字：模板本身的字数，加上每个占位符对应段落的上限。
 * 这是“书再长，单次调用的输入也不变大”这条承诺的具体数值。
 */
export function promptCap(template: string): number {
  const vars = new Set([...template.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]!));
  let n = fill(template, {}).length + 10 * vars.size;   // 数字类的小占位符（比如字数）按 10 字算
  for (const v of vars) n += (LIMITS as Record<string, number>)[v] ?? 0;
  if (PLAN_VARS.some((v) => vars.has(v))) n += LIMITS.plan;
  return n;
}

export interface SectionTrace { name: string; originalChars: number; usedChars: number; truncated: boolean }

export class Sections {
  readonly vars: Record<string, string> = {};
  readonly trace: SectionTrace[] = [];

  add(name: string, original: string, used: string): this {
    this.vars[name] = used.trim() || '（暂无）';
    this.trace.push({ name, originalChars: original.length, usedChars: used.length, truncated: used.length < original.length });
    return this;
  }

  /** 普通文本段：超出上限就截断。 */
  text(name: keyof typeof LIMITS | string, value: string, max: number): this {
    return this.add(name, value, clip(value, max));
  }

  /** 列表段：按优先级排好，放到装不下为止。 */
  list(name: string, items: string[], max: number): this {
    const all = items.join('\n');
    const used: string[] = [];
    let n = 0;
    for (const it of items) {
      if (n + it.length + 1 > max) break;
      used.push(it);
      n += it.length + 1;
    }
    return this.add(name, all, used.join('\n'));
  }
}

export function characterLines(state: State, prefer: string[] = []): string[] {
  const rank = (name: string) => (prefer.includes(name) ? 0 : 1);
  return [...state.characters]
    .sort((a, b) => rank(a.name) - rank(b.name) || b.lastScene - a.lastScene)
    .map((c) => `- ${c.name}：${[c.traits, c.status && `现状：${c.status}`].filter(Boolean).join('；')}`);
}

export function hookLines(state: State, prefer: string[] = []): string[] {
  return state.hooks
    .filter((h) => h.status === 'open')
    .sort((a, b) => Number(prefer.includes(b.id)) - Number(prefer.includes(a.id)) || b.opened - a.opened)
    .map((h) => `- ${h.id}（第 ${h.opened} 场埋下）：${h.text}`);
}

export const factLines = (state: State): string[] => [...state.facts].reverse().map((f) => `- ${f.text}`);

/** 最近的摘要放在最后，模型读起来是按时间顺序的；装不下时先丢最早的。 */
export function summaryText(state: State, max: number): { original: string; used: string } {
  const lines = state.scenes.map((s) => `第 ${s.index} 场：${s.summary}`);
  const used: string[] = [];
  let n = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (n + lines[i]!.length + 1 > max) break;
    used.unshift(lines[i]!);
    n += lines[i]!.length + 1;
  }
  return { original: lines.join('\n'), used: used.join('\n') };
}

export const recentSection = (recent: string) => ({ original: recent, used: tailParagraphs(recent, LIMITS.recent) });

const BUILTIN_PROMPTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'prompts');

/** 书的文件夹里有 prompts/<name>.md 就用书自己的，否则用项目自带的。 */
export async function loadPrompt(book: Book, name: string): Promise<string> {
  const own = join(book.dir, 'prompts', `${name}.md`);
  const path = await access(own).then(() => own, () => join(BUILTIN_PROMPTS, `${name}.md`));
  return readFile(path, 'utf8');
}

export function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, k: string) => vars[k] ?? '');
}
