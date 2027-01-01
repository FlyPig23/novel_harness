/**
 * 上下文编译：把书的状态整理成大小固定的几个段落，再填进提示词模板。
 * 每个段落都有字数上限，所以无论书写到多长，单次调用的输入都不会超过一个固定值。
 */
import { readFile, access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureInsideBook, type Book, type Language, type State } from './book.js';
import { pick, type Index, type Memory, type Pick, type PickOptions, type Query } from './retrieve.js';
import { clip, tailParagraphs } from './text.js';

/** 各段落的字数上限。按模板计算单次调用的总上限，见 promptCap。 */
export const LIMITS = {
  intent: 600,
  style: 600,
  preferred: 1200,
  previousEdit: 1200,
  history: 2000,
  /** 题材约定：这本书是什么题材、不能出现什么 */
  genre: 200,
  /** 书的开头片段：题材、基调和文风的固定参考 */
  opening: 600,
  focus: 400,
  characters: 1200,
  /** 人物关系：出场人物之间的、和出场人物有关的放在前面 */
  relations: 500,
  hooks: 700,
  closedHooks: 450,
  previousFacts: 500,
  priorChanges: 360,
  entities: 300,
  perspectives: 460,
  outcomes: 440,
  threadsToAdvance: 320,
  held: 400,
  scope: 300,
  questionList: 560,
  decision: 210,
  questionLimit: 54,
  turn: 240,
  before: 500,
  after: 500,
  line: 550,
  problem: 500,
  candidates: 5100,
  dedupe: 1800,
  catalog: 3600,
  facts: 600,
  summaries: 1500,
  recent: 2400,
  /** 检索出来的旧场次原文段落：最近的原文以外，和这一场有关的几段 */
  passages: 800,
  /** 规划的各项（目标 120、情节点 5×150、出场人物 160、结尾 150、需要避免的 6×60）合计，加上编号和换行 */
  plan: 1600,
  scene: 6000,
  /** 一次润色或扩写可提交的原稿字数。生成的正文可以更长，检查和提取按 scene 分段。 */
  draft: 6000,
  sourceDraft: 6240,
  requiredBeats: 300,
  /** 辅助创作：作者对这一次润色、扩写的要求 */
  note: 500,
  /** 作者给的本次方向：贯穿规划、写作和检查。超出时会告诉作者 */
  direction: 500,
  /** 没过检查、自动重写时附带的上一版问题。称呼问题后面要写各人该怎么叫，多给 100 字，免得后面的矛盾列表被截掉 */
  retryNote: 500,
  /** 一致性检查里的固定规则 */
  rules: 200,
  /** 词条：这一次调用提到的词条合计。一条最多 150 字左右，放得下四条上下 */
  lore: 600,
  /** 规划和词条冲突、重新规划时附带的说明 */
  planNote: 300,
  /** 对话里向书提的问题 */
  question: 200,
  request: 6000,
  discussion: 4000,
  excerpt: 3000,
  puzzle: 360,
  /** 题材检查时一批悬念和事实合计。一批大约 30 条；一次放 50 条左右时，模型只挑出一半明显超出约定的悬念 */
  threads: 1200,
} as const;

/** 一致性检查的固定规则。也是裁判可以引用的“资料”之一，所以放在代码里，核对引用时一起算。 */
export const CHECK_RULES = '- 题材以【题材约定】为准：超出它允许范围的描写都算矛盾，前文已经出现过类似描写的也算（那是前文跑偏了），比如写实故事里违背物理常识的现象。';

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

export interface SectionTrace {
  name: string;
  originalChars: number;
  usedChars: number;
  truncated: boolean;
  /** 检索段：每条为什么被选中 */
  picks?: Pick[];
}

export class Sections {
  constructor(readonly language: 'zh' | 'en' = 'zh') {}
  readonly vars: Record<string, string> = {};
  readonly trace: SectionTrace[] = [];

