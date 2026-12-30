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
import { clip, clipWhole, longestCopy, sliceWhole } from './text.js';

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

/**
 * “## 名称”“### 名称 ##”这样的标题行（已经去掉两头空白）里的名称；不是标题返回 null。
 * 用下标找，不用正则：/^#{2,}\s*(.+?)\s*#*$/ 碰到名称中间一长串空白或 # 的行，每多看一个字都要把那一串重扫一遍，
 * 几万字的一行要卡几秒到几十秒，而词条每次打开页面、每写一场都要解析。
 * 名称中间的 # 和空白是名称的一部分（“C# 入门”），只去掉两头的。
 */
function headingOf(line: string): string | null {
  if (!line.startsWith('##')) return null;
  let start = 2;
  while (line[start] === '#') start++;
  let end = line.length;
  while (end > start && line[end - 1] === '#') end--;
  const name = line.slice(start, end).trim();
  // 名称中间夹着单独的回车符或行分隔符：和以前一样不算标题
  return /[\r\u2028\u2029]/.test(name) ? null : name;
}
const FIELD = /^[-*·•]?\s*(触发词?|别名|写法|不能同段(?:出现)?|triggers?|aliases|description|avoid)\s*[：:]\s*(.*)$/i;
const SITUATION = /^(?:情境|scenario)\s*[：:]\s*/i;
const chars = (s: string) => [...s].length;
const listOf = (s: string) => s.split(/[、，,；;\n]/).map((x) => x.trim().replace(/^[“"‘「]|[”"’」。]$/g, '').trim()).filter(Boolean);
const low = (s: string) => s.toLowerCase();

// Do not trigger "key" on "monkey" or a character named "Ann" on "Joanna".
function termPosition(text: string, term: string) {
  const word = low(term);
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    const left = /^[a-z]/.test(word) && /[a-z]/.test(text[at - 1] ?? '');
    const right = /[a-z]$/.test(word) && /[a-z]/.test(text[at + word.length] ?? '');
    if (!left && !right) return at;
  }
  return -1;
}

/** 解析 lore.md。格式不对的地方不报错，记在 problems 里，其余的照常用。 */
export function parseLore(doc: string): Lore {
  const problems: string[] = [];
  const raw: { name: string; situation: boolean; triggers: string[]; text: string[]; avoid: string[] }[] = [];
  let field: 'triggers' | 'text' | 'avoid' = 'text';
  let stray = false;
  for (const line of doc.split(/\r?\n/).map((l) => l.trim())) {
    if (!line || /^#(?!#)/.test(line)) continue;
    const full = headingOf(line);
    if (full !== null) {
      raw.push({ name: full.replace(SITUATION, '').trim(), situation: SITUATION.test(full), triggers: [], text: [], avoid: [] });
      field = 'text';
      continue;
    }
    const cur = raw.at(-1);
    if (!cur) { stray = true; continue; }
    const f = FIELD.exec(line);
    const value = f ? f[2]! : line;
    if (f) field = /^(?:写法|description)/i.test(f[1]!) ? 'text' : /^(?:不能|avoid)/i.test(f[1]!) ? 'avoid' : 'triggers';
    if (!value) continue;
    if (field === 'text') cur.text.push(value);
    // 一个一个放：把一行里的词当参数展开，十几万个词会超出调用栈
    else for (const item of listOf(value)) cur[field].push(item);
  }
  if (stray) problems.push(raw.length ? '第一条词条前面的文字没有用：每条词条要以“## 名称”开头' : '没有找到词条：每条词条要以“## 名称”开头，下面写“触发：”“写法：”');

  const entries: LoreEntry[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (!r.name) { problems.push('有一条词条没有名称，没有用'); continue; }
    const name = chars(r.name) > NAME_MAX ? [...r.name].slice(0, NAME_MAX).join('') : r.name;
    if (seen.has(name)) { problems.push(`有两条“${name}”，后一条没有用`); continue; }
    const full = r.text.join(/[A-Za-z]/.test(r.name) ? ' ' : '').trim();
    if (!full) { problems.push(`“${name}”没有写法，不会用`); continue; }
    const text = clipWhole(full, LORE_TEXT_MAX);
    if (text.length < full.length) problems.push(`“${name}”的写法有 ${full.length} 字，超过 ${LORE_TEXT_MAX} 字，只用到“${sliceWhole(text, Math.max(0, text.length - 10))}”为止`);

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
      else if (triggers.some((t) => termPosition(low(t), a) >= 0)) problems.push(`“${name}”的不能同段出现里，“${a}”就在触发词里，每次都会算冲突，没有用`);
      // 写法里自己就用了这个词（“不进湿仓”）：模型照着写法写就会算冲突，重写提示又让它照写法写，改不出来
      else if (termPosition(low(text), a) >= 0) problems.push(`“${name}”的不能同段出现里，“${a}”在写法里也用了，模型照着写法写就会算冲突，没有用：写法里换个说法`);
      else avoid.push(a);
    }
    // 真的用上了才占名字：前一条没有写法或没有触发词时，后面同名的、写全了的那一条照常用
    seen.add(name);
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
        const pos = termPosition(text, t);
        if (pos >= 0 && (!best || pos < best.pos)) best = { trigger: t, pos };
      }
      if (best) { hits.push({ name: e.name, trigger: best.trigger, source, pos: best.pos, order }); break; }
    }
  });
  hits.sort((a, b) => a.source - b.source || a.pos - b.pos || a.order - b.order);
  return hits.map(({ name, trigger, source }) => ({ name, trigger, source }));
}

