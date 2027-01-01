/** 作者可以自由描述方向。这里只拦有明确原话、数值或正文证据的冲突。 */
import { english, englishBelief, englishDream, englishReport, englishTerms, englishPending, englishNegation, englishHypothesis, hasName, quoteMarks } from './english-evidence.js';
import {
  englishCalendar, englishCallMention, englishCallWindow, englishConstraints, englishDatedPair, englishDays,
  englishDecision, englishDisclosure, englishKeepLine, englishPhraseCounts, englishQuestionLimit, englishRefusal,
  englishSpeakerSpelling, refusalPrompt, weakRefusal,
} from './english-intent.js';
import { clip, monthDays, normalize, numbersGrounded, numbersNotIn } from './text.js';
import { z } from 'zod';
import type { Check, Issue } from './metrics.js';
import type { Turn } from './book.js';
import { quantityConflict } from './bindings.js';
import { bigrams } from './retrieve.js';
import { locate, modality, omittedDenial, prospective, relatedActor, unspokenEvidence, type Source } from './world.js';
import { narrativeSpans, taggedSpeech, unspokenQuote } from './narration.js';

export interface Violation {
  reason: string;
  /** 出问题的原文位置。不知道应该改哪一段时，不能替作者挑一段。 */
  at?: number;
}

/** 只在同一场出现不同的相对日期时，请校对者检查是否说的是同一件事。 */
export function relativeDays(text: string) {
  if (english(text)) return new Set(englishDays(text));
  const days = text.match(/大前天|前天|前日|[昨今明][天日早晨晚夜]|大后天|后天|后日/gu) ?? [];
  return new Set(days.map((s) => s.startsWith('大') ? s : s[0]!));
}

/** 作者指定物件的相对日期，正文同时给出今天和物件上印的月日。
 * 只在三处都是叙述、没有跨天、没有第二件物品时核算。人物说法可以有意不实。 */
function calendarConflict(direction: string, text: string, phrase: string): Violation | undefined {
  const target = /^(?:[这那][份张本封件])?([\p{Script=Han}]{2,8}?)是(前天|昨天|今天|明天|后天)的[。！]$/u.exec(phrase);
  if (!target || !text.endsWith(phrase) || /故意|假造|谎|骗|错乱|错印|误印|异常|农历|阴历/u.test(direction)) return;
  const subject = target[1]!, relative = target[2]!;
  const dates = monthDays(text);
  if (dates.length !== 2 || /次日|翌日|第二天|隔天|午夜|零点|跨天|过了[一两几\d]+[天夜]|另一|另外|两[份张本封件]|更正|改口|看错|记错|误印|农历|阴历/u.test(text)) return;
  const source = { text, index: 1, revision: '', offset: 0, spans: narrativeSpans(text) };
  const actual = (start: number, evidence: string) => modality(source, {
    scene: 1, revision: '', start, end: start + evidence.length,
  }, evidence) === 'world';
  if (!actual(text.length - phrase.length, phrase) || !dates.every((d) => actual(d.at, d.text))) return;
  const anchors = dates.filter((d) => /今[天日](?:明明|分明|正好|恰好|就|才|已经)?是\s*$/u.test(text.slice(0, d.at)));
  if (anchors.length !== 1) return;
  const today = anchors[0]!;
  const printed = dates.find((d) => d !== today)!;
  const lead = text.slice(0, printed.at).trimEnd();
  const clause = lead.split(/[。！？!?\r\n]/u).at(-1)!;
  const pos = clause.lastIndexOf(subject);
  const label = /^(?:日期栏?|落款|刊期)(?:(?:上|是|为|写着|印着|显示)|[^，,。！？；“”]{0,12}[：:—])?[\s：:—]*$/u;
  // “她看向车票。印刷体的日期是……”只回看紧挨着的一句，不取车票上写的其他日期。
  if (pos >= 0) {
    const detail = clause.slice(pos + subject.length).replace(/^(?:上面?|右下角|左下角|边缘|末尾|头版)?的?(?:印着的?|写着的?|标着的?)?/u, '');
    if (!label.test(detail)) return;
  } else {
    if (!label.test(clause.replace(/^(?:印刷体|手写|打印|印上去)的/u, ''))) return;
    const previous = lead.slice(0, -clause.length).trimEnd().replace(/。$/u, '').split(/[。！？!?\r\n]/u).at(-1)!;
    if (!previous.includes(subject) || /[和与及、]|还有/u.test(previous) || /[，,]/u.test(previous.split(subject).at(-1)!)) return;
  }
  const shift = ['前天', '昨天', '今天', '明天', '后天'].indexOf(relative) - 2;
  // 正文没写年份，平年和闰年的结果不一致时不判。
  const possible = new Set<string>();
  for (const year of [2000, 2001]) {
    const date = new Date(Date.UTC(year, today.month - 1, today.day));
    if (date.getUTCDate() !== today.day) continue;
    date.setUTCDate(date.getUTCDate() + shift);
    possible.add((date.getUTCMonth() + 1) + '月' + date.getUTCDate() + '日');
  }
  if (possible.size !== 1 || possible.has(printed.month + '月' + printed.day + '日')) return;
  return { at: printed.at, reason: '今天是' + today.text + '，按作者指定的末句“' + phrase + '”计算，' + subject
    + '的日期应为' + [...possible][0] + '。只改“' + printed.text + '”这处日期，保留其他内容' };
}

/** “那是……”只允许回指紧挨着的上一句，保留补全后的原文供复查。 */
function datedAntecedent(source: Source, quote: string, subject: string) {
  const found = locate(source, quote);
  if (!found || found.evidence.includes(subject)) return found;
  if (!/^(?:[那这它](?:就|正)?是)/u.test(found.evidence)) return;
  const before = source.text.slice(0, found.origin.start);
  const prev = /(?:^|[。！？\n])([^。！？\n]{1,90}。)\s*$/u.exec(before)?.[1];
  if (!prev || /两[份张个本封件]|另一|还[有放]|[和与及、]|同时/u.test(prev)) return;
  const [, right, extra] = prev.split(subject);
  if (extra !== undefined || !/^[上下里外边旁]?。$/u.test(right ?? '')) return;
  return locate(source, prev + found.evidence);
}

/** 同场的两处叙述需要独立定位。人物说错、改口或隔夜后变了日期都不足以证明矛盾。 */
export function datedPair(text: string, pair: Check & { subject: string }): Check | undefined {
  const subject = pair.subject.trim();
  if (subject.length < 2 || subject.length > 20 || relativeDays(subject).size) return;
  if (english(text)) return englishDatedPair(text, pair);
  const source = { text, index: 1, revision: '', offset: 0 };
  const a = datedAntecedent(source, pair.fact, subject), b = locate(source, pair.evidence);
  if (!a || !b || a.origin.end > b.origin.start) return;
  // 当天的日历日期只交代参照日，不属于物件。保留原引文，单独核对日期所指。
  const dayOf = (s: string) => s.replace(/^今[天日]是[零〇一二三四五六七八九十\d月]{1,9}[号日]。\s*/u, '');
  const first = dayOf(a.evidence), last = dayOf(b.evidence);
  if (!first.includes(subject)) return;
  if (!last.includes(subject)) {
    // “旧报纸”后接“那份报纸”可以回指，“新报纸”或另一个物名不行。
    const noun = subject.replace(/^[新旧]/u, '');
    if (noun.length < 2 || !/^[这那][张本份件封个]/u.test(last) || !last.slice(2).startsWith(noun)) return;
  }
  if (relativeDays(first).size !== 1 || relativeDays(last).size !== 1 || relativeDays(first + ' ' + last).size !== 2) return;
  if ([a, b].some(({ origin, evidence }) => modality(source, origin, evidence) !== 'world')) return;
  const prefix = text.slice(0, a.origin.start).split(/[。！？\n]/u).at(-1)!;
  const span = prefix + text.slice(a.origin.start, b.origin.end);
  if (/次日|翌日|第二天|隔天|隔日|过了[一两几\d]+[天夜]|一夜过去|过了午夜|跨过零点|另一|另外|一份是|一张是|改口|口误|记错|看错|更正|说错|并非|不是|原来|其实/u.test(span)) return;
  return { ...pair, fact: a.evidence, evidence: b.evidence };
}

