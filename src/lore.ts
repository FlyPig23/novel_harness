/**
 * 词条：作者在 lore.md 里写定的专业词、自造词和情境该怎么写。全部是纯函数，不调用模型。
 *
 * 为什么由作者写、由代码放进提示词：小模型不知道自己不懂。评测里的常识错（低温高湿加速陈化、受潮绿茶长“金花”）
 * 都写得很笃定，一致性检查也放行；让它自己判断哪个词不懂、自己写释义，只会把错写得更像真的。
 * 所以释义只认作者写的，什么时候给模型看由代码按触发词决定，写出来对不对也由代码按“不能同段出现”把关。
 *
 * 一条词条的写法：
 *   ## 老丛水仙
 *   触发：老枞水仙、水仙茶
 *   写法：武夷岩茶，焙火后干仓存放，隔一两年复焙一次。
 *   不能同段出现：湿仓、菌群
 * 名称本身也是触发词。“## 情境：看账本”这样的是情境词条，名称不当触发词，只按“触发”里写的词找。
 */
import { clip, clipWhole, longestCopy } from './text.js';

/** 一条词条的写法最多用这么多字 */
export const LORE_TEXT_MAX = 150;
const NAME_MAX = 20;

export interface LoreEntry {
  /** 放进提示词的名称（情境词条去掉了“情境：”） */
  name: string;
  /** 原样出现就算提到了这条词条；至少两个字 */
  triggers: string[];
  /** 作者写定的写法 */
  text: string;
  /** 不能和触发词写在同一段的词 */
  avoid: string[];
}

export interface Lore {
  entries: LoreEntry[];
  /** 解析时发现的问题，给作者看 */
  problems: string[];
}

const HEADING = /^#{2,}\s*(.+?)\s*#*$/;
const FIELD = /^[-*·•]?\s*(触发词?|别名|写法|不能同段(?:出现)?)\s*[：:]\s*(.*)$/;
const SITUATION = /^情境\s*[：:]\s*/;
const chars = (s: string) => [...s].length;
const listOf = (s: string) => s.split(/[、，,；;\n]/).map((x) => x.trim().replace(/^[“"‘「]|[”"’」。]$/g, '').trim()).filter(Boolean);
const low = (s: string) => s.toLowerCase();