/** 放进提示词的一行。文字里用的是别的叫法时注明，模型才知道说的是同一个东西 */
export const loreLine = (e: LoreEntry, trigger = e.name, language: 'zh' | 'en' = 'zh'): string =>
  language === 'en' ? '- ' + e.name + (low(trigger) !== low(e.name) ? ' (also called ' + trigger + ')' : '') + ': ' + e.text :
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
export function loreSection(entries: LoreEntry[], sources: string[], max: number, language: 'zh' | 'en' = 'zh'): LoreSection {
  const byName = new Map(entries.map((e) => [e.name, e]));
  const lines: string[] = [];
  const used: LoreHit[] = [];
  const cut: LoreHit[] = [];
  let n = 0;
  let allChars = 0;
  for (const h of matchLore(entries, sources)) {
    const line = loreLine(byName.get(h.name)!, h.trigger, language);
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
      const trigger = e.triggers.find((t) => termPosition(p, t) >= 0);
      if (!trigger) continue;
      for (const term of e.avoid) {
        const at = termPosition(p, term);
        const key = `${e.name}\u0000${term}`;
        if (at < 0 || seen.has(key)) continue;
        seen.add(key);
        out.push({ name: e.name, trigger, term, snippet: sliceWhole(para, Math.max(0, at - 12), at + term.length + 12).trim() });
      }
    }
  }
  return out;
}

/**
 * 否定的分句管的是别的分句。方向分几行写时每一行是一个分句（换行换成了“，”），禁令和它禁的那件事常常不在同一行。
 * 只认两种明白的写法，认宽了，同一行里人物的话（“沈知秋说这个不能动”“说不能放在楼梯下面”）会被当成作者的禁令：
 * - AHEAD：指着后面说的，“以下情节不要出现：”“这一场别写下面这些”“下面的不能写”“不要出现：”。只管它后面的分句：
 *   前面已经写完的那件事不归它管（“陆衡想把老丛水仙挪进湿仓，沈知秋不同意，这一场不要写：，- 二叔”里要的是前面那件事）。
 *   “以下”前面是数目或量词的是“不到”的意思（“十度以下不能开仓”“三成以下”），不是指后面。
 * - BARE：整个分句从头到尾只是一句禁令，“这个绝对不要”“以上都不要写”“千万别”“上一条不要写”“不要出现这样的情节”。
 *   它指的是哪一句说不准，前后都管。依次是：列表符号或括号，“这一场”，“有几件事”，指别处的词（这个、这段、上一条、这种情节……），
 *   都、也，绝对、千万，否定词，再、让，这么、这样，动词，指别处的宾语（这样的情节、下面的事……），语气词。
 *   中间夹了别的话就不算（“不要写得太长”“别让二叔出场”“这一场不要太长”都不是）：只有指着别的行说“不要”的才算。
 * 每一种都只从分句的开头或某个固定的字起往后看一遍，分句再长也不会反复回头。
 */
