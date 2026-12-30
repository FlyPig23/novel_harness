import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { addressCheck, buildFamily, callGuide, findCandidates, kinGuard, kinPaths, parseAuthored, verdict } from '../src/address.js';
import { emptyState } from '../src/book.js';
import { possessionConflict } from '../src/english-memory.js';
import { mergeCharacters, mergeRelations } from '../src/relations.js';
import { checkFact, prospective, relationProof, supportedDescription } from '../src/world.js';
import { fake } from './helpers/audit-s.js';

const family = () => {
  const s = emptyState();
  s.characters = ['Mara', 'Ben', 'Anna', 'Liam', 'Tom', 'Jo'].map((name) => ({ name, status: '', traits: '', firstScene: 1, lastScene: 1 }));
  return s;
};
const authored = ['**Ben** is Mara’s father.', "Anna is Ben's older sister.", 'Liam is the father of Ben.', "Mara's mother is Jo."];
const named = (form: string, target: string) => ({ form, target, quote: form, at: 0, pos: 0 });

describe('English family tree and address', () => {
  it('uses explicit branches when available and leaves ambiguous ones open', () => {
    const s = family();
    const info = buildFamily(s, [...authored, "Tom is Mara's uncle."]);
    expect(kinPaths('Dad')).toEqual(['F']);
    expect(kinPaths('Auntie')).toContain('MZ');
    expect(info.family.kin('Mara', 'Liam')).toContain('FF');
    expect(info.family.kin('Mara', 'Jo')).toContain('M');
    expect(info.family.kin('Mara', 'Anna')).toContain('FZ');
    expect(info.family.isOlder('Anna', 'Ben')).toBe(true);
    expect(verdict('Mara', named('Grandpa', 'Liam'), info)).toBeUndefined();
    expect(verdict('Mara', named('Aunt', 'Anna'), info)).toBeUndefined();
    expect(verdict('Mara', named('Dad', 'Tom'), info)?.fact).toContain('uncle');
    expect(verdict('Ben', named('younger sister', 'Anna'), info)?.fact).toContain('older sister');
    expect(verdict('Mara', named('Mom', 'Anna'), info)?.fact).toContain('aunt');
    expect(verdict('Mara', named('Uncle', 'Ben'), info)?.claim).toContain('Dad');
    expect(kinGuard(s, authored)('Tom', 'Mara', 'father')).toContain('conflict');
    expect(kinGuard(s, authored)('Mara', 'Ben', 'father')).toMatch(/conflict/i);
    expect(kinGuard(s, authored)('Anna', 'Ben', 'younger sister')).toMatch(/conflict/i);
    expect(kinGuard(s, authored)('Anna', 'Mara', 'aunt')).toBeUndefined();
  });

  it('does not infer kinship from negation, attribution or quoted language', () => {
    for (const line of ['Ben was not Mara’s father.', 'If Ben is Mara’s father.', 'Tom believed Ben was Mara’s father.',
      '“Ben is Mara’s father.”', 'Ben is Mara’s father-in-law’s friend.']) {
      expect(parseAuthored(line, family().characters).statements).toEqual([]);
    }
  });

  it('keeps author-specified names local to each speaker', () => {
    const s = family();
    const info = buildFamily(s, [...authored, 'Mara calls Ben “Papa”.']);
    expect(verdict('Mara', named('Papa', 'Ben'), info)).toBeUndefined();
    expect(verdict('Mara', named('Dad', 'Ben'), info)?.claim).toContain('Papa');
    expect(verdict('Anna', named('brother', 'Ben'), info)).toBeUndefined();
    expect(callGuide(info, [{ speaker: 'Mara', target: 'Ben' }], ['Anna'])).toContain('Mara calls Ben “Papa”.');
  });

  it.each(['"Uncle Ben, wait!" Mara called.', 'Mara whispered, “Uncle Ben, wait!”', "Mara said, 'Uncle Ben, wait!'"])(
    'checks the actual speaker and the named target in %s', async (scene) => {
      const s = family();
      const info = buildFamily(s, authored);
      const model = fake({ lines: [{ n: 1, speaker: 'Anna', refers: [] }] });
      const calls = vi.spyOn(model, 'call');
      const result = await addressCheck(model, await readFile('prompts/en/speakers.md', 'utf8'), s, info, scene, ['Ben', 'Mara', 'Anna']);
      expect(result.findings[0]).toMatchObject({ speaker: 'Mara', target: 'Ben', form: 'Uncle' });
      expect(result.issues[0]!.claim).toContain('Dad');
      expect(calls.mock.calls[0]![0].prompt).not.toMatch(/\p{Script=Han}/u);
      expect(result.issues[0]!.fact).not.toMatch(/\p{Script=Han}/u);
      expect(scene).toContain(result.issues[0]!.evidence);
    });

  it('checks bare terms with speaker and referent, without assigning them as character aliases', async () => {
    const s = family();
    s.characters[0]!.aliases = ['May'];
    const scene = 'Mara looked at Ben. “Uncle, are we leaving?”';
    const info = buildFamily(s, authored);
    const model = fake({ lines: [{ n: 1, speaker: 'May', refers: [{ term: 'Uncle', who: 'Ben' }] }] });
    const calls = vi.spyOn(model, 'call');
    const result = await addressCheck(model, await readFile('prompts/en/speakers.md', 'utf8'), s, info, scene, ['Mara', 'Ben']);
    expect(result.issues).toHaveLength(1);
    expect(calls.mock.calls[0]![0].prompt).toContain('〖Uncle〗');
    expect(calls.mock.calls[0]![0].prompt).not.toMatch(/\p{Script=Han}/u);
    mergeCharacters(s, [{ name: 'Ben', aliases: ['Uncle'], status: '', traits: '' }], scene, 2, [], []);
    expect(s.characters[1]!.aliases).toBeUndefined();
  });

  it('keeps only the corrected form of address', () => {
    const s = family();
    expect(findCandidates('“Uncle Ben—I mean Dad!”', s, buildFamily(s, authored)).map((c) => c.form)).toEqual(['Dad']);
  });

  it.each(['“Your uncle Ben is late.”', '“He is not my uncle.”',
    '“Uncle Sam is home.”', '“They called him a father-in-law.”', '“My friend’s uncle is here.”'])(
    'does not assign a third party’s, negated or corrected term in %s', (scene) => {
      const s = family();
      expect(findCandidates(scene, s, buildFamily(s, authored))).toEqual([]);
    });

  it('keeps directional, age-specific and long relationship labels through extraction', () => {
    const s = family();
    const guard = kinGuard(s, []);
    const put = (a: string, b: string, relation: string, index: number) => {
      const evidence = a + ' is ' + b + '’s ' + relation + '.';
      const rejected: { kind: string; text: string; reason: string }[] = [];
      mergeRelations(s, [{ a, b, relation, evidence }], evidence, index, [], rejected, guard);
      return rejected;
    };
    expect(put('Anna', 'Ben', 'older sister', 1)).toEqual([]);
    expect(put('Anna', 'Ben', 'younger sister', 2)).toHaveLength(1);
    expect(put('Liam', 'Mara', 'maternal grandfather', 3)).toEqual([]);
    expect(s.relations.map((r) => r.relation)).toEqual(['older sister', 'maternal grandfather']);
  });

  it('binds a relation to a whole, affirmative statement, including appositions', () => {
    const check = (text: string, evidence = text) => relationProof(family(), { text, offset: 0, index: 1, revision: 'a' },
      { a: 'Ben', b: 'Mara', relation: 'father', evidence });
    for (const line of ['Ben, Mara’s father, opened the door.', 'Mara’s father, Ben, opened the door.', 'Ben was the father of Mara.']) {
      expect(check(line)?.evidence).toBe(line);
    }
    for (const line of ['Ben is Mara’s father-in-law.', 'Ben is Mara’s father’s friend.', 'Ben is not Mara’s father.',
      'Mara was Ben’s father.', 'It was false that Ben was Mara’s father.', 'Mara denied Ben was Mara’s father.']) {
      expect(check(line)).toBeUndefined();
    }
    expect(check('It was false that Ben was Mara’s father.', 'Ben was Mara’s father.')).toBeUndefined();
    expect(check('Ben was Mara’s father-in-law.', 'Ben was Mara’s father')).toBeUndefined();
  });

  it.each(['Will', 'May'])('distinguishes the speaker %s from a modal verb', (name) => {
    const s = family();
    s.characters[0]!.name = name;
    const evidence = name + ' knew the passphrase.';
    const src = { text: evidence, offset: 0, index: 1, revision: 'r1' };
    expect(checkFact(s, src, { text: evidence, evidence, holder: name, kind: 'knows' }, [])?.holder).toBe(name);
    expect(prospective.test(evidence)).toBe(false);
    expect(prospective.test(name + ' will learn the passphrase.')).toBe(true);
    expect(supportedDescription('injured', { ...src, text: name + ' was injured.' }, name, [name])).toBeDefined();
  });
});