// 计划中改变物品归属、朝向或信息归属的动作，不能只凭同一物件再次出现就算完成。
const actions = [
  /\b(?:gives?|gave|given|giving|hand(?:s|ed|ing)?|pass(?:es|ed|ing)?)\b/i,
  /\b(?:return(?:s|ed|ing)?|gave back)\b/i,
  /\b(?:take[sn]?|took|taking|collect(?:s|ed|ing)?)\b/i,
  /\b(?:destroy(?:s|ed|ing)?|burn(?:s|ed|t|ing)?|tear(?:s|ing)?|tore|torn)\b/i,
  /\b(?:hide[sn]?|hid|hidden|hiding|conceal(?:s|ed|ing)?)\b/i,
  /\b(?:hear[sd]?|heard|hearing|overheard)\b/i,
  /\b(?:sign(?:s|ed|ing)?)\b/i,
  /\b(?:refuse[sd]?|refusing|decline[sd]?|declining)\b/i,
  /\b(?:tell[s]?|telling|told|reveal(?:s|ed|ing)?|disclos(?:e[sd]?|ing))\b/i,
  /交出|交给|递给|交到|递到|交付|移交|递出/u,
  /归还|交还|还给|送还|还回/u,
  /拿走|取走|带走|收走|夺走|取回/u,
  /翻转|翻过[来去]|翻到背面|反过[来去]|倒过[来去]|倒转|掉转|倒置|颠倒|旋转/u,
  /签字|签名|签下|签上|落款|署名|签署|签了/u,
  /销毁|烧毁|烧掉|焚毁|焚烧|撕碎|撕毁|毁掉/u,
  /透露|告知|说出|告诉|泄露|道出|坦白|说了出来|传达/u,
  /听清|听见|听到|听懂/u,
  /记下|抄下|记录|写下|写在|写上|记在|记到|记住/u,
];

/** 一份引文里的同一段文字不能同时证明“甲催乙交出原件”和“乙交出原件”。 */
function separateActions(parts: string[], evidence: string) {
  if (parts.length < 2) return true;
  const line = normalize(evidence);
  let start = 0;
  for (const part of parts) {
    const detail = normalize(part);
    const at = line.indexOf(detail, start);
    if (at < 0) return false;
    start = at + detail.length;
  }
  return true;
}

