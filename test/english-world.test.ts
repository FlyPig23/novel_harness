import { readFile, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Book, emptyState, sceneContentHash } from '../src/book.js';
import { changedBinding, quantityConflict } from '../src/bindings.js';
import { aliasGroups, recordAliases, withAliases } from '../src/entities.js';
import { checkFact, claimProof, currentWorld, factLabel, locate, modality, quoteWithSubject, retirePriorKnowledge,
  relationProof, supersede, supportedDescription, type FactClaim } from '../src/world.js';
import { continuationNotes, narrativeSpans, summaryNote, unansweredExcerpt } from '../src/narration.js';
import { applyExtract } from '../src/pipeline.js';
import { askBook } from '../src/session.js';
import { editParagraph, truncateScenes } from '../src/manuscript.js';
import { directKnowledgeAnswer } from '../src/knowledge-answer.js';
import { englishTerms } from '../src/english-evidence.js';
import { recoverCopiedAction } from '../src/english-memory.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);
const src = (text: string, index = 1) => ({ text, index, revision: 'r' + index, offset: 0 });
const cast = () => {
  const state = emptyState();
  state.characters = ['Mara', 'Ben'].map((name) => ({ name, status: '', traits: '', firstScene: 1, lastScene: 1 }));
  return state;
};
const fact = (s: string, f: Partial<FactClaim> = {}) => checkFact(cast(), src(s), { text: s, evidence: s, ...f }, [], true);

