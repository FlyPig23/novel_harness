/** 文本工具：字数、截取、重复检测、事实核对。全部是纯函数，不调用模型。 */
import { diagnostic } from './diagnostics.js';
import { englishMonthDays, englishNumerals, englishNumberLabel } from './english-numbers.js';

/** 去掉空白后的字数（中文习惯的“字数”）。 */
export const countChars = (s: string): number => s.replace(/\s/g, '').length;

/**
 * 取 text 的 [from, to) 给人看（片段、提示）。生僻字（“𠮷”）和 emoji 在字符串里占两个位置，
 * 哪一头正好落在这样一个字的中间，就往外挪一个位置把整个字留下：留半个字，显示出来是“�”。
 */
export function sliceWhole(text: string, from: number, to: number = text.length): string {
  const inPair = (at: number) => at > 0 && at < text.length && /[\uD800-\uDBFF]/.test(text[at - 1]!) && /[\uDC00-\uDFFF]/.test(text[at]!);
  return text.slice(inPair(from) ? from - 1 : from, inPair(to) ? to + 1 : to);
}

// The same UTF-16 boundaries drive prompt clipping, importing and evidence offsets.
// A period embedded in a decimal, abbreviation or initial is not a sentence break.
export const sentenceEnd = /[。！？!?…]+[”’」』）)]*|(?<!\bMr|\bMrs|\bMs|\bDr|\bProf|\bSr|\bJr|\bSt|\b[A-Z]|\be\.g|\bi\.e)\.[”’"')]*(?=\s|$)/gu;
export function lastSentenceEnd(text: string): number {
  let end = 0;
  for (const m of text.matchAll(sentenceEnd)) end = m.index + m[0].length;
  return end;
}
const hardSplit = (s: string, max: number) => {
  let i = max;
  if (/[a-z]/i.test(s.slice(i - 1, i)) && /[a-z]/i.test(s[i] ?? '')) {
    const space = s.lastIndexOf(' ', i);
    if (space > i * 0.55) i = space + 1;
  }
  return i;
};

/**
 * 取末尾约 max 个字符，尽量从完整的一段开始。
 * 末尾这一截大半是一个超长段落的后半截、后面只跟着一两句短句时（一段到底的旧稿、大段的独白），
 * 从第一个换行后面开始就只剩那一两句了：这时改从长段里的一个句首开始，连句末也没有就硬截。
 */
export function tailParagraphs(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = text.slice(text.length - max);
  // 正好从一个占两个位置的字（生僻字、emoji）中间切开：前面那半个不要，不然存下来、显示出来是“�”。上限仍按位置算
  if (/^[\uDC00-\uDFFF]/.test(cut)) cut = cut.slice(1);
  // 从哪里开始都要留下至少一半，不然宁可从半句话开始
  const nl = cut.indexOf('\n');
  if (nl >= 0 && cut.length - nl - 1 >= max / 2) return cut.slice(nl + 1);
  const end = cut.matchAll(sentenceEnd).next().value;
  const at = end ? end.index + end[0].length : -1;
  // 句末正好也是段末：后面那个换行不要
  if (at >= 0 && cut.length - at >= max / 2) return cut.slice(at).replace(/^[ \n]/, '');
  return cut;
}

/** 截到 max 个字符以内，尽量在句末或段末断开。 */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let s = text.slice(0, max);
  // 同上：后面那半个字不要
  if (/[\uD800-\uDBFF]$/.test(s)) s = s.slice(0, -1);
  if (/[a-z]/i.test(s) && !/\p{Script=Han}/u.test(s)) {
    const last = lastSentenceEnd(s);
    return s.slice(0, last > max * 0.6 ? last : hardSplit(text, s.length)).trimEnd() + '…';
  }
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
  const ends = [...t.slice(0, max + 1).matchAll(new RegExp(sentenceEnd.source + '|[；;]+[”’」』）)]*|\\n', 'gu'))].map((m) => m.index! + (m[0] === '\n' ? 0 : m[0].length)).filter((i) => i > 0 && i <= max);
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
  let cut = hardSplit(t, max);
  while (cut > max * 0.5 && splits(cut)) cut--;
  if (/[\uD800-\uDBFF]/.test(t[cut - 1] ?? '')) cut--;
  return t.slice(0, cut);
}

