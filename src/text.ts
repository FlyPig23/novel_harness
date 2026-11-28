/** 文本工具：字数、截取、重复检测、事实核对。全部是纯函数，不调用模型。 */

/** 去掉空白后的字数（中文习惯的“字数”）。 */
export const countChars = (s: string): number => s.replace(/\s/g, '').length;

/** 取末尾约 max 个字符，并从完整的一段开始。 */
export function tailParagraphs(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(text.length - max);
  const nl = cut.indexOf('\n');
  return nl >= 0 && nl < cut.length - 1 ? cut.slice(nl + 1) : cut;
}

/** 截到 max 个字符以内，尽量在句末或段末断开。 */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const s = text.slice(0, max);
  const end = Math.max(s.lastIndexOf('。'), s.lastIndexOf('！'), s.lastIndexOf('？'), s.lastIndexOf('\n'));
  return (end > max * 0.6 ? s.slice(0, end + 1) : s) + '……';
}

/**
 * 截到 max 个字符以内，尽量在句末或换行处断开，不加省略号。
 * 规划里的情节点和结尾，写作会照着写：末尾带“……”的结尾，正文也会停在半句。
 * - 优先截在引号外的最后一个句末或换行，只要它不太靠前（不少于三成）；
 * - 否则截在引号外的最后一个逗号前（“12,500”这种数字里的逗号不算）；
 * - 有没配对的引号、引号外找不到时，不管引号再找一遍；
 * - 都没有就硬截，不截断数字（含小数点和千分位）。不会为了留一句完整的话只剩开头几个字。
 */
export function clipWhole(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const s = t.slice(0, max);
  // depth[i]：前 i 个字之后还在几层引号里
  const depth = [0];
  for (let i = 0; i < s.length; i++) depth.push(Math.max(0, depth[i]! + ('“「『'.includes(s[i]!) ? 1 : '”」』'.includes(s[i]!) ? -1 : 0)));
  const digit = (c: string | undefined) => c !== undefined && /[0-9０-９]/.test(c);
  const ends = [...s.matchAll(/[。！？!?；;]+[”’」』）)]*|\n/g)].map((m) => m.index! + (m[0] === '\n' ? 0 : m[0].length)).filter((i) => i > 0);
  const commas = [...s.matchAll(/[，,]/g)].map((m) => m.index!).filter((i) => i > 0 && !(digit(t[i - 1]) && digit(t[i + 1])));
  const last = (xs: number[]) => Math.max(-1, ...xs);
  for (const outside of [true, false]) {
    const end = last(outside ? ends.filter((i) => depth[i] === 0) : ends);
    if (end >= max * 0.3) return s.slice(0, end).trimEnd();
    const comma = last(outside ? commas.filter((i) => depth[i] === 0) : commas);
    if (comma >= max * 0.3) return s.slice(0, comma).trimEnd();
  }
  // 硬截：截在 cut 前面。不切进数字（“3.5”“12,500”“１２”），也不切开 emoji 这类占两个位置的字
  const sep = (c: string | undefined) => c !== undefined && /[.,．]/.test(c);
  const splits = (i: number) => (digit(t[i - 1]) && (digit(t[i]) || (sep(t[i]) && digit(t[i + 1]))))
    || (sep(t[i - 1]) && digit(t[i - 2]) && digit(t[i]));
  let cut = max;
  while (cut > max * 0.5 && splits(cut)) cut--;
  if (/[\uD800-\uDBFF]/.test(t[cut - 1] ?? '')) cut--;
  return t.slice(0, cut);
}

/** 段落格式统一成“段与段之间单个换行”。 */
export const singleSpaced = (s: string): string => s.trim().replace(/\n\s*\n+/g, '\n');

/** 去掉空白、标点和符号，只留文字，用来比较内容。 */
export const normalize = (s: string): string => s.replace(/[\s\p{P}\p{S}]/gu, '');

export function ngrams(s: string, n: number): string[] {
  const t = normalize(s);
  const out: string[] = [];
  for (let i = 0; i + n <= t.length; i++) out.push(t.slice(i, i + n));
  return out;
}

export interface RepetitionReport {
  /** 这一段内部重复的 n 字片段占比 */
  selfRepeat: number;
  /** 和前文重合的 n 字片段占比 */
  overlapPrev: number;
  /** 重复最明显的几个片段，用来提醒模型 */
  snippets: string[];
  /** 和前文完全相同的最长一段（去掉标点和空白后比较）；不到 n 个字的记为空 */
  longestCopy: string;
}