/** 解析 lore.md。格式不对的地方不报错，记在 problems 里，其余的照常用。 */
export function parseLore(doc: string): Lore {
  const problems: string[] = [];
  const raw: { name: string; situation: boolean; triggers: string[]; text: string[]; avoid: string[] }[] = [];
  let field: 'triggers' | 'text' | 'avoid' = 'text';
  let stray = false;
  for (const line of doc.split(/\r?\n/).map((l) => l.trim())) {
    if (!line || /^#(?!#)/.test(line)) continue;
    const h = HEADING.exec(line);
    if (h) {
      const full = h[1]!;
      raw.push({ name: full.replace(SITUATION, '').trim(), situation: SITUATION.test(full), triggers: [], text: [], avoid: [] });
      field = 'text';
      continue;
    }
    const cur = raw.at(-1);
    if (!cur) { stray = true; continue; }
    const f = FIELD.exec(line);
    const value = f ? f[2]! : line;
    if (f) field = f[1]!.startsWith('写法') ? 'text' : f[1]!.startsWith('不能') ? 'avoid' : 'triggers';
    if (!value) continue;
    if (field === 'text') cur.text.push(value);
    else cur[field].push(...listOf(value));
  }
  if (stray) problems.push(raw.length ? '第一条词条前面的文字没有用：每条词条要以“## 名称”开头' : '没有找到词条：每条词条要以“## 名称”开头，下面写“触发：”“写法：”');

  const entries: LoreEntry[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (!r.name) { problems.push('有一条词条没有名称，没有用'); continue; }
    const name = chars(r.name) > NAME_MAX ? [...r.name].slice(0, NAME_MAX).join('') : r.name;
    if (seen.has(name)) { problems.push(`有两条“${name}”，后一条没有用`); continue; }
    seen.add(name);
    const full = r.text.join('').trim();
    if (!full) { problems.push(`“${name}”没有写法，不会用`); continue; }
    const text = clipWhole(full, LORE_TEXT_MAX);
    if (text.length < full.length) problems.push(`“${name}”的写法有 ${full.length} 字，超过 ${LORE_TEXT_MAX} 字，只用到“${text.slice(-10)}”为止`);

    // 单字的触发词不用：“石”会被“石头”“石阶”触发
    const all = [...(r.situation ? [] : [r.name]), ...r.triggers];
    const short = [...new Set(all.filter((t) => chars(t) < 2))];
    const shortNote = short.length ? `${short.map((t) => `“${t}”`).join('、')}只有一个字，太容易误中` : '';
    const triggers = [...new Set(all.filter((t) => chars(t) >= 2))];
    if (!triggers.length) {
      problems.push(`“${name}”没有能用的触发词${shortNote ? `（${shortNote}）` : ''}，不会用：${r.situation ? '情境词条要在“触发：”里写出会提到它的词' : '在“触发：”里写两个字以上的叫法'}`);
      continue;
    }
    if (short.length) problems.push(`“${name}”的触发词${shortNote}，没有用`);

    const avoid: string[] = [];
    for (const a of new Set(r.avoid)) {
      if (chars(a) < 2) problems.push(`“${name}”的不能同段出现里，“${a}”只有一个字，太容易误中，没有用`);
      // 这个词就在触发词里面：每次提到这条词条都会算冲突
      else if (triggers.some((t) => low(t).includes(low(a)))) problems.push(`“${name}”的不能同段出现里，“${a}”就在触发词里，每次都会算冲突，没有用`);
      // 写法里自己就用了这个词（“不进湿仓”）：模型照着写法写就会算冲突，重写提示又让它照写法写，改不出来
      else if (low(text).includes(low(a))) problems.push(`“${name}”的不能同段出现里，“${a}”在写法里也用了，模型照着写法写就会算冲突，没有用：写法里换个说法`);
      else avoid.push(a);
    }
    entries.push({ name, triggers, text, avoid });
  }
  return { entries, problems };
}

export interface LoreHit {
  name: string;
  /** 在文字里找到的那个触发词 */
  trigger: string;
  /** 在第几份文字里找到的（越小越优先） */
  source: number;
}

/**
 * 哪些词条被提到了。sources 按优先级排：在前面的文字里提到的排前面，同一份文字里先提到的排前面。
 * 触发词原样出现才算（不分大小写），不走检索：按两字片段找的话，“水仙”会被不相干的词带出来。
 */
export function matchLore(entries: LoreEntry[], sources: string[]): LoreHit[] {
  const texts = sources.map(low);
  const hits: (LoreHit & { pos: number; order: number })[] = [];
  entries.forEach((e, order) => {
    for (const [source, text] of texts.entries()) {
      let best: { trigger: string; pos: number } | undefined;
      for (const t of e.triggers) {
        const pos = text.indexOf(low(t));
        if (pos >= 0 && (!best || pos < best.pos)) best = { trigger: t, pos };
      }
      if (best) { hits.push({ name: e.name, trigger: best.trigger, source, pos: best.pos, order }); break; }
    }
  });
  hits.sort((a, b) => a.source - b.source || a.pos - b.pos || a.order - b.order);
  return hits.map(({ name, trigger, source }) => ({ name, trigger, source }));
}

/** 放进提示词的一行。文字里用的是别的叫法时注明，模型才知道说的是同一个东西 */
export const loreLine = (e: LoreEntry, trigger = e.name): string =>
  `- ${e.name}${low(trigger) !== low(e.name) ? `（也写作“${trigger}”）` : ''}：${e.text}`;

export interface LoreSection {
  /** 放进提示词的文字，没有就是空的 */
  text: string;
  /** 提到的词条全部放进去有多少字 */
  allChars: number;
  used: LoreHit[];
  /** 提到了、但超出上限没放进去的 */
  cut: LoreHit[];
}

/** 按提到的先后把词条放进 max 字以内；一条放不下就试下一条，短一点的也许还放得下。 */
export function loreSection(entries: LoreEntry[], sources: string[], max: number): LoreSection {
  const byName = new Map(entries.map((e) => [e.name, e]));
  const lines: string[] = [];
  const used: LoreHit[] = [];
  const cut: LoreHit[] = [];
  let n = 0;
  let allChars = 0;
  for (const h of matchLore(entries, sources)) {
    const line = loreLine(byName.get(h.name)!, h.trigger);
    allChars += line.length + 1;
    if (n + line.length + 1 > max) { cut.push(h); continue; }
    lines.push(line);
    used.push(h);
    n += line.length + 1;
  }
  return { text: lines.join('\n'), allChars: Math.max(0, allChars - 1), used, cut };
}

export interface LoreConflict {
  name: string;
  trigger: string;
  /** 和它写在同一段的、不该出现的词 */
  term: string;
  /** 出问题的那一段里，这个词前后的一小截 */
  snippet: string;
}

/**
 * 同一段里既有某条词条的触发词、又有它“不能同段出现”的词，就算冲突。
 * 按段查，不按句查：评测里“金花”和“毛峰”分在同一段的两句里。只看有没有同时出现，不判断句子的意思，
 * 所以“老丛水仙不进湿仓”这样写对的句子也会算：词条是作者定的规矩，宁可重写一次。
 * 同一条词条的同一个词只报一次。
 */
export function loreConflicts(entries: LoreEntry[], text: string): LoreConflict[] {
  const out: LoreConflict[] = [];
  const seen = new Set<string>();
  const checked = entries.filter((e) => e.avoid.length);
  if (!checked.length) return out;
  for (const para of text.split(/\n+/)) {
    const p = low(para);
    for (const e of checked) {
      const trigger = e.triggers.find((t) => p.includes(low(t)));
      if (!trigger) continue;
      for (const term of e.avoid) {
        const at = p.indexOf(low(term));
        const key = `${e.name}\u0000${term}`;
        if (at < 0 || seen.has(key)) continue;
        seen.add(key);
        out.push({ name: e.name, trigger, term, snippet: para.slice(Math.max(0, at - 12), at + term.length + 12).trim() });
      }
    }
  }
  return out;
}

/** 方向或当前重点明确要求同写的情节可放行。作者写出的禁令仍要在规划和正文里检查。 */
export function requestedLorePairs(entries: LoreEntry[], directions: string): LoreConflict[] {
  const allowed = new Map<string, LoreConflict>();
  const forbidden = new Set<string>();
  const prohibition = /不要|不能|不可|不许|不准|不得|不应|不该|绝不|禁止|严禁|避免|切忌|务必别|千万别|勿|别(?:再|把|将|让|写|用|提|放|出现|描写|安排)/;
  for (const sentence of directions.split(/[。！？!?；;\r\n]+/)) {
    const negativeClauses = sentence.split(/[，,]/).filter((part) => prohibition.test(part)).map(low);
    for (const hit of loreConflicts(entries, sentence)) {
      const key = `${hit.name}\u0000${hit.term}`;
      const disallowed = negativeClauses.some((part) => part.includes(low(hit.term)) || part.includes(low(hit.trigger))
        || /同段|同一段|同时出现|写在一起|放在一起|这样写/.test(part));
      if (disallowed) forbidden.add(key);
      else if (!allowed.has(key)) allowed.set(key, hit);
    }
  }
  return [...allowed].filter(([key]) => !forbidden.has(key)).map(([, hit]) => hit);
}

/** 正文里照抄词条写法的最长一段（去掉标点和空白后比较）。词条是给模型参考的，整句搬进小说就成了说明文。 */
export function loreCopied(entries: LoreEntry[], names: string[], text: string): string {
  const shown = new Set(names);
  let best = '';
  for (const e of entries) {
    if (!shown.has(e.name)) continue;
    const c = longestCopy(text, e.text);
    if (c.length > best.length) best = c;
  }
  return best;
}

/** 重写、重新规划时告诉模型哪里和词条不符：点出两个词，附上作者的写法 */
export function conflictNote(entries: LoreEntry[], conflicts: LoreConflict[], max: number): string {
  const byName = new Map(entries.map((e) => [e.name, e]));
  const names = [...new Set(conflicts.map((c) => c.name))];
  const parts = names.map((name) => {
    const mine = conflicts.filter((c) => c.name === name);
    const said = mine[0]!.trigger;
    return `“${said}”不能和${mine.map((c) => `“${c.term}”`).join('、')}写在同一段，按词条写：${clip(byName.get(name)?.text ?? '', 80)}`;
  });
  return clip(parts.join('；'), max);
}

export const conflictSummary = (conflicts: LoreConflict[]): string =>
  conflicts.map((c) => `“${c.trigger}”和“${c.term}”`).join('、');