/** 按 UTF-16 长度分块，优先在句末（含右引号）断开；超长句硬切时保留完整码点。 */
export function splitAtSentences(text: string, max: number): string[] {
  if (!Number.isSafeInteger(max) || max < 1) throw new RangeError(diagnostic('分块长度必须是正整数', 'Chunk size must be a positive integer.'));
  if (text.length <= max) return [text];
  const out: string[] = [];
  let cur = '';
  let from = 0;
  for (const end of text.matchAll(new RegExp(sentenceEnd.source + '|\\r\\n|[\\r\\n]|$', 'gu'))) {
    const to = end.index + end[0].length;
    const sentence = text.slice(from, to);
    from = to;
    if (cur && cur.length + sentence.length > max) { out.push(cur); cur = ''; }
    cur += sentence;
    while (cur.length > max) {
      let cut = hardSplit(cur, max);
      if (/[\uD800-\uDBFF]/.test(cur[cut - 1]!) && /[\uDC00-\uDFFF]/.test(cur[cut]!)) cut = max === 1 ? 2 : max - 1;
      out.push(cur.slice(0, cut));
      cur = cur.slice(cut);
    }
  }
  if (cur) out.push(cur);
  return out;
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
  return longestIn(normalize(scene), normalize(previous));
}

/** t 里能在 p 中原样找到的最长一段，一样长的取最先出现的；t 和 p 都已经去掉标点和空白 */
function longestIn(t: string, p: string): string {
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
  // 和前文相同的最长一段至少有 n 个字，所以一定整个落在“连着几个 n 字片段都在前文里”的某一截里：只在这些截里找。
  // 拿整段正文去找，要的时间是两边字数相乘：nh check --prev 拿两份十几万字的稿子互相查，要十几秒到几分钟。
  // 从前往后一截一截找，后面的要更长才换：和整段去找一样，一样长的取最先出现的那一段
  let copy = '';
  if (overlap) {
    const p = normalize(previous);
    for (let i = 0; i < grams.length; ) {
      if (!prev.has(grams[i]!)) { i++; continue; }
      let j = i;
      while (j + 1 < grams.length && prev.has(grams[j + 1]!)) j++;
      // 这一截一共 j + n - i 个字：不比已经找到的长，里面不会有更长的
      if (j + n - i > copy.length) {
        const found = longestIn(t.slice(i, j + n), p);
        if (found.length > copy.length) copy = found;
      }
      i = j + 1;
    }
  }
  return { selfRepeat: selfRep / grams.length, overlapPrev: overlap / grams.length, snippets, longestCopy: copy };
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

/** 只取有完整月日的日期。年份未明时保留二月二十九日的可能性。 */
export function monthDays(text: string) {
  const dates = /(?<![年零〇一二三四五六七八九十百\d０-９])([零〇一二三四五六七八九十\d０-９]{1,3})月([零〇一二三四五六七八九十\d０-９]{1,3})[日号]/gu;
  const found = [...text.matchAll(dates)].flatMap((match) => {
    const month = Number(sameNumber(match[1]!)), day = Number(sameNumber(match[2]!));
    const date = new Date(Date.UTC(2000, month - 1, day));
    if (date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return [];
    return [{ month, day, text: match[0], at: match.index }];
  });
  return /[a-z]/i.test(text) ? [...found, ...englishMonthDays(text).map(({ year, ...d }) => d)].sort((a, b) => a.at - b.at) : found;
}

const DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
/** 十百千万亿各是 10 的几次方 */
const POWER: Record<string, number> = { 十: 1, 百: 2, 千: 3, 万: 4, 亿: 8 };

/** 汉字写的整数换成阿拉伯数字。读不成一个数的（“万一”“一五一十”“七八十”）返回 null。 */
export function chineseInteger(s: string): string | null {
  // 没有“十百千万亿”的，一个字一位：“二〇一九”是 2019。开头的零留着：“〇七年”是 07 年，不是 7 年
  if (!/[十百千万亿]/.test(s)) return [...s].map((c) => DIGIT[c]).join('');
  let total = 0;      // 已经过了“万”“亿”的部分
  let section = 0;    // 还没到“万”“亿”的几千几百几十
  let digit: number | null = null;
  let afterZero = false;
  let last = 0;
  for (const c of s) {
    const d = DIGIT[c];
    if (d !== undefined) {
      if (digit !== null) return null;
      if (d === 0) afterZero = true;
      else digit = d;
      continue;
    }
    const power = POWER[c]!;
    if (power < 4) {
      // 只有“十”前面可以不带数字（十五、一百十五）；“百万”“千万”多半不是在报数
      if (digit === null && power > 1) return null;
      section += (digit ?? 1) * 10 ** power;
    } else {
      const part = section + (digit ?? 0) + (power === 8 ? total : 0);
      if (!part) return null;
      total = (power === 8 ? 0 : total) + part * 10 ** power;
      section = 0;
    }
    digit = null;
    afterZero = false;
    last = power;
  }
  // 末尾不带单位的那个数字：“三万五”是三万五千，“一百二”是一百二十；前面有“零”的（“三万零五”）才是个位
  if (digit !== null) section += digit * (afterZero ? 1 : 10 ** Math.max(0, last - 1));
  total += section;
  return Number.isSafeInteger(total) ? String(total) : null;
}

/**
 * 同一个数不管怎么写，都换成同一种写法：“二〇一九”“２０１９”“2019”都是 2019，“五万”“5万”“50,000”都是 50000，
 * “三点五”是 3.5，“3.5万”“三万五”是 35000。
 * 为什么要换：正文写“二〇一九年”，模型提取事实时常写成“2019年”，按字面比就成了“数字和正文对不上”，这条事实记不进书里。
 * 读不成一个数的原样返回，还是按字面比。
 */
function sameNumber(raw: string): string {
  let integer: string;
  let fraction: string;
  let scale: string;
  if (/[0-9０-９]/.test(raw)) {
    // NFKC 把全角的数字、逗号、小数点换成半角
    const m = /^(\d+)(?:\.(\d+))?([十百千万亿]*)$/.exec(raw.normalize('NFKC').replace(/,/g, ''));
    if (!m) return raw;
    integer = m[1]!;
    fraction = m[2] ?? '';
    scale = m[3]!;
  } else {
    const m = /^([^点]+)(?:点([零〇一二三四五六七八九]+)([百千万亿]*))?$/.exec(raw);
    if (!m) return raw;
    const value = chineseInteger(m[1]!);
    if (value === null) return raw;
    integer = value;
    fraction = [...(m[2] ?? '')].map((c) => DIGIT[c]).join('');
    scale = m[3] ?? '';
  }
  if (!scale) return fraction ? `${integer}.${fraction}` : integer;
  // 将小数点按量级右移，避免大数和小数的浮点误差。
  let shift = 0;
  for (const unit of scale) shift += POWER[unit]!;
  const whole = (integer + fraction.slice(0, shift).padEnd(shift, '0')).replace(/^0+(?=\d)/, '');
  return fraction.length > shift ? `${whole}.${fraction.slice(shift)}` : whole;
}

/**
 * 约数的两头：“两三”是 2 和 3，“七八十”是 70 和 80，“十七八”是 17 和 18，“一百二三十”是 120 和 130。不是约数返回 null。
 * 认法：汉字数字里有两个数字连着（正常的数不会这样写）。连着三个以上的，去掉一个还是读不成数，不算。
 * 没有“十百千万亿”的只认两个字、差一的（“两三”“七八”）和“三五”：“一九”“二〇一九”是年份。
 */
function approximate(raw: string): [string, string] | null {
  if (/[0-9０-９点]/.test(raw)) return null;
  const nonZero = (c: string | undefined) => c !== undefined && (DIGIT[c] ?? 0) > 0;
  let at = raw.length - 2;
  while (at >= 0 && !(nonZero(raw[at]) && nonZero(raw[at + 1]))) at--;
  if (at < 0) return null;
  const low = chineseInteger(raw.slice(0, at + 1) + raw.slice(at + 2));
  const high = chineseInteger(raw.slice(0, at) + raw.slice(at + 1));
  if (low === null || high === null) return null;
  if (!/[十百千万亿]/.test(raw) && !(raw.length === 2 && (Number(high) - Number(low) === 1 || raw === '三五'))) return null;
  return [low, high];
}

/** 一处数字或日期。parts：约数的两头，两头都找得到也算对得上（“两三个”对“2-3个”） */
interface Mention { text: string; parts?: string[] }

const COUNT_WORD = /^\s*(?:公里|公斤|小时|分钟|厘米|毫米|公顷|[个名位人家户件只条枚把本张辆间栋层斤克吨米里寸天周场次道座双对套份瓶碗根封台箱支盏匹册艘楼组杯朵棵颗页秒])/;
/**
 * 只在原文那一边认的量词：“念了三遍”可以给“3遍”作依据。
 * 不放进 COUNT_WORD：它还决定润色时作者原稿里哪些算数量，“三步并作两步”“三句话不离本行”“两口子”不是在报数。
 */
const SOURCE_COUNT_WORD = /^\s*[遍声步句趟级排圈顿]/;

const CLOCK_NUM = '[零〇一二两三四五六七八九十]{1,3}';
/**
 * 汉字写的钟点：时段词（可以没有）、几点，后面可以跟“钟”“整”“半”“一刻”“三刻”“几分”，或者不带“分”的“二十”“四十五”。
 * - 数词前面不能还连着数字或“点”：“一百二十三点”不是二十三点；
 * - “五分钟”“五分之一”的“分”不是几点几分的分；
 * - 不带“分”的分钟只认带“十”的：“三点五”是小数。
 */
const CLOCK = new RegExp(
  '(凌晨|清晨|早上|早晨|上午|中午|正午|下午|傍晚|晚上|夜里|半夜|深夜|午夜)?'
  + `(?<![零〇一二两三四五六七八九十百千万亿点])(${CLOCK_NUM})点`
  + `(?:(钟|整)|(半)|([一三])刻|(${CLOCK_NUM})分(?![钟之])|([二三四五]十[一二三四五六七八九]?|十[一二三四五六七八九])(?![零〇一二两三四五六七八九十百千万亿分]))?`,
  'g',
);

/** 仅指两段台词之间短暂的停顿或语气描写，不能据此认定说话人的姓名。 */
export function speechPause(between: string) {
  return /^[他她](?:的(?:嗓音|语调|声音|语气)|停了|顿了)[^。！？!?\r\n“”「」『』"]{0,38}[，,：:]$/u.test(between)
    && !/打断|反问|插嘴|回答|转述|想起|咽了回去/u.test(between);
}

/** 报号时“六、零、四、二”是一个编号，不能拆成四笔数量。只在同段点明单个编号时合并。
 * 这里只生成核对用的副本，定位引文和保存正文仍使用原文。 */
function spokenIdentifiers(text: string) {
  const cue = /分机号?|电话号码|手机号|号码|编号|警号|房号|门牌号|密码|验证码|代号/u;
  if (!cue.test(text)) return text;
  const series = /(?<![0-9０-９零〇一幺二三四五六七八九十百千万])(?:[0-9０-９零〇一幺二三四五六七八九][、，,][ \t]{0,2}){2,29}[0-9０-９零〇一幺二三四五六七八九](?=$|[。！？!?”」』"；;，,、\s])/gu;
  return text.replace(series, (raw: string, at: number) => {
    const left = text.slice(Math.max(0, at - 56), at).split(/\r?\n/u).at(-1)!;
    const right = text.slice(at + raw.length, at + raw.length + 6);
    const label = [...left.matchAll(new RegExp(cue, 'gu'))].at(-1);
    if (!label || /^[、，,][ \t]*[0-9０-９零〇一幺二三四五六七八九]/u.test(right)) return raw;
    if (/(?:[几多两二三四五六七八九十\d]个|各自的|这些|一组|一串|一批|可选的?)$/u.test(left.slice(0, label.index))) return raw;
    const gap = left.slice(label.index + label[0].length);
    const pause = /^[。！!][”」』"](.+)[“「『"]$/u.exec(gap);
    if (!/^(?:是|为|如下|念作|读作)?\s*[：:，,]?\s*[“「『"]?$/u.test(gap) && !(pause && speechPause(pause[1]!))) return raw;
    return [...raw.normalize('NFKC').replace(/[、,\s]/gu, '')].map((c) => c === '幺' ? '1' : DIGIT[c] ?? c).join('');
  });
}

/**
 * 保留完整数值、带单位的数量，以及连续的年月日。数值按 sameNumber 换成同一种写法再比。
 * 原文里的独立数词、序数和量词也能为阿拉伯数字作依据；普通词语中的“一”“三”不算。
 */
function numericMentions(text: string, loose = false, countQuantities = false): Mention[] {
  text = englishNumerals(spokenIdentifiers(text), loose);
  const mentions: Mention[] = [];
  const add = (value: string, parts?: string[]) => mentions.push(parts ? { text: value, parts } : { text: value });
  // 2024-02-01、2024/2/1、2024.02.01 换成“2024年2月1日”再比：同一天不管怎么写都算一致，月份和日期互换就不是同一天。
  // 这一段从下面的数字里拿掉，不然“02”“01”会被当成另外两个数
  let rest = text;
  const numericDate = /(?<![0-9０-９])[0-9０-９]{4}([-/.／．－])[0-9０-９]{1,2}\1[0-9０-９]{1,2}(?![0-9０-９])/g;
  for (const date of text.matchAll(numericDate)) {
    const [y, m, d] = date[0].normalize('NFKC').split(/[-/.]/).map((part) => String(Number(part))) as [string, string, string];
    if (Number(m) < 1 || Number(m) > 12 || Number(d) < 1 || Number(d) > 31) continue;
    for (const part of [y, `${y}年`, m, `${m}月`, d, `${d}日`, `${y}年${m}月`, `${m}月${d}日`, `${y}年${m}月${d}日`]) add(part);
    rest = rest.slice(0, date.index) + '#'.repeat(date[0].length) + rest.slice(date.index + date[0].length);
  }
  // 钟点。小说里几乎都写汉字（“凌晨三点”“两点半”“三点五十分”），模型提取事实、写摘要时常写成“凌晨3点”“3点50分”。
  // 下面的循环里单个汉字不算数字，“三点五十分”还会读成小数 3.5，所以在这里单独认
  const dated = rest;
  const clocks: [from: number, to: number][] = [];
  for (const m of dated.matchAll(CLOCK)) {
    const [whole, daypart = '', h = '', exact, half, quarter, minuteWord, tens] = m;
    const min = minuteWord ?? tens;
    // “两三点钟”是约数，不是 23 点；分钟同理，但“零五分”是 5 分
    const hour = h.length === 1 || h.includes('十') ? chineseInteger(h) : null;
    const minute = min && (min.length === 1 || min.includes('十') || /^[零〇][一二三四五六七八九]$/.test(min)) ? chineseInteger(min) : null;
    if (hour === null || Number(hour) > 24 || (min && (minute === null || Number(minute) > 59))) continue;
    // 光是“几点”、前面也没有时段词的：“有一点冷”“快一点”多半不是一点钟；后面还跟着数字的是小数（“七点五个”）；“三点水”是偏旁
    const bare = !daypart && !exact && !half && !quarter && !min;
    if (bare && (h === '一' || /^[零〇一二两三四五六七八九十百千万亿0-9０-９水]/.test(dated[m.index + whole.length] ?? ''))) continue;
    if (loose) {
      // 原文这一边只加不盖：“他得了十点五分”还要能给“10.5分”作依据
      add(String(Number(hour)));
      // “零五分”“五分”写成阿拉伯数字，“5”“05”都有人写
      if (minute !== null) { add(String(Number(minute))); add(String(Number(minute)).padStart(2, '0')); }
      if (half) add('30');
      if (quarter) add(quarter === '一' ? '15' : '45');
      continue;
    }
    // 被核对的这一边：只管下面会读成小数的写法（“三点五十分”读成 3.5，“三点一刻”读成 3.1），把这一段盖掉，时段词留着。
    // 两个字以上的数词各算一处数字，单个汉字和别处一样不算
    if (!min && !quarter) continue;
    if (!daypart && minuteWord && /^[一二三四五六七八九]$/.test(minuteWord)) {
      // “九点八分”也可能是 9.8 分：两种读法都留着，原文里有 9.8，或者有 9 和 8，才算找到
      add(sameNumber(`${h}点${minuteWord}`), [String(Number(hour)), minute!]);
    } else {
      if (h.length > 1) add(String(Number(hour)));
      if (min && min.length > 1 && !/^[零〇]/.test(min)) add(minute!);
    }
    clocks.push([m.index + daypart.length, m.index + whole.length]);
  }
  if (clocks.length) {
    // 一次拼好：每认出一处就整串重拼一遍的话，钟点多的长文是平方级的
    const kept: string[] = [];
    let from = 0;
    for (const [start, end] of clocks) {
      kept.push(dated.slice(from, start), '#'.repeat(end - start));
      from = end;
    }
    rest = kept.join('') + dated.slice(from);
  }
  const numbers = /([0-9０-９]+(?:[,，][0-9０-９]{3})*(?:[.．][0-9０-９]+)?[十百千万亿]*|[零〇一二三四五六七八九十百千万亿两]+(?:点[零〇一二三四五六七八九]+[百千万亿]*)?)(?:[ \t]*(年|月|日|号|岁|元|块|两))?/g;
  let dateParts: string[] = [];
  let previousUnit = '';
  let previousEnd = 0;
  for (const match of rest.matchAll(numbers)) {
    let raw = match[1]!;
    let unit = match[2] === '号' ? '日' : match[2] ?? '';
    const before = rest.slice(Math.max(0, match.index - 8), match.index);
    const after = rest.slice(match.index + match[0].length);
    const identifier = /(?:编号|号码|房号|门牌号?|代号)\s*[是为：:]?\s*$/.test(before);
    // 住所、房间、线路等用的“号”是编号。别把门牌当成日历上的日期。
    if (match[2] === '号' && !/月\s*$/.test(before)
      && (identifier || /(?:住在?|搬到|街|路|里弄|巷|胡同|弄|大道)\s*$/.test(before)
        || /^\s*(?:楼|室|房|线|车|船|站台|桌|柜|窗口|床|门|院|铺)/.test(after) || Number(sameNumber(raw)) > 31)) unit = '号';
    // “一两天”是一到两天，也可能是“一两银子”，两种读法都留着
    const range = identifier ? null : approximate(raw);
    // “十两银子”“三百两”：跟在数字后面的“两”是量词，不是二
    const tael = !unit && raw.length > 1 && raw.endsWith('两');
    if (tael) {
      raw = raw.slice(0, -1);
      unit = '两';
    }
    // “七八年”可以指 78 年，但“两三个”不能证明有 23 个；编号里的数字也可以逐位读。
    const duration = /(?:了|历时|时隔|长达|足足|整整|将近|大约|每隔|已经有)$/.test(before) || /^(?:以前|以后|之前|之后|时间|之久)/.test(after);
    const shortYear = unit === '年' && !duration && !raw.includes('两');
    let value = range && !tael && !shortYear ? range.join('~') : sameNumber(raw);
    if ((unit === '月' || unit === '日') && /^0\d$/.test(value)) value = value.slice(1);
    const standalone = /(?:^|[\s，、：:（(])$/.test(before) && /^(?:$|[\s，、。；：:）)！？!?])/.test(after);
    // 核对作者的原稿时，“三把钥匙”“第七页”也是明确数量。“一把钥匙”的“一”常是不定指，“四周”也常指周围。
    const counted = COUNT_WORD.test(after);
    const around = raw === '四' && after.startsWith('周') && !/^周(?:之?[前后内]|以[前后内]|时间)/.test(after);
    const authorCount = countQuantities && counted && (raw !== '一' || before.endsWith('第')) && !around;
    const singleCount = authorCount || (loose && (counted || SOURCE_COUNT_WORD.test(after) || standalone || identifier || before.endsWith('第')));
    if (unit || raw.length > 1 || /[0-9０-９]/.test(raw) || singleCount) add(value, range ?? undefined);
    // 口语常把“五万元”说成“五万块”或只说“五万”，金额按完整数值核对。
    if (unit && unit !== '元' && unit !== '块') {
      add(value + unit, range ? [range[0], tael ? range[1] : range[1] + unit] : undefined);
      // 原文“两三年”，事实写“2年到3年”：两头带单位的都算原文里有
      if (loose && range && !tael) add(range[0] + unit);
    }

    // 既可单独引用“十月”，也可引用“十月十七日”，但不能从两处日期各取一半。
    const adjacent = rest.slice(previousEnd, match.index).trim() === '';
    const continuesDate = (previousUnit === '年' && unit === '月') || (previousUnit === '月' && unit === '日');
    if (!adjacent || !continuesDate) dateParts = [];
    dateParts.push(value + unit);
    for (let i = 0; i < dateParts.length - 1; i++) add(dateParts.slice(i).join(''));
    previousUnit = unit;
    previousEnd = match.index + match[0].length;
  }
  return mentions;
}

/**
 * 这句话里的数字和日期，是不是都能在原文里找到。写法不同、说的是同一个数或同一天的算找到（见 sameNumber）；
 * 约数按两头比：“两三个”和“2-3个”是一个意思，原文“七八十个”，事实写“70到80个”也算找到。
 */
export function numbersGrounded(claim: string, source: string): boolean {
  return numbersNotIn(claim, source).length === 0;
}

/** claim 里有、source 里找不到的数字和日期（换成阿拉伯数字的写法，不重复）。怎么算找到，和 numbersGrounded 一样。 */
export function numbersNotIn(claim: string, source: string, { countQuantities = false } = {}): string[] {
  const claimed = numericMentions(claim, false, countQuantities);
  if (!claimed.length) return [];
  const recorded = new Set<string>();
  for (const m of numericMentions(source, true)) {
    recorded.add(m.text);
    for (const part of m.parts ?? []) recorded.add(part);
  }
  const missing = [...new Set(claimed.filter((m) => !(recorded.has(m.text) || (m.parts?.every((part) => recorded.has(part)) ?? false))).map((m) => m.text))];
  // 带单位的数字会记两次（“10”和“10年”）：只留长的那个
  const result = missing.filter((x) => !missing.some((y) => y !== x && y.startsWith(x)));
  return /[a-z]/i.test(claim) && !/\p{Script=Han}/u.test(claim) ? result.map(englishNumberLabel) : result;
}

/** 两段文字的差别里的一段：same 两边都有，del 只有前一段有，ins 只有后一段有 */
export interface DiffOp { type: 'same' | 'del' | 'ins'; text: string }

/** 按句末标点和换行切句；标点和后面的引号跟着前一句 */
const sentencesOf = (t: string): string[] => t.match(/[^。！？!?\n]*[。！？!?\n]+[”’」』）)]*|[^。！？!?\n]+$/g) ?? [];

/** 按先后顺序对齐两列东西（最长公共子序列），连着的同一类合成一组。 */
function alignItems<T>(x: T[], y: T[]): { type: DiffOp['type']; items: T[] }[] {
  const n = x.length;
  const m = y.length;
  const w = m + 1;
  const t = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) t[i * w + j] = x[i] === y[j] ? t[(i + 1) * w + j + 1]! + 1 : Math.max(t[(i + 1) * w + j]!, t[i * w + j + 1]!);
  }
  const out: { type: DiffOp['type']; items: T[] }[] = [];
  const push = (type: DiffOp['type'], item: T) => {
    const last = out.at(-1);
    if (last?.type === type) last.items.push(item);
    else out.push({ type, items: [item] });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { push('same', x[i]!); i++; j++; }
    else if (t[(i + 1) * w + j]! >= t[i * w + j + 1]!) push('del', x[i++]!);
    else push('ins', y[j++]!);
  }
  while (i < n) push('del', x[i++]!);
  while (j < m) push('ins', y[j++]!);
  return out;
}

/** 逐字比的表格最多多少格（两边字数相乘）。一场 1500 字、每句都改过也放得下 */
const DIFF_CELLS = 4_000_000;

/**
 * 逐字比两段话。零零碎碎只对上一个字的不算对上（不然满屏都是隔一个字一变的标记），
 * 开头和结尾的除外；标点和空白只跟着两边的字走，不单独算一处。
 */
function diffChars(a: string, b: string): DiffOp[] {
  if (a.length * b.length > DIFF_CELLS) return [{ type: 'del', text: a }, { type: 'ins', text: b }];
  const groups = alignItems([...a], [...b]);
  const out: DiffOp[] = [];
  let del = '';
  let ins = '';
  const flush = () => {
    if (del) out.push({ type: 'del', text: del });
    if (ins) out.push({ type: 'ins', text: ins });
    del = '';
    ins = '';
  };
  for (const [at, g] of groups.entries()) {
    const text = g.items.join('');
    if (g.type === 'del') del += text;
    else if (g.type === 'ins') ins += text;
    else if (normalize(text).length < 2 && at > 0 && at < groups.length - 1) { del += text; ins += text; }
    else { flush(); out.push({ type: 'same', text }); }
  }
  flush();
  return out;
}

/** 两句话有多像：两字片段重合的比例（0 到 1） */
function alike(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let both = 0;
  for (const g of a) if (b.has(g)) both++;
  return (2 * both) / (a.size + b.size);
}

/**
 * 很长的一段对不上时用：把两边意思相近的句子按先后顺序两两配上（配上的句子再逐字比），配不上的整句算删掉或者新加。
 * 整段逐字比要的表格太大（6000 字对 6000 字是 3600 万格）。
 */
function diffLongBlock(x: string[], y: string[]): DiffOp[] {
  const gx = x.map(bigrams);
  const gy = y.map(bigrams);
  const n = x.length;
  const m = y.length;
  const w = m + 1;
  const sim = new Float32Array(n * m);
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) sim[i * m + j] = alike(gx[i]!, gy[j]!);
  const PAIR_MIN = 0.3;
  const best = new Float32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const s = sim[i * m + j]!;
      best[i * w + j] = Math.max(best[(i + 1) * w + j]!, best[i * w + j + 1]!, s >= PAIR_MIN ? Math.fround(best[(i + 1) * w + j + 1]! + s) : 0);
    }
  }
  const out: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const s = sim[i * m + j]!;
    if (s >= PAIR_MIN && best[i * w + j] === Math.fround(best[(i + 1) * w + j + 1]! + s)) out.push(...diffChars(x[i++]!, y[j++]!));
    else if (best[(i + 1) * w + j]! >= best[i * w + j + 1]!) out.push({ type: 'del', text: x[i++]! });
    else out.push({ type: 'ins', text: y[j++]! });
  }
  while (i < n) out.push({ type: 'del', text: x[i++]! });
  while (j < m) out.push({ type: 'ins', text: y[j++]! });
  return out;
}