/**
 * scene 里能在 previous 中原样找到的最长一段，去掉标点和空白后比较。
 * 比例阈值管“整体抄了多少”，这个管“有没有一整句照抄”：一句长句照抄，占比可能还不到阈值。
 */
export function longestCopy(scene: string, previous: string): string {
  const t = normalize(scene);
  const p = normalize(previous);
  let best = '';
  // t[i, k) 在 p 里能找到，t[i+1, k) 也一定能找到，所以 k 只往前走
  for (let i = 0, k = 0; i < t.length; i++) {
    if (k < i) k = i;
    while (k < t.length && p.includes(t.slice(i, k + 1))) k++;
    if (k - i > best.length) best = t.slice(i, k);
  }
  return best;
}

/** 用 n 字片段（默认 8 个字）统计重复。重复片段会合并成连续的一段再报告。 */
export function repetition(scene: string, previous = '', n = 8): RepetitionReport {
  const t = normalize(scene);
  const grams = ngrams(scene, n);
  if (grams.length === 0) return { selfRepeat: 0, overlapPrev: 0, snippets: [], longestCopy: '' };

  const count = new Map<string, number>();
  for (const g of grams) count.set(g, (count.get(g) ?? 0) + 1);
  const prev = new Set(ngrams(previous, n));

  let selfRep = 0;
  const seen = new Set<string>();
  for (const g of grams) {
    if (seen.has(g)) selfRep++;
    seen.add(g);
  }
  const overlap = grams.filter((g) => prev.has(g)).length;

  // 把相邻的重复片段连成一句，取最长的几句
  const flagged = grams.map((g) => (count.get(g) ?? 0) > 1 || prev.has(g));
  const runs: string[] = [];
  for (let i = 0; i < flagged.length; ) {
    if (!flagged[i]) { i++; continue; }
    let j = i;
    while (j + 1 < flagged.length && flagged[j + 1]) j++;
    runs.push(t.slice(i, j + n));
    i = j + 1;
  }
  const snippets = [...new Set(runs)].sort((a, b) => b.length - a.length).slice(0, 5).map((s) => clip(s, 24));
  return {
    selfRepeat: selfRep / grams.length, overlapPrev: overlap / grams.length, snippets,
    longestCopy: overlap ? longestCopy(scene, previous) : '',
  };
}

function bigrams(s: string): Set<string> {
  const t = normalize(s);
  const out = new Set<string>();
  for (let i = 0; i + 2 <= t.length; i++) out.add(t.slice(i, i + 2));
  return out;
}

/** 一句话里有多少比例的两字片段能在原文里找到；1 表示完全出自原文。 */
export function groundedness(claim: string, source: string): number {
  const b = bigrams(claim);
  if (b.size === 0) return 1;
  const src = bigrams(source);
  let hit = 0;
  for (const x of b) if (src.has(x)) hit++;
  return hit / b.size;
}

