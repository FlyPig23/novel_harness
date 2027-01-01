/** English counterparts to the local, second-pass checks in threads.ts.
 * A positive model verdict is necessary, but cannot change the words or their order. */
import type { Origin, State } from './book.js';
import { englishTerms, escaped, hasName } from './english-evidence.js';
import { formsOf } from './relations.js';
import { modality, omittedDenial, prospective, relatedActor, type Source } from './world.js';

type Proof = { origin: Origin; evidence: string };

const wh = /(?:for what reason|for whom|by whom|at what time|on what date|in what way|who(?:m|se)?|where|when|why|what|which|how|whether)\b/i;
const auxiliary = /^(?:did|does|do|is|are|was|were|has|had|have|can|could|will|would)\b\s*/i;
const startsQuestion = new RegExp('^' + wh.source, 'i');
const questionBreak = /[?;,]\s*(?:(?:and|but)\s+)?|\s+(?:and|but)\s+/gi;

// A second auxiliary needs its own subject. "and was seen" continues the
// original question, while "and was she seen" opens a separate one.
function invertedQuestion(part: string) {
  const aux = auxiliary.exec(part);
  if (!aux) return false;
  const rest = part.slice(aux[0].length);
  return /^(?:[A-Z][\p{L}'’-]*|he|she|it|they|we|you|there|anyone|someone|everyone|nobody|either|both|neither)\s+\p{L}/u.test(rest)
    || /^(?:the|a|an|this|that|these|those|his|her|their|my|our|your|its)\s+\p{L}+\s+\p{L}/iu.test(rest);
}

export function englishQuestions(text: string) {
  const parts: string[] = [];
  let start = 0;
  for (const match of text.matchAll(questionBreak)) {
    const end = match.index + match[0].length;
    const next = text.slice(end);
    const independent = /^[?;]/.test(match[0]) ? auxiliary.test(next) : invertedQuestion(next);
    if (!startsQuestion.test(next) && !independent) continue;
    parts.push(text.slice(start, match.index).trim());
    start = end;
  }
  parts.push(text.slice(start).trim());
  if (parts.length < 2 || parts.length > 6 || !parts.every((p) => startsQuestion.test(p) || auxiliary.test(p))) return [text];
  return parts;
}

export const asksIdentity = /^(?:by whom|for whom|who(?:m|se)?|which (?:person|character)|what (?:is|was) (?:the )?(?:name|identity))\b/i;
export const asksReason = /\b(?:why|what (?:caused|made|led to|prompted)|motive|motivation|reason|explanation|purpose|mechanism|cause)\b/i;
const asksPlace = /^(?:where|which (?:place|city|town|country)|what (?:is|was) (?:the )?(?:location|address))\b/i;
const asksDay = /\b(?:(?:what|which) (?:exact )?(?:date|day)|(?:exact |specific )?date (?:did|of|was|is))\b/i;
const asksTime = /^(?:when|(?:at )?what time|(?:in )?(?:what|which) (?:year|month|season))\b/i;
const day = /\b(?:today|yesterday|tomorrow|(?:that|this|last|previous|next|following|same) (?:day|night|morning|evening|afternoon)|(?:mon|tues|wednes|thurs|fri|satur|sun)day|\w+ days? (?:ago|later|before|after)|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.? +\d{1,2}(?:st|nd|rd|th)?|\d{1,2}(?:st|nd|rd|th)? (?:of )?(?:january|february|march|april|may|june|july|august|september|october|november|december)|\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4})\b/i;
const time = /\b(?:dawn|noon|midnight|dusk|sunrise|sunset|daybreak|morning|evening|afternoon|night(?:fall)?|spring|summer|fall|autumn|winter|(?:\w+ )?o['’]clock|\d{4}|\d{1,2}:\d\d|\d{1,2}\s*[ap]\.?m|(?:before|after|during|when) .+|\w+ (?:hours?|minutes?|years?|months?|weeks?) (?:earlier|later|ago))\b/i;

export function englishQuestionKind(q: string) {
  if (asksIdentity.test(q)) return 'who';
  if (asksPlace.test(q)) return 'where';
  if (asksDay.test(q) || asksTime.test(q)) return 'when';
  if (asksReason.test(q)) return 'why';
  return q.match(/^\w+/)?.[0]?.toLowerCase();
}

const unknown = /\b(?:unknown|unresolved|unsure|uncertain|undecided|unconfirmed|unclear|inconclusive|a mystery|yet to be (?:determined|identified|decided|confirmed)|no (?:new )?(?:answer|clue|progress|evidence|date|decision)|(?:no one|nobody) (?:could|can|knows?|knew)|(?:not|[a-z]+n['’]t) (?:yet )?(?:know|known|clear|decided|determined|confirmed|established))\b/i;
export function noEnglishClue(text: string) {
  // "The camera was repaired, but the date is still unknown" does advance the case.
  return unknown.test(text) && !/[.;,]\s+\w|\b(?:but|although|however)\b/i.test(text);
}

const incidental = /\b(?:how|still|before|after|again|only|because|due|therefore|forced|must|consequently|result|finally|already|last|night|yesterday|today|same|caused|reason|then|later|back|those|also|even|really|instead)\b/gi;
function subjectsRemoved(text: string, names: string[]) {
  for (const name of names) if (name && text.includes(name)) text = text.replace(new RegExp('\\b' + escaped(name) + '\\b', 'gu'), ' ');
  return englishTerms(text.replace(incidental, ' ')).filter((t) => t.length > 2);
}

/** A whole word in common, not two letters in unrelated words. A recurring name alone
 * doesn't connect events separated by a time jump. */
export function englishRefersBack(state: State, first: string, second: string) {
  const names = state.characters.flatMap(formsOf);
  const topics = new Set(subjectsRemoved(first, names));
  return subjectsRemoved(second, names).some((t) => topics.has(t));
}

const denial = /\b(?:no|not|never|nobody|neither|none|cannot|impossible|ruled out|excluded|cleared of|failed to)\b|n['’]t\b/i;
const speculative = /\b(?:if|unless|perhaps|possibly|maybe|probably|might|may have|would|could have|seem(?:ed|s)?|almost|nearly|guess(?:ed|es)?|suspect(?:ed|s)?|speculat\w*|supposedly|rumou?rs?|reportedly|allegedly|dream(?:ed|t|s)?|imagined|rehears\w*)\b/i;

/** Restrict agency checks to the relevant clause; "Mara watched. Ben mailed it."
 * cannot identify Mara as the sender just because both sentences were cited. */
function actorMismatch(question: string, text: string, proof: Proof, people: State['characters'], left: string, right: string) {
  const cast = people.flatMap(formsOf);
  const aliases = people.map(formsOf).find((group) => group.includes(text)) ?? [text];
  if (/\b(?:not|never|neither|except|cannot be|ruled out|excluded|cleared|wasn['’]t|isn['’]t)\s*$/i.test(left)
    || /^(?:not|never|nobody|someone|somebody|he|she|they)\b/i.test(text)
    || (!/^whose\b/i.test(question) && relatedActor(right))) return true;
  const following = right.split(/[,;]|\b(?:but|whereas|while|because|in order to|so that|to prevent)\b/i, 1)[0]!;
  if (!denial.test(question) && /^\s*(?:(?:did|had|was|has|is|could|would|can|does|shall|will)\s*)?(?:not\b|n['’]t\b|never\b|cannot\b)/i.test(following)) return true;
  if (!prospective.test(question) && prospective.test(following)) return true;
  const terms = new Set(subjectsRemoved(question, cast));
  const lines = proof.evidence.split(/[.;!?\n]+|,\s+(?=(?:but|and|while|whereas)\b)|\s+(?:but|whereas|while|because|in order to|so that|to prevent)\s+/i)
    .map((line) => line.trim()).filter(Boolean);
  const scores = lines.map((line) => subjectsRemoved(line, cast).filter((w) => terms.has(w)).length);
  const best = Math.max(...scores);
  return lines.every((line, i) => {
    if (scores[i] !== best) return true;
    const owner = aliases.find((name) => hasName(line, name));
    if (!owner && (!/^\s*(?:he|she|they)\b/i.test(line) || i === 0 ||
      !aliases.some((n) => hasName(lines[i - 1]!, n)) ||
      cast.some((n) => !aliases.includes(n) && hasName(lines[i - 1]!, n)))) return true;
    if (owner && !/^(?:whose|who(?:m)? (?:did|does|has|will|can))\b/i.test(question)) {
      const before = line.slice(0, line.indexOf(owner));
      if (/\b(?:to|for|near|beside|with|at|behind|of)\s*$/i.test(before)) return true;
      if (/\b(?:handed|gave|sent|mailed|passed|offered|showed|brought|sold|lent|told|delivered)\s*$/i.test(before)) return true;
      if (relatedActor(line.slice(before.length + owner.length))) return true;
    }
    return (prospective.test(line) && !prospective.test(question))
      || (denial.test(line) && !denial.test(question));
  });
}

function placeReply(question: string, source: Source, proof: Proof) {
  const label = question.match(/["‘“']([^"’”']{2,48})["’”']/u)?.[1];
  if (!label || !asksPlace.test(question) || !/\b(?:replied|answered|clarified|explained)\b/i.test(proof.evidence)) return false;
  const start = proof.origin.start - source.offset;
  const prior = source.text.slice(Math.max(0, start - 280), start);
  const last = prior.slice(0, prior.lastIndexOf('?') + 1).split('?').at(-2);
  if (!last?.includes(label) || !/\bwhere\b/i.test(last)) return false;
  const nearby = last + source.text.slice(start, proof.origin.end - source.offset + 90);
  return !speculative.test(nearby) && !/\b(?:lied|lying|made up|misled|deceived|mistaken|wrong)\b/i.test(nearby);
}

export function englishCompletedAnswer(question: string, text: string, proof: Proof, source: Source, people: State['characters']) {
  const { evidence, origin } = proof;
  const at = evidence.indexOf(text);
  if (at < 0 || !text.trim() || unknown.test(text) || /[?？]/.test(text)) return false;
  const start = origin.start - source.offset + at;
  const left = source.text.slice(Math.max(0, start - 100), start).split(/[.!?;\n]/).at(-1)!;
  const right = source.text.slice(start + text.length, start + text.length + 110).split(/[.!?;\n]/)[0]!;
  // "Ben" in "Benton" is not evidence for Ben. Also prevent a clipped answer from dropping a denial.
  if ((/\p{L}$/u.test(left) && /^\p{L}/u.test(text)) || (/\p{L}$/u.test(text) && /^\p{L}/u.test(right))) return false;
  const mode = modality(source, origin, evidence);
  if (mode !== 'world') {
    if (mode !== 'claim' || speculative.test(evidence)) return false;
    const reply = /\b(?:say|answer|respond|reply|response|answer to|did .+ tell)\b/i.test(question)
      && /\b(?:said|told|answered|replied|agreed|refused|responded|declined|declared|asked)\b/i.test(evidence);
    if (!reply && !placeReply(question, source, proof)) return false;
  }
  if (/\b(?:final|finally|official|permanent|ultimately)\b/i.test(question)
    && /\b(?:temporary|temporarily|tentatively|tentative|provisional|preliminary|for now)\b/i.test(left + text + right)) return false;
  if (asksDay.test(question) && !day.test(text)) return false;
  if (asksTime.test(question) && !day.test(text) && !time.test(text)) return false;
  if (asksPlace.test(question) && /\b(?:nowhere|somewhere|no (?:address|location)|not found|unchanged)\b/i.test(text)) return false;
  if ((asksDay.test(question) || asksTime.test(question) || asksPlace.test(question))
    && /\b(?:not|never|neither|ruled out|except)(?: (?:at|on|in|to|from|the)){0,3}\s*$/i.test(left)) return false;
  if (asksIdentity.test(question) && actorMismatch(question, text, proof, people, left, right)) return false;
  if (asksReason.test(question) && (people.some((c) => formsOf(c).includes(text))
    || /\bnot\s+(?:because|due to|in order to|for|to)\s*$/i.test(left))) return false;
  return true;
}

const consequence = /\b(?:therefore|consequently|accordingly|hence|thus|as a (?:direct )?(?:result|consequence)|for (?:this|that) reason|because of (?:this|that|it)|in response|which is why|that(?:'s| is| was) why|had (?:no choice but )?to|(?:was|were) (?:forced|compelled|obliged) to|could (?:no longer|only)|left (?:him|her|them) no choice)\b/i;
const forward = /\b(?:so(?!\s+(?:that|as to)\b)|thereby|forcing|caus(?:ing|e[ds]?)|trigger(?:ing|ed|s)|forc(?:e[ds]?)|led to|leads? to|leading to|result(?:ed|ing|s) in|prompt(?:ed|ing|s)|made|ma(?:king|kes?)|prevent(?:ed|ing|s))\b/i;
const reason = /\b(?:(?:it|this|that) (?:was|is) |(?:was|is|were|are) )?(?:because(?: of)?|due to|owing to|thanks to|on account of|as a (?:result|consequence) of|caused by|result(?:ed|s|ing) from|stem(?:med|s|ming) from|the (?:cause|reason) (?:was|is))\b/i;
const reference = /^(?:because of|due to|owing to|as a (?:result|consequence) of) (?:this|that|it)\b/i;
const prospectiveResult = /\b(?:in order to|so (?:as to|that)|hoping to|aim(?:ed|ing) to|to (?:ensure|make sure|try to)|risk(?:ed|s)? (?:a|being)|threaten(?:ed|s) to|may|could yet|was expected to|might|would)\b/i;
// The placement of the negative matters. "Therefore she did not leave" is a
// recorded outcome. "She did not therefore leave" denies the proposed link.
const deniedLink = /(?:\b(?:not|never|cannot|nor|neither|hardly)|n['’]t)\s+(?:actually |directly |really |have |be |been )*(?:because|due to|the (?:reason|cause)|therefore|consequently|as a result|caus\w*|lead to|led to|prompt\w*|trigger\w*|result\w* (?:in|from)|forc\w*|make|made|mean)\b|\b(?:unrelated to|had nothing to do with|independently of|unaffected by|no (?:causal )?(?:connection|link)|no effect)\b/i;
const punctuation = /^[\s.,!?:;—–-]+|[,:;\s]+$/gu;
const connector = (pattern: RegExp) => new RegExp('^(?:' + pattern.source + ')$', 'i');
const reasons = new RegExp(reason.source, 'gi');
const joinsReason = connector(reason);
const joinsConsequence = connector(consequence);
const joinsAction = connector(forward);
const startsWithReason = new RegExp('^' + reason.source, 'i');
const endsWithReason = new RegExp(reason.source + '[,;:\\s]*$', 'i');
const endsWithAction = new RegExp('(?:' + forward.source + '|' + consequence.source + ')[,;:\\s]*$', 'i');
const startsWithAction = new RegExp('^(?:(?:and|which) )?' + forward.source, 'i');

export function leadingConsequence(prefix: string) {
  return joinsConsequence.test(prefix.trim().replace(/[,:;]$/, ''));
}

/** Some reviewers quote the sentence starting with "As a result" as the
 * answer. It names a specific antecedent only when their independent evidence
 * is exactly that cause followed by that sentence. recordChanges still checks
 * direction, modality, negation and the original spans in the manuscript. */
export function verifiedConsequence(cause: string, effect: string, answer: string, evidence: string) {
  const clean = (s: string) => s.trim().replace(/\s+/g, ' ').replace(/[.!?;,]+$/, '');
  const a = clean(cause), b = clean(effect), result = clean(answer), quote = clean(evidence);
  if (a.length < 4 || b.length < 4 || !result.endsWith(b) || !quote.startsWith(a) || !quote.endsWith(result)) return false;
  const separator = quote.slice(a.length, -result.length);
  const lead = result.slice(0, -b.length);
  return /^[,.!;:—\s]+$/.test(separator) && /[,:\s]$/.test(lead) && leadingConsequence(lead);
}

export function englishExplanation(line: string) {
  return /\b(?:because|due to|in (?:order|a bid|an effort) to|to (?:force|make|prevent|avoid|keep|save|drive|hide|protect|help|pay|cover|buy|sell)|so that|the reason|motive|purpose|caused|causing|led to|resulted (?:in|from)|triggered|stemmed from|prompted|made|forced)\b/i.test(line)
    && !prospective.test(line) && !deniedLink.test(line)
    && !/\b(?:denied|false|falsified|disproved|debunked|unconfirmed|ruled out|refuted|speculated)\b/i.test(line);
}

/** An obligation ("had to stop") can point back to the preceding event,
 * unless the sentence itself names a different cause. Include any words
 * the extractor clipped after the result, stopping at the sentence boundary. */
function otherReason(source: Source, cause: string, effect: Proof, prefix: string) {
  const end = effect.origin.end - source.offset;
  const tail = /[.!?;]\s*$/.test(effect.evidence) ? ''
    : source.text.slice(end, end + 280).split(/[.!?;\r\n]/, 1)[0]!;
  const line = prefix + effect.evidence + tail;
  if (deniedLink.test(line)) return true;
  for (const link of line.matchAll(reasons)) {
    const named = line.slice(link.index + link[0].length).split(/[,;.!?\r\n]/, 1)[0]!.trim();
    if (/^(?:this|that|it)$/i.test(named)) continue;
    const terms = new Set(subjectsRemoved(cause, []));
    if (!subjectsRemoved(named, []).some((term) => terms.has(term))) return true;
  }
  return false;
}

/** Use both quoted spans plus the actual connector in the manuscript. A model
 * may quote either side without "because", e.g. "B happened because A did". */
export function englishCausality(source: Source, cause: Proof, effect: Proof, earlier: boolean) {
  const a = cause.evidence, b = effect.evidence;
  const reversed = !earlier && effect.origin.end <= cause.origin.start;
  const [left, right] = reversed ? [effect, cause] : [cause, effect];
  const gap = earlier ? '' : source.text.slice(left.origin.end - source.offset, right.origin.start - source.offset);
  const prefix = (p: Proof) => source.text.slice(Math.max(0, p.origin.start - source.offset - 90), p.origin.start - source.offset)
    .split(/[.!?;\r\n]/).at(-1)!;
  const beforeA = earlier ? '' : prefix(cause);
  const beforeB = prefix(effect);
  const joined = (earlier ? a + '\n' + beforeB + b : prefix(left) + left.evidence + gap + right.evidence);
  // Will and May are also names. A modal cannot govern a past-tense verb.
  const action = joined.replace(/\b(?:May|Will)(?=\s+(?:(?:therefore|thus|then|consequently|finally)\s+)?(?:[a-z]+ed|was|did|knew|hid|held|kept|had|gave|took|saw|left|went|came|fell|broke|lost|stole|wrote|bought|heard|told|said)\b)/g, 'she');
  // The modal in “Afraid it would rain, ...” belongs to the fear.
  // It cannot qualify a separate, completed “waited until” action.
  const waited = !earlier && !reversed && !beforeA.trim() && /^,\s*$/u.test(gap)
    && /^(?:Afraid|Worried|Fearing) [^,;.!?]{4,}$/iu.test(a)
    && /^(?:[A-Z][\p{L}'’-]*|he|she|they|we) waited until [^,;.!?]{4,}[.!]?$/u.test(b)
    && !denial.test(joined) && !/\b(?:instead|despite|although|because)\b/iu.test(b);
  if (prospective.test(action) || prospectiveResult.test(waited ? b : action) || deniedLink.test(joined)
    || /\b(?:if|unless|maybe|perhaps|probably|possibly|supposedly|allegedly)\b/i.test(joined)) return false;
  if (omittedDenial.test(beforeA) || omittedDenial.test(beforeB)) return false;
  // Do not bridge another independent event to steal its "therefore".
  const between = gap.replace(punctuation, '').replace(/^(?:and|which|this|that|it|directly) +/i, '');
  if (between && !joinsReason.test(between) && !joinsAction.test(between) && !joinsConsequence.test(between)
    && !/^(?:and|which|then)$/i.test(between)) return false;
  const first = earlier ? 'world' : modality(source, cause.origin, a);
  const last = modality(source, effect.origin, b);
  if (reversed) {
    const connector = (between + ' ' + a).trimStart();
    if (first !== 'world' || last !== 'world' || reference.test(connector)
      || (!startsWithReason.test(connector) && !endsWithReason.test(b))) return false;
    // "B. Because A, C." belongs to C, not to the previous sentence B.
    const rest = /[.!?]\s*$/u.test(a) ? '' : source.text.slice(cause.origin.end - source.offset).split(/[.!?\r\n]/, 1)[0]!;
    return !/^\s*,\s*\w/.test(rest) && !consequence.test(rest) && !/[.!?]\s+because\b/i.test(b + gap + a);
  }
  if (/\b(?:lied|deceived|falsely (?:claimed|told)|made up a story|told (?:\w+ )?a lie)\b/i.test(a)
    && /\b(?:believed|fell for|took \w+ at (?:his|her|their) word|was fooled)\b/i.test(b)
    && !denial.test(joined) && !speculative.test(joined) && !/["“”?!]/.test(joined)
    && [first, last].every((mode) => mode === 'claim' || mode === 'world' || mode === 'belief')) return true;
  if (first !== 'world' || last !== 'world') return false;
  const result = (between + ' ' + b).trimStart();
  if (otherReason(source, a, effect, earlier ? beforeB : '')) return false;
  if (waited) return true;
  if (reference.test(result)) return true;
  if (startsWithReason.test(result)) {
    // For a distant scene the provided effect may repeat the cause first.
    return earlier && /,\s*\w/.test(b);
  }
  if (startsWithReason.test((beforeA + a).trimStart()) && !/[.!?]/.test(gap)) return true;
  if (consequence.test(b) || consequence.test(between) || (earlier && leadingConsequence(beforeB))) return true;
  if (joinsAction.test(between)) return true;
  if (startsWithAction.test(b) || endsWithAction.test(a)) return true;
  // Refutation is an event; the original accusation is no longer established.
  return /\b(?:forged|fabricated|fake|refuted|disproved|invalidated)\b/i.test(a)
    && /\b(?:once again|again unknown|reopened|back in doubt|no longer stood)\b/i.test(b);
}
