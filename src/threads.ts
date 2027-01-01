/** 一条悬念的历史只追加。状态由最后一份仍有效的答案推导，进展不能替代答案。 */
import { z } from 'zod';
import type { Change, Hook, HookEvent, State, Origin } from './book.js';
import { clip, normalize } from './text.js';
import { formsOf } from './relations.js';
import { english, hasName } from './english-evidence.js';
import { englishCausality, englishCompletedAnswer, englishQuestionKind, englishQuestions, noEnglishClue } from './english-plot.js';
import { claimProof, ground, invalidateDescriptions, locate, modality, omittedDenial, prospective, quoteSpan, quoteWithSubject, relatedActor, unspokenEvidence, type Rejection, type Source } from './world.js';

// Asking whether someone was the visitor is legitimate. “The box X
// brought” silently answers it. Require an anchor for the named actor
// in an asserted action, including an unambiguous preceding pronoun.
export function ungroundedActor(state: State, scene: string, question: string, evidence: string) {
  const en = english(question);
  for (const person of state.characters) {
    if (!hasName(question, person.name)) continue;
    const at = question.indexOf(person.name);
    const lead = question.slice(0, at), tail = question.slice(at + person.name.length);
    const assertion = en
      ? (/\bwhy (?:did|does|had|would) $/iu.test(lead)
        || /\b(?:that|which|the|a|an) [^?.,]{0,48}$/iu.test(lead) && /^ (?:brought|gave|carried|sent|took|left|hid|delivered|dropped|wrote|found|stole|made|\w{3,}ed)\b/iu.test(tail))
      : (/^(?:究竟|到底)?(?:为什么|为何)/u.test(tail)
        || /^(?:给|把|拿|寄|送|交|递|带|写|放|藏|丢|捡|留|取|偷|借|还|捎|买|卖|传|做|看见|发现)[^，。！？]{0,10}的/u.test(tail));
    if (!assertion || (en ? /\b(?:whether|if|could|might|perhaps)\s*$/iu.test(lead)
      : /是否|是不是|会不会|难道|可能|也许|疑似/u.test(lead))) continue;
    if (formsOf(person).some(n => hasName(evidence, n))) continue;
    if (!quoteWithSubject(state.characters, scene, evidence, person.name)) return true;
  }
  return false;
}

export const UpdateSchema = z.object({
  id: z.string(), part: z.number().int(), kind: z.enum(['progress', 'answer', 'retract']),
  text: z.string(), evidence: z.string(),
});
export type Update = z.infer<typeof UpdateSchema>;
export const ChangeClaimSchema = z.object({ cause: z.string(), effect: z.string() });

/** 兼容旧书的复合悬念。只在后半句也像问题时拆分，保留原词。 */
export function questions(text: string): string[] {
  if (english(text)) return englishQuestions(text);
  const parts = text.split(/(?:[？?，,、；;]|以及|并且|和(?=为什|何时|何人|谁)|又(?=是?为什|是?谁|是?何))\s*(?=(?:又|还|到底|究竟|那|他|她|它|是|为何|为什|何时|谁|哪|怎样|如何|几时|什么)|[^，、？?。；;]{1,14}(?:是谁|什么|为何|为什|哪|如何|几时|何时))/u)
    .map((s) => s.trim()).filter(Boolean);
  const interrogative = /谁|哪|怎么|怎样|如何|何|几|为什么|什么|能否|是否|有无|吗|缘故|原因|动机|去向|身份|下落|时间|日期/;
  if (parts.length < 2 || parts.length > 6 || !parts.every((p) => interrogative.test(p))) return [text];
  return parts;
}

export const hookQuestions = (h: Hook) => h.questions?.length ? h.questions : questions(h.text);

/** 模型有时把要撤销的旧答案填在 text。只有与该问现存答案完全相同时，才改送本场反证复核。 */
export function retractionReason(state: State, u: Update): Update {
  if (u.kind !== 'retract' || !u.text.trim()) return u;
  const h = state.hooks.find((h) => h.id === u.id);
  const previous = h && activeAnswers(h).get(u.part);
  const reason = u.evidence.trim();
  if (!previous || previous.text !== u.text.trim() || !reason || reason.length > 100) return u;
  return { ...u, text: reason };
}