/**
 * 两段文字的差别，给作者对照原稿用：先按句子对齐，一字不差的句子算一样；对不上的那几句再逐字比。
 * 返回的各段按先后顺序排：把 same 和 ins 连起来就是 after，把 same 和 del 连起来就是 before；同一处改动先列原来的、再列现在的。
 */
export function diffText(before: string, after: string): DiffOp[] {
  const out: DiffOp[] = [];
  const put = (op: DiffOp) => {
    if (!op.text) return;
    const last = out.at(-1);
    if (last?.type === op.type) last.text += op.text;
    else out.push({ ...op });
  };
  let gone: string[] = [];
  let came: string[] = [];
  const flush = () => {
    const a = gone.join('');
    const b = came.join('');
    if (a && b) (a.length * b.length <= DIFF_CELLS ? diffChars(a, b) : diffLongBlock(gone, came)).forEach(put);
    else { put({ type: 'del', text: a }); put({ type: 'ins', text: b }); }
    gone = [];
    came = [];
  };
  for (const g of alignItems(sentencesOf(before), sentencesOf(after))) {
    if (g.type === 'same') { flush(); put({ type: 'same', text: g.items.join('') }); }
    else if (g.type === 'del') gone.push(...g.items);
    else came.push(...g.items);
  }
  flush();
  return out;
}