const AHEAD = /(?<![0-9０-９一二两三四五六七八九十百千万半几度岁成米斤元级层倍])以下|下列|如下|(?:^|写|出现|用)下面|[：:]\s*$/;
const BARE = new RegExp(
  '^[\\s\\-*·•\\d.、)）(（]*'
  + '(?:(?:这一场|这场|这次|这一章|本场)(?:里|中)?)?'
  + '(?:(?:有\\s*)?(?:[几两三四五六七八九十]|\\d{1,3})\\s*(?:件事情?|个情节|种情况|点|条|处))?'
  + '(?:这个|这些|这样|这种|这类|这段|这条|这句|这几[条件句段点个]|那些|那样|以上|上面|上述|上一[条句段行个点]|前一[条句段行个点]|前面|的|情节|事情?|内容|东西|桥段|场面|写法|安排)*'
  + '[都也]*(?:绝对|千万|一定|务必|请|可)*'
  + '(?:不要|不能|不可|不许|不准|不得|禁止|严禁|别)(?:再|让)?(?:这么|这样|那么|那样)?(?:写|出现|有|用|提|安排|发生)?'
  + '(?:(?:这样|这种|这类|这些|这个|这段|这几[条件句段点个]|以上|上面|上述|下面|以下)的?(?:情节|事情?|内容|东西|桥段|场面|写法|安排)?(?:发生|出现)?)?'
  + '[了的啊吧呀哦\\s）)]*$',
);

/**
 * 方向或当前重点明确要求同写的情节可放行。作者写出的禁令仍要在规划和正文里检查。
 * authored：辅助创作时作者自己的原稿。那是小说正文，不是给模型的话：和查正文一样按段看，
 * 同一段里写在一起的就放行，里面的“不要”“不能”是人物的话，不当成禁令。方向或当前重点里禁止的，原稿里有也照查。
 */
export function requestedLorePairs(entries: LoreEntry[], directions: string, authored = ''): LoreConflict[] {
  const allowed = new Map<string, LoreConflict>();
  const forbidden = new Set<string>();
  const englishBan = /\b(?:do not|don['’]t|shouldn['’]t|mustn['’]t|must not|should not|cannot|can['’]t|never|avoid|forbid|forbidden|without|no|keep\b[^.!?\n]{0,120}\b(?:away from|separate from|apart)|leave out|exclude)\b/;
  const englishTogether = /\b(?:same paragraph|together|co[- ]?occur|either of them|the following|these two|like this)\b/;
  const prohibition = /不要|不能|不可|不许|不准|不得|不应|不该|绝不|禁止|严禁|避免|切忌|务必别|千万别|勿|别(?:再|把|将|让|写|用|提|放|出现|描写|安排)/;
  for (const sentence of directions.split(/[。！？!?；;\r\n]+|\.(?=\s|$)/)) {
    const parts = sentence.split(/[，,]/).map(low);
    const negativeClauses = parts.map((part, at) => ({ part, at })).filter(({ part }) => prohibition.test(part) || englishBan.test(part));
    for (const hit of loreConflicts(entries, sentence)) {
      const key = `${hit.name}\u0000${hit.term}`;
      const term = low(hit.term);
      const trigger = low(hit.trigger);
      // 这一对里的词最后出现在第几个分句：指着后面说的禁令（AHEAD）只在它后面还有这两个词时才管得到这一对
      let last = -1;
      if (negativeClauses.length) parts.forEach((part, at) => { if (part.includes(term) || part.includes(trigger)) last = at; });
      const disallowed = negativeClauses.some(({ part, at }) => part.includes(term) || part.includes(trigger)
        || englishTogether.test(part) || /同段|同一段|同时出现|写在一起|放在一起|这样写/.test(part) || BARE.test(part) || (at < last && AHEAD.test(part)));
      if (disallowed) forbidden.add(key);
      else if (!allowed.has(key)) allowed.set(key, hit);
    }
  }
  if (authored) {
    for (const hit of loreConflicts(entries, authored)) {
      const key = `${hit.name}\u0000${hit.term}`;
      if (!allowed.has(key)) allowed.set(key, hit);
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