export function activeAnswers(h: Hook) {
  const answers = new Map<number, HookEvent>();
  for (const event of h.events ?? []) {
    if (event.kind === 'answer') answers.set(event.part, event);
    if (event.kind === 'retract') answers.delete(event.part);
  }
  return answers;
}

export function refreshHook(h: Hook) {
  const answers = activeAnswers(h);
  if (hookQuestions(h).every((_, i) => answers.has(i + 1))) {
    h.status = 'resolved';
    h.resolved = Math.max(...[...answers.values()].map((event) => event.origin.scene));
  } else {
    h.status = 'open';
    delete h.resolved;
  }
}

/** 未回答的部分不能被已经揭示的信息淹没。 */
export function progressText(h: Hook, language?: 'en' | 'zh'): string {
  const en = language ? language === 'en' : english(h.text);
  const answers = activeAnswers(h);
  const parts = hookQuestions(h);
  const notes = parts.flatMap((q, i) => {
    const answer = answers.get(i + 1);
    if (en) {
      if (answer) return ['Scene ' + answer.origin.scene + (answer.spoken ? ' reply' : ' answer')
        + (parts.length > 1 ? ' ' + (i + 1) : '') + ': ' + clip(answer.text, 64)];
      return parts.length > 1 ? ['Open ' + (i + 1) + ': ' + clip(q, 52)] : [];
    }
    if (answer) return ['第' + answer.origin.scene + (answer.spoken ? '场人物答复' : '场已答')
      + (parts.length > 1 ? (i + 1) : '') + '：' + clip(answer.text, 36)];
    return parts.length > 1 ? ['待答' + (i + 1) + '：' + clip(q, 26)] : [];
  });
  const latest = new Map((h.events ?? []).map((e) => [e.part, e]));
  for (const [n, last] of latest) {
    if (last.kind === 'answer') continue;
    if (en) {
      const label = last.tentative ? 'Unverified lead' : last.kind === 'progress' ? 'Progress' : 'Retracted';
      notes.push('Scene ' + last.origin.scene + (parts.length > 1 ? ' Q' + n : '') + ' ' + label + ': ' + clip(last.text, 64));
      continue;
    }
    const label = last.tentative ? '待核线索' : last.kind === 'progress' ? '进展' : '推翻';
    notes.push('第' + last.origin.scene + '场' + (parts.length > 1 ? '第' + n + '问' : '') + label + '：' + clip(last.text, 40));
  }
  return notes.join(en ? ' | ' : '；');
}

const day = /今天|昨天|明天|前天|后天|当日|当天|次日|翌日|昨晚|今晚|明晚|今早|明早|当晚|(?:周|星期|礼拜)[一二三四五六日天]|[零〇初一二三四五六七八九十廿两\d]+(?:日|号|天[前后])|(?:正|腊|[零〇一二三四五六七八九十\d]+)月[初一二三四五六七八九十廿\d]+|\d{1,4}[-./]\d{1,2}[-./]\d{1,2}/;
const time = /凌晨|天亮|早上|清晨|中午|傍晚|黄昏|下午|夜里|半夜|日出|日落|春季|夏季|秋季|冬季|[零〇初一二三四五六七八九十两\d]+(?:年|月|时|点|天|周|刻)|\d{1,2}[:：]\d{2}/;