/**
 * 去掉 ```json 之类的代码块包裹：服务端不按 response_format 约束输出时，模型常这样包，前后还各带一句话。
 * 只用下标找，不用正则：/^```(?:json)?\s*([\s\S]*?)\s*```$/ 碰到“``` 后面一长串空白、结尾又不是 ```”的输出，
 * 回溯的次数按空白长度的三次方涨，几千个换行就把整个进程卡住十几秒。
 */
export function stripFences(s: string): string {
  const t = s.trim();
  const open = t.indexOf('```');
  // 本来就是 JSON 的不动：摘要、事实是自由文本，字符串值里可能正好有 ```
  if (open < 0 || t.startsWith('{') || t.startsWith('[')) return t;
  let from = open + 3;
  const lineEnd = t.indexOf('\n', from);
  // ``` 这一行剩下的是语言标记（json、JSON、jsonc……）或者空的：从下一行起才是内容
  if (lineEnd >= 0 && !/[^A-Za-z0-9_+-]/.test(t.slice(from, lineEnd).trim())) from = lineEnd + 1;
  // 标记和内容写在同一行（```json {"a":1} ```）：只认 json
  else if (t.slice(from, from + 4).toLowerCase() === 'json') from += 4;
  // 收尾取最后一个 ```：内容里可能也有。只有开头那一个（输出被截断）就取到末尾
  const close = t.lastIndexOf('```');
  return t.slice(from, close >= from ? close : t.length).trim();
}

