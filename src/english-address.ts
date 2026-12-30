import type { AddressCandidate, AddressRule, FamilyInfo, KinStatement } from './address.js';
import type { Character, State } from './book.js';
import { englishKin, parseTerm } from './kin.js';
import { formsOf } from './relations.js';
import { englishNegation, englishReport, englishHypothesis, englishBelief, quoteMarks } from './english-evidence.js';

/** Only complete author assertions between known, unambiguous cast members
 * can supply kinship. Quoted forms of address are a separate, local rule. */
export function englishAuthored(line: string, cast: Character[]) {
  const statements: KinStatement[] = [], rules: AddressRule[] = [];
  const subjects = new Set<string>(), denied = new Set<string>();
  const who = (s: string) => {
    const names = cast.filter((c) => formsOf(c).includes(s));
    return names.length === 1 ? names[0]!.name : undefined;
  };
  for (const raw of line.replace(/\*/g, '').split(/;|(?<!\bDr|\bMr|\bMs|\bMrs)\.(?=\s|$)/)) {
    const s = raw.trim();
    const address = /^(.+?) (?:calls|addresses) (.+) (?:as )?["“‘']?([a-z-]+)["”’']?$/i.exec(s.replace(' as ', ' '));
    if (address) {
      const speaker = who(address[1]!), other = who(address[2]!);
      if (speaker && other && speaker !== other && parseTerm(address[3]!)) rules.push({ speaker, other, term: address[3]! });
      continue;
    }
    const unrelated = /^(.+?) (?:is (?:not (?:a relative|related)|unrelated)|isn['’]t related)(?: (?:of|to) .+)?$/i.exec(s);
    const person = unrelated && who(unrelated[1]!);
    if (person) { subjects.add(person); denied.add(person); continue; }
    if (englishNegation.test(s) || englishHypothesis.test(s) || englishBelief.test(s) || englishReport.test(s)) continue;
    const direct = /^(.+?) (?:is|was) (.+?)['’]s (.+)$/i.exec(s);
    const of = /^(.+?) (?:is|was) (?:the )?(.+?) of (.+)$/i.exec(s);
    const reverse = /^(.+?)['’]s (.+?) (?:is|was) (.+)$/i.exec(s);
    const add = (name: string, owner: string, term: string) => {
      const x = who(name), e = who(owner);
      if (!x || !e || x === e || !parseTerm(term)) return;
      statements.push({ x, e, term: term.toLowerCase() });
      subjects.add(x);
    };
    if (direct) add(direct[1]!, direct[2]!, direct[3]!);
    else if (of) add(of[1]!, of[3]!, of[2]!);
    else if (reverse) add(reverse[3]!, reverse[1]!, reverse[2]!);
    else {
      const mutual = /^(.+?) and (.+?) (?:are|were) (siblings|brothers|sisters|cousins|spouses)$/i.exec(s);
      if (mutual) add(mutual[1]!, mutual[2]!, mutual[3]!.slice(0, -1));
    }
  }
  return { statements, rules, subjects: [...subjects], denied: [...denied] };
}

const terms = [...englishKin.keys()].sort((a, b) => b.length - a.length);
const address = new RegExp('\\b(?:' + terms.join('|') + ')(?![\\w-])', 'gi');
type Candidate = Omit<AddressCandidate, 'n'>;

export function englishCandidates(scene: string, state: State): Candidate[] {
  const candidates: Candidate[] = [];
  for (const m of quoteMarks(scene).matchAll(/[“"]([^“”"\r\n]{1,1200})[”"]/g)) {
    const quote = m[1]!;
    for (const match of quote.matchAll(address)) {
      const form = match[0], pos = match.index;
      const left = quote.slice(0, pos), right = quote.slice(pos + form.length);
      if (/(?:\b(?:your|their|his|her|its|someone|another|the|a|an)|['’]s)\s+$/i.test(left)
        || englishNegation.test(left.split(/[.!?;]/).at(-1)!) || englishHypothesis.test(left)
        || /^['’]s\b/.test(right) || /^(?:\s*[,—….-])+\s*(?:no\b|I mean\b|sorry\b|rather\b)/i.test(right)) continue;
      const names = state.characters.filter((c) => formsOf(c).some((n) => right.startsWith(' ' + n)
        && !/[\p{L}\d'-]/u.test(right[n.length + 1] ?? '')));
      // An unresolved proper name ("Uncle John") cannot be assigned to another
      // member of the cast. Lowercase common nouns need a first-person marker.
      if (names.length > 1 || (!names.length && (/^\s+[A-Z]/.test(right)
        || (!/^[A-Z]/.test(form) && !/\bmy\s+$/i.test(left))))) continue;
      if (names[0] && /(?:\s*[,—….-])+\s*(?:no\b|I mean\b|sorry\b|rather\b)/i.test(right)) continue;
      candidates.push({ form, pos, quote, at: m.index, ...(names[0] ? { target: names[0].name } : {}) });
    }
  }
  return candidates;
}

const unknown: Record<string, string> = { P: 'FM', C: 'SD', N: 'BZ', E: 'HW' };
const neutral: Record<string, string> = { P: 'parent', C: 'child', N: 'sibling', E: 'spouse' };
const basic = [...new Set(englishKin.values())].filter((t) => !/^(?:older|younger|maternal|paternal) /.test(t.base));
function fits(code: string, path: string) {
  return code.length === path.length && [...code].every((c, i) => (unknown[c] ?? c).includes(path[i]!));
}
const reverse: Record<string, string> = {
  uncle: 'nephew niece', aunt: 'nephew niece', nephew: 'uncle aunt', niece: 'uncle aunt',
  grandfather: 'grandson granddaughter', grandmother: 'grandson granddaughter',
  grandson: 'grandfather grandmother', granddaughter: 'grandfather grandmother',
  cousin: 'cousin', sibling: 'sibling', parent: 'child', child: 'parent', spouse: 'spouse',
};

/** A known uncle is still an uncle even if we cannot attach him to either
 * parent. Prefer the family tree where it resolves the side or generation. */
function known(info: FamilyInfo, speaker: string, target: string): string[] {
  const paths = info.family.kin(speaker, target);
  if (paths.length) {
    const result = new Set<string>();
    for (const path of paths) {
      const exact = basic.find((t) => t.paths.includes(path));
      if (exact) result.add(exact.base);
      else if (neutral[path]) result.add(neutral[path]!);
      else for (const t of basic) if (t.paths.some((p) => fits(path, p))) result.add(t.base);
    }
    return [...result];
  }
  const direct = info.links?.find((s) => s.x === target && s.e === speaker);
  if (direct) return [parseTerm(direct.term)!.base];
  const inverse = info.links?.find((s) => s.e === target && s.x === speaker);
  return inverse ? (reverse[parseTerm(inverse.term)!.base] ?? '').split(' ').filter(Boolean) : [];
}

const suggest: Record<string, string> = { father: 'Dad', mother: 'Mom', grandfather: 'Grandpa', grandmother: 'Grandma', uncle: 'Uncle', aunt: 'Aunt' };

/** Author-specific names affect dialogue only, never relationship admission. */
export function conflictingKin(info: FamilyInfo, speaker: string, target: string, form: string) {
  const term = parseTerm(form);
  const expected = known(info, speaker, target);
  if (!term || !expected.length) return;
  const older = info.family.has(target) && info.family.has(speaker) ? info.family.isOlder(target, speaker) : undefined;
  const wrongAge = older !== undefined && (older ? /^younger / : /^older /).test(term.base);
  const paths = info.family.kin(speaker, target);
  const matches = paths.length ? paths.some((code) => term.paths.some((path) => fits(code, path)))
    : expected.some((r) => parseTerm(r)?.paths.some((p) => term.paths.includes(p)));
  if (matches && !wrongAge) return;
  if (wrongAge && expected.length === 1 && ['brother', 'sister'].includes(expected[0]!)) expected[0] = (older ? 'older ' : 'younger ') + expected[0];
  if (/^(?:maternal|paternal) /.test(form) && paths.length) {
    const branch = paths.every((p) => p[0] === 'F') ? 'paternal' : paths.every((p) => p[0] === 'M') ? 'maternal' : '';
    if (branch && expected.length === 1 && /^(?:aunt|uncle|grandmother|grandfather)$/.test(expected[0]!)) return branch + ' ' + expected[0];
  }
  return expected.join(' or ');
}

export function englishVerdict(speaker: string, c: Candidate, info: FamilyInfo) {
  const { form, target } = c;
  const term = parseTerm(form);
  if (!target || !term || speaker === target) return;
  const rule = info.rules.find((r) => r.speaker === speaker && r.other === target);
  if (rule) {
    if (form.toLowerCase() === rule.term.toLowerCase()) return;
    return { fact: speaker + ' calls ' + target + ' “' + rule.term + '”.',
      claim: speaker + ' used “' + form + '” for ' + target + '. Use “' + rule.term + '” for this speaker.' };
  }
  const relation = conflictingKin(info, speaker, target, form);
  if (!relation) return;
  const call = suggest[relation];
  return { fact: target + ' is ' + speaker + '’s ' + relation + '.',
    claim: speaker + ' calls ' + target + ' “' + form + '”, but ' + target + ' is ' + speaker + '’s ' + relation + '.' + (call ? ' Use “' + call + '”.' : '') };
}

export function englishGuide(info: FamilyInfo, findings: { speaker: string; target: string }[], names: string[]) {
  const rows = new Set<string>();
  for (const { speaker, target } of findings) for (const who of new Set([speaker, ...names])) {
    if (who === target) continue;
    const type = known(info, who, target);
    const call = info.rules.find((r) => r.speaker === who && r.other === target)?.term ?? (type.length === 1 ? suggest[type[0]!] : undefined);
    if (call) rows.add(who + ' calls ' + target + ' “' + call + '”.');
  }
  return [...rows].join(' ');
}
