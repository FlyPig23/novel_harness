/**
 * 检索：从书的状态和旧场次里，挑出和这一场有关的内容放进提示词。
 *
 * 不调用模型。中文用双字片段，英文用归一化的单词，共用 BM25 排序。
 * 每一段的字数上限不变，所以单次调用的输入仍然有固定上限；变的只是“上限以内放什么”：
 * 以前只放最新的，放满为止；现在先放必须有的和最新的几条，剩下的名额给和这一场有关的旧内容。
 */
import { ChangedScene, sameSceneText, sceneRevision, type Book, type Change, type Character, type Hook, type Origin, type State } from './book.js';
import { authoredLines, formsOf, relationItems, relationPins, type RelationItem } from './relations.js';
import { englishTerms, hasName } from './english-evidence.js';
import { aliasGroups, withAliases } from './entities.js';
import { currentWorld, factLabel, replacedFacts } from './world.js';
import { continuationNotes, questionOnlyExcerpt, unansweredExcerpt } from './narration.js';
import { progressText, storyCorrections, type Correction } from './threads.js';
import { clip, splitAtSentences } from './text.js';

// ---------- 打分 ----------

const K1 = 1.2;
const B = 0.75;

/**
 * 最常见的虚字。含有它们的两字片段（“的手”“着一”“一个”）几乎每段都有，不说明内容有关；
 * 书还短的时候 BM25 的逆文档频率也压不住它们，所以直接不算。
 * 也常作实字的不在里面：“地”（地方）、“得”（得知）、“上、下、里、来”（塔下、信封里）。
 */
const FUNCTION_CHARS = new Set('的了着是一个在不有这那她他我你们也就都和把被吗呢吧啊很还又');

/**
 * 两字片段只在标点和空白之间切：“诊所。林晚”不能切出“所林”，
 * 人名列表“林晚\n许医生”也不能切出“晚许”。这种跨句的片段很少见，分数反而很高，会把无关的段落顶上来。
 */
export function bigrams(s: string, keep?: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const seg of s.split(/[\s\p{P}\p{S}]+/u)) {
    for (let i = 0; i + 2 <= seg.length; i++) {
      const g = seg.slice(i, i + 2);
      if ((FUNCTION_CHARS.has(seg[i]!) || FUNCTION_CHARS.has(seg[i + 1]!)) && !keep?.has(g)) continue;
      out.push(g);
    }
  }
  return out;
}

/**
 * 人物名字和称呼里的两字片段：含虚字也照样算（“陈有才”“林一”“何不为”）。
 * 不然这些名字切不出任何片段，写到这个人的旧事实、旧悬念、旧原文就没法按名字找回来
 */