/** 在 source 的所有子串里，和 q 编辑距离最小的是多少（Sellers 算法：子串起止位置不计代价）。 */
export function substringDistance(q: string, source: string): number {
  let prev = new Uint16Array(source.length + 1);
  for (let i = 1; i <= q.length; i++) {
    const cur = new Uint16Array(source.length + 1);
    cur[0] = i;
    for (let j = 1; j <= source.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (q[i - 1] === source[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  let best = q.length;
  for (const d of prev) if (d < best) best = d;
  return best;
}

/**
 * 模型给的“原文依据”是否真的出自原文：去掉标点后能原样找到；
 * 8 个字以上的依据，和原文最接近的一段差异不超过 20% 也算（容忍模型改动个别字）。
 */
export function quoteFound(quote: string, source: string): boolean {
  // 模型常用省略号把两段原文拼在一起：拆开后每一段都要能在原文里找到
  const parts = quote.split(/…+|\.{3,}/).filter((p) => normalize(p).length > 0);
  if (parts.length > 1) {
    const long = parts.filter((p) => normalize(p).length >= 4);
    return long.length > 0 && long.every((p) => quoteFound(p, source))
      && parts.every((p) => normalize(source).includes(normalize(p)) || normalize(p).length >= 4);
  }
  const q = normalize(quote);
  if (q.length < 4) return false;
  const src = normalize(source);
  if (src.includes(q)) return true;
  return q.length >= 8 && substringDistance(q, src) / q.length <= 0.2;
}

/** 保留完整数值、带单位的数量，以及连续的年月日。单个汉字只在有明确单位时算数。 */
function numericMentions(text: string): Set<string> {
  const mentions = new Set<string>();
  // 2024-02-01 这样的日期也要整串核对，月份和日期互换后仍是同一组数字。
  const numericDate = /(?<![0-9０-９])[0-9０-９]{4}([-/.／．－])[0-9０-９]{1,2}\1[0-9０-９]{1,2}(?![0-9０-９])/g;
  for (const date of text.matchAll(numericDate)) mentions.add(date[0]);
  const numbers = /([0-9０-９]+(?:[,，][0-9０-９]{3})*(?:[.．][0-9０-９]+)?[十百千万亿]*|[零〇一二三四五六七八九十百千万亿两]+(?:点[零〇一二三四五六七八九]+)?)(?:[ \t]*(年|月|日|号|岁|元|块))?/g;
  let dateParts: string[] = [];
  let previousUnit = '';
  let previousEnd = 0;
  for (const match of text.matchAll(numbers)) {
    const value = match[1]!;
    const unit = match[2] === '号' ? '日' : match[2] ?? '';
    if (unit || value.length > 1 || /[0-9０-９]/.test(value)) mentions.add(value);
    // 口语常把“五万元”说成“五万块”或只说“五万”，金额按完整数值核对。
    if (unit && unit !== '元' && unit !== '块') mentions.add(value + unit);

    // 既可单独引用“十月”，也可引用“十月十七日”，但不能从两处日期各取一半。
    const adjacent = text.slice(previousEnd, match.index).trim() === '';
    const continuesDate = (previousUnit === '年' && unit === '月') || (previousUnit === '月' && unit === '日');
    if (!adjacent || !continuesDate) dateParts = [];
    dateParts.push(value + unit);
    for (let i = 0; i < dateParts.length - 1; i++) mentions.add(dateParts.slice(i).join(''));
    previousUnit = unit;
    previousEnd = match.index + match[0].length;
  }
  return mentions;
}

export function numbersGrounded(claim: string, source: string): boolean {
  const claimed = numericMentions(claim);
  if (!claimed.size) return true;
  const recorded = numericMentions(source);
  return [...claimed].every((mention) => recorded.has(mention));
}

/** 去掉 ```json 之类的代码块包裹。 */
export function stripFences(s: string): string {
  const m = s.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return m ? m[1]! : s.trim();
}

/**
 * 正文里漏进来的写作资料：悬念编号（H12）、阿拉伯数字的场次（第28场）、“前文”“资料称”这类说法、提示词的段落名。
 * 为什么要查：规划的情节点里带着悬念编号，重写提示里带着一致性检查的说法（“资料称纽扣发烫”“前文确立……”），
 * 模型偶尔原样写进小说，比如“H81的谜团在此刻有了着落”“（尽管资料称发烫，但此处触感……）”。
 * 只查小说里几乎不会出现的写法：中文小说的场次、章节用汉字数字，“资料显示”这类可能是正常叙述的不算。
 * 返回漏出来的片段（带一点上下文），没有就是空数组。
 */
const PROMPT_SECTIONS = ['最近的原文', '这一场的计划', '题材约定', '作者意图', '当前重点', '人物', '人物关系', '已知的人物关系', '已经确立的事实', '前情摘要',
  '还没解决的悬念', '开头片段', '较早场次里相关的原文', '上一版的问题', '基本规则', '本次方向'];
const LEAK_PATTERNS: [RegExp, string][] = [
  [/(?<![A-Za-z0-9])H\d{1,4}(?!\d)/g, '悬念编号'],
  [/第\s*[0-9０-９]+\s*(?:[-–~、至到]\s*[0-9０-９]+\s*)?场/g, '场次编号'],
  [/前文|上文/g, '“前文”'],
  [/资料(?:称|里说|上说|中说|明确|记载)|根据资料/g, '“资料”'],
  [/确立的[^，。！？\n]{0,20}(?:事实|设定)/g, '“确立的事实”'],
  [/一致性检查|情节点|悬念编号|题材约定|作者意图/g, '写作工具的说法'],
  [new RegExp(`【(?:${PROMPT_SECTIONS.join('|')})】`, 'g'), '提示词的段落名'],
  [/（[^）\n]{0,40}(?:此处|正文|设定)[^）\n]{0,40}）/g, '括号里的说明'],
];

export function leakedNotes(text: string): { kind: string; snippet: string }[] {
  const out: { kind: string; snippet: string }[] = [];
  for (const [re, kind] of LEAK_PATTERNS) {
    for (const m of text.matchAll(re)) {
      const from = Math.max(0, m.index! - 8);
      const to = Math.min(text.length, m.index! + m[0].length + 8);
      out.push({ kind, snippet: text.slice(from, to).replace(/\s+/g, ' ') });
    }
  }
  return out;
}