/** 计划和证据要指向同一个动作或事物。人在场、发出命令、担心某件事都不证明后果已发生。 */
export function performedTurns(src: Source, turn: Turn, records: Turn[], cast: string[], aliases: string[][] = []) {
  const names = [...new Set(cast)].filter((n) => n.length >= 2).sort((a, b) => b.length - a.length);
  const content = (s: string) => (english(s) ? englishTerms : bigrams)(names.reduce((t, n) => t.replaceAll(n, ' '), s))
    .filter((g) => !/^(?:选择|可能|已经|之前|自己|终于|最终|决定|突然|开始|原本|最后|变成|失去|因此)$/.test(g));
  const speech = /\b(?:said|says?|tell|tells|told|order(?:s|ed)?|ask(?:s|ed)?|admit(?:s|ted)?|refuse[sd]?|promise[ds]?|warn(?:s|ed)?|repli(?:es|ed))\b|告诉|要求|命令|提醒|问|拒绝|答复|答应|承认|说出|谎称|回复|约定|表白|发誓|宣布|坦白|承诺|叮嘱|警告/;
  return (['choice', 'cost', 'result'] as const).flatMap((field) => {
    const goal = turn[field].trim();
    if (!goal) return [];
    // “听从对方的要求翻转照片”要求的是翻转。不能因为修饰语里有“要求”就把命令算成执行。
    const action = goal.replace(/(?:在|应|听从|遵照|按照)[^，。！？]{0,12}的(?:要求|命令|追问|提醒|催促|叮嘱|指令)(?:下|后)?|的要求[。！]?$/gu, ' ');
    const dialogue = speech.test(action.toLowerCase());
    const who = names.find((n) => goal.startsWith(n) && hasName(goal, n));
    const terms = new Set(content(goal));
    // 规划有时把两个人先后做的事塞在同一格。只摘到前一个人的话不能给整格打勾。
    const parts = goal.split(/[，,；;。！!？?]/u).map((s) => s.trim()).filter((s) =>
      names.some((n) => s.startsWith(n) && s.length >= n.length + 2));
    for (const record of records) {
      const proof = locate(src, record[field]);
      if (!proof) continue;
      const { origin, evidence } = proof;
      if (!separateActions(parts, evidence)) continue;
      const mode = modality(src, origin, evidence);
      if (mode === 'dream' || mode === 'uncertain' || mode === 'belief') continue;
      // 摘录可能恰好略去了主语、“没有”、“要求某人”等词。把当前分句开头带回来核对。
      const at = origin.start - src.offset;
      const left = src.text.slice(Math.max(0, at - 50), at).split(/[。！？；\r\n，,]|[.!?;]\s+/u).at(-1)!;
      const clause = (left + evidence).trim().replace(/^(?:于是|因此|后来|随即|随后|这时|最终|但是|然而|最后)/u, '');
      const subject = names.find((n) => clause.startsWith(n) && hasName(clause, n));
      if (who && subject && who !== subject && !aliases.some((a) => a.includes(who) && a.includes(subject))) continue;
      if (who && subject && relatedActor(goal.slice(who.length)) !== relatedActor(clause.slice(subject.length))) continue;
      const actionOnly = (s: string) => subject && english(subject) && s.startsWith(subject + ' ') ? s.slice(subject.length) : s;
      if (english(clause)) {
        if (englishPending.test(actionOnly(clause)) || englishHypothesis.test(clause)) continue;
        if (englishNegation.test(clause) !== englishNegation.test(goal)) continue;
        if (!dialogue && /\b(?:demanded|asked|ordered|urged|told|commanded|instructed)\b.*\bto\b/i.test(clause)) continue;
      }
      if (omittedDenial.test(left) || prospective.test(actionOnly(left)) || /(?:想要|准备)(?:再|真的|立刻|亲自)?$/u.test(left)) continue;
      if (!dialogue && /(?:命令|吩咐|要求|劝说|嘱咐|请求|责令)/u.test(clause)) continue;
      if (/拒绝|不肯|不答应/.test(goal) && /同意|答应|接受/.test(evidence) && !/拒绝|不肯|不答应/.test(evidence)) continue;
      if (mode === 'claim' || /^[“「『"]?你(?:们)?(?:把|去|给我|快|先|必须|马上)/.test(evidence)) {
        if (!dialogue || field === 'cost') continue;
      }
      if (prospective.test(actionOnly(evidence)) || /计划|也许|假如|如果|要是|万一|可能会|仿佛|似乎/.test(evidence)
        || quantityConflict(goal, evidence)) continue;
      if (!evidence.includes(goal)) {
        const shared = new Set(content(evidence).filter((term) => terms.has(term)));
        const required = dialogue ? [] : actions.filter((verb) => verb.test(action));
        if (required.some((verb) => !verb.test(evidence))) continue;
        // “递给”和“交给”可以互证，仍须有物件等其他共同内容。
        if (!shared.size || (terms.size > 2 && shared.size === 1
          && (!required.length || required.some((verb) => verb.test([...shared][0]!))))) continue;
      }
      if (/(?:并不|没有|未能|没能|从未|并未|并非|根本没|未曾|不曾|不肯|拒绝|差点|险些)/.test(evidence)
        && !/(?:不|没|未|拒绝|放弃|失去|无法)/.test(goal)) continue;
      return [{ field, ...proof }];
    }
    return [];
  });
}

/** 只核对明确引出、能数清的短语。混排、问句、片段和角色故意说错的情况留给作者。 */
export function phraseCounts(text: string, direction: string): Violation[] {
  if (english(text)) return englishPhraseCounts(text, direction);
  if (!text.includes('个字') || /口误|谎|骗|故意|听错|数错|念错|说错|误读|错字/u.test(direction)) return [];
  const out: Violation[] = [];
  const labels = /(?:写着|写了|写下|刻着|刻了|印着|念出|读出|说出|只说了?|只有|最后是|一共是?|留下)([一二两三四五六七八九十0-9０-９]{1,3})个字(?:[：:]|…{2}|—{2})[ \t　]*(?:[“「『‘"](\p{Script=Han}{1,24})[”」』’"]|(\p{Script=Han}{1,24})(?=[。！!\r\n]|$))/gu;
  for (const m of text.matchAll(labels)) {
    const phrase = (m[2] ?? m[3])!;
    if (direction.includes(m[0]) || direction.includes(m[1] + '个字')) continue;
    const nearby = text.slice(Math.max(0, m.index - 22), m.index + m[0].length + 22);
    if (/故意|错了|口误|误读|纠正|改口|撒谎|念错|没看清|看不清|听不清|不是|并非|还没|没有|只听到|记不清/u.test(nearby)) continue;
    const n = [...phrase].length;
    const delta = numbersNotIn(m[1] + '个字', n + '个字', { countQuantities: true });
    if (m[1] === '一' ? n === 1 : delta.length !== 1 || !/^\d+$/u.test(delta[0]!)) continue;
    out.push({ reason: '“' + phrase + '”有' + n + '个汉字。保留这句原话，把前面的“' + m[1] + '个字”改对或省去', at: m.index });
  }
  return out;
}

/** “林晚”“晚报”和故事发生在雨夜都不能说明什么时候有人接听。 */
export function mentionsCallWindow(text: string, period: string) {
  if (english(period)) return englishCallMention(text, period);
  const times = [
    /夜间|夜里|晚上|晚间|入夜|夜晚|夜班|深夜|半夜|午夜|凌晨|天黑|晚[零一二三四五六七八九十\d]/u,
    /白天|日间|白昼|白班|天亮后/u, /周末|双休|周六|周日|星期[六天日]/u, /工作日|周一到周五|周一至周五/u,
  ];
  const time = times.find((pattern) => pattern.test(period));
  const lines = text.split(/[。！？!?”」』\r\n；;]|[，,](?!(?:那边|这边|对面)?(?:才|就有人接|拨打))/u);
  return !!time && lines.some((line) => time.test(line)
    && /接听|有人接|接电话|接通|接线|才接|能接|只接|打得通|打通|拨通|拨打|能打|有效|生效|开通|专用|值守|可以打/u.test(line)
    && !/没(?:有)?人接|不(?:会|能)?接|无人接|无效|不通|不生效|不能打|无法|不许|接听不了|不在/u.test(line));
}

/** 指定号码和接听时段是两项不同要求。只在报号处能唯一定位时建议改这一段。 */
export function callWindow(text: string, direction: string): Violation[] {
  if (english(direction)) return englishCallWindow(text, direction);
  const limit = /(?:仅|只)(?:限|在|有|能|能在)?(夜间|晚上|夜里|晚间|白天|日间|周末|工作日)(?:才|能|可以){0,2}(?:有人接(?:听|电话)?|接听|接通|接电话|打通)/u.exec(direction);
  if (!limit || !/分机|电话|联络|热线|号码/u.test(direction) || mentionsCallWindow(text, limit[1]!)) return [];
  const anchors = spokenQuotes(text).filter((m) => /分机|号码|热线|电话号|电话[是为：:]/u.test(m[1]!));
  if (anchors.length !== 1 || direction.includes(anchors[0]![1]!)) return [];
  return [{ at: anchors[0]!.index, reason: '作者要求“' + limit[0] + '”。在报号的台词里交代接听时段，保留原号码' }];
}

/** 只提醒新写稿里孤立出现、与在场人物相差一个字的说话人姓名。相同姓氏有多个人时不猜。
 * 只作为一次修订建议，不自动替换姓名，不据此拒绝保存。 */
export function speakerSpelling(text: string, cast: string[], knownText: string): Violation[] {
  if (english(text)) return englishSpeakerSpelling(text, cast, knownText);
  const names = [...new Set(cast.filter((n) => /^[\p{Script=Han}]{2,3}$/u.test(n)))];
  const findings: Violation[] = [];
  for (const m of text.matchAll(/(?:^|[。！？，；”」』\s])([\p{Script=Han}]{2,3})(?=的(?:声音|嗓音|语气|话音|嗓门)|(?:补充|解释|回答|追问|提醒|反问|嘱咐)道|(?:低声|轻声|沉声|高声)(?:问|说|回答))/gu)) {
    const name = m[1]!;
    if (/^[大小老阿他她你我那这]/u.test(name) || /[父母爸妈爷哥姐弟妹叔嫂姨伯婶姑婆总氏家]|警官|医生|老师|先生|女士|师傅|主任|队长|教授/u.test(name)
      || names.includes(name) || knownText.includes(name) || text.indexOf(name) !== text.lastIndexOf(name)) continue;
    const family = names.filter((n) => n[0] === name[0]);
    const other = family[0];
    if (!other || family.length !== 1 || !text.includes(other) || name.length !== other.length
      || [...name].filter((c, i) => c !== other[i]).length !== 1) continue;
    findings.push({ reason: '核对说话人“' + name + '”是否应为同场的“' + other + '”，同一人的姓名前后应一致',
      at: m.index + m[0].length - name.length });
  }
  return findings;
}
const quoted = /[“「『"]([^”」』"\r\n]{1,180})[”」』"]/gu;
const spokenQuotes = (text: string) => [...quoteMarks(text).matchAll(quoted)].filter((q) => !unspokenQuote(text, q.index, q.index + q[0].length));
const no = /(?:不必|不要|不想|不得|不能|无需|避免|不以|不要以|不用|别)(?:再|去|把|让|将)?$/;
const lastLine = /(?:最后一句(?:话)?|最后一行|末句|结尾|收尾)(?:请|要|需|就|必须|务必|一定|严格|逐字|原样|一字不[改差]地?|写成|写作|写|用|留|只能|为|是|[：:\s])*$/;
const utterance = /(?:逐字(?:写|保留|照抄|说出)|原样(?:写[下出]?|保留|说出)|必须(?:写[下出]?|保留|说出|出现)|不能改动)(?:这句(?:话)?|[：:\s])*$/;
const keepLineZh = /(?:不要|不许|不得|不能|禁止|别)(?:让[^，。！？\n]{1,10})?(?:提前|中途|先|就此)?(?:挂(?:断|掉|了)?(?:电话|听筒)|挂断(?=[，。！？\n]|$)|结束通话)|(?:电话|通话)(?:始终|一直|仍然?|要|保持|必须|最后|还|得|都|是|继续)*(?:通着|接通状态|保持接通|没有挂断|不能断)|整场留在电话中/;
export const keepLine = new RegExp(keepLineZh.source + '|' + englishKeepLine.source, 'iu');
// “电话在一阵沉默中结束”是明确断线。“电话那头安静了”不说明通话状态。
const disconnected = /(?:电话|通话|线路)(?:突然|已(?:经)?|就此|最终|随即|就|被|匆匆|悄然|在[^，。！？；：“”\n]{1,16}(?:中|里|后)){0,2}(?:中断|结束|断了|切断|挂了|挂断|告终|收场)/u;
const withDisconnection = (other: RegExp) => new RegExp(disconnected.source + '|' + other.source, 'gu');
const ended = withDisconnection(/(?:挂断|挂掉|挂了)(?:了|这通|手里的)?(?:电话|手机|听筒)?|(?:只剩下?|传来|响起|[一二两三几数]声|变成了?)[^。！？”\n]{0,10}忙音(?!般|似的|一样|一样的)|(?:电话|听筒|耳边)[^。！？”\n]{0,9}忙音(?!般|似的|一样)/);
// 对以后拨号的预测与本次通话的实际状态分开。完成体“挂断了”仍须检查。
function predictedEnd(left: string, action: string) {
  const cue = action.endsWith('忙音') ? left + action.slice(0, -2) : left;
  return !action.includes('了') && /(?:将会|会|可能|恐怕|也许|将)(?:直接|立即|自动|马上|立刻|突然|很快|被|遭到|听到|听见|传来|响起|一声|就){0,4}$/u.test(cue);
}
const disclaim = /(?:没|没有|还没|未|并未|不曾|不敢|不会|不要|不许|不能|想|要|别|差点|差一点|险些|正要|等他|如果|上次|昨天|才没有|拒绝|阻止|以为)(?:就|去|再|把|真|立刻|直接|让他|让她|听到|听见|传来|响起|等到|任何|一声){0,4}$/;

// A sound in the background does not identify the person who caused
// it. Check both narrative claims and the premise of a motive question.
// Leave “who”, “whether” and reactions to the sound open.
export function unassignedSound(claim: string, evidence: string, kind: 'motive' | 'statement') {
  if (english(claim)) {
    const event = kind === 'motive' ? /\bwhy (?:did|does|would|had) ([^,?.!]{1,70})/iu.exec(claim)?.[1] : claim;
    if (!event || /\b(?:think|believe|suspect|hear|say|ask|see|claim|wonder|make|not|never|whether|who|might|maybe)\b/iu.test(event)) return;
    const whistle = /\b(?:bl(?:ow|ew) (?:\w+ ){0,3}whistles?|whistled)\b/iu.exec(event)
      ?? (kind === 'motive' && /^(?:[\p{L}’'-]+ ){1,4}(?<!\b(?:a|the|that|his|her) )whistle\b/iu.exec(event));
    if (whistle && /\bwhistles?\b/iu.test(evidence)
      && !/\b(?:whistled|whistling|blow|blowing|blew|blown|gave|let out|sounded (?:the|a|one|two|three))\b/iu.test(evidence)) return whistle[0];
    const knock = /\bknock(?:ed)? (?:at|on)\b/iu.exec(event);
    if (knock && /\bknocks?\b/iu.test(evidence) && !/\b(?:knocked|knocking|rapped|beat|struck|gave)\b/iu.test(evidence)) return knock[0];
    return;
  }
  const event = kind === 'motive' ? /(?:为何|为什么|怎么会)([^，。？！、]{1,32})/u.exec(claim)?.[1] : claim;
  if (!event) return;
  const action = /吹[^的，。]{0,6}哨|敲[^的，。]{0,6}门(?!声)/u.exec(event);
  if (!action || /以为|猜|觉得|听|说|怀疑|问|看|认为|谁|没|不|让|是否|有人|似乎|可能/u.test(event.slice(0, action.index).split(/[。！？]/u).at(-1)!)) return;
  if (action[0].startsWith('吹')) {
    if (/(?:响|传来|听见|听到).{0,10}哨/u.test(evidence) && !/(?:吹|打|发出|弄响).{0,8}哨/u.test(evidence)) return action[0];
  } else if (/(?:响|传来|听见|听到).{0,10}敲门声|门.{0,3}响/u.test(evidence)
    && !/敲.{0,6}门(?!声)|叩门|拍门/u.test(evidence)) return action[0];
}

/** 拿出、递出了一份文件并不能说明收件人已经看过。只处理明确声称读过的情况，
 * 保留“她看了吗”“准备查阅”等仍开放的可能性。 */
export function unsupportedReading(claim: string, scene: string): string | undefined {
  if (english(claim)) {
    if (!/\b(?:found|produced|fetched|handed|pulled out|took out|brought|retrieved)\b/i.test(scene)
      || /\b(?:read|reads|reading|saw|seen|looked|look[s]? at|check(?:s|ed|ing)?|scan(?:s|ned|ning)?|inspect(?:s|ed|ing)?|studied|review(?:s|ed|ing)?|glanced|examined|skimmed)\b/i.test(scene)) return;
    const m = /\b(?:read|reads|looked at|checked|reviewed|examined|studied|inspected)\s+(?:[\w’'-]+\s+){0,4}(?:bill|invoice|report|receipt|letter|note|file|message|statement|document|contract|record|email)\b/i.exec(claim);
    if (!m) return;
    const lead = claim.slice(0, m.index).split(/[.!?;\n]/).at(-1)!;
    if (!/\b(?:did|does|do|whether|if|not|never|to|will|can|could|would|has|had|might|may|before)\b/i.test(lead) && !englishNegation.test(lead)) return m[0];
    return;
  }
  if (!/找出|拿出|拿来|递[给出过]|掏出|取出|翻出|找[了到]|找.{1,5}出来/u.test(scene)
    || /看|读|瞧|扫[了过一]|过目|查阅|翻阅|审阅|浏览|核对|细查|审查|盯|瞥/u.test(scene)) return;
  const m = /(?:查看|翻阅|查阅|阅读|读完|看过|看完|审阅|浏览)[^，。？！\n]{0,8}(?:单子|账单|费单|发票|收据|报告|合同|文件|信件|纸条|邮件|短信|记录|材料)/u.exec(claim);
  if (!m) return;
  const lead = claim.slice(0, m.index).split(/[，。！？；\n]/).at(-1)!;
  if (!/没|未|不|能否|是否|有没有|若|如果|要求|打算|准备|想|计划|打听|询问|可能|也许|让|等/u.test(lead)
    && !/^(?:[了过]?[吗么？?]|之前|前|与否)/u.test(claim.slice(m.index + m[0].length))) return m[0];
}

/** 摘要可能把“我先挂了”写成通话已结束，把一句命令写成对方已经照做。
 * 这类会改变下一场起点的结果需要在叙述里另有依据。证据不足时交回原文。 */
export function unsupportedOutcome(summary: string, source: Source, cast: string[][]) {
  if (english(summary) && english(source.text)) {
    // Small models sometimes turn a plan or an old location into a completed
    // transfer. A summary without matching narration must not become memory.
    const events = [
      /\b(?:retriev(?:es?|ed)|recover(?:s|ed)?|collect(?:s|ed)?|pick(?:s|ed)? up|took|takes?|grab(?:s|bed)?|snatch(?:es|ed)?)\b/gi,
      /\b(?:gave|gives?|hand(?:s|ed)? over|pass(?:es|ed)?|deliver(?:s|ed)?|return(?:s|ed)?)\b/gi,
      /\b(?:hung up|hangs? up|disconnect(?:s|ed)?|(?:end(?:s|ed)?|cut(?:s)? off) the call)\b/gi,
    ];
    const asserted = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].filter((m) => {
      const lead = text.slice(Math.max(0, m.index - 90), m.index).split(/[.!?;\n]/).at(-1)!;
      return !englishNegation.test(lead) && !englishHypothesis.test(lead) && !englishPending.test(lead)
        && !englishBelief.test(lead) && !englishReport.test(lead) && !englishDream.test(lead)
        && !/\b(?:to|might|would|could|can|must|should|let|asked|refused|failed)\s+$/i.test(lead);
    });
    for (const pattern of events) {
      const claim = asserted(summary, pattern)[0];
      if (!claim) continue;
      const supported = asserted(source.text, pattern).some((m) => {
        const start = source.offset + m.index;
        return modality(source, { scene: source.index, revision: source.revision, start, end: start + m[0].length }, m[0]) === 'world';
      });
      if (!supported) return claim[0];
    }
    return;
  }
  const busy = /忙音(?!般|似的|一样)/gu;
  const comply = /照(?:着)?[办做]|依言|执行[了过]?(?:他|她|对方)?的?(?:命令|指令|指示)|服从了?(?:命令|指示)/gu;
  const close = withDisconnection(/挂断(?:了)?(?:电话|手机|听筒)?|挂[了掉](?:了)?(?:电话|手机|听筒)|结束了?通话/u);
  const prefix = (text: string, i: number) => text.slice(Math.max(0, i - 36), i).split(/[，,。！？!?\n“”]/u).at(-1)!;
  const asserted = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].filter((m) => {
    const left = prefix(text, m.index);
    return !((pattern === close || pattern === busy) && predictedEnd(left, m[0])) && !disclaim.test(left) && !omittedDenial.test(left) && !prospective.test(left)
      && !/(?:要求|命令|希望|请求|让|能否|是否|答应|拒绝|假装|催促|如果|问|等着|准备|以为|自称|说要)[^后]{0,10}$/u.test(left)
      && !/^(?:前|之前|吗|[?？]|的话|的打算|的念头)/u.test(text.slice(m.index + m[0].length));
  });
  const actor = (text: string, i: number) => {
    const left = prefix(text, i);
    return cast.find((forms) => forms.some((name) => left.startsWith(name) && !relatedActor(left.slice(name.length))));
  };
  const happened = (pattern: RegExp, owner?: string[]) => asserted(source.text, pattern).some((m) => {
    if (owner && actor(source.text, m.index) !== owner) return false;
    const start = source.offset + m.index;
    const at = { scene: source.index, revision: source.revision, start, end: start + m[0].length };
    return modality(source, at, m[0]) === 'world';
  });
  if (asserted(summary, close).length && !happened(close) && !happened(busy)) return '通话已经结束';
  if (asserted(summary, comply).some((m) => !happened(comply, actor(summary, m.index)))) return '人物已经照做';
}

/** 只在作者限制了询问范围时，请检查者逐句核对实际问了什么。 */
export const questionLimit = (direction: string) => english(direction) ? englishQuestionLimit(direction)
  : direction.match(/(?<![不别])只(?:能|许|可|准)?(?:追问|询问|问及|问|打听)[^，。！？；\n]{2,50}/u)?.[0];

/** “甲拒绝……”是本场要演出的决定。“起初拒绝，后来同意”按作者给出的转折写。 */
export function refusal(direction: string, names: string[]) {
  if (english(direction)) return englishRefusal(direction, names);
  if (!/拒绝|拒不|不肯/u.test(direction)) return;
  const order = [...names].filter((n) => n.length >= 2).sort((a, b) => b.length - a.length);
  for (const clause of direction.replace(quoted, ' ').split(/[，,。！？；;\n]/u)) {
    const line = clause.trim().replace(/^(?:让|请让|要让|要求|本场|这一场)/u, '');
    const actor = order.find((n) => line.startsWith(n));
    if (!actor || !direction.includes(line)) continue;
    const action = /^(?:必须|明确|当面|坚决|始终|直接|仍然?|继续){0,2}(?:拒绝|拒不|不肯)(.{1,22})$/u.exec(line.slice(actor.length))?.[1]?.trim();
    if (!action || /^(?:了|过|的|时|后|之前|之后)|但|随后|后来|改口|转而/u.test(action)) continue;
    const tail = direction.slice(direction.indexOf(line) + line.length);
    if (/(?:随后|后来|最终|最后|之后|然后|又|却|改口|转而|还是|但)[^。！？\n]{0,9}(?:同意|答应|改口|松口|妥协)|改变主意/u.test(tail)) continue;
    return { actor, action, line };
  }
}

export const DecisionSchema = z.object({
  verdict: z.enum(['拒绝', '答应或照办', '未写到', '不明']),
  evidence: z.string(), reason: z.string(),
});

/** 交代难处也可能是一种委婉拒绝。只建议改稿，不能按反向动作阻止保存。
 * 复核者能指出原话时只改这一段。不能唯一定位、话没出口或属于别人时不动这一段。 */
export function refusalSuggestion(order: NonNullable<ReturnType<typeof refusal>>, text: string, cast: string[][],
  review: z.infer<typeof DecisionSchema>): Violation | undefined {
  const reason = english(order.line) ? refusalPrompt(order) : '作者要求“' + order.line + '”。在' + order.actor + '的台词里补一句明确的拒绝，用第一人称直接否定“' + order.action
    + '”这个动作。只解释难处仍不够。保留其他信息';
  if (review.verdict === '未写到' && review.reason.trim()) return { reason };
  if (review.verdict !== '拒绝') return;
  const source = { text, index: 0, offset: 0, revision: '' };
  const proof = locate(source, review.evidence);
  if (!proof || unspokenEvidence(source, proof.origin, proof.evidence) || modality(source, proof.origin, proof.evidence) === 'dream') return;
  const { start, end } = proof.origin;
  const lineAt = text.lastIndexOf('\n', start - 1) + 1;
  const line = text.slice(lineAt).split('\n', 1)[0]!;
  const speech = spokenQuotes(line).find((q) => lineAt + q.index < end && lineAt + q.index + q[0].length > start);
  if (!speech) return;
  const actor = cast.find((names) => names.includes(order.actor)) ?? [order.actor];
  const tag = taggedSpeech(line, speech.index, speech.index + speech[0].length, cast.flat());
  const narration = line.replace(quoted, ' ');
  if (tag) {
    if (!actor.includes(tag.name)) return;
  } else if (cast.flat().some((n) => !actor.includes(n) && narration.includes(n))
    || actor.some((n) => narration.includes(n) && relatedActor(narration.slice(narration.indexOf(n) + n.length)))) return;
  if (english(order.line)) return weakRefusal(line) ? { reason, at: start } : undefined;
  if (/拒绝|拒不|回绝|谢绝|不肯|不行|不能|不会|不愿|不准|别想|不可能|办不到|免谈|没门|没法|无法|无权|休想|摇了?摇?头|推了?回去/u.test(line)) return;
  const action = order.action.replace(/^(?:帮忙|帮[我你他她]|替[我你他她]|去)/u, '');
  const verb = action[0];
  if (verb && (['不', '不想', '不再', '别', '不去', '不给你'].some((prefix) => line.includes(prefix + verb))
    || ['不了', '不成', '不到'].some((suffix) => line.includes(verb + suffix)))) return;
  return { reason, at: start };
}

/** 仅把明确发生、说话人相符的反向动作当作冲突。沉默、旁人的决定和旧事不能证明改口。 */
export function decisionCheck(order: NonNullable<ReturnType<typeof refusal>>, text: string, names: string[][],
  review: z.infer<typeof DecisionSchema>): Check[] {
  if (review.verdict !== '答应或照办' || !review.reason.trim()) return [];
  if (english(order.line)) return englishDecision(order, text, names, review.evidence)
    ? [{ fact: order.line, evidence: review.evidence, reason: review.reason, verdict: '矛盾' }] : [];
  const src = { text, index: 0, offset: 0, revision: '' };
  const proof = locate(src, review.evidence);
  if (!proof || unspokenEvidence(src, proof.origin, proof.evidence)) return [];
  const { evidence, origin } = proof;
  const mode = modality(src, origin, evidence);
  if ((mode !== 'claim' && mode !== 'world') || /[?？]|假如|如果|当年|上回|以前|那时候|记得|拒绝|不肯|不(?:能|会|行|可以)|没(?:有|能)?查|不查|别想|不可能|没法|无法|无权|办不到/u.test(evidence)) return [];
  const verb = actions.find((v) => v.test(order.action));
  const at = verb?.exec(evidence)?.index ?? evidence.indexOf(order.action);
  if (at >= 0 && omittedDenial.test(evidence.slice(0, at))) return [];
  const object = verb ? order.action.replace(verb, '').replace(/^(?:给|把|将|了|那份|这份)/u, '') : '';
  if (!evidence.includes(order.action) && !(verb?.test(evidence) && (!object || evidence.includes(object)))
    && !(/查档|调档/u.test(order.action) && /(?:查|调)(?:出|阅|取|了|到)[^。！？，]{0,8}(?:档案|记录)/u.test(evidence))) return [];
  if (quantityConflict(order.action, evidence)) return [];
  const prefix = text.slice(Math.max(0, origin.start - 48), origin.start).split(/[，,。！？\n]/u).at(-1)!;
  if (omittedDenial.test(prefix) || /假如|如果|当年|当时|以前|记得|回忆|谎称|假装|拒绝|不肯|不答应|不愿/u.test(prefix)) return [];
  const owner = names.find((ns) => ns.includes(order.actor)) ?? [order.actor];
  const start = text.lastIndexOf('\n', origin.start - 1) + 1;
  const end = text.indexOf('\n', origin.end);
  const line = text.slice(start, end < 0 ? undefined : end);
  const speech = spokenQuotes(line).find((m) => m.index <= origin.start - start && m.index + m[0].length >= origin.end - start);
  const tag = speech && taggedSpeech(line, speech.index, speech.index + speech[0].length, names.flat());
  const voice = line.replace(quoted, ' ');
  if (tag) {
    if (!owner.includes(tag.name)) return [];
  } else if (!owner.some((name) => voice.includes(name) && !relatedActor(voice.slice(voice.indexOf(name) + name.length)))
    || names.some((ns) => !ns.includes(order.actor) && ns.some((name) => voice.includes(name)))) return [];
  return [{ fact: order.line, evidence, reason: review.reason, verdict: '矛盾' }];
}

/** 查档的结果有时只占两个短句，连同署名一起核对。回忆当年的值班情况仍然允许。 */
function lookupReversal(order: NonNullable<ReturnType<typeof refusal>>, text: string, names: string[]) {
  if (!/^(?:帮忙|帮.{1,4}|去|替.{1,4})?(?:查|翻查|调|调取|查询|查阅|调阅)(?:档|档案|记录|.{1,8}(?:档案|记录))$/u.test(order.action)) return;
  for (const m of text.matchAll(/[^\n\r]+/gu)) {
    const line = m[0];
    const voice = line.replace(quoted, ' ');
    const at = voice.indexOf(order.actor);
    if (at < 0 || relatedActor(voice.slice(at + order.actor.length)) || names.some((n) => n !== order.actor && voice.includes(n))
      || /梦见|梦里|假装|骗|谎|假如|如果|当年|以前|上次|早就|记得|曾经|预想|猜测|以为|回忆/u.test(line)) continue;
    for (const q of spokenQuotes(line)) {
      const reply = q[1]!.trim();
      const tag = taggedSpeech(line, q.index, q.index + q[0].length, names);
      const after = line.slice(q.index + q[0].length).trimStart();
      const voiceTag = after.startsWith(order.actor) && /^的(?:声音|语气|嗓音|话音)/u.test(after.slice(order.actor.length));
      if (tag?.name !== order.actor && !voiceTag) continue;
      if (/^(?:好了[，,]|我|刚刚?|已经|现在){0,3}(?:查到了|调出来了)[。！!，,]/u.test(reply)
        && /(?:记录|档案|登记表)(?:上|中|里)?(?:显示|写着|记着|记载|表明)/u.test(line)) return m.index + q.index;
    }
    if (/(?:^|[。！？\s])$/u.test(voice.slice(0, at)) && /^(?:随即|只好|终于|还是|已经|立刻|当场|转身){0,3}(?:调出|查阅|翻查|调阅|调取)了[^。！？，\n]{0,10}(?:档案|记录)/u.test(voice.slice(at + order.actor.length))
      && !/[？?]|之前|的话|打算|计划|要求|想让/u.test(voice)) return m.index;
  }
}

export const TopicSchema = z.array(z.object({
  evidence: z.string(), speaker: z.string().optional(), reason: z.string(),
  verdict: z.enum(['范围内', '越界', '其他人或指定原句', '不确定']),
})).default([]);

/** 编号对应实际出现的位置。同一句话可能先后由两个人说，不能用第一次出现的位置代替。 */
export function questionAttribution(direction: string, text: string, cast: string[][]) {
  const fact = questionLimit(direction);
  const lead = fact ? direction.slice(0, direction.indexOf(fact)).split(/[。！？；.!?;\n]/u).at(-1)!.trim()
    .replace(/^(?:please |have |make |let )+/i, '') : '';
  const named = cast.filter((forms) => forms.some((name) => hasName(lead, name)));
  const owner = named.length === 1 && named[0]!.some((name) => lead.startsWith(name)) ? named[0] : undefined;
  const names = owner ? cast.flat() : [];
  const quotes = spokenQuotes(text).map((q) => ({
    line: q[1]!, tag: owner ? taggedSpeech(text, q.index, q.index + q[0].length, names)?.name : undefined,
  }));
  const rows = quotes.flatMap(({ line, tag }) =>
    (line.match(/[^。！？.!?\n]+[？?]/gu) ?? []).map((q) => ({ line: q.trim(), tag })));
  // 有明确署名时以原文为准。未署名时才采用能对应到已知人物的模型标注。
  function other(line: string, index?: number, speaker?: string) {
    if (!owner) return false;
    const matches = index === undefined ? quotes.filter((q) => q.line.includes(line)) : rows.slice(index, index + 1);
    if (matches.some((q) => q.tag && owner.includes(q.tag))) return false;
    if (matches.length && matches.every((q) => q.tag)) return true;
    return !!speaker && names.includes(speaker) && !owner.includes(speaker);
  }
  function misassigned(check: Check) {
    if (!owner || !fact || !check.fact.includes(fact) || !direction.includes(check.fact)) return false;
    const cited = rows.filter((q) => check.evidence.includes(q.line));
    return cited.length > 0 && cited.every((q) => q.tag && !owner.includes(q.tag));
  }
  return { owner, questions: rows.map((q) => q.line), other, misassigned };
}

export const QuestionReview = z.object({ reviews: z.array(z.object({
  id: z.string(), speaker: z.string(), needed: z.string(),
  verdict: z.enum(['直接可答', '需要别的事', '其他人或指定原句', '不确定']),
})) });

/** 知道限制的是谁时，程序按原文署名和作者指定的台词排除例外。
 * 复核者仍要填说话人，但只判断资料够不够，避免整组问话被判为例外。 */
export function questionReviewSchema(ids: string[], knownSpeaker: boolean) {
  const item = QuestionReview.shape.reviews.element;
  const verdict = knownSpeaker ? item.shape.verdict.meta({ enum: ['直接可答', '需要别的事', '不确定'] }) : item.shape.verdict;
  return z.object({ reviews: z.array(item.extend({ id: z.string().meta({ enum: ids }), verdict })).meta({ maxItems: ids.length }) });
}

/** 作者指定的台词和编号表外的猜测都不作为越界依据。对同一问的判断有冲突时保留原稿。 */
export function reviewedTopics(direction: string, text: string, result: z.infer<typeof QuestionReview>, shown: string[], attribution = questionAttribution(direction, text, [])) {
  const flagged = result.reviews.filter((r) => /^Q[1-9]\d*$/u.test(r.id) && r.verdict === '需要别的事'
    && r.needed.trim() && !result.reviews.some((v) => v.id === r.id && (v.verdict !== r.verdict || v.speaker !== r.speaker)));
  return topicChecks(direction, text, flagged.map((r) => ({
    evidence: r.id, speaker: r.speaker, verdict: '越界', reason: (english(direction) ? 'This question also requires ' : '问话超出限定范围，作答还需要') + r.needed.trim(),
  })), shown, attribution);
}

export function topicChecks(direction: string, text: string, topics: z.infer<typeof TopicSchema>, shown: string[] = [], attribution = questionAttribution(direction, text, [])): Check[] {
  const fact = questionLimit(direction);
  if (!fact) return [];
  const spoken = spokenQuotes(text).map((m) => m[1]!);
  const required = [...quoteMarks(direction).matchAll(quoted)].map((m) => m[1]!);
  return topics.flatMap(({ verdict, evidence, reason, speaker }) => {
    const quote = evidence.trim().replace(/^[“「『"]|[”」』"]$/gu, '');
    const key = /^Q([1-9]\d*)(?:[：:\s]+(.+))?$/u.exec(quote);
    const raw = key ? shown[Number(key[1]) - 1] ?? '' : quote;
    if (key?.[2] && key[2].trim().replace(/^[“「『"]|[”」』"]$/gu, '') !== raw) return [];
    if (verdict !== '越界' || !reason.trim() || raw.length < 4 || !spoken.some((q) => q.includes(raw))
      || required.some((q) => q.includes(raw) || raw.includes(q))
      || attribution.other(raw, key ? Number(key[1]) - 1 : undefined, speaker?.trim())) return [];
    return [{ fact, evidence: raw, reason, verdict: '矛盾' as const }];
  });
}

export function quotedRequirements(direction: string) {
  return [...quoteMarks(direction).matchAll(quoted)].map((m) => {
    const before = direction.slice(0, m.index).split(/[，,。？！；;\n]/).at(-1)!.trim();
    const after = direction.slice(m.index + m[0].length).trimStart();
    const end = before.match(lastLine) ?? before.match(/\b(?:(?:end|close|finish)(?:\s+(?:the |this )?(?:scene|chapter|story))?(?:\s+(?:exactly|verbatim))?\s+(?:with|on)|(?:final|last)\s+(?:sentence|line|words?)(?:\s+(?:must be|is|should be|must read))?)(?:\s+(?:the|exact|line|words?|phrase|verbatim|exactly|sentence))*\s*[:=]?\s*$/i);
    const suffix = /(?:以|用)$/.test(before) && /^(?:作为|做|作|为)?(?:收尾|结尾|最后一句)/.test(after);
    return { phrase: m[1]!, before, ending: !!end || suffix, negative: /\b(?:do not|must not|don['’]t|never|avoid)\s*$/i.test(before.slice(0, end?.index)) || no.test(before.slice(0, end?.index ?? -1)) || no.test(before) };
  });
}

const boundary = (prefix: string) => /(^|[.。！？!?\r\n“「『"：:…‘'])[ \t　]*$/u.test(prefix);
function endsWithSentence(text: string, phrase: string) {
  const body = text.trimEnd().replace(/[”」』"’']+$/u, '');
  return body.endsWith(phrase) && boundary(body.slice(0, -phrase.length));
}

/** 模型有时给作者逐字指定的末句加上“我问的是，”。只去掉末句引号内单独的引导语，
 * 前面可有已知人物的称呼。带否定、条件、动作或其他信息的句子交给修订。 */
export function trimEndingCue(direction: string, text: string, names: string[]) {
  const ends = quotedRequirements(direction).filter((r) => r.ending && !r.negative);
  if (ends.length !== 1 || !/逐字|原样|一字不|\b(?:exact(?:ly)?|verbatim|word for word)\b/i.test(ends[0]!.before)) return text;
  const { phrase } = ends[0]!;
  const at = text.indexOf(phrase);
  if (at < 0 || at !== text.lastIndexOf(phrase) || !/[.。！？!?]$/u.test(phrase)
    || !/^[”」』"’']\s*$/u.test(text.slice(at + phrase.length))) return text;
  const before = text.slice(0, at);
  if (english(ends[0]!.before)) {
    const extra = /[“"‘']((?:([A-Z][a-z]+), )?(?:What I(?:'m|’m| am) asking is|My question is|What I mean is)[,:]\s*)$/u.exec(before);
    return extra && (!extra[2] || names.includes(extra[2])) ? before.slice(0, -extra[1]!.length) + text.slice(at) : text;
  }
  if (!/[“「『"][^”」』"\r\n]*$/u.test(before)) return text;
  const cue = before.match(/[“「『"。！？!?]([ \t　]*([\p{Script=Han}]{2,4}[，,]\s*)?我(?:真正|想|要|只想|刚才)?(?:问|说)的是[，,]\s*)$/u);
  if (!cue || (cue[2] && !names.includes(cue[2].trim().slice(0, -1)))) return text;
  return before.slice(0, -cue[1]!.length) + text.slice(at);
}

/** 明确的末句已写出来，模型又续了一小段。只在新生成的稿件中收尾，原输出仍在调用记录里。 */
export function stopAtEnding(direction: string, text: string): string {
  const endings = quotedRequirements(direction).filter((r) => r.ending && !r.negative);
  if (endings.length !== 1) return text;
  const { phrase } = endings[0]!;
  if (!/[.。！？!?]$/.test(phrase) || endsWithSentence(text, phrase)) return text;
  const pos = text.indexOf(phrase);
  if (pos < 0 || pos !== text.lastIndexOf(phrase) || !boundary(text.slice(0, pos))) return text;
  const after = text.slice(pos + phrase.length);
  if (after.length > Math.min(250, text.length * 0.35)) return text;
  const prefix = text.slice(0, pos + phrase.length) + (after.match(/^[”」』"’']+/)?.[0] ?? '');
  if (/[“「『][^”」』]*$/.test(prefix) || (prefix.match(/"/g)?.length ?? 0) % 2 !== 0) return text;
  return prefix;
}

/** 对逐字末句和停笔位置，已经逐字通过的结果优先于模型关于位置的判断。 */
export function mistakenEndingCheck(direction: string, text: string, check: Check) {
  if (!direction.includes(check.fact.trim())) return false;
  const position = /停笔|未(?:严格)?停在对话结束处|句后.{0,6}(?:仍|还|又|继续|出现|有)|后面还有|未逐字|没有逐字|(?:最后一句|结尾|末句).{0,6}(?:不符|不一致|不同|改成|变成)|\b(?:does not end|continues? after|not verbatim|extra (?:words|text) after|final (?:sentence|line) (?:differs|is missing|does not match)|missing (?:a |the )?(?:period|question mark|exclamation mark))\b/i.test(check.reason);
  const claim = check.reason.replace(/[，,](?:与|和)(?:原文|作者)?要求(?:逐字一致)?(?:不符|不一致|不同)[。！]?$/u, '');
  const missing = claim.match(/^[^，,；;。！？\n]*(?:缺少|缺失|没有|漏掉|少了|漏了)(?:了|末尾的|句末的)?(句号|问号|感叹号|叹号)[。！]?$/u)?.[1];
  const mark = missing === '句号' ? '。' : missing === '问号' ? '？' : missing ? '！' : '';
  return quotedRequirements(direction).some(({ phrase, ending, negative }) => {
    if (!ending || negative || !endsWithSentence(text, phrase) || text.indexOf(phrase) !== text.lastIndexOf(phrase)) return false;
    // 核对者有时在 evidence 里抄出了作者要求的标点，却说它缺失。其他语义判断仍交给校对。
    if (mark && phrase.endsWith(mark) && check.fact.includes(phrase) && check.evidence.trim() === phrase) return true;
    return position && (check.fact.includes(phrase) || /最后一[句问]|末句|停笔|结尾|\b(?:last|final) (?:line|question|sentence)\b/i.test(check.fact));
  });
}

/** 明确要求转告的编号，第一次出现就被收信人记下时，回看是否已经报过。
 * 可以用汉字、分开念或间接转述。只写“请记下”，还没告诉对方内容。 */
function missingTransfer(instruction: string, text: string, at: number, digits: string) {
  if (digits.length < 3 || !/(?:让|叫|请|嘱咐)[^。！？\n]{1,14}(?:记下|抄下|写下)|告诉|报给|念给|口述|转告/u.test(instruction)
    || /自己|原先|原本|以前|早已|已知|回忆|记得|默写/.test(instruction)) return false;
  const prior = text.slice(0, at);
  const clause = prior.split(/[。！？!?\r\n]/u).at(-1)!;
  if (/[“「『"][^”」』"]*$/u.test(clause)
    || !/(?:记下|抄下|写下|写了|写上|填入|记在|写在|复述)[^。！？“”\n]{0,24}$/u.test(clause)) return false;
  const spoken = prior.replace(/(?<=[零〇一幺二两三四五六七八九\d])[，,、\s—-]+(?=[零〇一幺二两三四五六七八九\d])/gu, '').replaceAll('幺', '一');
  if (numbersGrounded(digits, spoken)) return false;
  const sent = /(?:报出|报了|报完|念出|念了|念完|说出|说了|读出|读了|传来|听见|听到|发来|发给|收到|显示|告诉|递来|交给|照着|跟着)[^，。！？\n]{0,15}(?:号|数字|密码|口令|几位|几串|报|念|说|读)|边听边|一边听|听着[^，。！？\n]{0,10}(?:记|写)|(?:号|数字|密码|口令)[^，。！？\n]{0,12}(?:报出|念出|响起|传来|显示)/u;
  return !prior.split(/[，。！？\r\n]/u).some((line) => sent.test(line) && !/(?:没|未|没有|尚未|不肯|还没)(?:有|来得及)?(?:报|念|说|读|听|告诉|收到)/u.test(line));
}

const concealment = /(?:瞒住|隐瞒|不提(?:起)?|不透露|不能提及)(?:那张|那件|关于)?([^，。！？、；\n]{2,16}?)(?:的事(?:情)?|这件事|(?=[，。！？、；\n]|$))/gu;

/** 只有校对把另一段台词推断为间接泄密，才请独立读者核对。直说秘密的原话不在此复核。 */
export function disputedDisclosure(direction: string, text: string, issue: Issue) {
  const fact = issue.fact.trim();
  const evidence = issue.evidence.trim();
  if (issue.type !== '矛盾' || !direction.includes(fact) || /[，。！？、；\n]/u.test(fact)
    || evidence.length < 4 || text.indexOf(evidence) !== text.lastIndexOf(evidence)) return;
  if (english(fact)) return englishDisclosure(fact, evidence, text);
  const requirement = [...fact.matchAll(concealment)][0];
  const secret = requirement?.[1];
  if (!secret || !fact.endsWith(requirement[0])) return;
  const line = spokenQuotes(text).find((q) => q[1]!.includes(evidence))?.[1];
  if (!line || line.includes(secret)) return;
  return { fact, evidence, secret };
}

export const DisclosureSchema = z.object({
  received: z.string(), evidence: z.string(), verdict: z.enum(['可以得知', '另有所指', '不确定']),
});

export function directionViolations(direction: string, text: string, names: string[] = []): Violation[] {
  if (!direction.trim()) return [];
  const blocked: Violation[] = english(direction) ? englishConstraints(direction, text, names) : [];
  const order = refusal(direction, names);
  if (order) {
    const at = lookupReversal(order, text, names);
    if (at !== undefined) blocked.push({ reason: '作者要求“' + order.line + '”。不能让本人调出档案或宣读新查到的记录', at });
  }
  for (const { phrase, before, ending, negative } of quotedRequirements(direction)) {
    if (/(?:别|不要|不用|避免)重复\s*$|\b(?:do not|don['’]t|avoid) repeat(?:ing)?\s*$/i.test(before)) {
      const first = text.indexOf(phrase);
      const second = first < 0 ? -1 : text.indexOf(phrase, first + phrase.length);
      if (second >= 0) blocked.push({ reason: english(before) ? `Use "${phrase}" at most once.` : `“${phrase}”最多出现一次。`, at: second });
      continue;
    }
    if (ending) {
      if (negative) continue;
      if (english(before)) {
        if (!endsWithSentence(text, phrase) || text.indexOf(phrase) !== text.lastIndexOf(phrase)) {
          blocked.push({ reason: 'End with this exact standalone line once: "' + phrase + '"', at: Math.max(0, text.trimEnd().length - 1) });
        } else {
          const date = englishCalendar(direction, text, phrase);
          if (date) blocked.push(date);
          const cue = /\b(?:last|final) (?:sentence|line) (?:must be|verbatim|is exactly)[:\s“"]*$/i.exec(text.slice(0, text.lastIndexOf(phrase)));
          if (cue) blocked.push({ at: cue.index, reason: 'Remove the writing instruction and retain the exact ending.' });
        }
        continue;
      }
      if (!endsWithSentence(text, phrase)) {
        blocked.push({ reason: '最后一句须逐字写“' + phrase + '”，单独成句，前面不加称呼或其他词，写完停笔', at: Math.max(0, text.trimEnd().length - 1) });
      } else if (before.includes('逐字') && !phrase.includes('逐字')) {
        const date = calendarConflict(direction, text, phrase);
        if (date) blocked.push(date);
        // 指令有时被写成旁白，用“逐字写下的话”引出电话里听见的声音。书信、读稿和听写保留原样。
        const at = text.lastIndexOf(phrase);
        const lead = text.slice(Math.max(0, at - 100), at).split(/[。！？\n]/u).at(-1)!;
        const cue = /(?:最后一句|末句|结尾)(?:话|要|必须|请)*逐字写(?:成|下)?[：:\s“「『"]*$/u.test(lead);
        const voice = /电话那头|听筒|听见|传来|开口|低声说/.test(lead)
          && /逐字写下的(?:那句|一句)?话[：:\s“「『"]*$/u.test(lead);
        if ((cue || voice) && !/信纸|纸上|纸条|日记|读出|照着|听写|笔记|遗书|念出|抄录|写信|记录|稿子/.test(lead)) {
          blocked.push({ reason: '直接写指定的末句，删去引出它的写作指令', at: at - lead.length + lead.lastIndexOf('逐字') });
        }
      }
    } else if (/\b(?:do not|must not|don['’]t|never|avoid)\s+(?:say|include|mention|use|write|reveal|using|mentioning)\s*:?$/i.test(before) && text.includes(phrase)) {
      // A restriction on a named speaker does not prevent the narrator or
      // someone else from mentioning the same phrase.
      if (/\b(?:mention|reveal)\s*:?$/i.test(before) && names.some((n) => hasName(before, n))) continue;
      blocked.push({ reason: 'Remove the prohibited phrase "' + phrase + '"', at: text.indexOf(phrase) });
    } else if (/\b(?:must (?:include|say|write)|include verbatim|use the exact (?:phrase|words|line))\s*:?$/i.test(before) && !text.includes(phrase)) {
      blocked.push({ reason: 'Include the exact phrase "' + phrase + '"' });
    } else if (utterance.test(before) && !no.test(before.replace(utterance, '')) && !text.includes(phrase)) {
      blocked.push({ reason: '缺少作者指定的原句“' + phrase + '”' });
    } else if (/(?:不要|不得|不许|禁止|不能)(?:在正文(?:中|里)?)?(?:写出|使用|出现|提及|提到|写|用)\s*$/.test(before) && text.includes(phrase)) {
      blocked.push({ reason: '作者要求不出现“' + phrase + '”', at: text.indexOf(phrase) });
    }
  }
  for (const m of direction.matchAll(/(号码|分机号|编号|数字|密码|警号|门牌号|房号|序号|金额|日期|年份|年龄)(?:一定|必须|只能|固定|务必|指定)(?:写成|是|为|用|写|填)?[：:\s“「"]*([0-9０-９]{1,30})(?![\d０-９.．])/gu)) {
    const digits = m[2]!.normalize('NFKC');
    // 只转换全角数字，保留正文位置供单段修订。
    const actual = new RegExp('(?<![0-9])' + digits + '(?![0-9])').exec(text.replace(/[０-９]/gu, (c) => c.normalize('NFKC')));
    if (!actual) blocked.push({ reason: m[1] + '必须是 ' + digits + '（完整数字）' });
    else if (/号|密码/u.test(m[1]!) && missingTransfer(direction.slice(Math.max(0, m.index - 80), m.index), text, actual.index, digits)) {
      blocked.push({ reason: '在记下或复述 ' + digits + ' 之前，写清传话人怎样把这串数字告诉对方', at: actual.index });
    }
  }
  if (keepLine.test(direction)) {
    // 一段里说“挂了”，下一段又传来忙音。改第一段仍然会断线。
    // 同一段只提一次，找到第二个有问题的段落就足以排除局部修订。
    let firstEnd: number | undefined;
    for (const m of text.matchAll(ended)) {
      if (firstEnd !== undefined && m.index < firstEnd) continue;
      // 引语内的应急指令不等于现在断线。只跳过条件句的这一个动作，仍检查后面的叙述。
      if (/^挂(?:断|掉)(?:电话|手机|听筒)?$/u.test(m[0])
        && /[“「『"][^”」』"\n]{0,120}(?:如果|要是|一旦|假如|万一|若)[^”」』"，,。！？\n]{1,50}[，,]\s*(?:你们?|您)?(?:就|请|马上|立刻|直接|赶快|立即|赶紧){0,3}$/u
          .test(text.slice(Math.max(0, m.index - 200), m.index))) continue;
      const left = text.slice(Math.max(0, m.index - 20), m.index).split(/[，。！？\n]/).at(-1)!;
      if (predictedEnd(left, m[0]) || disclaim.test(left) || /没(?:有)?|仿佛|好像|如同/.test(m[0]) || /^(?:前|之前|吗|？|的话|的打算|的冲动|的念头)/.test(text.slice(m.index + m[0].length))) continue;
      blocked.push({ reason: '电话应保持接通，正文写了“' + m[0] + '”', at: m.index });
      if (firstEnd !== undefined) break;
      firstEnd = text.indexOf('\n', m.index);
      if (firstEnd < 0) break;
    }
  }
  // 只检查能在同段内归到指定说话人的直接引语。旁白提到秘密、对方追问，都不能据此认定泄密。
  for (const m of direction.matchAll(concealment)) {
    const before = direction.slice(0, m.index).split(/[，。！？；\n]/).at(-1)!;
    const actor = names.filter((n) => before.includes(n)).sort((a, b) => before.lastIndexOf(b) - before.lastIndexOf(a))[0];
    if (!actor || no.test(before) || /并未|不再|放弃/.test(before)) continue;
    let paragraphs = 0;
    for (const line of text.matchAll(/[^\n\r]+/gu)) {
      const voice = line[0].replace(quoted, ' ');
      const at = voice.indexOf(actor);
      if (at < 0 || relatedActor(voice.slice(at + actor.length)) || names.some((n) => n !== actor && voice.includes(n))) continue;
      if (/(?:对|朝|向|问|提醒|告诉|看着|望着|盯着)\s*$/u.test(voice.slice(0, at))) continue;
      const spoken = spokenQuotes(line[0]).find((q) => q[1]!.includes(m[1]!));
      if (spoken) {
        blocked.push({ reason: actor + '应瞒住“' + m[1] + '”，却说了“' + clip(spoken[1]!, 38) + '”', at: line.index + spoken.index! });
        if (++paragraphs === 2) break;
      }
    }
  }
  return blocked;
}

/** 修订只能替换一段。其他段落连空白都原样保留，拼好后再走一遍完整检查。 */
export function paragraphToRepair(text: string, violations: Violation[]) {
  if (!violations.length || violations.some((v) => v.at === undefined)) return;
  const at = violations[0]!.at!;
  const start = text.lastIndexOf('\n', at) + 1;
  const end = text.indexOf('\n', at) < 0 ? text.length : text.indexOf('\n', at);
  if (end - start > 550 || (start === 0 && end === text.length) || violations.some((v) => v.at! < start || v.at! >= end)) return;
  return {
    prefix: text.slice(0, start), line: text.slice(start, end), suffix: text.slice(end),
    problem: violations.map((v) => v.reason).join(english(text) ? '\n' : '。'),
  };
}