// Only the index is normalized. Evidence always points into the untouched manuscript.
// Splitting Latin runs before forming CJK pairs avoids matching 'key' inside 'monkey'.
function searchTerms(text: string, keep?: ReadonlySet<string>): string[] {
  if (!/[a-z]/i.test(text)) return /^\d+$/.test(text) ? [text] : bigrams(text, keep);
  const terms: string[] = [];
  for (const part of text.split(/([\p{Script=Latin}0-9]+(?:['’][\p{Script=Latin}]+)?)/u)) {
    if (!part) continue;
    if (!/^[\p{Script=Latin}0-9]/u.test(part)) {
      for (const g of bigrams(part, keep)) terms.push(g);
      continue;
    }
    const word = part.toLowerCase().replace(/['’]s$/, '');
    if (keep?.has(word) || /^\d+$/.test(word)) terms.push(word);
    else for (const key of englishTerms(part)) terms.push(key);
  }
  return terms;
}

export function nameBigrams(names: string[]): Set<string> {
  const keep = new Set<string>();
  for (const n of names) for (const token of n.toLowerCase().match(/[\p{Script=Latin}]+/gu) ?? []) keep.add(token);
  for (const n of names) for (let i = 0; i + 2 <= n.length; i++) {
    const pair = n.slice(i, i + 2);
    if (!/[a-z]/i.test(pair)) keep.add(pair);
  }
  return keep;
}

/** 查询：每个两字片段的权重。 */
export type Query = Map<string, number>;

/**
 * 把几段文字合成一个查询，weight 越大，这段里的片段越重要。
 * 同一段里重复出现的片段只算一次，免得长段落靠重复压过短段落。
 */
export function buildQuery(parts: { text: string; weight: number }[], keep?: ReadonlySet<string>): Query {
  const q: Query = new Map();
  for (const { text, weight } of parts) {
    if (!text || weight <= 0) continue;
    for (const g of new Set(searchTerms(text, keep))) q.set(g, (q.get(g) ?? 0) + weight);
  }
  return q;
}

/** 一条可以放进提示词的内容。 */
export interface Candidate {
  /** 稳定的编号，用来记录和比较 */
  key: string;
  /** 放进提示词的那一行 */
  line: string;
  /** 用来打分的文字（可以比 line 多，比如附上原文依据） */
  text: string;
  /** 旧称呼、旧地址只用于检索，不会以现状的身份写进提示词。 */
  history?: string[];
  /** 两端均保留未截短的引文与修订位置，只有完全相同的证据才能接续。 */
  change?: Change;
  /** 只取正文中有署名且未获明确答复的末次问话，不从摘要反推说话人。 */
  unanswered?: { speaker: string; question: string; context: string };
  /** 越大越新 */
  order: number;
}

/** 一组候选内容的索引：分词和词频只算一次，之后每个查询都能复用。 */
export class Index {
  private readonly tfs: Map<string, number>[];
  private readonly lens: number[];
  private readonly df = new Map<string, number>();
  private readonly avg: number;

  constructor(readonly items: Candidate[], keep?: ReadonlySet<string>) {
    this.lens = [];
    this.tfs = items.map((c) => {
      const tf = new Map<string, number>();
      for (const g of searchTerms(c.text, keep)) tf.set(g, (tf.get(g) ?? 0) + 1);
      this.lens.push([...tf.values()].reduce((a, b) => a + b, 0));
      // 旧用语按别名打分，反复搬家不增加当前条目的长度或同一个词的频次。
      for (const text of c.history ?? []) for (const g of searchTerms(text, keep)) if (!tf.has(g)) tf.set(g, 1);
      for (const g of tf.keys()) this.df.set(g, (this.df.get(g) ?? 0) + 1);
      return tf;
    });
    this.avg = this.lens.reduce((a, b) => a + b, 0) / Math.max(items.length, 1) || 1;
  }

  /** 每条候选的 BM25 分数，以及贡献最大的几个片段（写进运行记录，方便查看为什么选中）。 */
  score(q: Query): { score: number; terms: string[] }[] {
    const N = this.items.length;
    return this.tfs.map((tf, i) => {
      let score = 0;
      const hits: [string, number][] = [];
      for (const [g, w] of q) {
        const f = tf.get(g);
        if (!f) continue;
        const n = this.df.get(g)!;
        const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
        const s = w * idf * (f * (K1 + 1)) / (f + K1 * (1 - B + B * this.lens[i]! / this.avg));
        score += s;
        hits.push([g, s]);
      }
      hits.sort((a, b) => b[1] - a[1]);
      return { score, terms: hits.slice(0, 4).map(([g]) => g) };
    });
  }
}

// ---------- 挑选 ----------

/** 为什么选中：必须有、最新、最早（还没解决的老悬念）、和这一场有关、名额没用完时按新旧补上。 */
export type Why = 'pinned' | 'newest' | 'oldest' | 'relevant' | 'fill' | 'literal' | 'evidence' | 'adjacent' | 'legacy' | 'cause' | 'effect';

export interface Pick {
  key: string;
  why: Why;
  score?: number;
  terms?: string[];
  /** 同一条引文跨块时整组取回，避免只取到转折前的半句。 */
  together?: string[];
  /** 只按新旧挑的话放不进来，是检索找回来的 */
  recovered?: boolean;
}

export interface PickOptions {
  max: number;
  query?: Query;
  /** 必须放进来的，排在最前面 */
  pinned?: string[];
  /** 只在作者明确指定了检索内容时提供，检索命中的原文优先于一般的情节词匹配。 */
  passageHints?: Pick[];
  /** 在高相关的几条中找一条可以沿引文双向追查的因果。 */
  followChanges?: boolean;
  /** 上限里留给最新内容的比例，保证最近的事不会被挤掉 */
  newestShare?: number;
  /** 另外放进来的最早几条（规划时给老悬念一个被想起来的机会） */
  oldest?: number;
  /** 分数至少要有最高分的这个比例才算“有关”，免得只因为“没有”“一个”这类常见片段沾边就选上 */
  minRelative?: number;
  /** 有关的放完以后，剩下的名额是否按新旧补满 */
  fill?: boolean;
  /** 显示顺序：新的在前，还是按时间顺序 */
  display?: 'newest' | 'oldest';
}

/** 分别沿前因和后果查，不在中途掉头。共用一个原因的其他事件不是彼此的后果。 */
function followChanges(items: Candidate[], anchor: Change, take: (c: Candidate, p: Pick) => boolean) {
  const connects = (a: Change, b: Change) => {
    const x = a.effectAt, y = b.causeAt;
    return x.scene === y.scene && x.revision === y.revision && x.start === y.start && x.end === y.end && a.effect === b.cause;
  };
  const queue = [{ change: anchor, forward: false }, { change: anchor, forward: true }];
  const seen = new Set([anchor]);
  for (const { change, forward } of queue) {
    for (const c of items) {
      const next = c.change;
      if (!next || seen.has(next) || !(forward ? connects(change, next) : connects(next, change))) continue;
      seen.add(next);
      if (!take(c, { key: c.key, why: forward ? 'effect' : 'cause' })) continue;
      queue.push({ change: next, forward });
      // 最多补四条。中间一环放不下时不越过它，给其他命中也留些位置。
      if (queue.length === 6) return true;
    }
  }
  return queue.length > 2;
}

/**
 * 在字数上限内挑选：必须有的 → 最新的一部分 → 最早的几条 → 有关的 → 按新旧补满。
 * 不给查询时，结果和以前“从新到旧放到满为止”完全一样。
 */
export function pick(index: Index, o: PickOptions): { lines: string[]; picks: Pick[] } {
  const items = index.items;
  const byKey = new Map(items.map((c) => [c.key, c]));
  const chosen = new Map<string, Pick>();
  let used = 0;
  const take = (c: Candidate, p: Pick): boolean => {
    if (chosen.has(c.key)) return true;
    const cost = c.line.length + 1;
    if (used + cost > o.max) return false;
    chosen.set(c.key, p);
    used += cost;
    return true;
  };

  const pinned = (o.pinned ?? []).filter((k) => byKey.has(k));
  for (const k of pinned) take(byKey.get(k)!, { key: k, why: 'pinned' });
  const takeHint = (hint: Pick) => {
    if (hint.together) {
      const needed = hint.together.filter((key) => !chosen.has(key)).map((key) => byKey.get(key));
      if (needed.reduce((total, c) => total + (c ? c.line.length + 1 : 0), used) > o.max) return;
    }
    const c = byKey.get(hint.key);
    if (c) take(c, { ...hint, recovered: true });
  };
  const hints = o.passageHints ?? [];
  const legacy = hints.filter((h) => h.why === 'legacy');
  for (const h of hints) if (h.why !== 'legacy') takeHint(h);
  // 旧事实没有独立引文。与正文逐字相符时可以补入，但在已核实的原句及其下文之后排队。
  const priority = hints.some((h) => chosen.has(h.key));
  if (!priority) legacy.forEach(takeHint);

  // 取完字面命中和事实出处，再尝试带上首条后面的转折或更正。
  // 按相邻的块号找，不能跨场，也不能越过已经在最近原文里展示的块。
  const firstHint = hints.find((h) => chosen.has(h.key));
  const match = firstHint?.key.match(/^(P\d+)-(\d+)$/);
  const next = match && byKey.get(match[1] + '-' + (Number(match[2]) + 1));
  if (next) take(next, { key: next.key, why: 'adjacent', recovered: true });
  if (priority) legacy.forEach(takeHint);

  const scores = o.query?.size ? index.score(o.query) : undefined;
  const ranked = scores ? items.map((c, i) => ({ c, ...scores[i]! })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score) : [];
  const relevant = (x: typeof ranked[number]) =>
    take(x.c, { key: x.c.key, why: 'relevant', score: Math.round(x.score * 100) / 100, terms: x.terms });
  if (o.followChanges && ranked[0]?.c.change) relevant(ranked[0]);

  const newest = [...items].sort((a, b) => b.order - a.order);
  let newestUsed = 0;
  const share = (o.newestShare ?? 0) * o.max;
  for (const c of newest) {
    if (newestUsed >= share) break;
    if (chosen.has(c.key)) continue;
    if (!take(c, { key: c.key, why: 'newest' })) break;
    newestUsed += c.line.length + 1;
  }

  // newest 是从新到旧排的，末尾几条就是最早的
  if (o.oldest) for (const c of newest.slice(-o.oldest).reverse()) take(c, { key: c.key, why: 'oldest' });

  // 门槛按全部条目里的最高分算，已按新旧选中的也有机会往前后查。
  const top = ranked[0]?.score ?? 0;
  const min = top * (o.minRelative ?? 0.25);
  let followed = false;
  for (const [i, x] of ranked.entries()) {
    if (x.score < min) break;
    if (!relevant(x)) continue;
    // 完全一样的文字可能在几场里反复出现。只沿一条链追，不能把不同位置当成同一条证据。
    if (o.followChanges && !followed && i < 3 && x.score >= top / 2 && x.c.change) {
      followed = followChanges(items, x.c.change, take);
    }
  }

  if (o.fill !== false) {
    for (const c of newest) {
      if (chosen.has(c.key)) continue;
      if (!take(c, { key: c.key, why: 'fill' })) break;
    }
  }

  // 和只按新旧挑的结果比，哪些是检索找回来的；不按新旧补满的段落（比如相关原文）以前根本没有，除了必须有的都算找回来的
  if (o.query?.size) {
    const oldKeys = new Set(o.fill === false ? pinned : pick(index, { max: o.max, pinned, newestShare: 1, fill: false }).picks.map((p) => p.key));
    for (const p of chosen.values()) if (!oldKeys.has(p.key)) p.recovered = true;
  }

  const pinnedSet = new Set(pinned);
  const dir = o.display === 'oldest' ? 1 : -1;
  const ordered = [...chosen.keys()].map((k) => byKey.get(k)!).sort((a, b) => {
    const pa = pinnedSet.has(a.key) ? pinned.indexOf(a.key) : Infinity;
    const pb = pinnedSet.has(b.key) ? pinned.indexOf(b.key) : Infinity;
    return pa !== pb ? (pa < pb ? -1 : 1) : dir * (a.order - b.order);
  });
  return { lines: ordered.map((c) => c.line), picks: ordered.map((c) => chosen.get(c.key)!) };
}

// ---------- 候选内容 ----------

export const characterLine = (c: Character): string =>
  `- ${c.name}${c.aliases?.length ? `（也叫${c.aliases.join('、')}）` : ''}：${[c.traits, c.status && `现状：${c.status}`].filter(Boolean).join('；')}`;
export const hookLine = (h: Hook): string => `- ${h.id}（第 ${h.opened} 场埋下）：${h.text}`;

/** 文字里提到了哪些已知人物（名字或者称呼原样出现算），返回记下的名字。 */
export function namesIn(state: State, ...texts: string[]): string[] {
  const all = texts.join('\n');
  return state.characters.filter((c) => formsOf(c).some((f) => hasName(all, f))).map((c) => c.name);
}

export interface MemoryOptions {
  /** Omit present-day author notes in historical answers. */
  omitAuthored?: boolean;
  /** 是否切分旧场次的原文（提取那一步用不到，可以省掉读文件） */
  passages?: boolean;
  /** 这一场及之后的原文不切 */
  passagesBefore?: number;
  /**
   * 已经放在提示词里的原文（开头片段、最近的原文），和它重复的段落不再切出来。
   * 按内容比，不按场次：最近的原文常常只截到某一场的中间，那一场前半截还得能找回来
   */
  skipText?: string | string[];
  /** 事实那一行带上是第几场确立的（问答要注明场次时用） */
  factScenes?: boolean;
}

/** 原文按段落切块，每块大约这么长。 */
const PASSAGE_MIN = 100;
const PASSAGE_MAX = 200;

/** 建索引时正文已经读了一次。新版按修订和区间核对，旧版只允许在整场中唯一的引文。 */
function indexQuotes(
  state: State, rows: number[], index: number, revision: string, raw: string, chunks: string[],
  links: Map<number, string[]>, corrections: Correction[],
) {
  const compact = (text: string) => text.replace(/\s+/gu, '');
  const body = compact(raw);
  let offset = 0;
  const spans = chunks.map((chunk, k) => {
    const start = offset;
    offset += compact(chunk).length;
    return { start, end: offset, key: 'P' + index + '-' + (k + 1) };
  });
  const keys = ({ origin, evidence }: { origin?: Origin; evidence?: string }) => {
    if (!evidence?.trim()) return [];
    const quote = compact(evidence);
    let start: number;
    if (origin) {
      if (origin.scene !== index || origin.revision !== revision || raw.slice(origin.start, origin.end) !== evidence) return [];
      start = compact(raw.slice(0, origin.start)).length;
    } else {
      start = body.indexOf(quote);
      if (start < 0 || start !== body.lastIndexOf(quote)) return [];
    }
    const end = start + quote.length;
    return spans.filter((s) => s.start < end && s.end > start).map((s) => s.key);
  };
  for (const row of rows) {
    const f = state.facts[row]!;
    const ids = keys(f.evidence || f.origin ? f : { evidence: f.text });
    if (ids.length) links.set(row, ids);
  }
  // 旧线索仍可用于回忆。只给与失效证据相交的段落加提示，不标记整场，也不让提示参与打分。
  const warnings = new Map<string, Correction>();
  for (const correction of corrections) for (const id of keys(correction)) {
    const old = warnings.get(id);
    if (!old || (correction.retracted !== old.retracted ? correction.retracted : correction.at > old.at)) warnings.set(id, correction);
  }
  return warnings;
}

/** 问题只沿用了一个字（“戒烟”与“抽过烟”）时，还须点名同一人物或反复出现的物件。 */
function rareDetail(state: State, items: Candidate[], question: string) {
  const owners = new Map<string, string[]>();
  for (const person of state.characters) {
    for (const name of formsOf(person)) {
      if (name.length < 2) continue;
      const names = owners.get(name) ?? [];
      names.push(person.name);
      owners.set(name, names);
    }
  }
  const explicit = [...owners].filter(([n, xs]) => xs.length === 1 && question.includes(n));
  const topics = new Set(bigrams(question));
  if (!explicit.length && !topics.size) return;
  const people = new Set(explicit.map(([, xs]) => xs[0]));
  const names = [...owners].filter(([, xs]) => xs.length === 1 && people.has(xs[0])).map(([n]) => n);
  const words = new Set(question.match(/\p{Script=Han}/gu));
  for (const n of names) for (const c of n) words.delete(c);
  for (const c of FUNCTION_CHARS) words.delete(c);
  if (!words.size) return;
  const df = new Map<string, number>();
  const recurring = new Map<string, number>();
  const candidates: { item: Candidate; shared: Set<string>; head?: string }[] = [];
  for (const item of items) {
    const text = state.facts[item.order]!.text;
    const shared = new Set([...text].filter((c) => words.has(c)));
    for (const c of shared) df.set(c, 1 + (df.get(c) ?? 0));
    const head = text.slice(0, 2);
    if (topics.has(head)) recurring.set(head, (recurring.get(head) ?? 0) + 1);
    if (shared.size && names.some((n) => text.startsWith(n))) candidates.push({ item, shared });
    else if (topics.has(head) && !owners.has(head)) {
      for (const c of head) shared.delete(c);
      if (shared.size) candidates.push({ item, shared, head });
    }
  }
  const ranked = candidates.filter(({ head }) => !head || recurring.get(head)! > 1).map(({ item, shared }) => {
    const terms = [...shared].filter((c) => df.get(c)! <= Math.max(1, items.length / 100));
    return { item, score: terms.reduce((s, c) => s + 1 / df.get(c)!, 0) };
  }).sort((a, b) => b.score - a.score);
  return ranked[0]?.score && ranked[0].score !== ranked[1]?.score ? ranked[0].item : undefined;
}

/** 一本书在某个时刻可以被检索的全部内容。 */
export class Memory {
  private constructor(
    readonly state: State,
    readonly characters: Index,
    readonly hooks: Index,
    readonly facts: Index,
    readonly perspectives: Index,
    readonly outcomes: Index,
    readonly priorChanges: Index,
    readonly closedHooks: Index,
    readonly previousFacts: Index,
    readonly entities: Index,
    private readonly aliases: string[][],
    readonly summaries: Index,
    readonly passages: Index,
    private readonly quoteLinks: ReadonlyMap<number, string[]>,
    /** 人物关系：作者写定的，加上提取记下的；关掉人物关系时是空的 */
    readonly relations: Index,
    private readonly relationList: RelationItem[],
    /** 情节词：在人物、悬念、事实、摘要里出现过的两字片段 */
    readonly plotTerms: Set<string>,
    /** 关掉检索时，查询都是空的：只按新旧挑，也没有相关原文 */
    readonly retrieval = true,
    /** 人物名字里的两字片段，含虚字也算（见 nameBigrams） */
    private readonly keep: ReadonlySet<string> = new Set(),
    readonly language: 'zh' | 'en' = 'zh',
  ) {}

  /** 这些人物之间、以及和他们有关的人物关系，按重要程度排好（见 relationPins）。 */
  relationPins(names: string[]): string[] {
    return relationPins(this.relationList, names);
  }

  /** 这一次调用的查询（关掉检索时为空）。 */
  query(parts: { text: string; weight: number }[]): Query {
    return this.retrieval ? buildQuery(withAliases(parts, this.aliases), this.keep) : new Map();
  }

  /** 连问几件事时，先给每一问留一个相关位置。否则罕见地名会把另一问的现址挤出相对分数门槛。
   * 只同名不够。没有合适的事实卡才从原文选，所有位置仍占用原来的字数预算。 */
  questionPins(questions: string[]) {
    const facts = new Set<string>(), perspectives = new Set<string>(), passages = new Set<string>();
    if (this.retrieval && questions.length > 1) for (const text of questions.slice(0, 3)) {
      const q = this.query([{ text, weight: 1 }]);
      if (!q.size) continue;
      const best = (index: Index) => {
        const hits = index.score(q).map((hit, i) => ({ ...hit, item: index.items[i]! }))
          .filter((x) => x.terms.some((t) => !this.keep.has(t)));
        return hits.filter((h) => hits.length === 1 || h.terms.length > 1)
          .sort((a, b) => b.score - a.score || b.item.order - a.item.order)[0]?.item;
      };
      const fact = best(this.facts), view = best(this.perspectives);
      if (fact) facts.add(fact.key);
      if (view) perspectives.add(view.key);
      if (!fact && !view) {
        const source = best(this.passages);
        if (source) passages.add(source.key);
      }
    }
    return { facts: [...facts], perspectives: [...perspectives], passages: [...passages] };
  }

  /**
   * 给原文段落打分用的查询：只留情节词。
   * 原文里描写用的词（“玻璃”“缝隙”“厚重”）各自都不常见，BM25 会给它们很高的分，
   * 结果挑出来的是描写相似的段落，而不是和这一场的人物、地点、物件有关的段落。
   * 情节词是提取步骤从正文里记下来的东西，人名、地名、物件都在里面，描写词很少进去。
   */
  plotQuery(q: Query): Query {
    if (!this.retrieval) return new Map();
    return new Map([...q].filter(([g]) => this.plotTerms.has(g)));
  }

  /**
   * 作者明确提到的物件可能只在正文里。保留一处强匹配，其他原文仍按情节词打分。
   * 再从已选的事实里挑至多两条，把它们的引文定到原场次。引文不唯一就不猜。
   */
  passageHints(authorText: string, selectedFacts: readonly Pick[]): Pick[] | undefined {
    const q = this.query([{ text: authorText, weight: 1 }]);
    if (!this.retrieval || !this.passages.items.length || (!q.size && !selectedFacts.some((f) => f.why === 'pinned'))) return undefined;
    const hints: Pick[] = [];
    const link = (row: number, terms?: string[], why: 'evidence' | 'legacy' = 'evidence') => {
      if (why === 'evidence' && !this.state.facts[row]!.evidence) return;
      const keys = this.quoteLinks.get(row);
      if (!keys) return;
      for (const key of keys) {
        if (hints.some((h) => h.key === key) || !this.passages.items.some((p) => p.key === key)) continue;
        hints.push({ key, why, terms, ...(keys.length > 1 ? { together: keys } : {}) });
      }
    };
    const rare = new Map([...q].filter(([g]) => !this.plotTerms.has(g)));
    if (rare.size) {
      const scores = this.passages.score(rare);
      let best = -1;
      let matches = 0;
      for (const [i, hit] of scores.entries()) {
        if (!hit.score) continue;
        matches++;
        if (best < 0 || hit.score > scores[best]!.score) best = i;
      }
      if (best >= 0 && (matches === 1 || scores[best]!.terms.length >= 2)) {
        hints.push({ key: this.passages.items[best]!.key, why: 'literal', terms: scores[best]!.terms });
      }
    }

    const selected = new Set(selectedFacts.map((p) => p.key));
    const ranked = this.facts.score(q).map((hit, i) => ({ ...hit, i }))
      .filter(({ score, i }) => score > 0 && selected.has(this.facts.items[i]!.key))
      .sort((a, b) => b.score - a.score);
    for (const hit of ranked.slice(0, 2)) {
      if (hit.score < ranked[0]!.score * 0.35) break;
      link(this.facts.items[hit.i]!.order, hit.terms);
    }
    // 人物认知和存疑的旧记录也能定位原文，但绝不因此晋升为客观事实。
    const viewpoint = this.perspectives.score(q).map((hit, i) => ({ ...hit, item: this.perspectives.items[i]! }))
      .filter((hit) => hit.terms.length >= 2).sort((a, b) => b.score - a.score)[0];
    if (viewpoint) link(viewpoint.item.order, viewpoint.terms);
    // 补选的事实可能和作者使用的词完全不重叠。只从该条的原场次取原文。
    const extra = new Set(selectedFacts.filter((p) => p.why === 'pinned').slice(0, 3).map((p) => p.key));
    const detail = rareDetail(this.state, this.facts.items, authorText);
    if (detail) extra.add(detail.key);
    for (const key of extra) {
      const item = this.facts.items.find((f) => f.key === key);
      if (!item) continue;
      const fact = this.state.facts[item.order]!;
      if (fact.evidence) {
        link(item.order);
        continue;
      }
      const chunks = this.passages.items.filter((c) => c.key.startsWith('P' + fact.scene + '-'));
      // 旧书没有引文，按事实内容在同一场内找最接近的一段。只有名字相同不够。
      const scores = new Index(chunks, this.keep).score(this.query([{ text: item.text, weight: 1 }]));
      const passage = chunks.map((chunk, i) => ({ chunk, ...scores[i]! })).filter((x) => x.terms.length >= 2)
        .sort((a, b) => b.score - a.score)[0]?.chunk;
      if (passage && !hints.some((h) => h.key === passage.key)) hints.push({ key: passage.key, why: 'evidence' });
    }
    // 只查本次选中的旧卡，整条记录在本场只能出现一次。把段落交给读者，不回填出处或修改事实。
    let recovered = 0;
    for (const hit of ranked) {
      if (hit.score < ranked[0]!.score * 0.35 || recovered >= 2) break;
      const item = this.facts.items[hit.i]!;
      if (this.state.facts[item.order]!.evidence || extra.has(item.key)) continue;
      const before = hints.length;
      link(item.order, hit.terms, 'legacy');
      if (hints.length > before) recovered++;
    }
    return hints;
  }

  static async load(book: Book, state: State, o: MemoryOptions = {}): Promise<Memory> {
    const cfg = await book.config();
    const lang = cfg.language ?? 'zh';
    const en = lang === 'en';
    const sceneLabel = (n: number) => en ? 'Scene ' + n + ': ' : '第' + n + '场：';
    const characters = state.characters.map((c) => ({
      key: c.name, line: en ? '- ' + [c.name, c.aliases?.length ? 'aka ' + c.aliases.join(', ') : '', c.traits, c.status].filter(Boolean).join(' | ') : characterLine(c), text: [c.name, ...(c.aliases ?? []), c.traits, c.status].join(' '), order: c.lastScene * 10_000 + c.firstScene,
    }));
    const threads = state.hooks.map((h) => {
      const note = progressText(h, lang);
      const status = note ? (en ? ' | ' : '｜') + note : (h.status === 'resolved' ? (en ? ' | legacy answer, unverified' : '｜旧记录，答案待核实') : '');
      const line = en ? '- ' + h.id + ' (scene ' + h.opened + ') ' + h.text : hookLine(h);
      return { key: h.id, line: line + status, text: [h.text, h.evidence ?? '', note].join(' '), order: h.opened * 10_000 + Number(h.id.slice(1)) };
    });
    const hooks = threads.filter((_, i) => state.hooks[i]!.status === 'open');
    const verifiedIds = new Set(state.hooks.filter((h) => h.events?.length).map((h) => h.id));
    const closedHooks = threads.flatMap((h, i) => state.hooks[i]!.status === 'resolved'
      ? [{ ...h, order: state.hooks[i]!.resolved ?? 0 }] : []);
    const facts: Candidate[] = [];
    const perspectives: Candidate[] = [];
    const previous: Candidate[] = [];
    const replacements = replacedFacts(state);
    const revisions = new Map(state.scenes.map((s) => [s.index, s.revision ?? s.createdAt]));
    for (const [i, f] of state.facts.entries()) {
      if (f.origin && (f.origin.scene !== f.scene || (revisions.has(f.scene) && revisions.get(f.scene) !== f.origin.revision))) continue;
      const key = 'F' + i;
      const text = [f.holder, f.text, f.evidence].filter(Boolean).join(' ');
      const label = en ? ' (scene ' + f.scene + ')' : '（第 ' + f.scene + ' 场）';
      const old = replacements.get(i);
      const item = { key, text, order: i, ...(old ? { history: old.map((v) => v.text) } : {}) };
      const note = en && old ? ' (replaces scene ' + old.slice(0, 3).map((v) => v.scene).reverse().join(', ') + ')' : old ? '（替代第' + old.slice(0, 3).map((v) => v.scene).reverse().join('、') + '场旧记录）' : '';
      if (currentWorld(f)) facts.push({ ...item, line: '- ' + f.text + (o.factScenes ? label : '') + note });
      else if (!f.until || o.factScenes) perspectives.push({ ...item, line: '- ' + factLabel(f, lang) + (en ? ': ' : '：') + f.text + label + note });
      if (!f.until) previous.push({ ...item, line: key + (en ? ' Scene ' + f.scene + ' ' : ' 第' + f.scene + '场 ') + factLabel(f, lang) + (en ? ': ' : '：') + f.text });
    }
    // 被推翻的答案和过期状态可能还出现在旧摘要、旧因果里，不能再次当成无条件有效的资料。
    const { expired, withdrawn, corrections } = storyCorrections(state);
    const present = (at: Origin, quote: string) => {
      const scene = state.scenes[at.scene - 1];
      return scene && scene.index === at.scene && sceneRevision(scene) === at.revision && at.end - at.start === quote.length;
    };
    const outcomes: Candidate[] = [
      ...state.scenes.flatMap((s) => (s.changes ?? []).flatMap((c, i) =>
        withdrawn.has('C' + s.index + '-' + i) || c.causeAt.scene > s.index || c.effectAt.scene !== s.index
        || !present(c.causeAt, c.cause) || !present(c.effectAt, c.effect) ? [] : [{
          key: 'C' + s.index + '-' + i, order: s.index, text: c.cause + ' ' + c.effect, change: c,
          line: sceneLabel(c.causeAt.scene) + clip(c.cause, en ? 110 : 65) + ' → '
            + (c.causeAt.scene === s.index ? '' : sceneLabel(s.index)) + clip(c.effect, en ? 120 : 80),
        }])),
      ...closedHooks.filter((h) => verifiedIds.has(h.key)).map((h) => ({ ...h, line: (en ? 'Answered in scene ' + h.order + ': ' : '第' + h.order + '场已解：') + h.line })),
    ];
    const excerpts = new Map<number, NonNullable<ReturnType<typeof unansweredExcerpt>>>();
    const questions = new Map<number, string>();
    const passages: Candidate[] = [];
    const quoteLinks = new Map<number, string[]>();
    if (o.passages) {
      const cast = state.characters.map(formsOf);
      const byScene = new Map<number, number[]>();
      for (const [i, fact] of state.facts.entries()) {
        if (!fact.evidence && (fact.origin || fact.text.replace(/\s/gu, '').length < 4)) continue;
        const rows = byScene.get(fact.scene) ?? [];
        rows.push(i);
        byScene.set(fact.scene, rows);
      }
      // 切块会整理段间空白。保留标点和数字，以免把意思不同的两段也当成重复。
      const skips = [o.skipText ?? []].flat().map((s) => s.replace(/\s+/gu, ''));
      for (const s of state.scenes) {
        if (o.passagesBefore !== undefined && s.index >= o.passagesBefore) break;
        const raw = await book.sceneText(s.index);
        if (!sameSceneText(s, raw)) throw new ChangedScene(s.index);
        // 旧书也按本次读到的正文复查，避免错误摘要又把提问变成了已经确认的消息。
        const excerpt = unansweredExcerpt(raw, s.summary, cast);
        if (excerpt) excerpts.set(s.index, excerpt);
        const question = questionOnlyExcerpt(raw, s.summary);
        if (question) questions.set(s.index, question);
        const chunks = chunkParagraphs(raw.trim());
        const continued = continuationNotes(raw, chunks);
        const rows = byScene.get(s.index);
        const updates = corrections.get(s.index);
        const warnings = rows || updates
          ? indexQuotes(state, rows ?? [], s.index, s.revision ?? s.createdAt, raw, chunks, quoteLinks, updates ?? []) : undefined;
        chunks.forEach((chunk, k) => {
          const passage = chunk.replace(/\s+/gu, '');
          if (skips.some((shown) => shown.includes(passage))) return;
          // 每一块都不超过 PASSAGE_MAX（见 chunkParagraphs），整块放进提示词：按整块打分，就不能只给模型看前半截
          const key = 'P' + s.index + '-' + (k + 1);
          const update = warnings?.get(key);
          const note = en && update ? '(record ' + (update.retracted ? 'retracted' : 'changed') + ' in scene ' + update.at + ') ' : update ? '（本段有记录在第' + update.at + '场' + (update.retracted ? '被推翻' : '已变更') + '）' : '';
          passages.push({ key, line: (en ? sceneLabel(s.index) : '第 ' + s.index + ' 场：') + note + (continued[k] ?? '') + chunk, text: chunk, order: s.index * 10_000 + k });
        });
      }
    }
    const aliases = aliasGroups(state);
    const entities = (state.entityLinks ?? []).map((e, i) => ({
      key: e.id + '/' + i, line: en ? e.type + ' ' + e.name + ', also called ' + e.alias : (e.type === 'place' ? '地点 ' : '物件 ') + e.name + '，也称 ' + e.alias,
      text: e.name + ' ' + e.alias, order: e.origin.scene,
    }));
    const keep = nameBigrams([...state.characters.flatMap((c) => [c.name, ...(c.aliases ?? [])]), ...aliases.flat()]);
    const summaries = state.scenes.map((s) => {
      const later = expired.get(s.index);
      const pending = excerpts.get(s.index);
      const summary = pending?.excerpt ?? questions.get(s.index) ?? s.summary;
      const warning = en && later ? ' (revised in scene ' + later + ')' : later ? '（部分结论已在第' + later + '场改变，以新证据为准）' : '';
      return { key: 'S' + s.index, line: (en ? 'Scene ' + s.index + warning + ': ' : '第 ' + s.index + ' 场' + warning + '：') + summary, text: summary, order: s.index,
        ...(pending && { unanswered: pending }) };
    });
    const plotTerms = new Set([...characters, ...hooks, ...facts, ...entities, ...summaries].flatMap((c) => searchTerms(c.text, keep)));
    const relations = cfg.relations ? relationItems(state, o.omitAuthored ? [] : authoredLines(await book.controlDoc('relations')), en) : [];
    const index = (items: Candidate[]) => new Index(items, keep);
    const changes = outcomes.filter((c) => c.key.startsWith('C')).map((c) => ({ ...c, line: c.key + ' ' + c.line }));
    return new Memory(
      state, index(characters), index(hooks), index(facts), index(perspectives), index(outcomes), index(changes),
      index(closedHooks), index(previous), index(entities), aliases, index(summaries), index(passages), quoteLinks,
      index(relations), relations, plotTerms, cfg.retrieval, keep, lang,
    );
  }
}

/**
 * 把一场按段落拼成大约 100–200 字的块；对话常常一句一段，单独检索太碎。
 * 每一块都不超过 PASSAGE_MAX：块是整块放进提示词的，超长的块截掉的尾巴可能正好是找它回来的那一句。
 */
export function chunkParagraphs(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (const p of text.split('\n').map((x) => x.trim()).filter(Boolean).flatMap((x) => splitAtSentences(x, PASSAGE_MAX))) {
    if (cur && cur.length + 1 + p.length > PASSAGE_MAX) { out.push(cur); cur = ''; }
    cur = cur ? `${cur}\n${p}` : p;
    if (cur.length >= PASSAGE_MIN) { out.push(cur); cur = ''; }
  }
  if (cur) {
    // 结尾剩下很短的一截：并进上一块放得下就并，放不下就自己一块
    const last = out.at(-1);
    if (last !== undefined && cur.length < PASSAGE_MIN / 2 && last.length + 1 + cur.length <= PASSAGE_MAX) out[out.length - 1] = `${last}\n${cur}`;
    else out.push(cur);
  }
  return out;
}

/**
 * 哪一场开始的原文已经在【最近的原文】里（从最后一场往前数，直到凑够 recentChars 字）。
 * 这些场次的段落不再作为“相关原文”重复放进去。
 */
export function recentStart(state: State, recentChars: number): number {
  let total = 0;
  for (let k = state.scenes.length - 1; k >= 0; k--) {
    total += state.scenes[k]!.chars;
    if (total >= recentChars) return state.scenes[k]!.index;
  }
  return state.scenes[0]?.index ?? 1;
}
