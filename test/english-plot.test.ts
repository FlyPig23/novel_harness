import { afterEach, describe, expect, it } from 'vitest';
import { Book, emptyState, type Hook } from '../src/book.js';
import { extractSceneState, type Extract } from '../src/pipeline.js';
import { Memory } from '../src/retrieve.js';
import { activeAnswers, completedAnswer, focusTargets, hookQuestions, progressText, questions, recordChanges,
  recordUpdates, repeatedHook, similarQuestion, threadFocus, type Update } from '../src/threads.js';
import { locate } from '../src/world.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);

const question = 'Who mailed the letter, and why?';
const hook = (text = question): Hook => ({ id: 'H1', text, status: 'open', opened: 1 });
const origin = (text: string) => ({ text, index: 2, offset: 0, revision: 'r2' });
const cast = ['Mara', 'Ben'].map((name) => ({ name, status: '', traits: '', firstScene: 1, lastScene: 1 }));
const update = (text: string, evidence: string, part = 1, kind: Update['kind'] = 'answer'): Update =>
  ({ id: 'H1', text, evidence, part, kind });
const verified = (answer: string, evidence: string, key = 'H0') => ({ key, evidence, answer, missing: '', verdict: 'confirmed' });

async function seed(q = question) {
  const book = await Book.create(await tempDir(), 'The ferry', { language: 'en' });
  const s = emptyState();
  const first = 'An unsigned letter lay in the mailbox.';
  s.scenes.push({ index: 1, createdAt: 'r1', source: 'imported', summary: first, chars: first.length });
  s.hooks.push(hook(q));
  s.nextHookId = 2;
  s.characters = structuredClone(cast);
  await book.commit(first, s);
  return book;
}

async function read(book: Book, text: string, ex: Partial<Extract>, ...responses: object[]) {
  const state = await book.state();
  const llm = fake({ characters: [], relations: [], summary: text, facts: [], resolvedHooks: [], newHooks: [], ...ex }, ...responses);
  const row = await extractSceneState(book, llm, state, text, state.scenes.length + 1, 'imported', { authored: [] });
  return { ...row, llm, h: row.next.hooks[0]!, links: row.next.scenes.at(-1)!.changes };
}

