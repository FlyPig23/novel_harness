/** Evidence checks that depend on English syntax. The shared world ledger
 * still owns the citations, revisions and historical validity intervals. */
import type { Character, State } from './book.js';
import type { FactClaim, FactKind } from './world.js';
import { enclosing, localDream } from './narration.js';
import { formsOf } from './relations.js';
import {
  englishBelief, englishClauses, englishCognition, englishHypothesis, englishNegation,
  englishNoKnow, englishPending, englishPronoun, englishRelative, englishReport, englishTerms, escaped, hasName, quoteMarks,
} from './english-evidence.js';

type Cast = Pick<Character, 'name' | 'aliases'>[];
const word = (name: string) => new RegExp('(?<![\\p{Script=Latin}\\d])' + escaped(name) + '(?![\\p{Script=Latin}\\d])', 'gu');
// In "Will knew" the character's name is not a future tense auxiliary.
function pendingAction(line: string, names: string[]) {
  if (!englishPending.test(line)) return false;
  const name = names.find((n) => /^Will\b/.test(n) && atHead(line, n));
  return !name || englishPending.test(line.slice(name.length));
}
const atHead = (line: string, name: string) => line.startsWith(name) && !/[a-z]/i.test(line[name.length] ?? '');

export function englishScope(line: string): FactKind {
  const prose = quoteMarks(line).replace(/[“"][^“”"\r\n!?]{1,64}[”"]/g, (quoted, at: number) => {
    // A quoted label, code word or title is not necessarily dialogue.
    const before = line.slice(0, at);
    return /\b(?:passphrase|password|code(?: word)?|name|inscription|motto|sign|signal|letter|label|address|word|alias|read|called|named|marked|means?|meant|known as|nicknamed)(?: (?:is|was|read|reads|said|called))?[:,]?\s*$/i.test(before)
      ? quoted.slice(1, -1) : quoted;
  });
  if (/[“”"]|(?<![\p{L}\p{N}])['‘](?=\S)/u.test(prose) || englishReport.test(prose)) return 'claim';
  if (englishHypothesis.test(prose) || /\?/.test(prose)) return 'uncertain';
  if (englishBelief.test(prose)) return 'belief';
  return 'world';
}

function people(cast: Cast, line: string) {
  return cast.filter((c) => formsOf(c).some((n) => hasName(line, n)));
}

/** Extend a pronoun only within the paragraph and over a single unambiguous subject. */
export function englishSubject(cast: Cast, scene: string, quote: string, subject: string) {
  if (!englishPronoun.test(quote)) return;
  const pos = scene.indexOf(quote);
  if (pos < 1 || pos !== scene.lastIndexOf(quote)) return;
  const start = Math.max(0, pos + quote.length - 280);
  const before = scene.slice(start, pos);
  const prev = before.match(/(?:^|[.!?;\r\n])\s*([^.!?;\r\n]+[.!?;,][”"]?[ \t]*)$/);
  if (!prev || (start && !prev.index && prev[0] === prev[1])) return;
  let prefix = prev[1]!;
  if (englishPronoun.test(prefix)) {
    const first = before.slice(0, -prefix.length).match(/[^.!?;\r\n]+[.!?;][”"]?[ \t]*$/)?.[0];
    if (!first || !prefix.trim().toLowerCase().startsWith(quote.split(/\s/)[0]!.toLowerCase())) return;
    prefix = first + prefix;
  }
  const actors = people(cast, prefix);
  if (actors.length !== 1 || !formsOf(actors[0]!).some((n) => hasName(subject, n) && !hasName(quote, n))) return;
  if (formsOf(actors[0]!).some((n) => hasName(prefix, n) && englishRelative(prefix.slice(prefix.indexOf(n) + n.length)))) return;
  return prefix.trimStart() + quote;
}

const filler = new Set(('not still no never nothing only already always yet here there later finally ever clear clearly then today now perhaps ' +
  'also even actually really almost well before after last earlier previously directly both personally again once first other however').split(' '));
const trivial = new Set(('know aware unaware hear learn see believe think discover discovered suspect suppose certain confident seems seem ' +
  'assume find out understand understood realize convinced idea clue possibility knowledge oblivious recognize recognized true untrue truth').split(' '));
const actions = new Set('move live go take hold keep get lose give bring put leave send hand handed receive received own owned carry carried acquire acquired find'.split(' '));

/** Compare topics, not names, tense or generic words like "already knew". */
export function topics(text: string, names: string[], forChange = false) {
  for (const n of names) if (n) text = text.replace(word(n), ' ');
  return englishTerms(text.replace(englishCognition, ' ')).filter((w) =>
    !filler.has(w) && !trivial.has(w) && (!forChange || !actions.has(w)));
}

/** Seeing or missing a particular exchange says little about other channels.
 * Keep that evidence available for review, without automatically overwriting
 * a known state or answering a general question from it. */
export function explicitKnowledge(line: string) {
  const verb = [...line.matchAll(englishCognition)][0]?.[0];
  return !!verb && /\b(?:know[s]?|knew|known|knowledge|idea|clue|(?:un)?aware|ignorant|oblivious|learn(?:s|ed|t)?|discover(?:s|ed)?|found out|finds? out)\b/i.test(verb);
}

/** Never equate two different secrets just because both contain "password". */
export function directKnowledgeTopic(line: string, names: string[], people: string[]) {
  const senses = [...line.matchAll(englishCognition)];
  if (senses.length !== 1 || /[?!;,\r\n]|\.\s+\w|\b(?:if|already knew|used to|once|previously|yesterday|until|before|whether|and|or|but|except|without|instead)\b/i.test(line)) return;
  const verb = senses[0]!;
  const prefix = line.slice(0, verb.index).trim()
    .replace(/(?:\s+(?:has|had|is|was|still|now|finally|just|already|became|remained|also|yet|clearly))+$/i, '');
  if (!names.includes(prefix)) return;
  let object = line.slice(verb.index + verb[0].length).trim().replace(/[.!]$/, '');
  // A named source is a channel, not part of the secret.
  const from = object.match(/\s+from\s+(.+)$/i);
  if (from && people.includes(from[1]!)) object = object.slice(0, from.index);
  object = object.replace(/^(?:(?:of|about|the|a|an|what|that|clearly)\s+)+/i, '');
  if (!object || /^(?:it|that|this|him|her|them|anything|nothing|everything|something)$/i.test(object)) return;
  if (/\b(?:was|is|could|would|should|may|might|must|not|no|never|without|any)\b/i.test(object)) return;
  return object.toLowerCase().replace(/\s+/g, ' ');
}

/** A common extraction mistake labels a literal physical act as knowledge
 * of that act. Do not turn a belief, intention or indirect account into reality. */
export function plainPhysicalAction(text: string, names: string[]) {
  if (pendingAction(text, names) || englishNegation.test(text) || text.match(englishCognition)
    || /[“”"?!,:;\r\n]|\.\s+\w|\b(?:as soon as|would|could|might|may|pretended|wished|wanted|except|until|imagined|remembered|and|but|unless)\b/i.test(text)) return false;
  return names.some((name) => atHead(text, name)
    && /^\s+(?:hid|took|held|placed|put|moved|picked up|opened|closed|locked|unlocked|gave|handed|carried|bought|sent|mailed|wrote|found|returned|dropped)\s+\w/i.test(text.slice(name.length)));
}

/** An extractor can echo an entire F row in both fields instead of recording
 * a move. Recover only an unambiguous candidate for the independent review.
 * Both the full object phrase and its prior location must occur verbatim. */
export function recoverCopiedAction(state: State, f: FactClaim, scene: string, previousFacts: string): FactClaim {
  const { holder, replaces, text, evidence } = f;
  if (f.kind !== 'knows' || !holder || !replaces || !evidence || evidence.length > 280) return f;
  const key = /^F(?:0|[1-9]\d*)\b/.exec(replaces)?.[0];
  if (!key) return f;
  const old = state.facts[Number(key.slice(1))];
  const shown = previousFacts.split(/\r?\n/).filter((line) => line.startsWith(key + ' '));
  if (old?.kind !== 'world' || old.holder || old.until || !old.origin || old.origin.scene !== old.scene
    || text !== old.text || text !== old.evidence || replaces !== key + ' Scene ' + old.scene + ' Fact: ' + text
    || shown.length !== 1 || shown[0] !== replaces) return f;
  if (state.characters.filter((c) => formsOf(c).includes(holder)).length !== 1
    || !text.startsWith(holder + ' ') || !evidence.startsWith(holder + ' ')) return f;

  const start = scene.indexOf(evidence), end = start + evidence.length;
  if (start < 0 || start !== scene.lastIndexOf(evidence) || enclosing({ text: scene, offset: 0 }, { start, end })) return f;
  const before = scene.slice(0, start), after = scene.slice(end);
  if (!/(?:^|[.!?])\s*$/.test(before) || !/^(?:$|\s)/.test(after) || localDream(before, evidence, after)
    || englishScope(evidence) !== 'world' || englishNegation.test(evidence) || pendingAction(evidence, [holder])) return f;

  const noun = '[a-z][-a-z]*(?: [a-z][-a-z]*){0,4}';
  const place = '(?:under|beneath|in|inside|on|behind|beside) (?:the|his|her|their) ' + noun;
  const hid = new RegExp('^(?:hid|placed|put|left|stored|tucked) (?:a|an|the) (' + noun + ') (' + place + ')\\.$')
    .exec(text.slice(holder.length + 1));
  if (!hid) return f;
  const object = escaped(hid[1]!), from = hid[2]!;
  const mentions = new RegExp('\\b' + object + 's?\\b', 'i');
  if (mentions.test(before) || mentions.test(after)
    || state.facts.some((other) => other !== old && other.kind === 'world' && !other.until && mentions.test(other.text))) return f;
  const move = new RegExp('^(?:took|retrieved|removed|lifted|picked up) the ' + object + ' from ' + escaped(from)
    + ' and (?:put|placed|hid|tucked|stored) it (' + place + ')\\.$').exec(evidence.slice(holder.length + 1));
  if (!move || move[1] === from || /\b(?:and|or|but|other|different|another|instead|except|until|before|after|when|while|as|that)\b/i.test(text + ' ' + move[1])) return f;
  return { text: evidence, evidence, kind: 'world', holder: '', replaces: key };
}

function matchesTopic(subject: string[], line: string, other: string) {
  const mine = englishTerms(line);
  const elsewhere = englishTerms(other);
  if (!subject.some((w) => mine.includes(w))) return false;
  // A matching verb or common object does not license an unsupported qualifier
  // ("silver key" from "brass key") or a different location for the object.
  return !subject.some((w) => !mine.includes(w) && (elsewhere.includes(w) ||
    (!actions.has(w) && !/^(?:place|location|identity|origin|source|content|receive[ds]?|acquired|own|possession|residence|address|current|old|new|main|actual|full|secret|secretly|true)$/i.test(w))));
}

function groupedClauses(evidence: string, cast: string[]) {
  const phrases: string[] = [];
  for (const s of englishClauses(evidence)) {
    const prior = phrases.at(-1);
    if (prior && cast.includes(prior) && cast.some((n) => atHead(s, n)) && evidence.includes(prior + ' and ' + s)) {
      phrases[phrases.length - 1] += ' and ' + s;
    } else phrases.push(s);
  }
  return phrases;
}

function pronounBound(prior: string, person: string[], cast: string[]) {
  return person.some((n) => hasName(prior, n) && !englishRelative(prior.slice(prior.indexOf(n) + n.length)))
    && !cast.some((n) => !person.includes(n) && hasName(prior, n));
}

/** Resolve the subject of a cognition verb locally. "Mara knew Ben had heard
 * the password" does not give Mara the password or credit her as the speaker. */
export function englishKnower(text: string, evidence: string, names: string[], cast: string[], verified: boolean, unaware: boolean) {
  const stated = [...text.matchAll(englishCognition)][0];
  if (stated && englishNoKnow.test(stated[0]) !== unaware) return false;
  const topic = topics(text, names);
  const claimed = directKnowledgeTopic(text, names, cast);
  const recorded = directKnowledgeTopic(evidence, names, cast);
  if (claimed && recorded && !matchesTopic(topics(claimed, []), recorded, '')) return false;
  const clauses = groupedClauses(evidence, cast);
  for (const [i, line] of clauses.entries()) {
    if (pendingAction(line, cast) || englishHypothesis.test(line)) continue;
    const senses = [...line.matchAll(englishCognition)];
    for (const [j, verb] of senses.entries()) {
      const prev = senses[j - 1], next = senses[j + 1];
      if (englishNoKnow.test(verb[0]) !== unaware || (prev && (!verified || englishNoKnow.test(prev[0])))) continue;
      const prefix = line.slice(prev ? prev.index + prev[0].length : 0, verb.index).trim();
      const tail = line.slice(verb.index + verb[0].length);
      if (next && !text.includes(line.slice(verb.index + verb[0].length, next.index + next[0].length))) continue;
      if (/^(?:\s+(?:not|nothing|no)\b)/i.test(tail) && !unaware) continue;
      // Support a shared subject or one separated from the verb by adverbs/auxiliaries.
      const before = prefix.replace(/(?:\b(?:had|has|have|is|are|was|were|became|remained|still|already|also|just|yet|both|each|now|really|[a-z]+ly)\s*)+$/i, '').trim();
      const direct = names.some((n) => hasName(before, n) && before.endsWith(n)
        && !/\b(?:with|to|of|beside|by|for|near|behind|let|made|helped)\s+$/i.test(before.slice(0, -n.length)));
      const joint = verified && names.some((n) => hasName(before, n) && cast.some((b) => before.endsWith(n + ' and ' + b)));
      const pronoun = verified && !prev && (englishPronoun.test(before) || !before)
        && pronounBound(clauses[i - 1] ?? '', names, cast);
      if (!direct && !joint && !pronoun) continue;
      const rest = clauses.filter((_, k) => k !== i).join(' ');
      const detail = topics(tail, []);
      // A bare "she knew it" is checked against its preceding context below.
      if (topic.length && detail.length && !matchesTopic(topic, tail, rest)) continue;
      if (!detail.length && clauses.some((c, k) => k !== i && c.match(englishCognition) && matchesTopic(topic, c, ''))) continue;
      return true;
    }
  }
  return false;
}

export function englishBeliever(evidence: string, names: string[], cast: string[], verified: boolean) {
  const lines = groupedClauses(evidence, cast);
  return lines.some((line, i) => {
    const cue = /\b(?:believ(?:ed|es?)|thought|thinks?|assume[ds]?|suspect(?:ed|s)?|imagine[ds]?|guess(?:ed|es)?|suppose[ds]?|convinced|mistook|took (?:it|that) (?:as|for) (?:true|granted))\b/i.exec(line);
    if (!cue) return false;
    const prefix = line.slice(0, cue.index).trim();
    if (englishNegation.test(prefix) || pendingAction(prefix, cast)) return false;
    const actor = prefix.replace(/(?:\s+(?:was|is|had|became|then|still|just|even|only|[a-z]+ly))+$/i, '');
    return names.some((n) => actor.endsWith(n) && hasName(actor, n))
      || (verified && englishPronoun.test(actor) && pronounBound(lines[i - 1] ?? '', names, cast));
  });
}

export function englishReaction(text: string, evidence: string, names: string[], cast: Cast, before: string, verified: boolean) {
  const topic = topics(text, names);
  if (!topic.length) return evidence;
  const required = people(cast, text).filter((c) => !formsOf(c).some((n) => names.includes(n)));
  const detail = topics(text, [...names, ...required.flatMap(formsOf)]);
  const supports = (s: string) => (!detail.length || matchesTopic(detail, s, ''))
    && required.every((c) => formsOf(c).some((n) => hasName(s, n)));
  if (supports(evidence)) return evidence;
  if (!verified || topics(evidence, names).length) return;
  const sentences = before.split(/[\r\n]/).at(-1)!.match(/[^.!?]+(?:[.!?][”"]?\s*)?/g) ?? [];
  let context = evidence;
  for (const s of sentences.slice(-3).reverse()) {
    context = s + context;
    if (supports(context)) return context;
  }
}

const handoff = /\b(?:gave|gives?|handed|passed|transferred|sold|lent|sent|returned|mailed|delivered)\b/i;
function transfer(s: string, cast: string[]) {
  const m = handoff.exec(s);
  if (!m) return;
  const start = s.slice(0, m.index).trim();
  const rest = s.slice(m.index + m[0].length).trim();
  const from = cast.find((n) => hasName(start, n) && start.endsWith(n));
  const to = cast.find((n) => n !== from && hasName(rest, n) && (atHead(rest, n) || rest.includes('to ' + n)));
  if (from && to) return { from, to };
}

export function englishMismatch(cast: Cast, text: string, evidence: string, verified: boolean) {
  if (text === evidence) return false;
  const all = cast.flatMap(formsOf).sort((a, b) => b.length - a.length);
  if (people(cast, text).some((c) => !formsOf(c).some((n) => hasName(evidence, n)))) return true;
  const who = all.find((n) => atHead(text, n));
  if (!who) return false;
  const names = formsOf(cast.find((c) => formsOf(c).includes(who))!);
  const phrases = groupedClauses(evidence, all);
  const claim = transfer(text, all);
  if (claim && phrases.some((s) => transfer(s, all)?.from === claim.to && transfer(s, all)?.to === claim.from)
    && !phrases.some((s) => transfer(s, all)?.from === claim.from && transfer(s, all)?.to === claim.to)) return true;
  const rest = text.slice(who.length);
  const role = englishRelative(rest);
  const detail = topics(rest, all);
  if (!detail.length) return false;
  const mine = phrases.filter((line, i) => {
    if (names.some((n) => hasName(line, n) && englishRelative(line.slice(line.indexOf(n) + n.length)) === role
      && !/\b(?:to|for|from|beside|near|by|with|of|behind|met|told|asked|visited|gave|followed|called)\s+$/i.test(line.slice(0, line.indexOf(n))))) return true;
    return verified && englishPronoun.test(line) && pronounBound(phrases[i - 1] ?? '', names, all);
  });
  const other = phrases.filter((line) => !mine.includes(line)).join(' ');
  return !mine.some((line) => matchesTopic(detail, line, other));
}

export function englishRelation(evidence: string, relation: string, a: string[], b: string[]) {
  const mutual = /^(?:friends?|partners?|siblings?|colleagues?|neighbou?rs?|classmates?|allies|enemies|rivals?|cousins?|teammates?|roommates?|spouses?)$/i.test(relation);
  const copula = '(?:is|was|became|remains?|has been|had been)';
  for (const line of evidence.split(/[.!?;\r\n]+/)) {
    if (englishNegation.test(line) || pendingAction(line.trim(), [...a, ...b])) continue;
    for (const x of a) for (const y of b) {
      const left = '\\b' + escaped(x) + '\\b', right = '\\b' + escaped(y) + '\\b', role = escaped(relation);
      const pair = left + '\\s+' + copula + '\\s+(?:' + right + "['’]s\\s+" + role + '|(?:the\\s+)?' + role + '\\s+of\\s+' + right + ')\\b';
      const inverse = right + "['’]s\\s+" + role + '(?:\\s+' + copula + '|,)?\\s+' + left;
      if (new RegExp(pair + '|' + inverse, 'i').test(line)) return true;
      if (mutual && new RegExp('(?:' + left + ' and ' + right + '|' + right + ' and ' + left + ') (?:are|were|became) ' + role + 's?\\b', 'i').test(line)) return true;
    }
  }
  return false;
}
