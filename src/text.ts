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

/** 句子里的数字（阿拉伯数字或两个以上相连的中文数字）是否都原样出现在原文里。 */
export function numbersGrounded(claim: string, source: string): boolean {
  const nums = claim.match(/[0-9０-９]+|[零〇一二三四五六七八九十百千万两]{2,}/g) ?? [];
  return nums.every((x) => source.includes(x));
}

/** 去掉 ```json 之类的代码块包裹。 */
export function stripFences(s: string): string {
  const m = s.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return m ? m[1]! : s.trim();
}