describe('English evidence and historical perspective', () => {
  it.each([
    ['Mara heard the passphrase.', 'Mara', ''],
    ['Mara did not hear the passphrase.', '', 'Mara'],
    ["Mara’s sister knew the passphrase.", '', ''],
    ['The man beside Mara knew the passphrase.', '', ''],
    ['Mara heard the passphrase from Ben’s recording.', 'Mara', ''],
    ['Ben and Mara both knew the passphrase.', 'Mara Ben', ''],
    ['Neither Ben nor Mara knew the passphrase.', '', 'Mara Ben'],
    ['Neither Mara nor Ben knew the passphrase.', '', 'Mara Ben'],
    ['No one, not even Mara, knew the passphrase.', '', ''],
    ['Only Ben, not Mara, knew the passphrase.', 'Ben', ''],
    ['Ben, unlike Mara, knew the passphrase.', 'Ben', ''],
    ['Ben—not Mara—knew the passphrase.', 'Ben', ''],
    ['It was false that Mara knew the passphrase.', '', ''],
    ['Ben denied that Mara knew the passphrase.', '', ''],
    ['Ben wrote that Mara knew the passphrase.', '', ''],
    ['Ben doubted that Mara knew the passphrase.', '', ''],
    ['Mara barely knew the passphrase.', '', ''],
    ['Mara knew of the passphrase, not its contents.', '', ''],
    ['Mara knew about the passphrase but never heard the words.', '', ''],
    ['Mara learned that there was a passphrase.', '', ''],
    ['Mara learned only half the passphrase.', '', ''],
    ['Mara knew only the first letter of the passphrase.', '', ''],
    ['Mara knew the location of the passphrase.', '', ''],
    ['Mara knew a lie about the passphrase.', '', ''],
    ['Mara knew that Ben had changed the passphrase.', '', ''],
    ['Had Mara known the passphrase, the vault would be open.', '', ''],
    ['Ben knows the passphrase, but Mara does not know the passphrase.', 'Ben', 'Mara'],
    ['Mara knew Ben had heard the passphrase.', 'Ben', ''],
    ['Mara never knew whether Ben had heard the passphrase.', '', ''],
    ['Mara heard the bell. Ben heard the passphrase.', 'Ben', ''],
    ['Mara still had no idea what the passphrase was.', '', 'Mara'],
    ["Ben didn't hear the passphrase. Mara was unaware of the passphrase.", '', 'Mara Ben'],
    ['Mara had not yet learned the passphrase.', '', 'Mara'],
    ['Mara will hear the passphrase later.', '', ''],
    ['Mara thought Ben knew the passphrase.', '', ''],
    ['“Mara knew the passphrase,” said Ben.', '', ''],
    ['Mara dreamed that Ben knew the passphrase.', '', ''],
    ['If Mara knew the passphrase, Ben would have heard it.', '', ''],
    ['Did Mara know the passphrase?', '', ''],
    ['Mara stood near Ben when the passphrase was read.', '', ''],
  ])('separates speaker, observer and knower in %s', (evidence, yes, no) => {
    for (const holder of ['Mara', 'Ben']) for (const [kind, group] of [['knows', yes], ['unaware', no]] as const) {
      const text = holder + (kind === 'knows' ? ' knows' : ' does not know') + ' the passphrase.';
      expect(!!fact(evidence, { kind, holder, text }), text).toBe(group.includes(holder));
    }
  });

  it('stores knowledge without promoting it to a world fact, and only replaces a matching topic', () => {
    const s = cast();
    const record = (line: string, scene: number, kind: 'knows' | 'unaware') =>
      checkFact(s, src(line, scene), { kind, holder: 'Mara', text: line, evidence: line }, [], true)!;
    const then = record('Mara did not know the boathouse passphrase.', 1, 'unaware');
    const later = record('Mara learned the passphrase was “Clear skies”.', 4, 'knows');
    expect(supersede(then, record('Mara learned where the key was.', 2, 'knows'), s)).toBe(false);
    expect(supersede(then, later, s)).toBe(true);
    expect(then.until).toMatchObject({ scene: 4, reason: 'replaced', revision: 'r4' });
    expect(factLabel(then, 'en')).toContain('Inactive from scene 4');
    expect(currentWorld(later)).toBe(false);
  });

  it('retires an opposite state without an F id only for the same person and complete topic', () => {
    const s = cast();
    const record = (line: string, scene: number, holder: string, kind: 'knows' | 'unaware') =>
      checkFact(s, src(line, scene), { kind, holder, text: line, evidence: line }, [], true)!;
    const before = record('Mara did not know the boathouse passphrase.', 1, 'Mara', 'unaware');
    const different = record('Mara did not know the lighthouse passphrase.', 1, 'Mara', 'unaware');
    const other = record('Ben did not know the boathouse passphrase.', 1, 'Ben', 'unaware');
    s.facts.push(before, different, other);
    const after = record('Mara learned the boathouse passphrase from Ben.', 2, 'Mara', 'knows');
    const about = record('Mara learned of the boathouse passphrase.', 2, 'Mara', 'knows');
    expect(supersede(before, about, s)).toBe(false);
    expect(supersede(different, after, s)).toBe(false);
    retirePriorKnowledge(s, after);
    expect(before.until).toMatchObject({ scene: 2, revision: 'r2', reason: 'replaced', evidence: after.evidence });
    expect(different.until).toBeUndefined();
    expect(other.until).toBeUndefined();
  });

  it('retains a literal physical act if it was mislabeled knowledge, never an intention or a guess', () => {
    const ev = 'Ben hid a brass key under the blue bench.';
    expect(fact(ev, { kind: 'knows', holder: 'Ben' })).toMatchObject({ text: ev, kind: 'world' });
    expect(fact(ev, { kind: 'knows', holder: 'Ben', text: 'Ben hid a brass key.' })).toBeUndefined();
    expect(fact('Ben planned to hide a brass key.', { kind: 'knows', holder: 'Ben' })).toBeUndefined();
    expect(fact('Ben hid a key as soon as the train would arrive.', { kind: 'knows', holder: 'Ben' })).toBeUndefined();
    expect(fact('Mara believed Ben hid a brass key under the blue bench.', {
      kind: 'knows', holder: 'Ben', evidence: ev, text: ev,
    })).toBeUndefined();
  });

  it('recovers an exact echoed previous row as a proposed object move for review', () => {
    const s = cast();
    const text = 'Ben hid a brass key under the blue bench.';
    const evidence = 'Ben took the brass key from under the blue bench and put it in his coat pocket.';
    const replaces = 'F1 Scene 1 Fact: ' + text;
    const f: FactClaim = { text, evidence, replaces, kind: 'knows', holder: 'Ben' };
    const scene = 'Mara learned the boathouse passphrase from Ben. The passphrase was Blue Harbor. ' + evidence;
    const previous = 'F0 Scene 1 Fact: The lights went out.\n' + replaces;
    s.facts.push(fact('The lights went out.')!, fact(text)!);
    expect(recoverCopiedAction(s, f, scene, previous)).toEqual({
      text: evidence, evidence, kind: 'world', holder: '', replaces: 'F1',
    });
    for (const value of [previous.slice(0, -1), previous + ' appended', 'prefix ' + replaces, previous + '\n' + replaces, '']) {
      expect(recoverCopiedAction(s, f, scene, value)).toBe(f);
    }
    for (const patch of [
      { replaces: 'F1' }, { replaces: replaces.replace('F1', 'F0') }, { text: 'Ben hid a key.' },
      { kind: 'belief' as const }, { holder: 'Mara' }, { replaces: replaces.replace('Scene 1', 'Scene 2') },
    ]) {
      const bad = { ...f, ...patch };
      expect(recoverCopiedAction(s, bad, scene, previous)).toBe(bad);
    }
    for (const line of [
      evidence.replace('Ben', 'Mara'), evidence.replace('Ben', 'Ben’s sister'), evidence.replace('took', 'did not take'),
      evidence.replace('brass key', 'brass key ring'), evidence.replace('brass', 'silver'), evidence.replace('blue', 'green'),
      evidence.replace('the brass', 'another brass'), evidence.replace('and put', 'and Mara put'),
      evidence.replace('and put', 'and hoped to put'), evidence.replace('in his coat pocket', 'under the blue bench'),
    ]) {
      const bad = { ...f, evidence: line };
      expect(recoverCopiedAction(s, bad, line, previous)).toBe(bad);
    }
    for (const line of [
      '“' + evidence + '”', 'Mara claimed that ' + evidence, 'If ' + evidence, evidence + ' It was only a dream.',
      'Mara dreamed. ' + evidence + ' She woke up.', evidence + ' ' + evidence, '“Start here. ' + evidence + ' Done.”',
      'Two brass keys lay under the blue bench. ' + evidence,
    ]) expect(recoverCopiedAction(s, f, line, previous)).toBe(f);
    s.facts.push(fact('Mara hid a brass key under the blue bench.')!);
    expect(recoverCopiedAction(s, f, scene, previous)).toBe(f);
  });

  const first = 'Mara did not know the boathouse passphrase.';
  const second = 'Mara learned the boathouse passphrase from Ben.';
  const q = 'Does Mara know the boathouse passphrase?';
  const earlyQuestion = 'In scene 1, does Mara know the boathouse passphrase?';
  const blank = (summary: string) => ({ summary, characters: [], facts: [], newHooks: [], resolvedHooks: [], relations: [] });
  async function knowledgeHistory() {
    const book = await Book.create(await tempDir(), 'Mara', { language: 'en', extractionCache: false });
    const write = async (line: string, kind: 'knows' | 'unaware', index: number) => {
      const characters = cast().characters.map((c) => ({ ...c, aliases: [] }));
      const { next } = applyExtract(await book.state(), {
        characters, summary: line, facts: [{ evidence: line, text: line, kind, holder: 'Mara' }],
        newHooks: [], resolvedHooks: [], relations: [],
      }, line, index, 'imported');
      next.scenes.at(-1)!.contentHash = sceneContentHash(line);
      await book.commit(line, next);
      return book.state();
    };
    const early = await write(first, 'unaware', 1);
    const late = await write(second, 'knows', 2);
    return { book, early, late, write, target: { index: 2, revision: late.scenes[1]!.revision! } };
  }

  it('answers only a single, unambiguous knowledge question using a current verified source', async () => {
    const { book, early, late } = await knowledgeHistory();
    expect(await directKnowledgeAnswer(book, early, q)).toMatch(/^No, .*Scene 1.*passphrase/s);
    expect(late.facts[0]?.until?.scene).toBe(2);
    expect(await directKnowledgeAnswer(book, late, q)).toContain('Scene 2 — “' + second + '”');
    const unused = fake();
    expect(await askBook(book, unused, earlyQuestion)).toContain('Scene 1 — “' + first + '”');
    expect(await askBook(book, unused, 'Does Mara know the boathouse passphrase by scene 2?')).toContain('Scene 2 — “' + second + '”');
    expect(unused.calls).toHaveLength(0);
    expect(await directKnowledgeAnswer(book, late, q.replace('boathouse', 'lighthouse'))).toBeUndefined();
    expect(await directKnowledgeAnswer(book, late, 'How did Mara learn the boathouse passphrase?')).toBeUndefined();
    const conflict = structuredClone(late);
    delete conflict.facts[0]!.until;
    expect(await directKnowledgeAnswer(book, conflict, q)).toBeUndefined();
    late.facts[1]!.origin!.start++;
    expect(await directKnowledgeAnswer(book, late, q)).toBeUndefined();
    expect(englishTerms('The keys turned 3 times.')).toEqual(['key', 'turn', '3', 'time']);
  });

  it('restores earlier knowledge when a paragraph edit removes the disclosure', async () => {
    const { book, late, target } = await knowledgeHistory();
    const replacement = 'Mara picked up a lantern.';
    await editParagraph(book, async () => fake(blank(replacement)), target, {
      start: 0, end: second.length, original: second, replacement,
    });
    expect((await book.state()).scenes[1]!.revision).not.toBe(target.revision);
    expect(await directKnowledgeAnswer(book, late, q)).toBeUndefined();
    for (const question of [q, earlyQuestion]) {
      expect(await askBook(book, fake(), question)).toContain('Scene 1 — “' + first + '”');
    }
  });

  it('does not turn a missed exchange into loss of prior knowledge', async () => {
    const { book, write } = await knowledgeHistory();
    const later = await write('Mara did not hear the boathouse passphrase.', 'unaware', 3);
    expect(later.facts.map((f) => f.until?.scene)).toEqual([2, undefined, undefined]);
    expect(await directKnowledgeAnswer(book, later, q)).toBeUndefined();
    later.facts = later.facts.slice(-1);
    expect(await directKnowledgeAnswer(book, later, q)).toBeUndefined();
  });

  it.each(['knew of', 'learned of', 'knew about', 'was aware of', 'heard about'])(
    'does not answer a question about the secret itself from “Mara %s the passphrase”', async (verb) => {
      const book = await Book.create(await tempDir(), 'Mara', { language: 'en' });
      const line = 'Mara ' + verb + ' the boathouse passphrase.';
      const scene = line + ' The actual words remained a secret.';
      const { next } = applyExtract(cast(), { ...blank(line), facts: [{ kind: 'knows', text: line, holder: 'Mara', evidence: line }] }, scene, 1, 'imported');
      await book.commit(scene, next);
      expect(next.facts[0]?.text).toBe(line);
      expect(await directKnowledgeAnswer(book, next, q)).toBeUndefined();
      expect(await askBook(book, fake('The actual words are unknown.'), q)).toBe('The actual words are unknown.');
      expect(fact(line, { kind: 'knows', holder: 'Mara', text: 'Mara knows the boathouse passphrase.' })).toBeUndefined();
    });

  it.each(['Neither Ben nor ', 'It was false that ', 'Ben denied that ', 'Ben doubted that ', 'Ben wrote that '])(
    'checks for a missing qualifier immediately before a quoted statement (%s)', (prefix) => {
      const line = 'Mara knew the passphrase.';
      expect(fact(prefix + line, { text: line, evidence: line, kind: 'knows', holder: 'Mara' })).toBeUndefined();
    });

  it('drops the old disclosure after truncation, including when its scene number is reused', async () => {
    const { book, late, target, write } = await knowledgeHistory();
    await truncateScenes(book, async () => fake(), target, target);
    expect(await directKnowledgeAnswer(book, late, q)).toBeUndefined();
    expect(await askBook(book, fake(), q)).toMatch(/^No, .*Scene 1/s);
    const replacement = second.replace('boathouse', 'lighthouse');
    const restored = await write(replacement, 'knows', 2);
    expect(restored.scenes[1]!.revision).not.toBe(target.revision);
    expect(await askBook(book, fake(), q)).toMatch(/^No, .*Scene 1/s);
    expect(await askBook(book, fake(), q.replace('boathouse', 'lighthouse'))).toContain('Scene 2 — “' + replacement + '”');
  });

  it.each(['outside edit', 'obsolete snapshot'])('reads only the current early text on %s', async (reason) => {
    const { book, early } = await knowledgeHistory();
    const replacement = 'Mara never entered the harbor.';
    if (reason === 'outside edit') {
      await writeFile(book.scenePath(1), replacement + '\n');
    } else {
      const stale = await readFile(book.historyPath(2));
      const replay = fake(blank(replacement), blank(second));
      await editParagraph(book, async () => replay, { index: 1, revision: early.scenes[0]!.revision! }, {
        start: 0, end: first.length, original: first, replacement,
      });
      await writeFile(book.historyPath(2), stale);
    }
    expect(await directKnowledgeAnswer(book, early, q)).toBeUndefined();
    const model = fake('Unknown.');
    const spy = vi.spyOn(model, 'call');
    const result = await askBook(book, model, earlyQuestion);
    expect(result).toContain('Unknown.');
    if (reason === 'outside edit') expect(result).toContain('manuscript changed');
    const prompt = spy.mock.calls[0]![0].prompt;
    expect(prompt).toContain(replacement);
    expect(prompt).not.toContain(first);
    expect(prompt).not.toContain(second);
  });

  it('does not transfer the speaker’s belief or the details of another object', () => {
    const belief = { text: 'Mara believed Ben delivered the letter.', kind: 'belief' as const, holder: 'Mara' };
    expect(fact('Ben believed Mara delivered the letter.', belief)).toBeUndefined();
    expect(fact('Mara believed Ben had delivered the letter.', belief)?.kind).toBe('belief');
    const know = { text: 'Mara knew the warehouse passphrase.', kind: 'knows' as const, holder: 'Mara' };
    expect(fact('Mara knew the boathouse passphrase.', know)).toBeUndefined();
    expect(fact('Mara took the brass key.', { text: 'Mara took the silver key.' })).toBeUndefined();
  });

  it.each([
    ['The passphrase was "Clear skies".', 'Clear skies', 'world'],
    ['“Mara hid the key,” Ben said.', 'Mara hid the key', 'claim'],
    ["‘Mara hid the key.’ Ben nodded.", 'Mara hid the key', 'claim'],
    ["'Ben didn't steal it.' Mara left.", "Ben didn't steal it", 'claim'],
    ["Mara didn't steal Ben’s notebook.", "Mara didn't steal Ben’s notebook.", 'world'],
    ['Ben claimed Mara hid the key.', 'Mara hid the key', 'claim'],
    ['Rumor had it that Mara hid the key.', 'Mara hid the key', 'claim'],
    ['Ben suspected Mara hid the key.', 'Mara hid the key', 'belief'],
    ['If Mara hid the key, the boat was safe.', 'Mara hid the key', 'uncertain'],
    ['In a dream, Mara hid the key.', 'Mara hid the key', 'dream'],
    ['Mara hid the key. It was only a dream.', 'Mara hid the key', 'dream'],
    ['Mara dreamed she lost the key. She woke up. Mara hid the key.', 'Mara hid the key', 'world'],
    ['Ben said, "I left." Mara hid the key.', 'Mara hid the key', 'world'],
    ['Mara never intended to buy the house.', 'Mara never intended to buy the house.', 'world'],
  ])('checks the surrounding narrative in %s', (text, quote, kind) => {
    const passage = src(text);
    const proof = locate(passage, quote)!;
    expect(modality(passage, proof.origin, proof.evidence)).toBe(kind);
  });

  it('checks the subject, transfer direction, quantity and polarity even with a verifier', () => {
    for (const [evidence, text] of [
      ['Ben gave Mara the key.', 'Mara gave Ben the key.'],
      ['Ben met Mara. Ben took the key.', 'Mara took the key.'],
      ['Mara took the brass key. Ben took the silver key.', 'Mara took the silver key.'],
      ['Ben bought three tickets, Mara bought four tickets.', 'Mara bought three tickets.'],
      ['Mara did not take the key.', 'Mara took the key.'],
      ['Mara planned to buy the house.', 'Mara bought the house.'],
      ['Mara’s sister took the key.', 'Mara took the key.'],
      ['Mara was a sailor.', 'Mara was an architect.'],
    ]) expect(fact(evidence, { text }), text).toBeUndefined();
    expect(changedBinding('Mara bought 2 tickets. Ben bought 3 tickets.', 'Mara bought 3 tickets. Ben bought 2 tickets.', ['Mara', 'Ben'])).toBeTruthy();
    expect(quantityConflict('Mara bought five tickets.', 'Mara bought three tickets.')).toBe(true);
    expect(fact('Mara did not take the key.', { evidence: 'take the key', text: 'take the key' })).toBeUndefined();
  });

  it('accepts an explicit English relationship with the correct direction and verifies traits', () => {
    const line = 'Mara was Ben’s older sister.';
    const input = { a: 'Mara', b: 'Ben', relation: 'older sister', evidence: line };
    expect(relationProof(cast(), src(line), input)?.evidence).toBe(line);
    expect(relationProof(cast(), src(line), { ...input, a: 'Ben', b: 'Mara' })).toBeUndefined();
    const names = ['Mara', 'Ben'];
    expect(supportedDescription('hurt her leg', src('Mara hurt her leg.'), 'Mara', names)).toBeDefined();
    expect(supportedDescription('hurt her leg', src('Mara’s sister hurt her leg.'), 'Mara', names)).toBeUndefined();
    expect(supportedDescription('hurt her leg', src('Mara fell. She hurt her leg.'), 'Mara', names)?.evidence).toBe('Mara fell. She hurt her leg.');
    expect(supportedDescription('hurt her leg', src('Mara met Ben. She hurt her leg.'), 'Mara', names)).toBeUndefined();
  });

  it('retains real UTF-16 offsets, word boundaries and pronoun context', () => {
    const text = '🌊\r\nMara stood still. She heard the passphrase.';
    const evidence = 'She heard the passphrase.';
    const full = text.slice(4);
    expect(quoteWithSubject(cast().characters, text, evidence, 'Mara')).toBe(full);
    expect(fact(text, { text: 'Mara knows the passphrase.', evidence, kind: 'knows', holder: 'Mara' }))
      .toMatchObject({ evidence: full, origin: { start: 4, end: text.length } });
    expect(quoteWithSubject(cast().characters, 'Mara met Ben. ' + evidence, evidence, 'Mara')).toBeUndefined();
    expect(locate(src('The key is nowhere.'), 'The key is now here.')).toBeUndefined();
    expect(locate(src('Mara met Bentley.'), 'Ben')).toBeUndefined();
    const raw = 'Mara left.\r\n   Ben stayed.';
    const whole = locate(src(raw), 'Mara left. Ben stayed.')!;
    expect(whole.evidence).toBe(raw);
    expect(claimProof(whole, 'Ben stayed.').origin.start).toBe(raw.indexOf('Ben'));
  });

  it('keeps dream and dialogue boundaries across long passages', () => {
    const middle = 'Ben found the lost key. ' + 'It shone. '.repeat(30);
    const raw = 'Mara dreamed. ' + middle + 'Then she woke up.';
    const spans = narrativeSpans(raw);
    const source = { ...src(middle), spans, offset: raw.indexOf(middle) };
    const proof = locate(source, 'Ben found the lost key.')!;
    expect(modality(source, proof.origin, proof.evidence)).toBe('dream');
    expect(continuationNotes(raw, ['Mara dreamed.', middle, 'Then she woke up.'])[1]).toContain('Dream');
    expect(summaryNote(spans, source.offset, middle, 'Ben found a key.')).toContain('dream');
    expect(fact('Mara silently thought, “The key is lost.”', { text: 'The key is lost.', evidence: 'The key is lost.' })).toBeUndefined();
    expect(fact("Mara thought, 'Ben didn't leave.'", { text: "Ben didn't leave.", evidence: "Ben didn't leave." })).toBeUndefined();
  });

  it('only adds an alias from an explicit naming statement', () => {
    const state = cast();
    const evidence = 'Old Harbor was once known as Gull Bay.';
    recordAliases(state, [{ type: 'place', name: 'Old Harbor', alias: 'Gull Bay', evidence }], src(evidence), []);
    const groups = aliasGroups(state);
    expect(withAliases([{ text: 'Return to Gull Bay.', weight: 1 }], groups)[1]?.text).toBe('Old Harbor');
    expect(withAliases([{ text: 'Return to Gull Bayou.', weight: 1 }], groups)).toHaveLength(1);
  });

  it('does not confuse an unanswered question with knowledge, including in Q&A', async () => {
    const book = await Book.create(await tempDir(), 'Ferry', { language: 'en' });
    const scene = '“What is the passphrase?” Mara asked. Ben stayed silent.';
    const summary = 'Mara learned the passphrase.';
    expect(unansweredExcerpt(scene, summary, [['Mara'], ['Ben']])?.excerpt).toContain('no clear reply');
    const characters = cast().characters.map((c) => ({ ...c, aliases: [] }));
    const { next } = applyExtract(emptyState(), { characters, summary, newHooks: [], resolvedHooks: [], facts: [], relations: [] }, scene, 1, 'imported');
    await book.commit(scene, next);
    const answer = await askBook(book, fake({ status: 'knows', scene: 1, evidence: scene }), 'Does Mara know the passphrase?');
    expect(answer).toContain('not enough evidence');
  });
});
