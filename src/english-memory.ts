/** Evidence checks that depend on English syntax. The shared world ledger
 * still owns the citations, revisions and historical validity intervals. */
import type { Character, State } from './book.js';
import type { FactClaim, FactKind } from './world.js';
import type { Issue } from './metrics.js';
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
  if (/[“”"]|(?<![\p{L}\p{N}])['‘](?=\S)/u.test(prose) || englishReport.test(prose)
    || /\b(?:wrote|writes?|denied|denies|insisted|insists|asserted|asserts|pretended|pretends)\s+that\b/i.test(prose)) return 'claim';
  if (/\b(?:(?:false|untrue|wrong|a lie|a myth|not true|not the case|\w+n['’]t true) that\b|had (?:\w+ ){1,3}known\b.+,|doubt(?:s|ed)? (?:that|whether)\b)/i.test(prose)) return 'uncertain';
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

/** Knowledge of a detail, or awareness that a secret exists, is not knowledge
 * of the secret itself. Never drop these qualifiers during subject matching. */
function indirectObject(tail: string) {
  return /^(?:(?:only|just|merely|barely|partly|vaguely|little|something|anything|nothing|half|part|some|about|of|that|whether|who|where|when|why|how|if)\b|(?:the |a |an )?(?:\w+\s+){1,5}(?:of|about|regarding|concerning)\b)/i.test(tail.trim())
    || /\b(?:had|has|changed|forgotten|existed|exists|hidden|missing|lie|rumou?r|first letter|last letter|part of|half of)\b/i.test(tail);
}

export function limitedKnowledge(line: string) {
  return [...line.matchAll(englishCognition)].some((verb) =>
    !englishNoKnow.test(verb[0]) && indirectObject(line.slice(verb.index + verb[0].length).split(/[.,!?;]/)[0]!));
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
  if (englishNoKnow.test(verb[0]) && /^(?:unaware|ignorant|oblivious)$/i.test(verb[0])) object = object.replace(/^of\s+/i, '');
  if (indirectObject(object)) return;
  object = object.replace(/^(?:(?:the|a|an|clearly)\s+)+/i, '');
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

/** A private pocket in the preceding scene and a different holder now.
 * Flag an unexplained transition, never infer a new owner from the warning. */
export function possessionConflict(state: State, scene: string): Issue | undefined {
  const prior = state.scenes.at(-1);
  if (!prior || /\b(?:gave|given|handed|passed|returned|received|lent|borrowed|offered|stole|stolen|snatched|retrieved|found|picked up|handing|giving|another|second|spare|duplicate|replica|identical|cop(?:y|ies)|different)\b/i.test(scene)) return;
  for (const old of state.facts) {
    if (old.scene !== prior.index || old.kind !== 'world' || old.until || old.holder || old.text !== old.evidence
      || !old.origin || old.origin.revision !== prior.revision || old.origin.scene !== prior.index) continue;
    const owner = state.characters.find((c) => old.text.startsWith(c.name + ' '));
    if (!owner) continue;
    const kept = /^(?:(?:put|placed|kept|tucked) the ([a-z-]+(?: [a-z-]+){1,3})|(?:took|retrieved|removed|picked up) the ([a-z-]+(?: [a-z-]+){1,3}) from [a-z -]+ and (?:put|placed|tucked) it) (?:in|into|inside) (his|her|their) (?:coat |jacket |trouser |breast )?pocket\.$/.exec(old.text.slice(owner.name.length + 1));
    if (!kept || englishNegation.test(old.text)) continue;
    const object = kept[1] ?? kept[2]!;
    if (!scene.includes('the ' + object) || state.facts.some((f) => f !== old && !f.until && f.kind === 'world' && f.text.includes(object))) continue;
    const held = new RegExp('\\b(?:held|clutched|gripped|kept|keeping|clutching|holding|gripping|carried|carrying) the ' + escaped(object) + '(?=[.!?;,]| (?:safe|tight|in|inside|within|beneath|by|at|between|to|under|against|and)\\b|$)');
    for (const match of scene.matchAll(/[^.!?\r\n]+[.!?]?/g)) {
      const line = match[0].trim();
      const action = held.exec(line);
      if (!action || englishScope(line) !== 'world' || englishNegation.test(line) || englishPending.test(line)
        || /\b(?:would|could|might|should|once|earlier|previously|before|remembered|imagined|as if|instead of)\b/i.test(line)) continue;
      const start = match.index, end = start + match[0].length;
      const before = scene.slice(0, start);
      if (enclosing({ text: scene, offset: 0 }, { start, end }) || localDream(before, line, scene.slice(end))
        || /\b(?:took|taking|picked|got|grabbed|lifted|removed|withdrew|pulled|slipped|dropped|left|delivered|sent|mailed)\b/i.test(before + line.slice(0, action.index))) continue;
      const lead = line.slice(0, action.index).trim();
      let actor = state.characters.find((c) => formsOf(c).includes(lead));
      // Allow a continuing subject only when the pronouns distinguish the prior
      // holder and a single named subject has led this paragraph.
      if (!actor && /\b(?:she|he) (?:reached|stood|walked|turned|knelt)\b[^;]*,$/i.test(lead)) {
        const pronoun = kept[3] === 'his' ? 'her' : kept[3] === 'her' ? 'his' : '';
        const paragraph = before.split(/\n/).at(-1)!.trim();
        if (!pronoun || !new RegExp('^(?: safe)? (?:in|within|inside) ' + pronoun + ' (?:palm|hand|pocket)\\b').test(line.slice(action.index + action[0].length))) continue;
        const actors = state.characters.filter((c) => formsOf(c).some((name) => new RegExp('(?:^|[.!?]\\s+)' + escaped(name) + ' ').test(paragraph)));
        if (actors.length === 1 && paragraph.startsWith(actors[0]!.name + ' ')
          && people(state.characters, paragraph).length === 1
          && people(state.characters, lead).every((c) => c === actors[0] || c === owner)) actor = actors[0];
      }
      if (!actor || actor === owner) continue;
      return { type: '矛盾', fact: old.text, evidence: line,
        claim: actor.name + ' holds the ' + object + ', last in ' + owner.name + '’s pocket. Show how it changed hands or keep it with ' + owner.name + '.' };
    }
  }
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
  // Remove a parenthetical contrast before splitting on commas. Otherwise the
  // last noun in "Ben, unlike Mara, knew" becomes the verb's implied subject.
  const scoped = evidence.replace(/\s*[,—(]\s*(?:unlike|not(?: even)?|except(?: for)?|rather than|but not|as opposed to)\s+[^,()—.!?;]+[,—)]\s*/gi, ' ');
  const clauses = groupedClauses(scoped, cast);
  for (const [i, line] of clauses.entries()) {
    if (pendingAction(line, cast) || englishHypothesis.test(line) || /\b(?:denied|denies|pretended|wrote|falsely|barely|hardly|scarcely|supposedly)\b/i.test(line)) continue;
    const senses = [...line.matchAll(englishCognition)];
    for (const [j, verb] of senses.entries()) {
      const prev = senses[j - 1], next = senses[j + 1];
      const prefix = line.slice(prev ? prev.index + prev[0].length : 0, verb.index).trim();
      const tail = line.slice(verb.index + verb[0].length);
      const neither = /^neither (.+?) nor (.+?)$/i.exec(prefix);
      if (neither) {
        if (!unaware || englishNoKnow.test(verb[0]) || !names.some((n) => neither.slice(1).includes(n))) continue;
      } else if (englishNoKnow.test(verb[0]) !== unaware || englishNegation.test(prefix)
        || /\b(?:unlike|except|rather than|as opposed to)\b/i.test(prefix)) continue;
      if (prev && (!verified || englishNoKnow.test(prev[0]))) continue;
      const complement = stated && text.slice(stated.index + stated[0].length).trim().replace(/[.!]$/, '');
      if (!unaware && !next && text !== evidence && indirectObject(tail) && complement !== tail.trim()) continue;
      if (next && !text.includes(line.slice(verb.index + verb[0].length, next.index + next[0].length))) continue;
      if (/^(?:\s+(?:not|nothing|no)\b)/i.test(tail) && !unaware) continue;
      // Support a shared subject or one separated from the verb by adverbs/auxiliaries.
      const before = prefix.replace(/(?:\b(?:had|has|have|is|are|was|were|became|remained|still|already|also|just|yet|both|each|now|really|[a-z]+ly)\s*)+$/i, '').trim();
      const direct = names.some((n) => hasName(before, n) && before.endsWith(n)
        && !/\b(?:with|to|of|beside|by|for|near|behind|let|made|helped)\s+$/i.test(before.slice(0, -n.length)));
      const joint = verified && names.some((n) => hasName(before, n) && cast.some((b) => before.endsWith(n + ' and ' + b)));
      const pronoun = verified && !prev && (englishPronoun.test(before) || !before)
        && pronounBound(clauses[i - 1] ?? '', names, cast);
      if (!direct && !joint && !pronoun && !neither) continue;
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

// In “She helped Jo, who had lost her keys, ...”, Jo is named as the
// subject of the relative clause. Match the whole predicate verbatim. A
// surname inside a longer name, a pronoun after “after”, or a group won't do.
export function namedRelativeClause(line: string, actor: string, text: string) {
  const at = line.indexOf(actor);
  if (at < 1 || !hasName(line, actor) || !hasName(text, actor) || at !== line.lastIndexOf(actor)
    || !/^(?:He|She|They|I|We) (?:helped|met|called|followed|found|asked|saw|visited|spoke to|went to|looked for) $/iu.test(line.slice(0, at))) return false;
  const detail = /^,\s+who\s+([^,.;?!\r\n]+)(?=[,.;?!]|$)/iu.exec(line.slice(at + actor.length))?.[1];
  if (!detail || detail.split(/\s+/u).length < 2 || englishPending.test(detail)) return false;
  return text === actor + ' ' + detail || text === actor + ' ' + detail + '.';
}

export function englishMismatch(cast: Cast, text: string, evidence: string, verified: boolean) {
  if (text === evidence) return false;
  const all = cast.flatMap(formsOf).sort((a, b) => b.length - a.length);
  if (people(cast, text).some((c) => !formsOf(c).some((n) => hasName(evidence, n)))) return true;
  const who = all.find((n) => atHead(text, n));
  if (!who) return false;
  if (verified && namedRelativeClause(evidence, who, text)) return false;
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
  const mutual = /^(?:friends?|partners?|siblings?|brothers?|sisters?|colleagues?|neighbou?rs?|classmates?|allies|enemies|rivals?|cousins?|teammates?|roommates?|spouses?)$/i.test(relation);
  const copula = '(?:is|was|became|remains?|has been|had been)';
  for (const line of evidence.split(/[.!?;\r\n]+/)) {
    if (englishNegation.test(line) || pendingAction(line.trim(), [...a, ...b])
      || /\b(?:denied|pretended|denies|untrue|false|wrong|posing as|supposedly|allegedly|used to be)\b/i.test(line)) continue;
    for (const x of a) for (const y of b) {
      const left = '(?<![\\p{L}-])' + escaped(x) + '(?![\\p{L}-])', right = '(?<![\\p{L}-])' + escaped(y) + '(?![\\p{L}-])';
      const role = escaped(relation), stop = "(?![\\w'-]|’s)";
      const possessive = right + "['’]s\\s+" + role + stop;
      const pair = left + '(?:\\s+' + copula + '|,)\\s+(?:' + possessive + '|(?:the\\s+)?' + role + '\\s+of\\s+' + right + stop + ')';
      const inverse = possessive + '(?:\\s+' + copula + '|,)?\\s+' + left + stop;
      if (new RegExp(pair + '|' + inverse, 'iu').test(line)) return true;
      if (mutual && new RegExp('(?:' + left + ' and ' + right + '|' + right + ' and ' + left + ') (?:are|were|became) ' + role + 's?' + stop, 'iu').test(line)) return true;
    }
  }
  return false;
}
