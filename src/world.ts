/** 正文才是证据。模型交来的是候选，每一次重放都要重新定位、核对。 */
import { z } from 'zod';
import { parseTerm } from './kin.js';
import { DREAM, WAKING, enclosing, localDream, taggedSpeech, unspokenQuote, type Span } from './narration.js';
import type { Character, Fact, Language, Origin, State } from './book.js';
import { cleanRelation, findCharacter, formsOf, sameRelation, type RelationClaim } from './relations.js';
import { clip, normalize, numbersGrounded, speechPause } from './text.js';
import { changedBinding, quantityConflict } from './bindings.js';
import {
  english, englishBelief, englishClauses, englishNegation, englishNoKnow, englishOmittedDenial,
  englishPending, englishPronoun, englishRelative, hasName, quoteMarks, shareTopic,
} from './english-evidence.js';
import { directKnowledgeTopic, englishBeliever, englishKnower, englishMismatch, englishReaction, englishRelation, englishScope, englishSubject, explicitKnowledge, namedRelativeClause, limitedKnowledge, plainPhysicalAction, topics } from './english-memory.js';

export const FactKindSchema = z.enum(['world', 'claim', 'belief', 'dream', 'knows', 'unaware', 'uncertain']);
export type FactKind = z.infer<typeof FactKindSchema>;

export const ClaimSchema = z.object({ text: z.string(), evidence: z.string() });
export const FactClaimSchema = ClaimSchema.extend({
  kind: FactKindSchema.optional(),
  holder: z.string().optional(),
  /** 提取提示词中要被取代的上一条记录。只认这次实际出示过的编号。 */
  replaces: z.string().optional(),
});
export type FactClaim = z.infer<typeof FactClaimSchema>;
export type Rejection = { kind: string; text: string; reason: string; evidence?: string };
export interface Source {
  text: string;
  index: number;
  revision: string;
  /** 分块在未裁剪原稿里的起点 */
  offset: number;
  /** 跨分段时仍按整场的原文位置判断梦境与引语。 */
  spans?: Span[];
}

export const factLabels: Record<FactKind, string> = {
  world: '事实', claim: '说法', belief: '推测或信念', dream: '梦境', knows: '知情', unaware: '不知情', uncertain: '未证实',
};

export const englishFactLabels: Record<FactKind, string> = {
  world: 'Fact', claim: 'Claim', belief: 'Belief', dream: 'Dream', knows: 'Knows', unaware: 'Unaware', uncertain: 'Unconfirmed',
};

export function factLabel(f: Fact, language: Language = 'zh') {
  const kind = legacyKind(f);
  if (language === 'en') return (f.holder ? f.holder + ' · ' : '') + (kind ? englishFactLabels[kind] : 'Legacy record')
    + (f.until ? ' · Inactive from scene ' + f.until.scene : '');
  return (f.holder ? f.holder + ' · ' : '') + (kind ? factLabels[kind] : '旧记录')
    + (f.until ? ' · 第 ' + f.until.scene + ' 场起失效' : '');
}

export function currentWorld(f: Fact): boolean {
  if (f.until) return false;
  const kind = legacyKind(f);
  return !kind || kind === 'world';
}

export function locate(source: Source, quote: string, occurrence?: number): { origin: Origin; evidence: string } | undefined {
  const span = quoteSpan(source.text, quote, occurrence);
  if (!span) return;
  return {
    evidence: source.text.slice(span.start, span.end),
    origin: { scene: source.index, revision: source.revision, start: source.offset + span.start, end: source.offset + span.end },
  };
}

export function quoteSpan(text: string, quote: string, occurrence?: number) {
  const needle = quote.trim();
  if ((normalize(needle).length < 4 && !/^[A-Z][a-z]{2}$/.test(needle)) || needle.length > 280) return;
  if (english(needle)) {
    // In English, removing a space can change a statement ("now here" / "nowhere").
    // Retain word boundaries, allow only a change in the amount of whitespace.
    const compact = needle.replace(/\s+/gu, ' ');
    const line = text.replace(/\s+/gu, ' ');
    let found = 0;
    let hit: number | undefined;
    for (let i = line.indexOf(compact); i >= 0; i = line.indexOf(compact, i + 1)) {
      if (/[a-z0-9]/i.test(needle[0]!) && /[a-z0-9]/i.test(line[i - 1] ?? '')) continue;
      if (/[a-z0-9]/i.test(needle.at(-1)!) && /[a-z0-9]/i.test(line[i + compact.length] ?? '')) continue;
      if (occurrence !== undefined && found++ !== occurrence) continue;
      if (hit !== undefined) return;
      hit = i;
      if (occurrence !== undefined) break;
    }
    if (hit === undefined) return;
    if (line.length === text.length) return { start: hit, end: hit + compact.length };
    let start = 0, n = 0;
    for (let i = 0; i < text.length; i++) {
      if (/\s/u.test(text[i]!) && i && /\s/u.test(text[i - 1]!)) continue;
      if (n === hit) start = i;
      if (++n === hit + compact.length) return i + 1 - start <= 400 ? { start, end: i + 1 } : undefined;
    }
    return;
  }
  // 模型会把换行删掉。允许空白有别，但保留标点、数字、正负号和否定词。
  const compact = needle.replace(/\s+/gu, '');
  const body = text.replace(/\s+/gu, '');
  let index = body.indexOf(compact);
  if (occurrence === undefined && index !== body.lastIndexOf(compact)) return;
  for (let n = 0; n < (occurrence ?? 0) && index !== -1; n++) index = body.indexOf(compact, index + compact.length);
  if (index < 0) return;
  let start = -1;
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    if (/\s/u.test(text[i]!)) continue;
    if (n === index) start = i;
    if (++n === index + compact.length) {
      const end = i + 1;
      if (end - start > 400) return;
      return { start, end };
    }
  }
}

export function ground(source: Source, claim: { text: string; evidence: string }, kind: string, rejected: Rejection[], occurrence?: number) {
  const proof = locate(source, claim.evidence, occurrence);
  if (!numbersGrounded(claim.text, source.text) || (proof && !numbersGrounded(claim.text, proof.evidence))) {
    rejected.push({ kind, text: claim.text, reason: '数字或日期和正文对不上' });
    return;
  }
  if (!proof) {
    rejected.push({ kind, text: claim.text, reason: '给的依据在正文里找不到唯一的原句：“' + clip(claim.evidence, 30) + '”' });
  }
  return proof;
}

