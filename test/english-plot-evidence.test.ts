import { afterEach, describe, expect, it } from 'vitest';
import { Book, emptyState } from '../src/book.js';
import { extractSceneState } from '../src/pipeline.js';
import { activeAnswers, questions, recordChanges, recordUpdates } from '../src/threads.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);

const source = (text: string, index = 2) => ({ text, index, offset: 80, revision: 'r' + index });
const links = (text: string, cause: string, effect: string) =>
  recordChanges(source(text), [{ cause, effect }], [], new Set([0]));

describe('English compound questions with an auxiliary', () => {
  it.each([
    ['Who stole the key, and did she sell it?', 'Who stole the key', 'did she sell it?'],
    ['Did Mara steal the key, and did Ben sell it?', 'Did Mara steal the key', 'did Ben sell it?'],
    ['Who stole the key and is it still missing?', 'Who stole the key', 'is it still missing?'],
    ['Where was the key, and did the guard find it?', 'Where was the key', 'did the guard find it?'],
    ['Who stole it and was she seen?', 'Who stole it', 'was she seen?'],
  ])('separates independent questions in %s', (text, a, b) => {
    expect(questions(text)).toEqual([a, b]);
  });

  it.each([
    'Who stole the key and was seen at the pier?',
    'Who stole the key and had it?',
    'Who left with Mara and Ben?',
    'Did Mara steal the key, or did Ben hide it?',
  ])('preserves one question in %s', (text) => {
    expect(questions(text)).toEqual([text]);
  });

  it('keeps the sale open until a later scene independently answers it', () => {
    const state = emptyState();
    const hook = { id: 'H1', text: 'Who stole the key, and did she sell it?', status: 'open' as const, opened: 1 };
    state.hooks.push(hook);
    const answer = (index: number, part: number, text: string, evidence: string) =>
      recordUpdates(state, source(evidence, index), [{ id: hook.id, part, kind: 'answer', text, evidence }], new Set([0]), []);
    answer(2, 1, 'Mara', 'Mara stole the key.');
    expect(hook.status).toBe('open');
    expect([...activeAnswers(hook).keys()]).toEqual([1]);
    answer(3, 2, 'Mara sold the key', 'Mara sold the key to Ben.');
    expect(hook.status).toBe('resolved');
    expect([...activeAnswers(hook).keys()]).toEqual([1, 2]);
  });
});

describe('English causal evidence in its original sentence', () => {
  it.each([
    ['It was false that', false],
    ['Mara denied that', false],
    ['Mara doubted that', false],
    ['Mara doubted whether', false],
    ['The investigation proved that', true],
  ] as const)('checks the words omitted before a clipped cause: %s', (lead, ok) => {
    const text = lead + ' the explosion caused an evacuation.';
    expect(links(text, 'the explosion', 'an evacuation')).toHaveLength(ok ? 1 : 0);
    const reversed = lead + ' an evacuation was caused by the explosion.';
    expect(links(reversed, 'the explosion', 'an evacuation')).toHaveLength(ok ? 1 : 0);
  });

  it.each([
    [' because of a broken engine.', false],
    [' due to heavy ice.', false],
    [', but not because of the storm.', false],
    [' because of the storm.', true],
    [' because of this.', true],
    ['. Due to a broken engine, the bus also stopped.', true],
  ] as const)('checks the reason after the quoted result: %s', (tail, ok) => {
    const cause = 'The storm hit.';
    const effect = 'The ferry was forced to stop';
    const text = cause + ' ' + effect + tail;
    expect(links(text, cause, effect)).toHaveLength(ok ? 1 : 0);
    if (!tail.startsWith('.')) expect(links(text, cause, effect + tail)).toHaveLength(ok ? 1 : 0);
  });

  it('rejects a different named cause even if both extraction passes agree on the previous scene', async () => {
    const book = await Book.create(await tempDir(), 'The ferry', { language: 'en' });
    const cause = 'The storm hit.';
    const ex = { summary: cause, characters: [], relations: [], facts: [], newHooks: [], resolvedHooks: [] };
    const first = await extractSceneState(book, fake({ ...ex, facts: [{ text: cause, evidence: cause, kind: 'world' }] }),
      emptyState(), cause, 1, 'imported', { authored: [] });
    await book.commit(cause, first.next);
    const effect = 'The ferry had to stop';
    const read = async (sentence: string) => {
      const model = fake({ ...ex, summary: sentence, changes: [{ cause: 'F0', effect }] },
        { checks: [{ key: 'C0', verdict: 'confirmed', evidence: sentence, answer: cause, missing: '' }] });
      const row = await extractSceneState(book, model, await book.state(), sentence, 2, 'imported', { authored: [] });
      return row.next.scenes.at(-1)!.changes;
    };
    expect(await read(effect + ' because of a broken engine.')).toBeUndefined();
    expect((await read(effect + ' because of the storm.'))?.[0]).toMatchObject({ cause, effect });
  });
});