  /** original 可以直接给字数：检索段的“全部内容”可能是整本书，没必要拼成一个字符串。 */
  add(name: string, original: string | number, used: string): this {
    const originalChars = typeof original === 'number' ? original : original.length;
    this.vars[name] = used.trim() || (this.language === 'en' ? '(none)' : '（暂无）');
    // 截断时 clip 会补上“……”，字数可能反而多一两个：给的是原文就直接比内容
    const truncated = typeof original === 'number' ? used.length < original : used.trim() !== original.trim();
    this.trace.push({ name, originalChars, usedChars: used.length, truncated });
    return this;
  }

  /** 检索段：由 pick 在上限内挑选，并记下每条被选中的原因。 */
  picked(name: string, index: Index, o: PickOptions): this {
    const r = pick(index, o);
    const all = index.items.reduce((n, c) => n + c.line.length + 1, 0) - (index.items.length ? 1 : 0);
    this.add(name, all, r.lines.join('\n'));
    this.trace.at(-1)!.picks = r.picks;
    return this;
  }

  /** 放在 facts 后面，沿用同一次调用已经选中的事实。检查正文时只固定上一场的结尾。 */
  passages(mem: Memory, query: Query, authorText = '', pinned: string[] = []): this {
    const facts = this.trace.find((x) => x.name === 'facts')?.picks ?? [];
    const passageHints = mem.passageHints(authorText, facts);
    const relatedPassages = !passageHints?.some(p => p.why !== 'legacy') && !pinned.length ? mem.relatedPassages(authorText) : undefined;
    return this.picked('passages', mem.passages, {
      max: LIMITS.passages, query: mem.plotQuery(query), pinned, passageHints, relatedPassages,
      fill: false, minRelative: 0.35, display: 'oldest',
    });
  }

  story(mem: Memory, query: Query, viewpoints: string[] = []): this {
    return this.picked('entities', mem.entities, { max: LIMITS.entities, query, fill: false })
      .picked('perspectives', mem.perspectives, { max: LIMITS.perspectives, query, pinned: viewpoints, newestShare: 0.25 })
      .picked('outcomes', mem.outcomes, { max: LIMITS.outcomes, query, newestShare: 0.3, followChanges: true, display: 'oldest' });
  }

  /** 换掉已经加过的一段（重新规划时，词条要按上一版规划提到的重新挑）。 */
  replace(name: string, original: string | number, used: string): this {
    const at = this.trace.findIndex((t) => t.name === name);
    if (at >= 0) this.trace.splice(at, 1);
    return this.add(name, original, used);
  }

  /** 检索找回来的条数（只按新旧挑的话放不进来的），按段落分别统计。 */
  recovered(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const t of this.trace) {
      const n = t.picks?.filter((p) => p.recovered).length ?? 0;
      if (n) out[t.name] = n;
    }
    return out;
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

export const recentSection = (recent: string) => ({ original: recent, used: tailParagraphs(recent, LIMITS.recent) });

const BUILTIN_PROMPTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'prompts');

/** 书的文件夹里有 prompts/<name>.md 就用书自己的，否则用项目自带的。 */
export async function loadPrompt(book: Book, name: string, override?: Language): Promise<string> {
  // Reports and offline evaluations also use this loader without a book.json.
  const hasBook = await access(book.configPath).then(() => true, (e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return false;
    throw e;
  });
  const language = override ?? (hasBook ? (await book.config()).language ?? 'zh' : 'zh');
  const file = name + '.md';
  // Language-specific overrides take precedence over the original shared override.
  for (const own of [join(book.dir, 'prompts', language, file), join(book.dir, 'prompts', file)]) {
    try {
      await access(own);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw e;
    }
    await ensureInsideBook(book.dir, own);
    return readFile(own, 'utf8');
  }
  return readFile(join(BUILTIN_PROMPTS, language === 'en' ? 'en' : '', file), 'utf8');
}

export function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, k: string) => vars[k] ?? '');
}