const UNTRUE = /说了?谎|撒了?谎|谎称|假称|捏造|编造|信以为真|传言|传闻|谣言|听说|据说|未经证实|无法证实|无人证实|没有.{0,5}证实/;
const MAYBE = /(?<![录图画肖摄影头塑偶雕])像是|看起来像|猜测?|怀疑|似乎|好像|仿佛|也许|或许|(?<![不无])可能|说不定|以为|推断|推测|推想|认定|觉得|相信/;
const HYPOTHETICAL = /如果|假如|倘若|(?<![主需重])要是|假设|(?<![十百千])万一|要不是|设想中|试想/;
const DIALOGUE = /[“「『"]|声称|告诉|自称|宣称|(?:说|(?<![知航轨车街河通隧跑山铁过味管走甬巷盲一])道|问|喊|答道)[：:，]|说起/;

/** 按原文区间辨认这一次引语。相同的话后来真说出口时有另一个位置。 */
export function unspokenEvidence(source: Source, origin: Origin, detail: string) {
  if (enclosing(source, origin)?.unspoken) return true;
  const start = origin.start - source.offset, end = origin.end - source.offset;
  const from = Math.max(0, start - 282);
  const scope = quoteMarks(source.text.slice(from, end + 282));
  for (const q of scope.matchAll(/[“「『"]([^“”「」『』"\r\n]{1,280})[”」』"]/gu)) {
    const at = from + q.index, through = at + q[0].length;
    if (at >= end || through <= start) continue;
    if (!unspokenQuote(source.text, at, through)) continue;
    const inside = normalize(q[1]!), statement = normalize(detail);
    if (start >= at && end <= through) return true;
    if (inside && statement && (inside.includes(statement) || statement.includes(inside))) return true;
  }
  return false;
}
/** 只剥掉明确用来标注名称、口令、信号含义的引号。外层台词和原文中的判断词照常检查。 */
function narrativeText(line: string) {
  return line.replace(/[“「『"][^“”「」『』"。？！!?\r\n]{1,30}[”」』"]/gu, (term: string, at: number) => {
    const before = line.slice(0, at);
    const after = line.slice(at + term.length);
    const named = /(?:字母|数字|编号|门牌号?|字样|符号|刻着|写着|标着|印着|口令|密码|暗号|代号|船名|地名|路名|地址|所谓的?|代表|意为|象征)(?:是|为|叫|[：:])?\s*$/u;
    const signal = /^(?:[与和、][“「『"][^“”「」『』"。？！\n]{1,30}[”」』"]){0,3}的(?:信号|暗号|标记|标志|手势|指令|含义|字样)/u;
    if (named.test(before) || signal.test(after) || /^(?:一词|这[几两三四]个字|是[^，。！？\n]{1,24}的(?:意思|代号|简称))/u.test(after)) {
      return term.slice(1, -1);
    }
    return term;
  });
}
const KNOW = /(?:知道|知情|知晓|明白|听[清到见]|看[清到见]|得知|认出|获悉|了解|察觉|读到|听懂|记住|看懂|亲眼目睹|发现)/;
const NO_KNOW = new RegExp('(?:不|未|没|无法|并非|尚未|没有|从未)(?:能|曾|有|会|太|得以|能夠|能够)?(?:'
  + KNOW.source + '|清楚|注意到|注意过|记得)|毫不知情|一无所知|蒙在鼓里|毫无头绪|并不知|无从得知|一无所获|听不[清见到懂]|看不[清见到懂]|认不出', 'u');
const cognition = new RegExp(NO_KNOW.source + '|' + KNOW.source, 'gu');
const NEGATION = /避免|没有|并无|没能|从未|未曾|否认|根本没|从来没|否定|不曾|不可能|并非|不是|不在|不知|毫无|无(?!论|意|比|数|穷|非|疑|奈|声|形|锡|限|聊)|未能|没(?!有)|未(?!来|婚)|不(?!(?:得不|由|禁|久|约而同|但|仅|过|料))/;

/** “将被封闭”和“将门封闭”里的“将”作用不同。只拦有明确意向、未遂或将来标记的动作。 */
const future = /打算|本想|原想|正准备|计划(?:要|将|于|明[天早晚年月日]|下个?[周月季年])|试图|企图|差一?点|险些|即将|将会|将被(?!子|单|褥|告|害人)|将于|恐将|有望|面临[^，。！？\n]{0,12}(?:风险|危险)/u;
export const prospective = new RegExp(future.source + '|(?<!never |not |n[’\x27]t )' + englishPending.source, 'iu');

/** 这些词在行动前面表示意向。它们也可能是原句的重点，如“想要报警”，此时须原样保留。 */
function pending(line: string) {
  // Preserve a stated concern, but don't promote its object to a fact. These
  // markers are local to a clause. A later action can still be established.
  return prospective.test(line)
    || /担心|生怕|唯恐|惟恐|(?<!哪|可|后)怕|\b(?:afraid|fears?|feared|fearing|worries|worried|worrying|worry)\b/iu.test(line)
    || /(?:想要|希望|准备)(?:能|可以|尽快|再)?(?:去|来|回|离|搬|找|拿|见|看|听|知|弄清|告|问|让|把|成为|得到|进入|带|交|送|结婚|报警)/u.test(line);
}
/** 摘录从动作中间开始时，否定词和修饰语可能全部落到了引文外。 */
const omittedZh = /(?:没有|从未|不曾|不是|并非|没|未|(?<!不得|不能|无)不|未能|没能|未曾)(?:再|真的|真正|亲自|亲手|当场|立即|立刻|悄悄|独自|直接|顺利|如期|按时|成功|地){0,3}\s*$/u;
export const omittedDenial = new RegExp(omittedZh.source + '|' + englishOmittedDenial.source, 'iu');

/** 引文之外的叙述可以把一句话降为说法或梦境，不能据此把它升级为事实。 */
export function modality(source: Source, origin: Origin, evidence: string): FactKind {
  const span = enclosing(source, origin);
  if (span?.kind === 'dream') return 'dream';
  if (span?.unspoken) return 'uncertain';
  const at = origin.start - source.offset;
  const before = source.text.slice(Math.max(0, at - 110), at);
  const after = source.text.slice(origin.end - source.offset, origin.end - source.offset + 120);
  if (english(evidence)) {
    if (localDream(before, evidence, after)) return 'dream';
    if (span?.kind === 'claim') return 'claim';
    const left = before.split(/[.。！？!?\r\n;](?:[”"’'](?=\s))?/).at(-1)!;
    const right = /[.?!]$/.test(evidence) ? '' : after.match(/^[^.!?;\r\n]*[.!?]?[”"’']?/)![0];
    return englishScope(left + evidence + right);
  }
  const left = before.split(/[。！？!?\r\n]/).at(-1) ?? '';
  const line = left + evidence + (/[。！？!?]$/.test(evidence) ? '' : after.split(/[。！？!?\r\n]/)[0] ?? '');
  if (localDream(before, evidence, after)) return 'dream';
  if (span?.kind === 'claim' || UNTRUE.test(line) || (/假认|说了?谎|撒了?谎|信以为真|只是.{0,8}传闻/.test(after) && /[”」』"]/.test(evidence + after))) return 'claim';
  const prose = narrativeText(line);
  const outside = prose === line ? before : before.slice(0, before.length - left.length);
  if (DIALOGUE.test(prose) || /[“「『][^”」』]*$/.test(outside)
    || /^[。，！？]["”」』]/.test(after) || (prose === line && /^["”」』]/.test(after))) return 'claim';
  if (HYPOTHETICAL.test(line)) return 'uncertain';
  if (MAYBE.test(line)) return 'belief';
  if (/[?？]/.test(evidence) || /^[?？]/.test(after)) return 'uncertain';
  return 'world';
}

function commonPhrase(a: string, b: string): boolean {
  if (english(a) && english(b)) return a === b || shareTopic(a, b);
  const t = normalize(a);
  const other = normalize(b);
  if (!t || !other) return false;
  if (other.includes(t)) return true;
  for (let i = 1; i < t.length; i++) {
    const pair = t.slice(i - 1, i + 1);
    if (other.includes(pair) && !/^(?:一个|的是|了的|了个|一位|了一)$/.test(pair)) return true;
  }
  return false;
}

/** 同一句里两人都拿到钥匙，不能把只有别人那一分句才有的“银钥匙”移过来。 */
function detailElsewhere(claim: string, mine: string[], others: string[]) {
  if (!others.length) return false;
  const parts = claim.replace(/(?:从未|没有|没能|不曾|已经|知道|得知|听清|听见|听到|看见|看到|得到|拿走|拿到|带走|收到|手中|手里|在场|终于|并不|仍然|不知情|不知|[了的把将着过])/gu, ' ');
  for (const hit of parts.matchAll(/(?=([\p{L}\p{N}]{2}))/gu)) {
    const pair = hit[1]!;
    if (!mine.some((s) => s.includes(pair)) && others.some((s) => s.includes(pair))) return true;
  }
  return false;
}

/** 只对照“甲把物品交给乙”这种双方均明确的主动句，省略主语、被动句不猜。 */
function oppositeHandoff(claim: string, clauses: string[], cast: string[]) {
  const verbs = /(?:转交给|交给|送给|还给|递给|交到|递到|转给|卖给|借给|留给)(?:了)?/;
  if (!verbs.test(claim)) return false;
  const names = [...cast].sort((a, b) => b.length - a.length);
  const endpoints = (line: string) => {
    const m = verbs.exec(line);
    if (!m) return;
    const before = line.slice(0, m.index).trim();
    const after = line.slice(m.index + m[0].length).trim();
    const from = names.find((n) => before.startsWith(n));
    const to = names.find((n) => after.startsWith(n));
    if (!from || !to || from === to || /^的|被|由|让|帮|替|要求|请求|叫|从|嘱咐|委托/.test(before.slice(from.length))) return;
    return { from, to };
  };
  const pair = endpoints(claim);
  if (!pair) return false;
  const seen = clauses.map(endpoints);
  return seen.some((p) => p?.from === pair.to && p.to === pair.from)
    && !seen.some((p) => p?.from === pair.from && p.to === pair.to);
}

/** “甲的妹妹”“甲身旁的人”里的主语不是甲。关系不清时，不据此合并任何人物。 */
export function relatedActor(tail: string) {
  if (/^['’]/.test(tail)) return englishRelative(tail);
  const prefix = /^(?:的(?!确)|(?:身边|身旁|身后|身前|旁边|面前|对面|附近|[^，。！？]{1,6}(?:来|走|回|去|着|过|见|救下))的)/u.exec(tail);
  if (!prefix) return;
  const noun = tail.slice(prefix[0].length);
  for (let n = Math.min(4, noun.length); n > 0; n--) {
    const term = noun.slice(0, n);
    if (parseTerm(term)) return term;
  }
  return noun.match(/^(?:亲属|家属|父母|孩子|兄弟|姐妹|亲人|邻居|同伴|同事|同学|朋友|助手|助理|秘书|司机|保镖|老师|学生|下属|领导|上司|老板|记者|律师|医生|病人|徒弟|师父|男友|女友|伴侣|人(?!生|物|格|品|缘|情|名))/u)?.[0];
}

// “她替丢了钥匙的林晚开门”中，丢钥匙的人有名字。只认紧跟在
// “替/帮/给”后的完整动作和姓名，不从句首的代词推断开门的人。
function namedModifier(line: string, actor: string, text: string) {
  if (actor.length < 2 || !text.startsWith(actor)) return false;
  const detail = text.slice(actor.length).replace(/[。！]$/u, '');
  if (!/^[\p{Script=Han}]{1,4}了[\p{Script=Han}\d]{1,12}$/u.test(detail)
    || /[被让把的没未不说称想]|听说|可能|差点|似乎|好像|据传|几乎|以为|怀疑/u.test(detail)) return false;
  const rest = line.replace(/^[他她](?:正|正在)?(?:替|帮|给|为)/u, '');
  const phrase = detail + '的' + actor;
  if (rest === line || !rest.startsWith(phrase) || line.indexOf(actor) !== line.lastIndexOf(actor)) return false;
  const tail = rest.slice(phrase.length);
  return !tail.startsWith('的') && !relatedActor(tail);
}

function actionOfAnother(who: string, detail: string, evidence: string) {
  const compact = (s: string) => normalize(s).replace(/[了的着]/gu, '');
  if (detail.startsWith('的') || compact(detail).length < 2) return false;
  const matches = evidence.split(/[，,。！？；;\r\n]/u).filter((s) => s.includes(who) && compact(s).includes(compact(detail)));
  return matches.length > 0 && matches.every((s) => {
    const rest = s.slice(s.lastIndexOf(who) + who.length);
    return !!relatedActor(rest) && !compact(rest).startsWith(compact(detail));
  });
}

function entityMismatch(state: State, text: string, evidence: string, verified: boolean): boolean {
  const cast = state.characters.flatMap(formsOf);
  if (english(evidence)) return !!changedBinding(text, evidence, cast) || englishMismatch(state.characters, text, evidence, verified);
  if (changedBinding(text, evidence, cast) && /[，,。！？\n]/.test(evidence.trim().slice(0, -1))) return true;
  const who = cast.find((name) => text.startsWith(name));
  if (who && !evidence.includes(text)) {
    const detail = text.slice(who.length);
    if (actionOfAnother(who, detail, evidence)) return true;
    const sense = detail.match(cognition)?.[0];
    if (sense && detail.startsWith(sense) && (KNOW.test(evidence) || NO_KNOW.test(evidence))
      && !heldKnowledge(state, text, evidence, formsOf(findCharacter(state.characters, who)!), verified, NO_KNOW.test(sense))) return true;
  }
  const removeNames = (line: string) => cast.reduce((s, n) => s.replaceAll(n, ' '), line).replace(/^(?:\s|的|是|曾经|原来|现在|已经)+/, '');
  if (who && !evidence.includes(text) && !text.includes(evidence)) {
    const rest = removeNames(text);
    const evidenceBody = removeNames(evidence);
    if (normalize(rest).length >= 2 && !commonPhrase(rest, evidenceBody)) {
      // 复核可以确认词序不同的转述（“投信”和“把信投进”），但仍不能只凭人名相同就录入。
      const shared = new Set([...normalize(rest)].filter((c) => !'一的是有了不在去过把给个也还这那他们她它将会为被'.includes(c)
        && evidenceBody.includes(c)));
      if (!verified || shared.size < 2) return true;
    }
  }
  const clauses: string[] = [];
  for (const match of evidence.matchAll(/[^，,。！？；;\r\n]+/gu)) {
    const line = match[0].trim();
    const pronoun = line.match(subjectPronoun)?.[1];
    if (verified && who && pronoun && namedModifier(line, who, text)) {
      clauses.push(line);
      continue;
    }
    if (verified && who && pronoun && witnessedSubject(line, who)) {
      clauses.push(line.slice(line.indexOf(who)));
      continue;
    }
    if (who && pronoun && !evidence.includes(text) && commonPhrase(removeNames(text), removeNames(line))) {
      const prefix = subjectPrefix(evidence.slice(0, match.index), line);
      const prior = priorSubjects(state.characters, prefix);
      if (!verified || prior.length !== 1 || !formsOf(prior[0]!).includes(who)) return true;
      // 只在对照动作和物品时补主语，保存的引文仍是原句。
      clauses.push(line.replace(pronoun, who));
    } else if (line) clauses.push(line);
  }
  if (oppositeHandoff(text, clauses, cast)) return true;
  // 关系也会被重复提取为普通事实，两个入口要核对同一方向。
  if (who && !evidence.includes(text) && text.startsWith(who + '是')) {
    const right = text.slice(who.length + 1).replace(/[。！？]$/u, '');
    const owner = cast.find((n) => right.startsWith(n + '的'));
    if (owner && owner !== who) {
      const relation = right.slice(owner.length + 1);
      if (relation && relation.length <= 12 && evidence.includes(relation)
        && !statesRelation(evidence, relation, formsOf(findCharacter(state.characters, who)!), formsOf(findCharacter(state.characters, owner)!))) return true;
    }
  }
  if (who && clauses.length > 1 && clauses.some((line) => !line.includes(who) && cast.some((n) => line.includes(n)))) {
    const mine = clauses.filter((line, i) => {
      if (line.includes(who)) return true;
      if (!verified || !/^\s*[他她它]/.test(line)) return false;
      const previous = clauses[i - 1] ?? '';
      return previous.includes(who) && !cast.some((n) => n !== who && previous.replaceAll(who, '').includes(n));
    });
    const rest = text.slice(who.length);
    if (mine.length && detailElsewhere(rest, mine, clauses.filter((line) => !mine.includes(line)
      && cast.some((n) => line.includes(n))))) return true;
    if (mine.length && normalize(rest).length >= 2
      && !mine.some((line) => commonPhrase(rest, line.replaceAll(who, '')) && NEGATION.test(line) === NEGATION.test(text))) return true;
  }
  return state.characters.some((c) => formsOf(c).some((n) => n.length >= 2 && text.includes(n))
    && !formsOf(c).some((n) => evidence.includes(n)) && !/[他她它其]/.test(evidence));
}

/** 同段连续两句都用同一个代词时，可以再往前找一次。出现第二个人就不猜指代。 */
function antecedent(before: string, current: string) {
  const last = /[^。！？\n\r]+[。！？][”」』]?\s*$/;
  const previous = before.match(last)?.[0] ?? '';
  if (!previous || /[\r\n]/.test(previous)) return '';
  const pronoun = current.trim().match(/^[他她它]/)?.[0];
  if (!pronoun || !previous.trim().startsWith(pronoun)) return previous;
  const prior = before.slice(0, -previous.length).match(last)?.[0] ?? '';
  return /[\r\n]/.test(prior) ? previous : prior + previous;
}

const subjectPronoun = /^(?:因此|于是|随后|所以|然而|可是|后来|这时|现实中)?([他她它])(?!们)/u;

/** “她看见乙离开”里，“她”是观察者。被观察到的动作已经点名乙。 */
function witnessedSubject(line: string, who: string) {
  const at = line.indexOf(who);
  return at > 0 && /^[他她](?:亲眼|亲耳|终于|忽然|突然)?(?:看见|看到|望见|听到|听见|目睹|发现)了?(?:(?:门外|窗外|远处|眼前|身旁|对面|屋里|楼下|楼上|前面|旁边)的?)?$/u
    .test(line.slice(0, at)) && /^[^的，,。！？\s]/u.test(line.slice(at + who.length));
}

/** “并非甲，而是乙”的否定只管甲。只有结论保留了乙的细节、没有把甲的细节带过来时才取后半句。 */
function positiveAlternative(text: string, evidence: string) {
  const contrast = /^[^，,。！？；;\n]*?(?:并非|并不是|不是|不再是)([^，,。！？；;\n]+)[，,]而是([^，,。！？；;\n]+)[。！]?$/u.exec(evidence);
  const predicate = /(?:是|为)([^，,。！？；;\n]+)[。！]?$/u.exec(text)?.[1];
  if (!contrast || !predicate || NEGATION.test(contrast[2]!)) return;
  const left = contrast[1]!, right = contrast[2]!;
  const tail = normalize(predicate).slice(-2);
  if (tail.length < 2 || !right.includes(tail) || left.includes(tail) || detailElsewhere(predicate, [right], [left])) return;
  // 可以省去修饰词，不能把别处的颜色、材质等移过来。
  let pos = -1;
  for (const char of normalize(predicate)) {
    pos = right.indexOf(char, pos + 1);
    if (pos < 0) return;
  }
  return right;
}

/** “她拿出手机，她也听清了口令”仍然要回到点出姓名的前句。不能越过换行或换了人称的分句。 */
function subjectPrefix(before: string, current: string) {
  const part = before.match(/[^。！？!?\r\n]+$/)?.[0];
  if (!part) return antecedent(before, current);
  const pronoun = current.match(subjectPronoun)?.[1];
  if (!pronoun || !part.trim().startsWith(pronoun) || !/[，,；;]$/.test(part)) return part;
  return antecedent(before.slice(0, -part.length), part) + part;
}

type Cast = Pick<Character, 'name' | 'aliases'>[];
function priorSubjects(cast: Cast, prefix: string) {
  const candidates = cast.filter((c) => formsOf(c).some((n) => prefix.includes(n)));
  if (candidates.length <= 1) return candidates;
  // “把信交给甲的人是乙”里甲是收件人。两个人并列则没有这样的唯一答案。
  const end = prefix.trimEnd().replace(/[。！？!?]$/u, '');
  return candidates.filter((c) => formsOf(c).some((n) => {
    return end.endsWith(n) && /的(?:那[个位])?人(?:正|就)?是$/.test(end.slice(0, -n.length));
  }));
}

// In “小林收好了包，直到出站才知道…” the second clause keeps the
// subject. Do not swallow a new person, an arbitrary verb or quoted speech.
const timeBridge = /^(?:直到|等到|临到)(?:进场|入场|散场|开场|出站|进站|到站|下车|上车|下船|上船|到家|回家|天亮|天黑|天明|清晨|傍晚|深夜|半夜|夜里|早上|中午|晚上|次日|第二天|后来|最后)(?:时|为止)?(?:也|才|还|仍然?|都)/u;

/** 只有代词有唯一指代时才扩展引文，最终保存原文的连续区间。 */
export function quoteWithSubject(cast: Cast, scene: string, quote: string, subject: string) {
  if (english(quote)) return englishSubject(cast, scene, quote, subject);
  if (!subjectPronoun.test(quote) && !/^[也才又还]/.test(quote) && !timeBridge.test(quote)) return;
  const pos = scene.indexOf(quote);
  if (pos < 1 || pos !== scene.lastIndexOf(quote)) return;
  const before = scene.slice(Math.max(0, pos - 95), pos);
  const prefix = subjectPrefix(before, quote);
  if (!prefix || (prefix.length === 95 && pos > 95)) return;
  if (timeBridge.test(quote) && (!/[，,]$/u.test(prefix) || !prefix.startsWith(subject))) return;
  const candidates = priorSubjects(cast, prefix);
  if (candidates.length !== 1) return;
  const person = candidates[0]!;
  if (!formsOf(person).some((n) => subject.includes(n)) || formsOf(person).some((n) => quote.includes(n))) return;
  return prefix + quote;
}

const dialogueQuotes = /“[^”\n]{1,280}”|「[^」\n]{1,280}」|『[^』\n]{1,280}』|"[^"\n]{1,280}"/gu;

/** 对白里的姓名可能是称呼或被谈论的人。只认引号外紧邻的说话标记。 */
function speechProof(source: Source, proof: { evidence: string; origin: Origin }, names: string[]) {
  const start = proof.origin.start - source.offset;
  const end = proof.origin.end - source.offset;
  for (const m of quoteMarks(source.text).matchAll(dialogueQuotes)) {
    const right = m.index + m[0].length;
    if (m.index > start || right < end) continue;
    const line = taggedSpeech(source.text, m.index, right, names)?.line;
    // 无法确定说话人时只保留逐字台词，不能保留模型加上的主语或推断。
    return { attributed: line ? locate(source, line) : undefined };
  }
}

/** “我报分机号。”他停了一下，“六、零、四、二。”中间只有代词。
 * 两段台词可以作为未署名的原话保留，不能把几个人的对话拼成一次发言。 */
function continuedSpeech(state: State, evidence: string, names: string[]) {
  const lines = [...evidence.matchAll(dialogueQuotes)];
  if (lines.length !== 2 || lines[0]!.index !== 0 || !evidence.endsWith(lines[1]![0])) return false;
  const between = evidence.slice(lines[0]![0].length, lines[1]!.index);
  return speechPause(between)
    && !state.characters.some((person) => formsOf(person).some((n) => between.includes(n)))
    && !names.some((n) => evidence.includes(n));
}

/** “我记得是你签的”只证明说话人这么说过，不能改述成对方承认。
 * 明确转述另一人的发言时，引文里还要有那个人和相应的发言动作。 */
function unsupportedSpeaker(state: State, source: Source, proof: Proof, text: string, owner: string[]) {
  const cast = [...new Set([...state.characters.flatMap(formsOf), ...owner])].sort((a, b) => b.length - a.length);
  if (english(proof.evidence)) {
    const quotes = quoteMarks(proof.evidence);
    const tags = [...quotes.matchAll(dialogueQuotes)].flatMap((m) => {
      const start = proof.origin.start - source.offset + m.index;
      const tag = taggedSpeech(source.text, start, start + m[0].length, cast);
      return tag ? [tag.name] : [];
    });
    const claimed = cast.find((n) => hasName(text, n) && text.startsWith(n) &&
      /^\s+(?:said|told|claimed|admitted|confessed|replied|answered|declared|insisted)\b/i.test(text.slice(n.length)));
    const names = owner.length ? owner : claimed ? [claimed] : [];
    if (!names.length) return false;
    if (tags.length) return !tags.some((speaker) => names.includes(speaker));
    const outside = quotes.replace(dialogueQuotes, ' ');
    return !names.some((n) => hasName(outside, n) && !englishRelative(outside.slice(outside.indexOf(n) + n.length)));
  }
  const speaker = cast.find((name) => text.startsWith(name));
  const report = /^(?:曾经?|已经|亲口|明确|当场|亲自|公开|又|也|才|终于){0,3}(承认|坦承|供认|自称|声称|宣称|坚称|否认|回答|承诺|表示|答复|坦白|告诉|说(?!明书|服|法|辞))/u;
  const verb = speaker && report.exec(text.slice(speaker.length))?.[1];
  if (speaker && verb && !owner.includes(speaker)) {
    const person = findCharacter(state.characters, speaker);
    const names = person ? formsOf(person) : [speaker];
    if (!names.some((n) => proof.evidence.split(n).slice(1).some((rest) => report.exec(rest)?.[1] === verb))) return true;
  }
  if (!owner.length) return false;
  // 包含署名的整句引文也要查。称呼“周叙”或提到周叙不等于他在发言。
  const outside = proof.evidence.replace(dialogueQuotes, ' ');
  if (owner.some((n) => outside.includes(n))) return false;
  const lines = [...proof.evidence.matchAll(dialogueQuotes)];
  return lines.length > 0 && lines.every((m) => {
    const start = proof.origin.start - source.offset + m.index;
    const tag = taggedSpeech(source.text, start, start + m[0].length, cast);
    return !!tag && !owner.includes(tag.name);
  });
}

// “甲从乙的录音里听清”里，乙是消息来源。只去掉明确的介词结构，保留原句作证。
function withoutChannel(prefix: string) {
  return prefix.replace(/(?:从|透过|借助|通过|在)[^，。！？；\r\n]{1,32}(?:里|中|上|那儿|那里|身旁|身边)(?:才|也|终于|已经)?$/u, '');
}

function jointSubject(before: string, names: string[], owner: string[]) {
  const last = names[0]!;
  const at = before.lastIndexOf(last);
  if (!/^(?:两人|二人|两个人|他们|她们)?(?:都|均|一起|一同|同时|全都)(?:还|已|已经|终于|才)?$/u.test(before.slice(at + last.length))) return false;
  const prefix = before.slice(0, at);
  return names.some((n) => n !== last && (owner.includes(n) || owner.includes(last))
    && ['与', '和', '同', '跟', '、', '及'].some((join) => prefix.endsWith(n + join)));
}

/** 每个认知动作单独找主语。“甲发现乙听清了口令”能说明乙听清，不能让甲也知道口令。 */
function heldKnowledge(state: State, text: string, evidence: string, owner: string[], verified: boolean, unaware: boolean) {
  const cast = [...new Set([...state.characters.flatMap(formsOf), ...owner])].filter(Boolean);
  if (english(evidence)) return englishKnower(text, evidence, owner, cast, verified, unaware);
  const clauses = [...evidence.matchAll(/[^。！？!?，,；;\r\n]+/gu)];
  const topic = owner.reduce((s, name) => s.replaceAll(name, ' '), text);
  for (const [k, match] of clauses.entries()) {
    const line = match[0];
    const verbs = [...line.matchAll(cognition)];
    if (!verbs.length || (pending(line) && !pending(text))) continue;
    const other = clauses.filter((m) => m !== match && (KNOW.test(m[0]) || NO_KNOW.test(m[0]))).map((m) => m[0]);
    if (detailElsewhere(topic, [line], other)) continue;
    for (const [i, verb] of verbs.entries()) {
      if (NO_KNOW.test(verb[0]) !== unaware) continue;
      const prior = verbs[i - 1], next = verbs[i + 1];
      if (prior && (!verified || NO_KNOW.test(prior[0]))) continue;
      const before = withoutChannel(line.slice(prior ? prior.index + prior[0].length : 0, verb.index));
      const after = line.slice(verb.index + verb[0].length, next?.index);
      if (pending(before + verb[0]) || /是否|有没有|能否|究竟|到底|会不会/u.test(before) || /(?:没有|了吗|了没)$/u.test(after)) continue;
      // 外层判断只在结论保留了“谁得知了什么”的情况下成立，不能把内层省掉。
      if (next && !text.includes(after + next[0]) && !/^了?自己$/u.test(after)) continue;
      if (/^的?(?:并非|并不是|不是|不再是)/u.test(after)) {
        const actual = clauses[k + 1]?.[0].match(/^而是(.+)/u)?.[1];
        const detail = topic.replace(cognition, '');
        if (!actual || !commonPhrase(detail, actual) || detailElsewhere(detail, [actual], [after])) continue;
      }
      const names = cast.filter((n) => before.includes(n)).sort((a, b) => before.lastIndexOf(b) - before.lastIndexOf(a) || b.length - a.length);
      if (!names.length) {
        if (prior) continue;
        const earlier = evidence.slice(0, match.index);
        const previous = subjectPrefix(earlier, line);
        const omitted = /[，,]$/.test(earlier) && /^(?:但|却|才|终于|仍然?|也|还|始终|并|没有|从未|完全){0,4}(?:对[^，。]{1,30})?$/.test(before);
        const joined = before.match(timeBridge)?.[0] === before && /[，,]$/u.test(earlier)
          && owner.some(n => n && previous.startsWith(n) && !relatedActor(previous.slice(n.length)))
          && !/[他她它“”「」：]|告诉|说|问|以为/u.test(previous);
        if (verified && (omitted || joined || subjectPronoun.test(before)) && owner.some((name) => previous.includes(name))
          && !cast.some((n) => !owner.includes(n) && previous.includes(n))) return true;
        continue;
      }
      const subject = names[0]!;
      const rest = before.slice(before.lastIndexOf(subject) + subject.length);
      if (relatedActor(rest) || /^的(?!确|双?[眼耳])/.test(rest) || /以为|让|告诉|提醒|看着|对着|并不确定/.test(rest)) continue;
      if (verified && jointSubject(before, names, owner)) return true;
      if (!owner.includes(subject) || /(?:对|让|告诉|问|向|瞒着|背着|替|和)\s*$/.test(before.slice(0, before.lastIndexOf(subject)))) continue;
      return true;
    }
  }
  return false;
}

/** “她却信以为真”“只有某某尚未得知”只交代反应。
 * 讲的是哪件事也要能在同一段找到，最多带回前三句，不拼接零散原文。 */
function reactionProof(state: State, source: Source, proof: Proof, names: string[], text: string, verified: boolean) {
  if (english(proof.evidence)) {
    const at = proof.origin.start - source.offset;
    const quote = englishReaction(text, proof.evidence, names, state.characters, source.text.slice(Math.max(0, at - 280), at), verified);
    return quote === proof.evidence ? proof : quote ? locate(source, quote) : undefined;
  }
  const subject = (s: string) => normalize(names.reduce((r, name) => r.replaceAll(name, ''), s)
    .replace(NO_KNOW, '').replace(KNOW, '').replace(/信以为真|信了/, '').replace(MAYBE, ''))
    .replace(/^(?:只有|唯独|已经|还|并|尚|却|仍然?|也|竟然?|都|才|了|就|对|是)+/u, '');
  const topic = subject(text);
  if (topic.length < 2) return proof;
  const required = state.characters.filter((c) => formsOf(c).some((n) => topic.includes(n)));
  const detail = required.flatMap(formsOf).reduce((s, n) => s.replaceAll(n, ' '), topic).trim();
  const supports = (content: string) => commonPhrase(detail.length >= 2 ? detail : topic, content)
    && required.every((c) => formsOf(c).some((n) => content.includes(n)));
  const reaction = subject(proof.evidence);
  if (supports(reaction)) return proof;
  // 本句说的是另一件事，不能从前面再找一句碰巧提过的来替代。
  if (!verified || reaction.length >= 2) return;
  const at = proof.origin.start - source.offset;
  const before = source.text.slice(Math.max(0, at - 240), at).split(/[\r\n]/).at(-1)!;
  const parts = before.match(/[^。！？!?]+(?:[。！？!?][”」』"]?)?/gu) ?? [];
  let context = '';
  for (const sentence of parts.slice(-3).reverse()) {
    context = sentence + context;
    if (!supports(context)) continue;
    return locate(source, context + proof.evidence);
  }
}

export function narratedKnowledge(state: State, src: Source, f: FactClaim, sentence: string) {
  if (!f.holder || !sentence.startsWith(f.holder) || f.replaces || (f.kind !== 'knows' && f.kind !== 'unaware')) return;
  const proof = locate(src, sentence);
  if (!proof) return;
  const prefix = src.text.slice(0, proof.origin.start - src.offset).trimEnd();
  if (prefix && !/[。！？.!?][”」』"]?$/u.test(prefix)) return;
  const action = sentence.slice(f.holder.length).match(/^(?:(?:这才|终于|已经|才|仍然?|还|并|也|刚刚|总算)){0,2}(?:尚未|不|没|没有|未)?(?:知道|获悉|得知|知晓)了?|\s+(?:(?:now|only then|finally|still|already|had|did not) )?(?:knew|knows?|learned|learnt|discovered) (?:that )?/iu);
  if (!action) return;
  const topic = sentence.slice(f.holder.length + action[0].length);
  if (!commonPhrase(topic, f.text.replaceAll(f.holder, '')) || !commonPhrase(topic, f.evidence.replaceAll(f.holder, ''))) return;
  return checkFact(state, src, { text: sentence, evidence: sentence, holder: f.holder, kind: f.kind }, [], true);
}

export function checkFact(state: State, source: Source, candidate: FactClaim, rejected: Rejection[], verified = false): Fact | undefined {
  const initial = candidate.evidence.trim();
  if (verified) {
    const expanded = quoteWithSubject(state.characters, source.text, initial, candidate.holder || candidate.text);
    if (expanded) candidate = { ...candidate, evidence: expanded };
  }
  const text = candidate.text.trim();
  if (!text) return;
  const reject = (reason: string) => { rejected.push({ kind: '事实', text, reason }); return undefined; };
  if (text.length > 100) return reject('结论太长，请拆开记录');
  const literal = text === candidate.evidence.trim();
  let proof = ground(source, candidate, '事实', rejected, literal ? 0 : undefined);
  if (!proof) return;
  const holderText = candidate.holder?.trim();
  const holder = holderText ? findCharacter(state.characters, holderText) : undefined;
  const names = holder ? formsOf(holder) : holderText ? [holderText] : [];
  if ((!candidate.kind || ['world', 'claim', 'knows'].includes(candidate.kind)) && unspokenEvidence(source, proof.origin, text)) {
    return reject('引号里的话没有说出口，不能据此确认说法、知情或事实');
  }
  if (verified && candidate.kind === 'claim' && holderText && !candidate.replaces) {
    const speech = speechProof(source, proof, names);
    if (speech?.attributed) proof = speech.attributed;
    else if (proof.evidence.length <= 100 && (speech || continuedSpeech(state, proof.evidence, names))
      && modality(source, proof.origin, proof.evidence) === 'claim') {
      return { text: proof.evidence, ...proof, scene: source.index, kind: 'claim' };
    }
  }
  const { evidence, origin } = proof;
  const en = english(evidence);
  const pronoun = en ? englishPronoun : subjectPronoun;
  if ((!candidate.kind || candidate.kind === 'world') && pronoun.test(initial) && evidence === initial) {
    const actor = state.characters.flatMap(formsOf).find((n) => text.startsWith(n));
    const witnessed = actor && en && hasName(initial, actor) && /\b(?:saw|heard|watched|noticed|witnessed)\s+$/i.test(initial.slice(0, initial.indexOf(actor)));
    const named = actor && !candidate.replaces && (en ? namedRelativeClause(initial, actor, text) : namedModifier(initial, actor, text));
    if (actor && !(verified && (witnessed || named || witnessedSubject(initial, actor)))) {
      // 代词后的内容逐字一致，仍可按原句查回档案号等细节。舍弃模型补出的人名，不能用它替代任何旧事实。
      const bare = (s: string) => s.trim().replace(/[。！？!?.]$/u, '');
      const verbatim = bare(text.slice(actor.length)) === bare(initial.replace(pronoun, ''));
      if (!candidate.replaces && verbatim && initial.length <= 100 && modality(source, origin, evidence) === 'world') {
        reject('原句只用代词，保留未证实的原话，不认定主语');
        return { text: evidence, ...proof, scene: source.index, kind: 'uncertain' };
      }
      return reject('原句只用代词，找不到唯一对应的主语');
    }
  }
  if (quantityConflict(text, evidence)) return reject('数量和所引原文对不上');
  if (!commonPhrase(text, evidence) || ((!candidate.kind || candidate.kind === 'world') && entityMismatch(state, text, evidence, verified))) return reject('人物或内容和所引原文对不上');
  if (holderText && !names.some((n) => hasName(evidence, n))) return reject('引文没有指出这是谁的认知或说法');
  const repeated = literal && source.text.indexOf(evidence) !== source.text.lastIndexOf(evidence);
  const expanded = initial !== evidence.trim();
  const at = expanded ? evidence.indexOf(initial) : -1;
  const scoped = at >= 0 ? { ...origin, start: origin.start + at, end: origin.start + at + initial.length } : origin;
  const scope = repeated ? 'uncertain' : modality(source, scoped, at >= 0 ? initial : evidence);
  let kind = candidate.kind ?? 'world';
  if (kind === 'knows' && en && scope === 'world' && literal && !expanded && !candidate.replaces
    && plainPhysicalAction(evidence, names.length ? names : state.characters.flatMap(formsOf))) kind = 'world';
  if (kind === 'world') {
    if (scope !== 'world') kind = scope;
    else if (NO_KNOW.test(evidence) || MAYBE.test(text) || (en && (englishNoKnow.test(evidence) || englishBelief.test(text)))) kind = 'uncertain';
  }
  if (kind === 'knows' || kind === 'unaware') {
    if (en) {
      const left = source.text.slice(Math.max(0, scoped.start - source.offset - 120), scoped.start - source.offset).split(/[.!?;\n]/).at(-1)!;
      if (/\b(?:neither|nor|unlike|except|not(?: even)?|rather than|as opposed to|denied(?: that)?|falsely)\s*$/i.test(left)) return reject('引文遗漏了影响人物认知的限定词');
    }
    const owner = holder ? formsOf(holder) : [holderText ?? ''];
    const about = heldKnowledge(state, text, evidence, owner, verified, kind === 'unaware');
    const stated = text.match(cognition)?.[0];
    if (!holderText || !about || scope !== 'world' || (stated && NO_KNOW.test(stated) !== (kind === 'unaware'))) return reject('缺少该人物知情或不知情的明确证据');
  } else if (scope === 'dream') kind = 'dream';
  if (kind === 'claim' && unsupportedSpeaker(state, source, proof, text, names)) {
    rejected.push({ kind: '事实', text, evidence, reason: '引文不能证明这句话是所写的人说的，不能将他人的说法记成本人承认' });
    return;
  }
  if (en && kind === 'belief' && holderText && (scope !== 'belief'
    || !englishBeliever(evidence, names, state.characters.flatMap(formsOf), verified))) return reject('引文不能证明这是该人物的信念');
  const relevant = (en ? englishClauses(evidence) : evidence.split(/[。！？!?，,；;\n]/)).filter((s) => normalize(s).length >= 4 && normalize(s).includes(normalize(text)));
  if (kind === 'world') {
    const clause = relevant.length === 1 ? relevant[0]! : (verified && !NEGATION.test(text) && positiveAlternative(text, evidence)) || evidence;
    const negative = en ? englishNegation : NEGATION;
    if (negative.test(text) !== negative.test(clause)) return reject('结论和所引原文的肯定、否定不一致');
  }
  if (kind === 'world' && !NEGATION.test(text) && !evidence.includes(text)) {
    const negated = evidence.match(/(?:不是|并非|并不是|从未|不曾|没有)([^，。！？、\s]{2,})/u);
    if (negated && text.includes(negated[1]!)) return reject('结论与原句中的否定相反');
  }
  if (kind === 'world' && (UNTRUE.test(text) || DREAM.test(text.replace(WAKING, '')))) kind = 'uncertain';
  // 转述可以漏掉引文开头的否定词，例如从“并没有离开码头”中只截“离开码头”。
  if (kind === 'world') {
    const left = source.text.slice(Math.max(0, scoped.start - source.offset - (en ? 90 : 24)), scoped.start - source.offset)
      .split(/[.。，,；;！？!?\r\n]/u).at(-1)!;
    if (omittedDenial.test(left) && !(en ? englishNegation : NEGATION).test(text)) return reject('引文前有否定词');
    if (!pending(text) && pending(left + initial)) {
      const clauses = en ? englishClauses(left + initial) : (left + initial).split(/[。！？!?，,；;\n]/u).filter(Boolean);
      const detail = state.characters.flatMap(formsOf).reduce((s, n) => s.replaceAll(n, ' '), text);
      const actual = clauses.filter((s) => !pending(s));
      if (!actual.length || detailElsewhere(detail, actual, clauses.filter(pending))) {
        return reject('计划或风险不能写成已经发生的事实');
      }
    }
  }
  if (holderText && ['belief', 'knows', 'unaware'].includes(kind)) {
    proof = reactionProof(state, source, proof, names, text, verified);
    if (!proof) return reject('只找到人物的反应，没有找到他相信或知晓的内容');
  }
  return { text, ...proof, scene: source.index, kind, ...(kind !== 'world' && holderText ? { holder: holder?.name ?? holderText } : {}) };
}

/** A single named subject and the whole object of knowledge. Keep this
 * narrow: "知道口令的长度" and "知道口令" are different perspectives. */
export function chineseKnowledgeTopic(line: string, names: string[], people: string[], kind?: string) {
  const text = line.trim().replace(/[。！]$/u, '');
  const subject = names.filter(n => n && text.startsWith(n)).sort((a, b) => b.length - a.length)[0];
  if (!subject || people.filter(n => n === subject).length > 1) return;
  const match = /^(?:(?:现在|已经|终于|刚刚|刚|才|已|仍然|仍|还|也|并|早就|早已)){0,2}(不|尚未|未|没有|没)?(?:知道|知晓|得知|获悉)了?([\p{Script=Han}]{2,32})$/u.exec(text.slice(subject.length));
  if (!match || (kind && (match[1] ? 'unaware' : 'knows') !== kind)) return;
  const topic = match[2]!;
  if (/不|没|假如|如果|是否|但|或者|和|以及|并且|恐怕|也许|可能|一部分|其中|只有|还有|能否|据说|怎么|什么|何时|谁|真相$|[吗呢吧]$/u.test(topic)
    || /^(?:一点|一半|一切|这|那|此|它|他|她|其|任何|关于|所有|原来|其实)/u.test(topic)
    || people.some(n => n && topic.includes(n))) return;
  return topic;
}

/** Retire an earlier, opposite perspective only when both source sentences
 * explicitly name the same knower and the entire same object of knowledge. */
export function retirePriorKnowledge(state: State, fact: Fact) {
  if (!fact.holder || !fact.evidence || !fact.origin
    || (fact.kind !== 'knows' && fact.kind !== 'unaware')) return;
  const names = formsOf(findCharacter(state.characters, fact.holder) ?? { name: fact.holder });
  const people = state.characters.flatMap(formsOf);
  const subject = (line: string, kind: string) => english(line)
    ? explicitKnowledge(line) && directKnowledgeTopic(line, names, people)
    : chineseKnowledgeTopic(line, names, people, kind);
  const topic = subject(fact.evidence, fact.kind);
  if (!topic) return;
  for (const old of state.facts) {
    if (old.until || old.scene >= fact.scene || old.holder !== fact.holder || !old.origin || !old.evidence
      || old.kind !== (fact.kind === 'knows' ? 'unaware' : 'knows')) continue;
    if (subject(old.evidence, old.kind) === topic) supersede(old, fact, state);
  }
}

/** 只允许同一主体、同一类的旧记录失效。传闻和猜测不能改变现实。 */
export function supersede(prev: Fact, fact: Fact, state: State): boolean {
  if (!fact.origin || !fact.evidence || prev.scene >= fact.scene || prev.holder !== fact.holder) return false;
  // 同一句反证可能先撤销了悬念答案。仍可记下独立核实过的新事实，不把撤销改写成普通变更。
  if (prev.until && !(prev.until.reason === 'retracted' && prev.until.scene === fact.scene
    && prev.until.revision === fact.origin.revision && prev.until.start < fact.origin.end && fact.origin.start < prev.until.end)) return false;
  const before = legacyKind(prev) ?? 'world';
  const after = fact.kind ?? 'world';
  const knowledge = ['knows', 'unaware'];
  if (!(before === 'world' && after === 'world') && !(knowledge.includes(before) && knowledge.includes(after))) return false;
  const names = [...state.characters.flatMap(formsOf), ...(fact.holder ? [fact.holder] : [])];
  // 两人可以同住一处、从事同一种职业。相同的谓语不表示后者取代了前者。
  const subject = (text: string) => state.characters.find((c) => formsOf(c).some((n) => text.startsWith(n)));
  const was = subject(prev.text);
  const now = subject(fact.text);
  if (was && was === now) {
    const role = (s: string) => relatedActor(s.slice(formsOf(was).find((n) => s.startsWith(n))!.length));
    if (role(prev.text) !== role(fact.text)) return false;
  }
  if (was && now && was !== now && !/移交|交给|转交|转让|转给|接过|接手|夺走|抢走|易主|\b(?:gave|handed|transferred|took|seized|received|passed|sold|stole|returned)\b/i.test(fact.evidence)) return false;
  const en = english(fact.evidence);
  // Even an explicit replacement ID cannot turn knowing about a secret into
  // knowing its contents, or retire a similarly named but different secret.
  if (!en && knowledge.includes(before) && fact.holder) {
    const who = formsOf(findCharacter(state.characters, fact.holder) ?? { name: fact.holder });
    const people = state.characters.flatMap(formsOf);
    const prior = chineseKnowledgeTopic(prev.evidence ?? prev.text, who, people);
    const next = chineseKnowledgeTopic(fact.evidence, who, people);
    if (prior && next && prior !== next) return false;
  }
  if (en && knowledge.includes(before) && fact.holder) {
    const who = formsOf(findCharacter(state.characters, fact.holder) ?? { name: fact.holder });
    const prior = directKnowledgeTopic(prev.evidence ?? prev.text, who, names);
    const next = directKnowledgeTopic(fact.evidence, who, names);
    if (prior && ((next && prior !== next) || (after === 'knows' && limitedKnowledge(fact.evidence)))) return false;
  }
  // 同一人的反证已用完全相同的原句撤销了悬念答案。可另存经复核的反证，保留原撤销记录。
  if (was && was === now && prev.until && prev.until.start === fact.origin.start && prev.until.end === fact.origin.end
    && prev.until.evidence === fact.evidence && (en ? englishNegation : NEGATION).test(fact.text)) return true;
  const topic = (s: string) => names.reduce((t, n) => t.replaceAll(n, ' '), s)
    .replace(/现在|已经|之前|后来|不再|从未|终于|知道|听清|看到|拿着|拿走|手里|得到|手上/g, ' ');
  const place = /住在|居住|搬到|迁往|搬去|搬进|住址|地址|\b(?:(?:live[sd]?|living|reside[sd]?) (?:at|on|in)|(?:move[ds]?|relocated) (?:to|into)|home address|address (?:is|was))\b/i;
  const moved = names.some((n) => hasName(prev.text, n) && hasName(fact.text, n)) && place.test(prev.text) && place.test(fact.text);
  const denied = en ? /\b(?:forged|faked?|fabricated|false|counterfeit|disproved|withdrawn|retracted)\b/i.test(fact.evidence)
    && !englishNegation.test(fact.evidence)
    : /(?:是|系|属|为|遭到|被)(?:人为|人工)?(?:伪造|捏造)|并不属实|纯属虚构|并不成立/.test(fact.evidence)
      && !/并非|没有|不是|否认|未曾/.test(fact.evidence);
  // “上一场的铁证系伪造”只有在前场唯一一条证据记录和复核都指向它时，才允许省略原名。
  const proof = /铁证|证据|物证|\b(?:proof|evidence)\b/i;
  const previousProof = denied && /上一场|上一章|刚才|\b(?:previous|last|prior) (?:scene|chapter)\b/i.test(fact.evidence) && proof.test(fact.evidence) && proof.test(prev.text);
  if (previousProof && (prev.scene !== fact.scene - 1
    || state.facts.some((f) => f !== prev && f.scene === prev.scene && currentWorld(f) && proof.test(f.text)))) return false;
  if (!moved && !previousProof) {
    if (en) {
      const old = topics(prev.text, names, true);
      if (!topics(fact.text, names, true).some((w) => old.includes(w))) return false;
    } else if (!commonPhrase(topic(prev.text), topic(fact.text))) return false;
  }
  if (prev.until) return true;
  if (prev.origin) {
    const scope = prev.evidence ? claimProof({ origin: prev.origin, evidence: prev.evidence }, prev.text).origin : prev.origin;
    invalidateDescriptions(state, scope, { origin: fact.origin, evidence: fact.evidence });
  }
  prev.until = { ...fact.origin, evidence: fact.evidence, reason: denied ? 'retracted' : 'replaced' };
  return true;
}

/** 从最新场次往前找明确的替代。编号在移除、恢复后可能改变，按人物及原文出处认。 */
export function replacedFacts(state: State) {
  const revisions = new Map(state.scenes.map((s) => [s.index, s.revision ?? s.createdAt]));
  const key = (at: Origin, evidence: string, fact: Fact) => JSON.stringify([
    at.scene, at.revision, at.start, at.end, evidence, fact.holder,
    fact.kind === 'knows' || fact.kind === 'unaware' ? 'knowledge' : fact.kind ?? 'world',
  ]);
  const byOrigin = new Map<string, number | null>();
  const history = new Map<number, Fact[]>();
  const sorted = [...state.facts.entries()].sort((a, b) => b[1].scene - a[1].scene);
  for (const [i, f] of sorted) {
    if (f.origin && (f.scene !== f.origin.scene || revisions.get(f.scene) !== f.origin.revision)) continue;
    let current: number | null = i;
    if (f.until) {
      current = f.until.reason === 'replaced' && f.until.scene > f.scene
        ? byOrigin.get(key(f.until, f.until.evidence, f)) ?? null : null;
      if (current !== null) {
        const old = history.get(current) ?? [];
        old.push(f);
        history.set(current, old);
      }
    }
    if (f.origin && f.evidence) {
      const ref = key(f.origin, f.evidence, f);
      byOrigin.set(ref, byOrigin.has(ref) ? null : current);
    }
  }
  return history;
}

type Proof = { origin: Origin; evidence: string };

/**
 * 同一段引文可能包含几件独立的事。仅在结论能定位到其中一句时收窄撤销范围。
 * 代词紧接前句时保留指代关系。只供计算失效范围，书里仍保存整段引文。
 */
export function claimProof(proof: Proof, value: string): Proof {
  const { origin, evidence } = proof;
  const at = evidence.indexOf(value);
  if (!value || at !== evidence.lastIndexOf(value) || origin.end - origin.start !== evidence.length) return proof;
  const lines = Array.from(evidence.matchAll(english(evidence)
    ? /[^\s][^!?;\r\n]*?(?:[.!?;]+[”"]?(?=\s|$)|(?=[\r\n])|$)/gu
    : /[^。！？!?；;\r\n]+[。！？!?；;\r\n]*/gu));
  if (lines.length < 2) return proof;
  let i = lines.findIndex((m) => m.index <= at && m.index + m[0].length >= at + value.length);
  if (at < 0) {
    // 事实卡常会略去助词或标点。不能仅凭共有的人名或关键词缩小范围。
    const compact = (s: string) => normalize(s).replace(/[了的着]/gu, '');
    const target = compact(value);
    if (target.length < 4) return proof;
    const matches = lines.map((m) => compact(m[0]).includes(target));
    i = matches.indexOf(true);
    if (i !== matches.lastIndexOf(true)) return proof;
  }
  if (i < 0) return proof;
  const refersBack = (s: string) => {
    const start = s.replace(/^[\s”」』"]+/u, '');
    return subjectPronoun.test(start) || englishPronoun.test(start) || /^(?:当时|接着|[昨今明]晚)?[他她它该这那其]/u.test(start);
  };
  let first = i, last = i;
  if (first && refersBack(lines[first]![0])) first--;
  if (last + 1 < lines.length && refersBack(lines[last + 1]![0])) last++;
  const start = lines[first]!.index, end = lines[last]!.index + lines[last]![0].length;
  return { origin: { ...origin, start: origin.start + start, end: origin.start + end }, evidence: evidence.slice(start, end) };
}

export function archiveDescription(state: State, c: Character, field: 'status' | 'traits', until: Proof) {
  const proof = field === 'status' ? c.statusProof : c.traitsProof;
  if (!proof || !c[field] || proof.origin.scene >= until.origin.scene) return;
  (state.priorDescriptions ??= []).push({ name: c.name, field, value: c[field], ...proof, until });
}

export function invalidateDescriptions(state: State, invalid: Origin, correction: Proof) {
  for (const c of state.characters) {
    for (const field of ['status', 'traits'] as const) {
      const key = field === 'status' ? 'statusProof' : 'traitsProof';
      const proof = c[key];
      if (!proof || proof.origin.scene !== invalid.scene || proof.origin.revision !== invalid.revision) continue;
      const at = claimProof(proof, c[field]).origin;
      if (at.end > invalid.start && at.start < invalid.end) {
        archiveDescription(state, c, field, correction);
        c[field] = '';
        delete c[key];
      }
    }
  }
}

/** 逗号后承接原主语时，前一分句的宾语不接管动作。遇到并列主语、使役或新的指代就不猜。 */
function continuedAction(phrase: string, name: string, names: string[], detail: string) {
  const parts = phrase.split(/[，,]/u);
  if (parts.length !== 2 || !parts[0]!.trim().startsWith(name) || !parts[1]!.includes(detail)
    || /[他她其]/u.test(parts[1]!)) return false;
  const others = names.filter((n) => n !== name && phrase.replaceAll(name, '').includes(n));
  if (others.length !== 1 || parts[1]!.includes(others[0]!)) return false;
  const [verb, rest, extra] = parts[0]!.slice(parts[0]!.indexOf(name) + name.length).split(others[0]!);
  if (rest === undefined || extra !== undefined || /[叫让使请被]/u.test(verb!)) return false;
  return /(?:去看|拜访|探望|看望|拜别|告别|送走|谢过|见到|找过|放下|安顿好|离开)了?$/u.test(verb!) && !rest
    || /(?:向|跟|对)$/u.test(verb!) && /^(?:道过谢|道了谢|打过招呼|告别|道别)$/u.test(rest);
}

/** 只能用包含当前人物和变化的叙述作证。必要时向前多取一句明确代词的指代。 */
export function supportedDescription(value: string, source: Source, name: string, names: string[]) {
  const claim = value.replaceAll(name, '').trim();
  if (!claim || !source.text.includes(name) || !numbersGrounded(claim, source.text)) return;
  if (english(claim)) {
    const cast = names.map((person) => ({ name: person }));
    const body = claim.toLowerCase().replace(/^(?:is|was|has|had)\s+/, '').replace(/[.!?]$/, '');
    if (!body) return;
    for (const m of source.text.matchAll(/[^\s][^!?\r\n]*?(?:[.!?]+[”"]?(?=\s|$)|(?=[\r\n])|$)/gu)) {
      const line = m[0];
      const clause = englishClauses(line).find((part) => part.toLowerCase().includes(body));
      if (!clause || quantityConflict(claim, clause) || (pending(clause) && !pending(claim))
        || englishNegation.test(claim) !== englishNegation.test(clause)) continue;
      const evidence = englishSubject(cast, source.text, line, name) ?? line;
      if (evidence.length > 280 || !hasName(evidence, name)) continue;
      const prefix = clause.slice(0, clause.toLowerCase().indexOf(body));
      const subject = hasName(prefix, name) && !relatedActor(prefix.slice(prefix.lastIndexOf(name) + name.length))
        && !/\b(?:to|from|by|at|for|with|told|gave|met|visited)\s+$/i.test(prefix.slice(0, prefix.lastIndexOf(name)))
        && !names.some((n) => n !== name && hasName(prefix.slice(prefix.lastIndexOf(name) + name.length), n));
      if (!subject && !(englishPronoun.test(clause) && !names.some((n) => n !== name && hasName(evidence, n)))) continue;
      const at = source.offset + m.index;
      const origin = { scene: source.index, revision: source.revision, start: at, end: at + line.length };
      if (modality(source, origin, line) === 'world') return { value, evidence, origin: { ...origin, start: origin.end - evidence.length } };
    }
    return;
  }
  const compact = (s: string) => normalize(s).replace(/[了的着]/g, '');
  const needle = compact(claim);
  if (!needle) return;
  const other = (s: string) => names.some((n) => n !== name && s.replaceAll(name, '').includes(n));
  for (const match of source.text.matchAll(/[^。！？!?\r\n]+/gu)) {
    const phrase = match[0];
    if (!compact(phrase).includes(needle) || quantityConflict(claim, phrase)) continue;
    const clause = phrase.split(/[，,；;]/u).find((s) => compact(s).includes(needle)) ?? phrase;
    if ((pending(clause) && !pending(claim)) || actionOfAnother(name, claim, clause)) continue;
    // “甲是乙的姐姐”不可把“姐姐”写到乙的资料里。
    if (clause.includes(name + '的' + claim) && other(clause) && !mutual.test(claim)) continue;
    const before = source.text.slice(Math.max(0, match.index - 95), match.index);
    const prev = antecedent(before, phrase);
    const pronoun = /^[他她其]/.test(phrase.trim()) && prev.includes(name) && !other(prev);
    // “她把钥匙交还房东”中，房东是接收者。不能把“她”的动作填进房东的人物卡。
    const firstName = phrase.indexOf(name);
    if (firstName > 0 && /^[他她其]/.test(phrase.trim()) && !pronoun
      && /(?:交给|交还|还给|递给|送给|转给|看到|看见|找到|告诉|问)(?:了)?$/.test(phrase.slice(0, firstName))) continue;
    if (!phrase.includes(name) && !pronoun) continue;
    if (other(phrase)) {
      const where = compact(phrase).indexOf(needle);
      const prefix = compact(phrase).slice(0, where);
      if ((!prefix.includes(name) && !pronoun) || (other(prefix.slice(prefix.lastIndexOf(compact(name)) + 1))
        && !continuedAction(phrase, name, names, clause))) continue;
    }
    const at = source.offset + match.index;
    const evidence = pronoun ? prev + phrase : phrase;
    if (evidence.length > 280) continue;
    const origin = { scene: source.index, revision: source.revision, start: at, end: at + phrase.length };
    if (modality(source, origin, phrase) === 'world' && NEGATION.test(claim) === NEGATION.test(clause)) {
      return { value, evidence, origin: { ...origin, start: origin.end - evidence.length } };
    }
  }
}

/** 旧书没有分类。明显和引文冲突的记录不能继续以确定事实的身份提供给模型。 */
export function legacyKind(f: Fact): FactKind | undefined {
  if (f.kind || !f.evidence) return f.kind;
  if (quantityConflict(f.text, f.evidence) || NEGATION.test(f.text) !== NEGATION.test(f.evidence)) return 'uncertain';
  if (DREAM.test(f.evidence.replace(WAKING, ''))) return 'dream';
  if (english(f.evidence)) {
    if (englishNegation.test(f.text) !== englishNegation.test(f.evidence) || (pending(f.evidence) && !pending(f.text))) return 'uncertain';
    const scope = englishScope(f.evidence);
    return scope === 'world' ? undefined : scope;
  }
  if (UNTRUE.test(f.evidence) || DIALOGUE.test(narrativeText(f.evidence))) return 'claim';
  if (HYPOTHETICAL.test(f.evidence)) return 'uncertain';
  if (MAYBE.test(f.evidence)) return 'belief';
  return undefined;
}

const mutual = /^(?:老|好|新|前|旧|亲密|多年)?(?:朋友|好友|同学|同事|同乡|同门|校友|邻居|邻里|搭档|伙伴|同伴|队友|战友|室友|同桌|亲戚|亲属|发小|恋人|夫妻|爱人|伴侣|对手|仇人|敌人|合伙人)$/u;

const copula = /^(?:也|就|正|便|原来|其实|确实|一直|还|如今|已经|早已|现在|仍然?|恰好|才|竟|居然|本来|原本|只|却|又|都){0,4}(?:是|为|乃|系|身为|作为|成为|成了|担任|做了?|当了|任)$/u;

/** “甲是乙的姐姐”“乙的姐姐是甲”中，乙都在“的”前面。第三人见到这位姐姐并不说明身份。 */
function relationIn(line: string, relation: string, a: string[], b: string[]) {
  const at = line.indexOf(relation);
  if (at < 0 || at !== line.lastIndexOf(relation)) return false;
  const left = line.slice(0, at).split(/[，,]/u).at(-1)!;
  if (/不(?:再)?是|从未|并非|不算|没有|未曾|不可能/.test(left) || pending(left + relation)) return false;
  if (/曾经?是|过去是|以前是|曾任/.test(left) && !/^(?:前|原|旧|曾)/u.test(relation)) return false;
  const right = line.slice(at + relation.length).split(/[，,]/u)[0]!;
  const of = left.lastIndexOf('的');
  const owner = of < 0 ? '' : left.slice(0, of);
  const other = b.find((n) => owner.endsWith(n));
  if (!other) {
    // “甲与乙是同事”“乙是甲母亲的同事”不可混用。
    return a.some((n) => left.includes(n)) && b.some((n) => left.includes(n))
      && /(?:是|成为|成了|系|做了|当了|作为|原为|担任)$/u.test(left);
  }
  // “前女友”不能省略“前”，“亲姐姐”与“姐姐”则是同一关系。
  if (!sameRelation(left.slice(of + 1) + relation, relation)) return false;
  const before = owner.slice(0, -other.length);
  if (a.some((n) => before.includes(n) && copula.test(before.slice(before.lastIndexOf(n) + n.length)))) return true;
  for (const name of a) {
    if (!right.includes(name)) continue;
    const link = right.slice(0, right.indexOf(name));
    if (copula.test(link) || /^(?:叫|名叫|名为)?$/u.test(link)) return true;
  }
  // 并列身份，“甲是搜救队长，乙的丈夫”。
  const prior = line.slice(0, at - left.length).split(/[，,]/u).at(-2) ?? '';
  return !before && a.some((n) => prior.includes(n + '是') || prior.endsWith(n));
}

function statesRelation(evidence: string, relation: string, a: string[], b: string[]) {
  if (english(evidence)) return englishRelation(evidence, relation, a, b);
  return evidence.replace(/\s+/gu, '').split(/[。；;！？!?]/u).some((line) =>
    relationIn(line, relation, a, b) || (mutual.test(relation) && relationIn(line, relation, b, a)));
}

/** 两人都出现在本场还不够，关系本身也得在同一句叙述里出现。 */
export function relationProof(state: State, src: Source, r: RelationClaim) {
  const proof = locate(src, r.evidence);
  if (!proof || modality(src, proof.origin, proof.evidence) !== 'world') return;
  const relation = cleanRelation(r.relation, r.a, r.b);
  const a = findCharacter(state.characters, r.a);
  const b = findCharacter(state.characters, r.b);
  if (!a || !b || !relation || !proof.evidence.toLowerCase().includes(relation.toLowerCase())) return;
  if (english(proof.evidence)) {
    const before = src.text.slice(0, proof.origin.start - src.offset).split(/[.!?;\n]/).at(-1)!;
    const after = src.text.slice(proof.origin.end - src.offset);
    if (englishNegation.test(before) || /\b(?:false|untrue|wrong|denied|denies|pretended|pretends)\b/i.test(before)
      || /^(?:['’]s\b|-\w)/.test(after)) return;
  }
  if (!statesRelation(proof.evidence, relation, formsOf(a), formsOf(b))) return;
  return proof;
}