describe('An unexplained change of holder', () => {
  const pocket = () => {
    const s = family();
    const text = 'Ben took the brass key from under the blue bench and put it in his coat pocket.';
    s.scenes.push({ index: 1, chars: text.length, source: 'imported', summary: text, revision: 'r1', createdAt: 'today' });
    s.facts.push({ text, evidence: text, kind: 'world', scene: 1, origin: { scene: 1, revision: 'r1', start: 0, end: text.length } });
    return s;
  };
  it('requires a recent exact world citation and an identifiable new holder', () => {
    const s = pocket();
    const scene = 'Mara waited. Her eyes darted to where Ben had hidden something; she reached out, keeping the brass key safe within her palm.';
    expect(possessionConflict(s, scene)?.claim).toContain('Mara holds the brass key');
    expect(possessionConflict(s, 'Mara held the brass key.')?.fact).toBe(s.facts[0]!.text);
    s.facts[0]!.origin!.revision = 'obsolete';
    expect(possessionConflict(s, scene)).toBeUndefined();
  });
  it.each(['Ben handed the brass key to Mara. Mara held the brass key.', 'Mara held the silver key.',
    'Mara held the brass key ring.', 'Mara did not hold the brass key.', 'Mara thought she held the brass key.',
    '“Mara held the brass key,” Ben said.', 'In a dream, Mara held the brass key.',
    'Ben held the brass key.', 'Mara held a brass key.', 'Jo entered. Mara waited. She reached out, keeping the brass key in her hand.'])(
    'skips transfers, other items and weak evidence in %s', (scene) => expect(possessionConflict(pocket(), scene)).toBeUndefined());
});