describe('English questions in the chronological ledger', () => {
  it('splits independent parts, retains lists and rebinds held questions after deletion', () => {
    expect(questions('Who saw Mara and Ben?')).toEqual(['Who saw Mara and Ben?']);
    expect(questions('Who mailed the letter and was seen at the pier?')).toHaveLength(1);
    expect(hookQuestions(hook())).toEqual(['Who mailed the letter', 'why?']);
    expect(questions('Where was it hidden? And who has it now?')).toHaveLength(2);
    expect(questions('Who took it, when and for what reason?')).toHaveLength(3);
    expect(similarQuestion('Who took it?', 'Why did he take it?')).toBe(false);
    expect(similarQuestion('Who took it?', 'Who took it and why?')).toBe(false);
    const s = emptyState();
    s.hooks.push(hook('Where was the key?'), { ...hook(), id: 'H5' });
    const line = 'Hold H1 ' + question;
    expect(focusTargets(s, line)).toBe('Hold H5 ' + question);
    expect([...threadFocus(s, line, '').held]).toEqual(['H5']);
    expect([...threadFocus(s, '', 'Do not reveal H1 yet.').held]).toEqual(['H1']);
    expect([...threadFocus(s, 'Advance H1 Why did she hold the key?', '').held]).toEqual([]);
    expect(repeatedHook(s, 'Who actually mailed the letter and why?', 2)?.id).toBe('H5');
  });

  it('answers identity and motive separately, retracts only the disproved part and undoes the reversal', async () => {
    const book = await seed();
    const identity = 'The footage proved that Ben mailed the letter.';
    const a = await read(book, identity, { hookUpdates: [update('Ben', identity)] }, { checks: [verified('Ben', identity)] });
    expect(a.h.status).toBe('open');
    expect(progressText(a.h)).toContain('Open 2: why?');
    expect(a.llm.calls.at(-1)?.prompt).toContain('Does the scene answer "Who mailed the letter"');
    expect(a.llm.calls.at(-1)?.prompt).not.toContain('and why');
    await book.commit(identity, a.next);
    const reason = 'He sent the letter to make Mara move out.';
    const motive = 'to make Mara move out';
    const b = await read(book, reason, { hookUpdates: [update(motive, reason, 2)] }, { checks: [verified(motive, reason)] });
    expect(b.h).toMatchObject({ status: 'resolved', resolved: 3 });
    expect(b.llm.calls.at(-1)?.prompt).toContain('Context only: Who mailed the letter');
    await book.commit(reason, b.next);
    const refutation = 'The footage that identified Ben was forged.';
    const c = await read(book, refutation, { hookUpdates: [update('Ben', refutation, 1, 'retract')] },
      { checks: [verified('was forged', refutation)] });
    expect(c.llm.calls.at(-1)?.prompt).toContain('overturn "Ben"');
    expect(c.h.status).toBe('open');
    expect([...activeAnswers(c.h).keys()]).toEqual([2]);
    expect(progressText(c.h)).toContain('Retracted');
    expect(c.h.events?.map((e) => e.origin.scene)).toEqual([2, 3, 4]);
    await book.commit(refutation, c.next);
    expect((await Memory.load(book, c.next)).hooks.items[0]!.line).toContain('why');
    await book.undo();
    expect((await book.state()).hooks).toEqual(b.next.hooks);
  });

  it.each([
    ['Ben mailed the letter.', 'Ben', true],
    ['Benton mailed the letter.', 'Ben', false],
    ['Ben never mailed the letter.', 'Ben', false],
    ["Ben didn't mail the letter.", 'Ben', false],
    ["Ben's daughter mailed the letter.", 'Ben', false],
    ['It was not Ben who mailed the letter.', 'Ben', false],
    ['Ben planned to mail the letter.', 'Ben', false],
    ['Ben mailed the letter because he wanted to help.', 'Ben', true],
    ['Mara mailed Ben the letter.', 'Ben', false],
    ['Mara mailed Ben the letter.', 'Mara', true],
    ['The letter was mailed by Ben.', 'Ben', true],
    ['Ben stood in the doorway. Mara mailed the letter.', 'Ben', false],
    ['Ben stood in the doorway. Mara mailed the letter.', 'Mara', true],
    ['Ben was outside. He mailed the letter.', 'Ben', true],
    ['Mara believed Ben mailed the letter.', 'Ben', false],
    ['Mara dreamed that Ben mailed the letter.', 'Ben', false],
    ['"Ben mailed the letter," Mara said.', 'Ben', false],
    ['Ben mailed the letter?', 'Ben', false],
  ] as const)('checks the named actor in %s', (evidence, name, ok) => {
    const source = origin(evidence);
    expect(completedAnswer('Who mailed the letter?', name, locate(source, evidence)!, source, cast)).toBe(ok);
  });

  it.each([
    ['When did the ferry leave?', 'The ferry left at dawn.', 'dawn', true],
    ['What day did the ferry leave?', 'The ferry left at dawn.', 'dawn', false],
    ['What day did the ferry leave?', 'The ferry left on May 12.', 'May 12', true],
    ['Where is the key?', 'The location is still unknown.', 'unknown', false],
    ['Where is the key?', 'The key is not in Boston.', 'Boston', false],
    ['What did Mara say?', '"I refuse," Mara replied.', 'I refuse', true],
    ['Why did he mail it?', 'Ben mailed the letter.', 'Ben', false],
  ] as const)('matches the type of answer to the question %s', (q, evidence, text, ok) => {
    const source = origin(evidence);
    expect(completedAnswer(q, text, locate(source, evidence)!, source, cast)).toBe(ok);
  });

  it('requires an unambiguous subject and a second reading of the action, not only the preceding name', async () => {
    const book = await seed();
    const action = 'He mailed the letter.';
    const prior = 'Ben walked to the mailbox.';
    const full = prior + ' ' + action;
    const ex = { hookUpdates: [update('Ben', action)] };
    const result = await read(book, full, ex, { checks: [verified('Ben', action)] });
    expect(result.h.events?.[0]).toMatchObject({ evidence: full, text: 'Ben' });
    expect((await read(book, full, ex, { checks: [verified('Ben', prior)] })).h.events).toBeUndefined();
    const ambiguous = 'Ben walked up to Mara. ' + action;
    expect((await read(book, ambiguous, ex, { checks: [verified('Ben', action)] })).h.events).toBeUndefined();
  });

  it('an omitted denial or false family attribution cannot complete an identity', () => {
    for (const text of ['Mara did not mail it.', 'Mara never mailed it.', "Mara's sister mailed it.", 'Mara planned to mail it.']) {
      const src = origin(text);
      expect(completedAnswer('Who mailed it?', 'Mara', locate(src, 'Mara')!, src, cast)).toBe(false);
    }
  });

  it('preserves partial evidence, without credit for a repeated question or an unchanged unknown', () => {
    const s = emptyState();
    s.hooks.push(hook());
    const note = 'Ben picked up the envelope.';
    recordUpdates(s, origin(note), [update('Ben', note)], new Set(), [], undefined, new Set([0]));
    expect(s.hooks[0]?.events?.[0]).toMatchObject({ tentative: true, kind: 'progress' });
    for (const text of ['The sender is still unknown.', 'Who mailed the letter?']) {
      recordUpdates(s, origin(text), [update(text, text, 1, 'progress')], new Set([0]), []);
    }
    expect(s.hooks[0]?.events).toHaveLength(1);
    expect(s.hooks[0]?.status).toBe('open');
  });

  it('can use an independently verified narrated reason rather than an unproven spoken explanation', async () => {
    const book = await seed('Why did the bridge collapse?');
    const claim = '"Rust," Ben replied.';
    const reason = 'Flood damage caused the bridge to collapse.';
    const body = claim + '\n' + reason;
    const ex = { hookUpdates: [update('Rust', claim)] };
    const second = { checks: [verified(reason, reason)] };
    const r = await read(book, body, ex, second, { matches: [{ question: 'Q0', evidence: 'R0-0' }] });
    expect(r.llm.calls.map((v) => v.step)).toEqual(['extract', 'verify-story', 'verify-reason']);
    expect(r.h.events?.[0]).toMatchObject({ evidence: reason, text: reason, origin: { start: body.indexOf(reason) } });
    const denied = await read(book, claim + '\nMara suspected ' + reason, ex, second);
    expect(denied.h.status).toBe('open');
  });

  it('binds the motive of a compound question to the narrated act and leaves the identity open', async () => {
    const book = await seed();
    const claim = '"Revenge," Mara replied.';
    const reason = 'The sender mailed the letter to drive Mara away.';
    const ex = { hookUpdates: [update('Revenge', claim, 2)],
      facts: [{ text: reason, evidence: reason, kind: 'world' as const }] };
    const r = await read(book, claim + '\n' + reason, ex, { checks: [verified('Revenge', claim), verified(reason, reason, 'F0')] },
      { matches: [{ question: 'Q0', evidence: 'E0' }] });
    expect(r.llm.calls.at(-1)?.prompt).toContain('why? (about: Who mailed the letter)');
    expect(r.h.status).toBe('open');
    expect([...activeAnswers(r.h).keys()]).toEqual([2]);
    expect(r.h.events?.[0]?.text).toBe(reason);
  });
});