/**
 * 正文里漏进来的写作资料：悬念编号（H12）、阿拉伯数字的场次（第28场）、“前文”“资料称”这类说法、提示词的段落名。
 * 为什么要查：规划的情节点里带着悬念编号，重写提示里带着一致性检查的说法（“资料称纽扣发烫”“前文确立……”），
 * 模型偶尔原样写进小说，比如“H81的谜团在此刻有了着落”“（尽管资料称发烫，但此处触感……）”。
 * 只查小说里几乎不会出现的写法：中文小说的场次、章节用汉字数字，“资料显示”这类可能是正常叙述的不算。
 * 返回漏出来的片段（带一点上下文），没有就是空数组。
 */
const PROMPT_SECTIONS = ['最近的原文', '这一场的计划', '题材约定', '作者意图', '当前重点', '人物', '人物关系', '已知的人物关系', '已经确立的事实', '前情摘要',
  '还没解决的悬念', '开头片段', '较早场次里相关的原文', '上一版的问题', '上一版规划的问题', '基本规则', '本次方向', '词条',
  '人物认知与未确认的线索', '已发生的因果和已解悬念', '地点和物件的别名', '本场值得回看的旧线索', '计划中的选择与后果',
  '作者写的框架', '作者写的这一场', '作者本场要求', '前文，不能照抄', '后文，不能照抄', '要解决的问题'];