/** 对话可以解释双方用的称呼。必须在现场直接问到同一个称呼的含义，并明确给出所指地点。 */
function namedPlaceReply(question: string, text: string, proof: Proof, source: Source) {
  const label = question.match(/[“「『‘"]([^”」』’"\n]{2,24})[”」』’"](?:具体|究竟|到底)?(?:在|是指|指的?是?)?(?:哪[里儿]|何处|哪个地方)/u)?.[1];
  if (!label || text.length < 2 || /也许|可能|好像|大概|猜|不确定|不知道/.test(text)) return false;
  const { evidence, origin } = proof;
  if (!/(?:说出|报出|给出|指出|指明|确认|约定|指定).{0,12}(?:方位|地点|地名|位置|地址)|(?:明确|直接|正式)(?:回答|答复)/u.test(evidence)) return false;
  const end = origin.end - source.offset;
  const at = source.text.lastIndexOf(label, origin.start - source.offset + evidence.indexOf(text));
  if (at < 0 || end - at > 280) return false;
  const dialogue = source.text.slice(at + label.length, end);
  if (!/^[”」』’"]?\s*(?:具体|究竟|到底)?(?:是指|指的?是?)\s*(?:哪[里儿]|何处|哪个地方)[？?]/u.test(dialogue)) return false;
  return !/猜测|谎|骗|编造|捏造|并非|胡说|随口|并不确定|未证实|说错|瞎说|故意误导|梦中|梦里|幻觉/u
    .test(source.text.slice(Math.max(0, at - 16), end + 100));
}

const deniedAction = /没有|没能|未能|尚未|从未|未曾|并未|根本没|并没|从来没|不曾|不可能|并非|不是|被排除/u;

/** 同一段里提到甲、又写到乙做了这件事，不能用整段给甲作证。判定否定时也只看涉及该动作的分句。 */
function contradictedActor(question: string, answer: string, evidence: string, people: State['characters']) {
  if (!/谁|何人/.test(question)) return;
  const names = people.flatMap(formsOf);
  const owner = people.find((c) => formsOf(c).includes(answer));
  const aliases = owner ? formsOf(owner) : [answer];
  const topic = names.reduce((s, name) => s.replaceAll(name, ''), question)
    .replace(/昨晚|当晚|昨天|究竟|到底|亲手|亲自|何人|[谁的了过是把将给在又最终]/gu, '');
  const words = new Set(topic.match(/[\p{L}\p{N}]/gu));
  if (words.size < 2) return;
  const lines = evidence.split(/[，,。；;！？!?\r\n]/u).map((t) => t.trim());
  const scores = lines.map((line) => [...words].filter((c) => line.includes(c)).length);
  const best = Math.max(...scores);
  if (best < 2) return;
  const relevant = lines.filter((_, i) => scores[i] === best);
  return relevant.every((line) => {
    if (owner && !aliases.some((n) => line.includes(n)) && names.some((n) => line.startsWith(n))) return true;
    if (prospective.test(line) && !prospective.test(question)) return true;
    if (deniedAction.test(question) || /(?:谁|何人)(?:没|未|不)/u.test(question)) return false;
    const denial = deniedAction.exec(line);
    return !!denial && [...words].some((c) => line.slice(denial.index + denial[0].length).includes(c));
  });
}

/** 某人说了什么与他说的事是否为真，是两个问题。 */
export function completedAnswer(question: string, text: string, proof: { origin: Origin; evidence: string }, source: Source,
  people: State['characters'] = []) {
  const { origin, evidence } = proof;
  if (unspokenEvidence(source, origin, text)) return false;
  if (english(question)) return englishCompletedAnswer(question, text, proof, source, people);
  const mode = modality(source, origin, evidence);
  if (mode !== 'world') {
    if (mode !== 'claim' || /练习|排练|心想|如果|假如|设想|谎|传闻|好像/.test(evidence)) return false;
    const reply = /答复|回应|说了什么|怎么回答/.test(question) && /亲口|明确|正式|当面|回答|答复|回应|拒绝|答应/.test(evidence);
    if (!reply && !namedPlaceReply(question, text, proof, source)) return false;
  }
  if (/无人知|尚未|未定|不详|未知|无从|无法确认|不清楚|说不准|不得而知|没[有能]?(?:答案|查明)|[?？]/.test(text)) return false;
  const start = origin.start - source.offset + evidence.indexOf(text);
  const left = source.text.slice(Math.max(0, start - 12), start);
  const right = source.text.slice(start + text.length, start + text.length + 20);
  if (/最终|最后|正式/.test(question) && /暂列|暂定|暂时|暂居|暂排|初步|拟定/.test(left.split(/[，。！？\n]/).at(-1)! + text)) return false;
  const date = text.normalize('NFKC');
  if (/哪天|哪一天|具体日期|几月几/.test(question) && !day.test(date)) return false;
  if (/何时|日期|什么时候|几点/.test(question) && !day.test(date) && !time.test(date)) return false;
  if (/哪儿|哪里|何处|位置|地点|地址|去向/.test(question) && /没[有能]?新|无新|没有(?:坐标|地址|位置)|未提及|没有变化|仍不明/.test(text)) return false;
  if (/谁|何人|身份/.test(question)) {
    if (/(?:并非|不是|不可能是|排除|排除了|不会是|从来不是|绝非|并非是|不可能就是)\s*$/.test(left)
      || /^(?:不是|并非|不可能|排除)/.test(text)) return false;
    if (!/(?:谁|何人)的/u.test(question) && relatedActor(right)) return false;
    const disputed = contradictedActor(question, text, evidence, people);
    if (disputed) return false;
    if (disputed === undefined && !deniedAction.test(question) && !/(?:谁|何人)(?:没|未|不)/.test(question)
      && /^(?:昨晚|当晚|当天|那晚|从头到尾|当时|根本|其实|也|绝对|从来)*(?:未曾|没有|从未|并未|并没|不是|并非|不曾|不可能|未能|被排除)/.test(right)) return false;
  }
  return true;
}

/** “何时复产，谁也说不准”仅仅重复了问题。保留“新管已经到厂，日期未定”里的新事实。 */
function noNewClue(text: string) {
  if (english(text)) return noEnglishClue(text);
  if (/^(?:仍然?|还|依旧|至今|尚)?(?:未|没能|没有|无法|不能)(?:决定|确定|查明|确认|得知|弄清|找到新的|新的|更多)/.test(text)) return true;
  const tail = /(?:谁也|谁都|没人|无人|仍然?|尚且?|依旧|还)?(?:说不准|说不清|不清楚|无从得知|不知道|未定|未明|无定论|无结论|无法确定)[。！.!]?$/u;
  const match = tail.exec(text);
  if (!match) return false;
  const topic = text.slice(0, match.index).replace(/[，,：:、\s]+$/u, '');
  return !topic || (!/[。！？；，,!?;]/u.test(topic)
    && /谁|哪|何时|如何|是否|什么|几时|日期|时间|原因|身份|答案|结论|下落|去向|真相/.test(topic));
}

/** 原文没有直接给出答案时，模型的结案建议只能保留为线索。 */
export function recordUpdates(
  state: State, source: Source, updates: Update[], verified: ReadonlySet<number>,
  rejected: Rejection[], visible?: ReadonlySet<string>, leads?: ReadonlySet<number>,
) {
  const changed = new Set<string>();
  for (const [i, original] of updates.entries()) {
    const tentative = original.kind === 'answer' && leads?.has(i);
    const u = tentative ? { ...original, kind: 'progress' as const, text: original.evidence.trim() } : original;
    const id = u.id.trim();
    const h = state.hooks.find((h) => h.id === id && h.opened < source.index);
    const reject = (reason: string) => rejected.push({ kind: '悬念变化', text: id, reason, evidence: u.evidence });
    if (!h || (visible && !visible.has(id))) { reject('不是这次提供的旧悬念'); continue; }
    const parts = hookQuestions(h);
    if (!Number.isInteger(u.part) || u.part < 1 || u.part > parts.length) { reject('这条悬念没有这一问'); continue; }
    const previous = activeAnswers(h).get(u.part);
    const answered = !!previous || (!h.events?.length && h.status === 'resolved');
    if (answered !== (u.kind === 'retract')) { reject(answered ? '已有答案，需先给出推翻证据' : '没有可以推翻的答案'); continue; }
    let text = u.text.trim();
    if (!text || text.length > 100 || !u.evidence.includes(text)) { reject('变化必须是引文中的原话'); continue; }
    const proof = ground(source, u, '悬念变化', rejected);
    if (!proof) continue;
    if (!proof.evidence.includes(text)) {
      const at = quoteSpan(proof.evidence, text);
      if (!at || at.end - at.start > 100) { reject('无法在所引原文中定位这条答案'); continue; }
      text = proof.evidence.slice(at.start, at.end);
    }
    const key = id + '/' + u.part + '/' + u.kind;
    if (changed.has(key)) { reject('同一问的重复变化'); continue; }
    if (!tentative && !verified.has(i)) { reject('没有独立核对通过的证据'); continue; }
    if (u.kind === 'answer') {
      if (!completedAnswer(parts[u.part - 1]!, text, proof, source, state.characters)) {
        reject('说法、猜想、梦境和待确认的信息不能结案');
        continue;
      }
    }
    const mode = modality(source, proof.origin, proof.evidence);
    if (u.kind === 'progress' && ((tentative && mode !== 'world') || mode === 'uncertain' || /^[^。！？!?]+[？?]$/.test(proof.evidence)
      || noNewClue(text))) {
      reject('没有提供可用的新线索'); continue;
    }
    if (u.kind === 'retract' && mode !== 'world') {
      reject('仅凭人物说法或猜想不能推翻旧答案'); continue;
    }
    if (u.kind === 'retract' && previous && normalize(previous.evidence) === normalize(proof.evidence)) {
      reject('重复原来的依据不能推翻旧答案'); continue;
    }
    if (h.events?.some((e) => e.part === u.part && e.kind === u.kind && e.text === text && e.origin.scene === source.index)) continue;
    // 同一结论也可能记在事实卡里。只有原结论与答案共用原文区间和关键词，才一起撤销。
    if (u.kind === 'retract' && previous) {
      const from = claimProof(previous, previous.text).origin;
      invalidateDescriptions(state, from, proof);
      for (const fact of [...state.facts, ...(state.removed?.facts ?? [])]) {
        if (fact.until || !fact.origin || (fact.kind && fact.kind !== 'world') || !fact.evidence
          || fact.origin.scene !== from.scene || fact.origin.revision !== from.revision
          || fact.origin.end <= from.start || fact.origin.start >= from.end) continue;
        const scoped = claimProof({ origin: fact.origin, evidence: fact.evidence }, fact.text);
        if (scoped.origin.end <= from.start || scoped.origin.start >= from.end) continue;
        const keyword = normalize(previous.text);
        const quote = normalize(scoped.evidence);
        const sameAnswer = keyword.length >= 2 && (quote.includes(keyword) || (quote.length >= 4 && keyword.includes(quote)));
        if (sameAnswer) fact.until = { ...proof.origin, evidence: proof.evidence, reason: 'retracted' };
      }
    }
    changed.add(key);
    if (parts.length > 1) h.questions = parts;
    const spoken = u.kind === 'answer' && mode === 'claim';
    (h.events ??= []).push({ part: u.part, kind: u.kind, text, ...proof,
      ...(tentative ? { tentative: true } : {}), ...(spoken ? { spoken: true } : {}) });
    refreshHook(h);
  }
}

const intended = /为了|以便|以求|好在.{0,16}(?:之前|之后|以前|以后)|希望|想要|想让|盼着|尚未|目的是|以免/;
const consequence = /(?<!之)所以|因此|因而|由此|导致|使得|从而|以至于?|造成|引发|于是|迫使|逼得|害得|换来|之下只得|不得不|只好|只得|才得以|再也没法|从此无法|结果却|这才|这让|这使|为此|缘故/;
const reasonLead = /^(?:(?:正|全|都|就)?是?(?:因为|由于)|正因|只因|源于|缘于|(?:原|起)因是)/u;
const backReference = /^(?:正因如此|(?:正是|就)?因为这样)/u;
const deception = /说了?谎|撒了?谎|骗了|欺骗了?|捏造了|谎称|假称/;
const believed = /信以为真|信了(?:他|她|这|那)|相信了|上了当|受了骗|中计了/;
const deniedClause = (line: string) => omittedDenial.test(line) || /(?:并非|不是|绝非|而非|未必是)[“「『"]?\s*$/u.test(line);
type Proof = { origin: Origin; evidence: string };

/** 规划里想促成的事、镜头拍到的事，都可能被错读为前一句造成的后果。 */
function causalEvidence(source: Source, cause: Proof, effect: Proof, earlier: boolean): boolean {
  const a = cause.evidence;
  const b = effect.evidence;
  if (english(b)) return englishCausality(source, cause, effect, earlier);
  const reversed = !earlier && effect.origin.end <= cause.origin.start;
  const [left, right] = reversed ? [effect, cause] : [cause, effect];
  const gap = earlier ? '' : source.text.slice(left.origin.end - source.offset, right.origin.start - source.offset);
  const prefix = (p: Proof) => source.text.slice(Math.max(0, p.origin.start - source.offset - 18), p.origin.start - source.offset)
    .split(/[，。！？；\n]/).at(-1)!;
  const reason = (earlier ? '' : prefix(cause)) + a;
  const result = prefix(effect) + b;
  if (intended.test(reason) || intended.test(result) || prospective.test(reason) || prospective.test(result)) return false;
  if (/(?:不是|并非|未必|并不|没有|未曾|从未|并未|并没|不曾)(?:是|因为|由于|因此|导致|造成|使得|引发|迫使)|(?:并非|不是)由/.test(reason + result)) return false;
  if (deniedClause(prefix(effect)) || (!earlier && deniedClause(prefix(cause)))) return false;
  const first = earlier ? 'world' : modality(source, cause.origin, a);
  const last = modality(source, effect.origin, b);
  // “手术延期，是因为停电”先叙结果。连接词可能在引文外，不能只看两段的字面顺序。
  const join = gap.replace(/^[\s，,。；;：:]+/u, '');
  if (reversed) {
    if (first !== 'world' || last !== 'world' || !reasonLead.test(join + a) || backReference.test(join + a)) return false;
    // “她走了。因为停电，所以手术延期”中的原因属于后一句。
    const rest = /[。！？!?]\s*$/u.test(a) ? '' : source.text.slice(cause.origin.end - source.offset).split(/[。！？!?\r\n]/u, 1)[0]!;
    return !consequence.test(rest);
  }
  // 叙述者写明撒谎和误信，是两个已经发生的动作。谎言的内容仍然只属于说话人。
  if (deception.test(a) && believed.test(b) && !/[“”「」『』"？?]|没有|从未|并未|并非|差点|也许|假如|可能|怀疑|似乎|或许|大概|好像|猜测?|以为.{1,20}信|据说|听说|传闻/.test(reason + result)
    && [first, last].every((mode) => mode === 'claim' || mode === 'world' || mode === 'belief')) return true;
  if (first !== 'world' || last !== 'world') return false;
  // “怕……，等……才……”直接说明为何等到此时。只接同一句的紧邻
  // 分句，并保留完整的“怕……”作为原因，不把担忧的内容当作已发生的事。
  if (!earlier && /^\s*[，,]\s*$/u.test(gap) && /^(?:怕|担心|害怕)[^，。！？；?]{3,}$/u.test(a)
    && !/[没未不无非别恐若如假虽却但还将会能让叫说问猜想]|其实|或许|可能|似乎|据称|声称|听说|以为|只是/u.test(prefix(cause))
    && /^等(?:到)?[^，,。！？；?]{2,40}才[^，,。！？；?]{1,40}[。！]?$/u.test(b)
    && !/打算|计划|准备|想等|再说|假如|也许|可能|如果|似乎/u.test(b)) return true;
  if (backReference.test(result)) return true;
  // 跨场时，后一句可在逗号前重述前场的原因，逗号后才是新结果。
  if (reasonLead.test(join + b) || reasonLead.test(result)) return earlier && /[，,][^，。！？!?]+/u.test(b);
  if (consequence.test(b) || reasonLead.test(reason) || /因为|由于|正因|导致|引发|造成|迫使/.test(a)) return true;
  if (gap.length <= 18 && consequence.test(gap)) return true;
  // 反证使已经有答案的问题重新变得未知。
  return /推翻|伪造|证伪|作废|撤销|被否定/.test(a) && /再次|重新|又成了|又都成了|不再成立|再度/.test(b);
}

export function recordChanges(
  source: Source, claims: { cause: string; effect: string }[], rejected: Rejection[],
  verified: ReadonlySet<number>, previous: ReadonlyMap<number, { origin: Origin; evidence: string }> = new Map(),
) {
  const changes: Change[] = [];
  for (const [i, { cause, effect }] of claims.slice(0, 3).entries()) {
    const prev = previous.get(i);
    const a = prev ?? locate(source, cause);
    const b = locate(source, effect);
    if (!verified.has(i) || !a || !b || (prev ? a.origin.scene >= source.index : a.origin.end > b.origin.start && b.origin.end > a.origin.start)
      || !causalEvidence(source, a, b, !!prev)) {
      rejected.push({ kind: '因果', text: clip(cause + ' → ' + effect, 100), reason: '需要经核对的前因和本场结果，先后出现本身不能证明因果' });
      continue;
    }
    if (!changes.some((x) => x.cause === a.evidence && x.effect === b.evidence)) {
      changes.push({ cause: a.evidence, effect: b.evidence, causeAt: a.origin, effectAt: b.origin });
    }
  }
  return changes;
}

/** 同一个问题别因为被推翻、措辞变了，就再领一个编号。允许同场不同来源的同名线索。 */
export function similarQuestion(a: string, b: string): boolean {
  if (english(a) && english(b)) {
    const parts = questions(a);
    const other = questions(b);
    return parts.length === other.length && parts.every((q, i) => englishQuestionKind(q) === englishQuestionKind(other[i]!));
  }
  const kinds = [/谁|何人|身份|姓名|名字/, /为什|为何|为了|原因|缘故|动机|目的/, /哪里|哪儿|何处|去向|位置|地点|地址|坐标/, /时间|日期|哪天|哪一天|何时|几点/, /如何|怎么|怎样|经过|过程/];
  const left = kinds.filter((r) => r.test(a));
  return left.length ? left.some((r) => r.test(b)) : !kinds.some((r) => r.test(b));
}

export function repeatedHook(state: State, text: string, index: number) {
  const key = (s: string) => english(s)
    ? s.toLowerCase().replace(/\b(?:really|actually|exactly)\b/g, '').replace(/[?.,;!]/g, '').replace(/\s+/g, ' ').trim()
    : normalize(s).replace(/究竟|到底|真正的|到底是|到底有|到底谁|到底在/g, '');
  return state.hooks.find((h) => h.opened < index && key(h.text) === key(text));
}

/** 重建后同一编号可能发给别的悬念。网页写下的整行还带有原问题，按原话重新找到它。 */
export function focusTargets(state: State, focus: string): string {
  return focus.replace(/^(推进主线|暂不揭晓|Advance|Hold) (H\d+) ([^\n\r]+)$/gm, (line, verb, id, text) => {
    const matches = state.hooks.filter((h) => h.text === text.trim());
    if (matches.some((h) => h.id === id)) return line;
    return verb + ' ' + (matches.length === 1 ? matches[0]!.id + ' ' : '') + text;
  });
}

/** 重点可以直接写悬念原话或编号。其余旧线索轮流出现，避免规划总盯着最近一场。 */
export function threadFocus(state: State, focus: string, direction: string) {
  focus = focusTargets(state, focus);
  const open = state.hooks.filter((h) => h.status === 'open');
  const requested = new Set((focus + '\n' + direction).match(/H\d+/g) ?? []);
  const priority = open.filter((h) => requested.has(h.id) || (h.text.length >= 5 && (focus.includes(h.text) || direction.includes(h.text))));
  const last = state.scenes.at(-1)?.index ?? 0;
  const due = open.filter((h) => !priority.includes(h) && last - (h.events?.findLast((e) => !e.tentative)?.origin.scene ?? h.opened) >= 5);
  const lastShown = new Map<string, number>();
  for (const s of state.scenes) {
    for (const id of s.plannedHooks ?? []) lastShown.set(id, s.index);
    for (const id of s.suggestedHooks ?? []) lastShown.set(id, s.index);
  }
  due.sort((a, b) => (lastShown.get(a.id) ?? a.opened) - (lastShown.get(b.id) ?? b.opened));
  const held = new Set<string>();
  for (const line of (focus + '\n' + direction).split(/\r?\n/)) {
    if (!/暂不揭晓|暂不揭开|先别揭开|本场不揭晓|禁止揭晓/.test(line)
      && !/^\s*hold\b|\bhold(?: back)? H\d+\b|\bkeep (?:it |this )?(?:open|unresolved)\b/i.test(line)
      && !/\b(?:(?:do not|don['’]t|never|avoid) (?:yet )?(?:reveal|resolve|answer|solve|disclose)|leave .+ unresolved)\b/i.test(line)) continue;
    const ids = new Set(line.match(/H\d+/g) ?? []);
    for (const h of open) if ((h.text.length >= 4 && line.includes(h.text)) || ids.has(h.id)) held.add(h.id);
  }
  return { priority: priority.slice(0, 4), older: due.filter((h) => !held.has(h.id)).slice(0, 2), held };
}

export type Correction = { origin?: Origin; evidence: string; at: number; retracted: boolean };

/** 历史记录保留原样。阅读器和写作时共用同一份更正，避免旧摘要、引文或因果又把推翻的结论带回来。 */
export function storyCorrections(state: State) {
  const expired = new Map<number, number>();
  const withdrawn = new Map<string, Proof>();
  const corrections = new Map<number, Correction[]>();
  const mark = (scene: number, old: { origin?: Origin; evidence?: string }, at: number, retracted: boolean) => {
    expired.set(scene, Math.max(expired.get(scene) ?? 0, at));
    if (!old.evidence) return;
    const list = corrections.get(scene) ?? [];
    list.push({ origin: old.origin, evidence: old.evidence, at, retracted });
    corrections.set(scene, list);
  };
  const revisions = new Map(state.scenes.map((s) => [s.index, s.revision ?? s.createdAt]));
  const present = (at: Origin) => revisions.get(at.scene) === at.revision;
  const changesAt = new Map<number, { id: string; origin: Origin }[]>();
  for (const s of state.scenes) for (const [i, c] of (s.changes ?? []).entries()) {
    for (const origin of [c.causeAt, c.effectAt]) {
      const entries = changesAt.get(origin.scene) ?? [];
      entries.push({ id: 'C' + s.index + '-' + i, origin });
      changesAt.set(origin.scene, entries);
    }
  }
  const withdraw = (old: Origin, correction: Proof) => {
    for (const { id, origin } of changesAt.get(old.scene) ?? []) {
      if (origin.revision === old.revision && old.end > origin.start && old.start < origin.end) {
        withdrawn.set(id, correction);
      }
    }
  };
  for (const f of [...state.facts, ...(state.removed?.facts ?? [])]) {
    if (!f.until || !present(f.until) || (f.origin && !present(f.origin))) continue;
    const scoped = f.origin && f.evidence ? claimProof({ origin: f.origin, evidence: f.evidence }, f.text) : f;
    mark(f.scene, scoped, f.until.scene, f.until.reason === 'retracted');
    if (f.until.reason === 'retracted' && scoped.origin) withdraw(scoped.origin, { origin: f.until, evidence: f.until.evidence });
  }
  for (const h of [...state.hooks, ...(state.removed?.hooks ?? [])]) {
    const active = new Map<number, HookEvent>();
    for (const e of h.events ?? []) {
      // 改稿重放到一半时，作者删掉的记录可能还保留着后续场次的旧版引文。
      if (!present(e.origin)) continue;
      if (e.kind === 'answer') active.set(e.part, e);
      if (e.kind !== 'retract') continue;
      const old = active.get(e.part);
      active.delete(e.part);
      if (!old) continue;
      const scoped = claimProof(old, old.text);
      mark(old.origin.scene, scoped, e.origin.scene, true);
      withdraw(scoped.origin, { origin: e.origin, evidence: e.evidence });
    }
  }
  return { expired, withdrawn, corrections };
}