describe('English causality and source positions', () => {
  it.each([
    ['The flood destroyed the bridge.', 'Therefore the truck turned back.', true],
    ['The flood destroyed the bridge.', 'The truck had to turn back.', true],
    ['The bridge collapsed.', 'Because of this, the road closed.', true],
    ['The ferry was cancelled.', 'As a result, Mara took the train.', true],
    ['The bridge collapsed.', 'The train arrived at noon.', false],
    ['The bridge collapsed.', 'Then the train arrived at noon.', false],
    ['Mara opened the gate.', 'She planned to let the car in.', false],
    ['Mara crossed the river.', 'So that she could reach the town.', false],
    ['Ben lied to Mara.', 'Mara believed him.', true],
    ['Ben lied to Mara.', 'Mara probably believed him.', false],
    ['If the river flooded,', 'the clinic would therefore close.', false],
    ['The river flooded.', 'The clinic therefore planned to close.', false],
    ['The river flooded.', 'The clinic therefore did not open.', true],
    ['The river flooded.', 'The clinic did not therefore close.', false],
    ['The river flooded.', 'The clinic therefore will close.', false],
    ['The river flooded.', 'The clinic consequently faced a risk of closure.', false],
    ['The evidence was forged.', 'The investigation reopened.', true],
    ['The storm ended.', 'Consequently, the planes took off.', true],
    ['The river flooded.', 'Consequently, Ben guessed the bridge was gone.', false],
  ] as const)('distinguishes events from plans, denials and unrelated events: %s %s', (cause, effect, ok) => {
    const src = origin(cause + ' ' + effect);
    const links = recordChanges(src, [{ cause, effect }], [], new Set([0]));
    expect(links.length).toBe(ok ? 1 : 0);
  });

  it.each([
    ['The ferry stopped', ' because ', 'the river froze', true],
    ['The ferry stopped', ' due to ', 'heavy ice', true],
    ['The fire', ' was caused by ', 'a faulty wire', true],
    ['The fire was caused by', ' ', 'a faulty wire', true],
    ['The ferry stopped', ', not because ', 'the river froze', false],
    ['The ferry stopped', '. ', 'The river froze', false],
    ['The ferry stopped', '. The town went dark because ', 'a wire snapped', false],
  ] as const)('preserves direction for effect first: %s%s%s', (effect, between, cause, ok) => {
    const body = ' 🌊\r\n' + effect + between + cause + '.';
    const src = { ...origin(body), offset: 80 };
    const changes = recordChanges(src, [{ cause, effect }, { cause: effect, effect: cause }], [], new Set([0, 1]));
    expect(changes.map((c) => c.cause)).toEqual(ok ? [cause] : []);
    if (ok) {
      const c = changes[0]!;
      expect(c.causeAt.start).toBe(80 + body.indexOf(cause));
      expect(c.effectAt.start).toBe(80 + body.indexOf(effect));
    }
  });

  it.each([
    ['Because the river froze', ', ', 'the ferry stopped', true],
    ['The explosion', ' caused ', 'an evacuation', true],
    ['The explosion caused', ' ', 'an evacuation', true],
    ['The explosion', ' ', 'caused an evacuation', true],
    ['Ben left', '. ', 'Mara bought bread', false],
    ['The explosion', ' did not cause ', 'an evacuation', false],
    ['The storm hit', ', so ', 'the ferry stopped', true],
    ['The storm hit', '. As a result, ', 'the ferry stopped', true],
    ['The storm hit', '. Because of this, ', 'the ferry stopped', true],
    ['The storm hit', '. A bomb exploded. Therefore ', 'the ferry stopped', false],
    ['The storm hit', '. It was not true that ', 'the ferry therefore stopped', false],
  ] as const)('recognizes the original connector: %s%s%s', (cause, between, effect, ok) => {
    const src = origin(cause + between + effect + '.');
    const changes = recordChanges(src, [{ cause, effect }, { cause: effect, effect: cause }], [], new Set([0, 1]));
    expect(changes.map((c) => c.cause)).toEqual(ok ? [cause] : []);
  });

  it('uses a verified explicit consequence only when the reviewer identifies the unique immediate cause', async () => {
    const book = await seed();
    const cause = 'A flood destroyed the bridge.';
    const effect = 'the delivery truck turned back';
    const answer = 'As a result, ' + effect + '.';
    const ex = { changes: [{ cause, effect }] };
    const prefix = 'Mara did not know the boathouse passphrase. Ben hid a brass key under the blue bench. ';
    const check = async (evidence: string, reply = answer) =>
      (await read(book, prefix + evidence, ex, { checks: [verified(reply, evidence, 'C0')] })).links;
    const exact = cause + ' ' + answer;
    expect((await check(exact))?.[0]).toMatchObject({ cause, effect,
      causeAt: { start: prefix.length }, effectAt: { start: prefix.length + exact.indexOf(effect) } });
    expect(await check(exact, effect)).toBeUndefined();
    expect(await check(cause + ' It was not true that ' + answer)).toBeUndefined();
    expect(await check(cause + ' The engine died. ' + answer)).toBeUndefined();
    expect(await check(cause + ' Probably, ' + answer)).toBeUndefined();
    expect(await check(answer)).toBeUndefined();
  });

  it('links an earlier world fact across a sentence boundary and checks that its revision still exists', async () => {
    const book = await seed();
    const cause = 'A flood destroyed the bridge.';
    const first = await read(book, cause, { facts: [{ text: cause, evidence: cause, kind: 'world' }] });
    await book.commit(cause, first.next);
    const effect = 'the delivery truck turned back';
    const follow = async (lead: string) => {
      const sentence = lead + effect + '.';
      return read(book, sentence, { changes: [{ cause: 'F0', effect }] },
        { checks: [verified(cause, sentence, 'C0')] });
    };
    const r = await follow('As a result, ');
    expect(r.links?.[0]).toMatchObject({ cause, effect, causeAt: first.next.facts[0]!.origin, effectAt: { scene: 3, start: 13 } });
    expect(r.llm.calls.at(-1)?.prompt).toContain('Here: "As a result, the delivery truck turned back"');
    expect((await follow('The engine failed. As a result, ')).links).toBeUndefined();
    expect((await follow('Possibly as a result, ')).links).toBeUndefined();
    await book.updateState((s) => {
      s.facts[0]!.origin!.revision = 'stale';
      return s;
    });
    expect((await follow('As a result, ')).links).toBeUndefined();
  });

  it('traces two scenes with exact links, rejecting stale IDs, intervening events and answer substitutions', async () => {
    const book = await seed();
    const cause = 'Floodwater broke the bridge supports.';
    const effect = 'The road therefore closed.';
    const text = cause + '\r\n  ' + effect;
    const ex = { changes: [{ cause, effect }] };
    const first = await read(book, text, ex, { checks: [verified(cause, text, 'C0')] });
    expect(first.links?.[0]?.effectAt.start).toBe(text.indexOf(effect));
    expect((await read(book, text, ex, { checks: [verified(effect, text, 'C0')] })).links).toBeUndefined();
    await book.commit(text, first.next);
    const next = async (prefix: string, line: string, id = 'C2-0') =>
      read(book, prefix + line, { changes: [{ cause: id, effect: line }] }, { checks: [verified(effect, line, 'C0')] });
    const direct = await next('', 'The truck had to turn back.');
    expect(direct.links?.[0]).toMatchObject({ cause: effect, causeAt: first.links![0]!.effectAt, effectAt: { scene: 3 } });
    expect(direct.llm.calls.at(-1)?.prompt).toContain('directly precedes');
    expect((await next('', 'The truck had to turn back.', 'C3-0')).links).toBeUndefined();
    const detour = 'The engine died. ';
    expect((await next(detour, 'The truck had to turn back.')).links).toBeUndefined();
    const referred = await next(detour, 'Because the road was closed, the truck turned back.');
    expect(referred.links?.[0]?.causeAt).toEqual(first.links![0]!.effectAt);
    expect(referred.llm.calls.at(-1)?.prompt).toContain('intervening events');
  });
});