const LEAK_PATTERNS: [RegExp, string][] = [
  [/^#{1,3}\s+(?:Current facts|Author intent|Open questions|Scene plan|Most recent manuscript|Revision instructions|Planned choice and consequence)\s*$/gim, 'Prompt heading'],
  [/\b(?:as (?:established|mentioned|stated|revealed) in scene|according to (?:the )?(?:scene plan|earlier scene summaries|author glossary)|(?:hold|advance|resolve) H\d+)\b/gi, 'Planning note'],
  [/(?<![A-Za-z0-9])H\d{1,4}(?![\dA-Za-z])/g, '悬念编号'],
  [/第\s*[0-9０-９]+\s*(?:[-–~、至到]\s*[0-9０-９]+\s*)?场/g, '场次编号'],
  // 只认写作资料里的用法（“前文已确立”“如前文所述”）：“信纸上文字”“桌上文件”“之前文件袋”是正常的叙述
  [/(?<=[如据见按照同承接与和跟])(?:前文|上文)|(?:前文|上文)(?=[已提所中里确说写交设的述讲曾])/g, '“前文”'],
  [/资料(?:称|里说|上说|中说|明确|记载)|根据资料/g, '“资料”'],
  // “词条”也只认写作资料里的用法：人物在手机上查百科词条是正常的叙述
  [/(?<=[按照据如见])词条|词条(?=[里中上]?(?:写定|写明|规定|要求|所述|记载))/g, '“词条”'],
  [/确立的[^，。！？\n]{0,20}(?:事实|设定)/g, '“确立的事实”'],
  [/一致性检查|情节点|悬念编号|题材约定|作者意图/g, '写作工具的说法'],
  // 段落名后面可能带括号说明：【词条（作者写定，以这里为准）】
  [new RegExp(`【(?:${PROMPT_SECTIONS.join('|')})(?:（[^】\\n]*）)?】`, 'g'), '提示词的段落名'],
  [/（[^）\n]{0,40}(?:此处|正文|设定)[^）\n]{0,40}）/g, '括号里的说明'],
];

/** match 是命中的那几个字本身（“资料上说”“根据资料”），snippet 是连前后各 8 个字的一截 */
export function leakedNotes(text: string): { kind: string; snippet: string; match: string }[] {
  const out: { kind: string; snippet: string; match: string }[] = [];
  for (const [re, kind] of LEAK_PATTERNS) {
    for (const m of text.matchAll(re)) {
      const from = Math.max(0, m.index! - 8);
      const to = Math.min(text.length, m.index! + m[0].length + 8);
      out.push({ kind, snippet: sliceWhole(text, from, to).replace(/\s+/g, ' '), match: m[0] });
    }
  }
  return out;
}
