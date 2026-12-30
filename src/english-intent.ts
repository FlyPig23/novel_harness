/** Evidence checks for English author instructions. All offsets refer to
 * the manuscript, including its original whitespace and quotation marks. */
import { englishBelief, englishDream, englishHypothesis, englishNegation, englishPending, englishTerms, escaped, hasName, quoteMarks } from './english-evidence.js';
import type { Violation } from './intent.js';
import type { Check } from './metrics.js';
import { narrativeSpans, taggedSpeech, unspokenQuote } from './narration.js';
import { clip, monthDays, numbersGrounded } from './text.js';
import { locate, modality, relatedActor, unspokenEvidence } from './world.js';
import { quantityConflict } from './bindings.js';

const quoted = /[“"]([^”"\n\r]{1,280})[”"]/gu;
const speech = (text: string) => [...quoteMarks(text).matchAll(quoted)]
  .filter((q) => !unspokenQuote(text, q.index, q.index + q[0].length));
const source = (text: string) => ({ text, index: 0, revision: '', offset: 0, spans: narrativeSpans(text) });
const norm = (s: string) => s.trim().toLowerCase();
const past = /\b(?:once upon|last (?:time|year|week)|yesterday|previously|remembered|recalled|years? ago|used to|back then|in the past|had already)\b/i;
const hypothetical = (s: string) => englishHypothesis.test(s) || englishDream.test(s) || englishBelief.test(s)
  || /\b(?:pretend(?:ed|s)?|lied|a lie|almost|nearly|before|might|could|would|should)\b/i.test(s);

/** A one-off dialogue tag close to a unique name already on the page merits
 * a proofreading suggestion, never an automatic rename. */
export function englishSpeakerSpelling(text: string, cast: string[], known: string): Violation[] {
  const names = [...new Set(cast.filter((n) => /^[A-Z][a-z]{3,}$/.test(n) && hasName(text, n)))];
  if (!names.length) return [];
  const tags = /\b([A-Z][a-z]{3,}) (?=(?:quietly |softly )?(?:said|replied|asked|answered|whispered|explained|muttered)\b)/g;
  return [...text.matchAll(tags)].flatMap((m) => {
    const tag = m[1]!;
    if (names.includes(tag) || hasName(known, tag) || text.indexOf(tag) !== text.lastIndexOf(tag)) return [];
    const near = names.filter((n) => tag[0] === n[0] && tag.length === n.length && [...n].filter((c, i) => tag[i] !== c).length === 1);
    if (near.length !== 1) return [];
    return [{ at: m.index, reason: 'Check whether the speaker "' + tag + '" should be "' + near[0] + '". Keep distinct names if they represent different people.' }];
  });
}

const relative = /\b(?:the day (?:after tomorrow|before yesterday)|today|tonight|yesterday|tomorrow|this (?:morning|afternoon|evening)|last night)\b/gi;
const dayWords = ['the day before yesterday', 'yesterday', 'today', 'tomorrow', 'the day after tomorrow'];
const dayKey = (s: string) => norm(s).replace(/^(?:tonight|this .*)$/, 'today').replace(/^last night$/, 'yesterday');
export const englishDays = (s: string) => [...s.matchAll(relative)].map((m) => dayKey(m[0]));
const timeJump = /\b(?:the (?:next|following) (?:day|morning|night)|(?:by|after|past) midnight|overnight|days? later|another|other (?:copy|one)|different|mistaken|misread|incorrect|corrected|in fact|actually|was wrong|printed in error)\b/i;

export function englishDatedPair(text: string, pair: Check & { subject: string }): Check | undefined {
  const src = source(text);
  let a = locate(src, pair.fact);
  const b = locate(src, pair.evidence);
  if (!a || !b || a.origin.end > b.origin.start) return;
  const subject = pair.subject.trim();
  const about = (s: string) => hasName(norm(s), norm(subject));
  if (!about(a.evidence) && /^(?:it|this|that) (?:was|is|came)\b/i.test(a.evidence)) {
    const previous = /[^.!?\n]{1,140}[.!?]\s*$/.exec(text.slice(0, a.origin.start))?.[0];
    if (!previous || !about(previous) || /\b(?:another|two|and|or)\b|,/i.test(previous)) return;
    a = locate(src, previous + a.evidence);
  }
  if (!a || !about(a.evidence) || !about(b.evidence)) return;
  const days = [a, b].map((p) => englishDays(p.evidence.replace(/^today (?:is|was) [^.!?]+[.!?]\s*/i, '')));
  if (days.some((d) => d.length !== 1) || days[0]![0] === days[1]![0]) return;
  if ([a, b].some((p) => modality(src, p.origin, p.evidence) !== 'world' || englishNegation.test(p.evidence))) return;
  if (timeJump.test(text.slice(a.origin.start, b.origin.end))) return;
  return { ...pair, fact: a.evidence, evidence: b.evidence };
}

/** A narrated date on a unique object, relative to a separately established
 * "today". Avoid guessing over a leap day when no year is supplied. */
export function englishCalendar(direction: string, text: string, phrase: string): Violation | undefined {
  const target = /^(?:the|this|that) ([a-z -]{2,30}?) (?:is|was) (?:dated |from |for )?((?:the day )?(?:before |after )?(?:today|yesterday|tomorrow))(?:['’]s)?[.!]$/i.exec(phrase);
  if (!target || !text.endsWith(phrase) || timeJump.test(text) || /\b(?:misprint|mistake|deliberate|lie|deception|forgery)\b/i.test(direction)) return;
  const dates = monthDays(text);
  if (dates.length !== 2) return;
  const today = dates.find((d) => /\btoday (?:is|was)\s*$/i.test(text.slice(0, d.at)));
  const printed = dates.find((d) => d !== today);
  const shift = dayWords.indexOf(dayKey(target[2]!)) - 2;
  if (!today || !printed || shift < -2) return;
  const label = text.slice(0, printed.at).split(/[.!?\r\n]/).at(-1)!;
  if (!new RegExp('\\b' + escaped(target[1]!) + "(?:['’]s)? (?:was dated|is dated|(?:date|read|said|showed|bore|displayed)(?: the date| was| is)?|was stamped)[: ]*$", 'i').test(label)) return;
  const src = source(text);
  if (![phrase, today.text, printed.text].every((s) => {
    const p = locate(src, s);
    return p && modality(src, p.origin, p.evidence) === 'world';
  })) return;
  const possible = new Set<number>();
  for (const year of [2000, 2001]) {
    const d = new Date(Date.UTC(year, today.month - 1, today.day));
    if (d.getUTCDate() !== today.day) continue;
    d.setUTCDate(d.getUTCDate() + shift);
    possible.add((d.getUTCMonth() + 1) * 100 + d.getUTCDate());
  }
  if (possible.size === 1 && !possible.has(printed.month * 100 + printed.day)) {
    return { at: printed.at, reason: 'Today is ' + today.text + '. Correct the date on the ' + target[1] + ' to match "' + phrase + '".' };
  }
}

export const englishKeepLine = /\b(?:(?:don['’]t|do not|must not|never|cannot|can['’]t|neither|no one|nobody)(?: let (?:anyone|either of them|\w+))? (?:hangs? up|end(?:s)? the call|disconnects?|cut(?:s)? (?:the )?line)|(?:keep|leave) (?:the |this )?(?:phone |telephone )?(?:call|line|connection) (?:open|live|connected|going|active)|(?:the )?(?:call|line) (?:must |should |has to )?(?:remain|stay|be)s? (?:open|connected|active|live|on)|stay on the (?:phone|line|call)|no (?:hanging up|hang-ups?))\b/i;
const ended = /\b(?:hung up|hangs? up|put (?:down the (?:phone|receiver)|the (?:phone|receiver) down)|(?:ended|ends?|cut off|disconnected) the (?:phone )?(?:call|line)|(?:the )?(?:line|call|connection) (?:was |suddenly |went )*(?:dead|dropped|cut off|disconnected|ended|went dead)|(?:heard|got|only|left with) (?:a |the )?(?:busy (?:signal|tone)|dial tone))\b/gi;

function disconnected(text: string): Violation[] {
  const src = source(text);
  const out: Violation[] = [];
  let through = -1;
  for (const m of text.matchAll(ended)) {
    if (m.index < through) continue;
    const start = m.index, end = start + m[0].length;
    const prefix = text.slice(Math.max(0, start - 160), start).split(/[.!?;\n]|\bbut\b/i).at(-1)!;
    if (hypothetical(prefix) || past.test(prefix) || englishNegation.test(prefix) || englishPending.test(prefix)
      || /\b(?:to|may|can|when|until|before|once|heard that|thought|tried to)\s*$/i.test(prefix)
      || /^ (?:before|yesterday|last (?:night|time)|if|unless)\b/i.test(text.slice(end))) continue;
    if (modality(src, { start, end, scene: 0, revision: '' }, m[0]) !== 'world') continue;
    out.push({ at: start, reason: 'Keep the call connected. Remove the disconnection in "' + m[0] + '".' });
    through = text.indexOf('\n', end);
    if (through === -1 || out.length === 2) break;
  }
  return out;
}

const windows = [
  /\b(?:at night|nights?|nighttime|night shift|night-time|after dark|overnight|evenings?|midnight)\b/i,
  /\b(?:daytime|days?|daylight hours?|during the day|day shift)\b/i,
  /\b(?:weekends?|saturdays?|sundays?)\b/i, /\b(?:weekdays?|workdays?|business days?|monday (?:to|through) friday)\b/i,
];
const reaches = /\b(?:answer(?:s|ed)?|pick(?:s|ed)? up|call(?:s|ed)?|dial(?:s|ed)?|reach(?:able|ed)?|staffed|open|available|works?|ring(?:s)?)\b/i;
export function englishCallMention(text: string, period: string) {
  const time = windows.find((w) => w.test(period));
  return !!time && text.split(/[.!?;\n]/).some((s) => time.test(s) && reaches.test(s)
    && !englishNegation.test(s) && !/\b(?:unanswered|unavailable|closed)\b/i.test(s));
}
export function englishCallWindow(text: string, direction: string): Violation[] {
  const clause = direction.split(/[.!?;\n]/).find((s) => /\bonly\b/i.test(s) && reaches.test(s) && windows.some((w) => w.test(s)));
  if (!clause || !/\b(?:extension|hotline|phone|call|number)\b/i.test(direction) || englishCallMention(text, clause)) return [];
  const quotes = speech(text).filter((m) => /\b(?:extension|hotline|phone|number|dial)\b/i.test(m[1]!));
  if (quotes.length !== 1 || direction.includes(quotes[0]![1]!)) return [];
  return [{ at: quotes[0]!.index, reason: 'State when the number is answered and keep the digits intact. Follow "' + clause.trim() + '".' }];
}

const wordCounts = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ');
export function englishPhraseCounts(text: string, direction: string): Violation[] {
  if (!/\bwords?\b/i.test(text) || /\b(?:miscount|deliberate|intentional|lie|lies|mistake|misread)\b/i.test(direction)) return [];
  const labels = /\b(?:wrote|said|read|spoke|whispered|contained|printed|left|had|were|was|saw|uttered|repeated|heard) (?:only |just )?(\d{1,2}|[a-z]+) words?\s*(?:[:—]|-{2})\s*[“"]([a-z'’ ,.!?-]{1,100})[”"]/gi;
  return [...quoteMarks(text).matchAll(labels)].flatMap((m) => {
    const n = /^\d+$/.test(m[1]!) ? Number(m[1]) : wordCounts.indexOf(norm(m[1]!));
    const actual = m[2]!.match(/[a-z]+(?:[-’'][a-z]+)*/gi)?.length;
    if (n < 1 || !actual || actual === n || direction.includes(m[0])) return [];
    return [{ at: m.index, reason: 'The quoted line has ' + actual + ' words. Correct or omit the word count and preserve the quotation.' }];
  });
}

export function englishQuestionLimit(direction: string) {
  const m = /\b(?:only (?:ask(?:s|ing)?|inquire(?:s)?|question(?:s)?)(?: [\w'’-]+)? (?:about|regarding|whether|if)|(?:ask(?:s|ing)?|inquire(?:s)?|question(?:s)?)(?: [\w'’-]+)? (?:only (?:about|regarding|whether|if)|about only)|(?:limit|restrict) (?:all |the |her |his |their )?questions? to|questions? (?:must |should |can )?(?:be |stay )?(?:limited to|only (?:cover|concern|address|be about))) [^,.;!?\n]{2,96}/i.exec(direction);
  if (!m || /\b(?:not|never|avoid|don['’]t)\s*$/i.test(direction.slice(0, m.index))) return;
  return m[0].trim();
}

type Order = { actor: string; action: string; line: string };
export function englishRefusal(direction: string, names: string[]): Order | undefined {
  const cast = names.filter((n) => n.length >= 2).sort((a, b) => b.length - a.length);
  for (const m of quoteMarks(direction).matchAll(/[^,.;!?\n]+/g)) {
    const line = m[0].trim().replace(/^(?:(?:please )?(?:have|make|let|show) |(?:in )?this scene )/i, '');
    const actor = cast.find((n) => line.startsWith(n + ' '))
      ?? /^([A-Z][a-z]{1,20}) (?=(?:must |should |will |firmly )?(?:refuse|decline)s?\b)/.exec(line)?.[1];
    if (!actor || !direction.includes(line) || /["“”]/.test(line)) continue;
    const action = /^(?:(?:must|should|will|has to|still|flatly|firmly|explicitly|clearly|directly|initially) )*(?:(?:refuse[s]?|decline[s]?) (?:to )?|will not |won['’]t )(.{2,85})$/i.exec(line.slice(actor.length + 1))?.[1];
    if (!action || /\b(?:but|before|then|afterwards?|at first|until)\b/i.test(action)) continue;
    if (/\b(?:later|finally|then|eventually|but|instead|afterwards?)\b[^.!?\n]{0,60}\b(?:agree[s]?|accept[s]?|give[s]? in|relent[s]?|consent[s]?|comply|complies|change[s]? \w+ mind)\b/i.test(direction.slice(m.index + m[0].length))) continue;
    return { actor, action, line };
  }
}

const rejection = /\b(?:no|never|cannot|not|unable|refus(?:e[sd]?|ing)|declin(?:e[sd]?|ing)|impossible|would rather not|shook (?:her|his|their) head)\b|n['’]t\b/i;
export function refusalPrompt(order: Order) {
  return 'Show ' + order.actor + ' explicitly refusing to ' + order.action + '. An obstacle alone does not establish a refusal. Preserve other details.';
}

export function englishDecision(order: Order, text: string, cast: string[][], evidence: string): boolean {
  const src = source(text);
  const proof = locate(src, evidence);
  if (!proof || unspokenEvidence(src, proof.origin, evidence)) return false;
  const { start, end } = proof.origin;
  const speaker = cast.find((group) => group.includes(order.actor)) ?? [order.actor];
  const mode = modality(src, proof.origin, evidence);
  if (mode !== 'world' && mode !== 'claim') return false;
  const prefix = text.slice(Math.max(0, start - 100), start).split(/[.!?\n]/).at(-1)!;
  const cited = prefix + evidence;
  if (/[?]/.test(evidence) || past.test(cited) || hypothetical(cited) || rejection.test(cited) || quantityConflict(order.action, evidence)) return false;
  const q = speech(text).find((r) => r.index < end && r.index + r[0].length > start);
  if (q) {
    const name = taggedSpeech(text, q.index, q.index + q[0].length, cast.flat())?.name;
    if (!name || !speaker.includes(name) || rejection.test(q[1]!) || hypothetical(q[1]!)
      || !/\b(?:I(?:['’]ll| will| agree| promise| can| did| have| just)?|yes|sure|all right|okay)\b/i.test(q[1]!)) return false;
  } else {
    if (mode !== 'world' || englishPending.test(cited)) return false;
    const actor = speaker.find((n) => hasName(cited, n));
    if (!actor || relatedActor(cited.slice(cited.indexOf(actor) + actor.length))
      || cast.some((ns) => !ns.includes(order.actor) && ns.some((n) => hasName(cited, n) && cited.indexOf(n) < cited.indexOf(actor)))) return false;
    if (/\b(?:asked|requested|ordered|urged|told|tried|wanted)\b/i.test(cited)) return false;
  }
  const content = (s: string) => englishTerms(s).map((w) => w.replace(/(?:ed|s)$/, ''));
  const all = new Set(content(evidence));
  return content(order.action).some(Boolean) && content(order.action).every((t) => all.has(t));
}

export function weakRefusal(line: string) {
  return !rejection.test(line);
}

function lookupReversal(order: Order, text: string, names: string[]) {
  if (!/\b(?:look up|check|pull|retrieve|access|search|open|consult)\b/i.test(order.action)
    || !/\b(?:records?|files?|archives?)\b/i.test(order.action)) return;
  const action = /\b(?:checked|pulled up|retrieved|opened|consulted|looked up|searched|accessed) (?:the |a |her |his |their )?(?:[a-z]+ ){0,3}(?:records?|files?|archives?)\b/i;
  for (const p of text.matchAll(/[^.!?\n]+/g)) {
    const s = p[0].trim();
    if (!s.startsWith(order.actor + ' ') || !action.test(s) || englishNegation.test(s) || hypothetical(s) || past.test(s)
      || /\b(?:tried|heard|asked|told|said|refused|watched|remembered|while)\b/i.test(s)
      || names.some((n) => n !== order.actor && hasName(s, n))) continue;
    if (englishDecision(order, text, names.map((n) => [n]), s)) return p.index;
  }
}

const secretPattern = /\b(?:(?:must not|should not|do not|does not|never|don['’]t|doesn['’]t|cannot|can['’]t) (?:mention|discuss|reveal|disclose|tell \w+ about|speak of|bring up)|(?:must |should )?(?:conceal[s]?|hide[s]?|withhold[s]?|keep[s]? quiet about))\s+(?:the |a |an )?([^,.;!?\n]{2,70}?)(?= (?:from|to|in (?:the |this )?scene|until|yet|but|and)\b|[,.;!?\n]|$)|\b(?:must |should )?keep[s]? (?:the |a |an )?([^,.;!?\n]{2,60}?) (?:a )?(?:secret|hidden|confidential|private)\b/gi;
const topic = (s: string) => norm(s).replace(/^[“‘"']|[”’"']$/g, '').replace(/^(?:the|a|an) /, '');
export const mentionsSecret = (s: string, secret: string) => hasName(norm(s), topic(secret));
export function englishDisclosure(fact: string, evidence: string, text: string) {
  const matches = [...fact.matchAll(secretPattern)];
  if (matches.length !== 1 || /[;\n]/.test(fact)) return;
  const secret = (matches[0]![1] ?? matches[0]![2])!.trim();
  const line = speech(text).find((q) => q[1]!.includes(evidence))?.[1];
  if (line && !mentionsSecret(line, secret)) return { fact, evidence, secret };
}

function disclosed(direction: string, text: string, names: string[]): Violation[] {
  const out: Violation[] = [];
  for (const m of direction.matchAll(secretPattern)) {
    const lead = direction.slice(0, m.index).split(/[.,;!?\n]/).at(-1)!;
    const actor = names.find((n) => hasName(lead, n) && lead.trim().endsWith(n));
    const secret = (m[1] ?? m[2])!.trim().replace(/^[“‘"']|[”’"']$/g, '');
    if (!actor || /^(?:it|this|that|anything|something|anyone|what|who|why|how|whether)\b/i.test(secret)) continue;
    for (const q of speech(text)) {
      if (!mentionsSecret(q[1]!, secret)) continue;
      const tag = taggedSpeech(text, q.index, q.index + q[0].length, names);
      if (tag?.name !== actor) continue;
      out.push({ at: q.index, reason: actor + ' must keep "' + secret + '" secret. Revise "' + clip(q[1]!, 90) + '".' });
    }
  }
  return out;
}

function numericConstraints(direction: string, text: string): Violation[] {
  const pattern = /\b((?:phone |room |badge |serial |extension )?number|extension|code|password|passcode|pin|year|age|amount|date|price|total|quantity|count) (?:must (?:be|read|remain)|has to be|is fixed at|is exactly|must equal|must be written as) (?:exactly )?["“]?(\d{1,30}(?:[./:-]\d+)*)(?!\d)/gi;
  const out: Violation[] = [];
  for (const m of direction.matchAll(pattern)) {
    const digits = m[2]!;
    const hit = new RegExp('(?<![\\d.])' + escaped(digits) + '(?!\\d|[.]\\d)').exec(text);
    if (!hit) {
      out.push({ reason: 'The ' + m[1] + ' must be ' + digits + '. Preserve the full number.' });
      continue;
    }
    if (digits.length < 3 || !/number|extension|code|password|pin/i.test(m[1]!) ||
      !/\b(?:tell|give|read out|dictate|relay|pass on|repeat|write down|note down)\b/i.test(direction)
      || /\b(?:already|remember|from memory|knew|previously)\b/i.test(direction)) continue;
    const before = text.slice(0, hit.index);
    const clause = before.split(/[.!?\n]/).at(-1)!;
    if (!/\b(?:wrote|copied|noted|jotted|repeated|recorded|scribbled|read back)\b[^“”"\n]{0,38}$/i.test(clause)) continue;
    const prior = before.replace(/(?<=\d)[ ,—-]+(?=\d)/g, '');
    if (numbersGrounded(digits, prior) || prior.split(/[.!?\n]/).some((s) =>
      /\b(?:heard|dictated|recited|read out|gave|told|received|sent|spelled out|repeated|said)\b.{0,32}\b(?:digits?|number|code|extension|pin)\b/i.test(s)
      && !englishNegation.test(s))) continue;
    out.push({ at: hit.index, reason: 'Show how the listener received ' + digits + ' before writing it down or repeating it.' });
  }
  return out;
}

export function englishConstraints(direction: string, text: string, names: string[]) {
  const out = [...numericConstraints(direction, text), ...disclosed(direction, text, names)];
  if (englishKeepLine.test(direction)) out.push(...disconnected(text));
  const order = englishRefusal(direction, names);
  const at = order && lookupReversal(order, text, names);
  if (at !== undefined && order) out.push({ at, reason: 'Preserve the refusal. ' + order.actor + ' must not ' + order.action + '.' });
  return out;
}
