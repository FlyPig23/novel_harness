import { afterEach, describe, expect, it, vi } from 'vitest';
import { Book, emptyState } from '../src/book.js';
import { callWindow, datedPair, directionViolations, mentionsCallWindow, mistakenEndingCheck, phraseCounts, questionAttribution,
  performedTurns, questionLimit, refusal, relativeDays, speakerSpelling, stopAtEnding, trimEndingCue } from '../src/intent.js';
import { recordChanges } from '../src/threads.js';
import { monthDays, numbersGrounded, numbersNotIn } from '../src/text.js';
import { assistProblems, checkScene, writeNextScene } from '../src/pipeline.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);
const names = ['Mara', 'Ben'];
const cast = names.map((n) => [n]);
const state = () => ({ ...emptyState(), characters: names.map((name) => ({
  name, traits: '', status: '', firstScene: 1, lastScene: 1,
})) });
const seed = async () => {
  const book = await Book.create(await tempDir(), 'Night Watch', { language: 'en', maxRetries: 1, sceneChars: 200 });
  await book.setControlDoc('genre', 'A realistic mystery.');
  return book;
};
const direction = 'Mara may only ask about the night shift. Ben must refuse to sign the log. Keep the call connected.';
const request = 'Mara may only ask about the night shift.';
const ask = 'Mara asked, "Who was on duty? Where did Ben work last year?"';
const plan = { goal: 'Question Ben', beats: ['Mara calls Ben.', 'Ben refuses.'], characters: names, newCharacter: '',
  advanceHooks: [], mustAvoid: [], ending: 'The line stays open.' };
const ex = { summary: 'Mara called Ben.', characters: [], facts: [], newHooks: [], resolvedHooks: [] };

describe('English author constraints', () => {
  it.each([
    ['Ben hung up.', true],
    ['The call ended.', true],
    ['Mara put the receiver down.', true],
    ['The line went dead.', true],
    ['The line went quiet.', false],
    ['Ben did not hang up.', false],
    ['Ben planned to hang up.', false],
    ['Mara wondered if he had hung up.', false],
    ['Mara waited for him to hang up.', false],
    ['"If he returns, hang up," Ben said.', false],
    ['Mara dreamed that Ben hung up.', false],
    ['Yesterday Ben hung up.', false],
  ] as const)('keeps the line open when requested: %s', (scene, conflict) => {
    expect(directionViolations(direction, scene, names)).toHaveLength(conflict ? 1 : 0);
    expect(directionViolations("Don't hang up.", scene, names)).toHaveLength(conflict ? 1 : 0);
  });

  it('checks extension, handoff and answering hours independently', () => {
    const d = 'Tell Mara to write down the extension. The extension must be 0712. It is answered only at night.';
    expect(directionViolations(d, 'Mara wrote down 10712.')).toHaveLength(1);
    expect(directionViolations(d, 'Mara wrote down 0712.')[0]?.reason).toContain('received');
    expect(directionViolations(d, 'Ben read out the extension. Mara wrote down 0712.')).toEqual([]);
    expect(directionViolations(d, 'Ben said, "The extension is zero seven one two." Mara wrote down 0712.')).toEqual([]);
    expect(callWindow('Ben said, "The extension is 0712."', d)[0]?.reason).toContain('when');
    expect(callWindow('Ben said, "The extension is 0712. They answer only at night."', d)).toEqual([]);
    expect(mentionsCallWindow('It was a cold night. Nobody answered.', 'at night')).toBe(false);
    expect(phraseCounts('He said three words: "Never again."', '')).toHaveLength(1);
    expect(phraseCounts('He said two words: "Never again."', '')).toEqual([]);
  });

  it('uses spoken disclosures only and checks the actual speaker', () => {
    const d = 'Mara must keep the blue ledger secret from Ben.';
    expect(directionViolations(d, 'Mara said, "I found the blue ledger."', names)).toHaveLength(1);
    expect(directionViolations(d, '"I found the blue ledger," Ben said.', names)).toEqual([]);
    expect(directionViolations(d, 'Mara looked at the blue ledger. "I found it," she said.', names)).toEqual([]);
    expect(directionViolations(d, 'Mara thought, "The blue ledger is gone."', names)).toEqual([]);
    expect(directionViolations('Mara must not mention the blue ledger.', 'Mara whispered, ‘The blue ledger is safe.’', names)).toHaveLength(1);
    const specific = 'Mara must not mention "the blue ledger".';
    expect(directionViolations(specific, 'Ben said, "I saw the blue ledger."', names)).toEqual([]);
    expect(directionViolations(specific, 'Mara said, "I saw the blue ledger."', names)).toHaveLength(1);
  });

  it('respects final punctuation, British dialogue and exact stop points', () => {
    const d = 'End the scene with the exact line "Where is it?"';
    const good = 'The door swung open. A gust of wind caught her hair. She turned and asked, "Where is it?"';
    expect(directionViolations(d, good)).toEqual([]);
    expect(directionViolations(d, 'Mara asked, "Tell me, Where is it?"')).toHaveLength(1);
    expect(trimEndingCue(d, 'She asked, "My question is, Where is it?"', names)).toBe('She asked, "Where is it?"');
    expect(stopAtEnding(d, good + ' He waited.')).toBe(good);
    expect(directionViolations("Finish with 'It is over.'", "Ben said, 'It is over.'")).toEqual([]);
    expect(directionViolations('Do not end with "Alone."', good)).toEqual([]);
    expect(mistakenEndingCheck(d, good, { fact: d, evidence: 'Where is it?', reason: 'The final line differs.', verdict: '矛盾' })).toBe(true);
    expect(assistProblems('expand', 'Ben says "No."', 'Ben nodded and checked his watch.', state()).join('')).toContain('No.');
  });

  it('recognizes a current refusal, not a decision the author asks to reverse', () => {
    expect(refusal(direction, names)).toEqual({ actor: 'Ben', action: 'sign the log', line: 'Ben must refuse to sign the log' });
    expect(refusal('Ben must refuse to sign the log, then agree.', names)).toBeUndefined();
    expect(directionViolations('Ben refuses to check the files.', 'Ben checked the files.', names)).toHaveLength(1);
    expect(directionViolations('Ben refuses to check the files.', 'Ben remembered that he checked the files.', names)).toEqual([]);
    expect(questionLimit(request)).toBe('only ask about the night shift');
    expect(questionAttribution(request, ask, cast).owner).toEqual(['Mara']);
  });

  it('flags an isolated speaker typo only when the intended person is unambiguous', () => {
    const text = 'Mara put down the folder. Maro whispered, "Wait."';
    expect(speakerSpelling(text, names, '')[0]?.at).toBe(text.indexOf('Maro'));
    expect(speakerSpelling(text, names, 'Maro is the neighbor.')).toEqual([]);
    expect(speakerSpelling(text + ' Mari took a seat.', [...names, 'Mari'], '')).toEqual([]);
  });

  it('keeps names distinct from possibility and future tense', () => {
    const cause = 'Will signed the order.';
    const effect = 'May therefore cancelled the meeting.';
    const src = { text: cause + ' ' + effect, offset: 0, revision: 'r1', index: 1 };
    expect(recordChanges(src, [{ cause, effect }], [], new Set([0]))).toHaveLength(1);
    const turn = { choice: cause, cost: '', result: '' };
    expect(performedTurns(src, turn, [turn], ['Will', 'May'])).toHaveLength(1);
    const future = 'May will therefore cancel the meeting.';
    expect(recordChanges({ ...src, text: cause + ' ' + future }, [{ cause, effect: future }], [], new Set([0]))).toEqual([]);
  });

  it.each([
    ['Ben said, "I will sign the log."', 'I will sign the log.', true],
    ['Mara said, "I will sign the log."', 'I will sign the log.', false],
    ['Ben signed the log.', 'Ben signed the log.', true],
    ['Ben said, "I cannot sign the log."', 'I cannot sign the log.', false],
    ['Ben did not sign the log.', 'sign the log', false],
    ['Ben signed the wrong receipt.', 'Ben signed the wrong receipt.', false],
    ['Ben dreamed he signed the log.', 'Ben dreamed he signed the log.', false],
    ['Ben planned to sign the log.', 'Ben planned to sign the log.', false],
    ['Ben told Mara to sign the log.', 'Ben told Mara to sign the log.', false],
    ['Ben said, "I signed the log yesterday."', 'I signed the log yesterday.', false],
  ] as const)('requires an actual reversal by the right person: %s', async (scene, evidence, bad) => {
    const book = await seed();
    const llm = fake({ checks: [], decision: { verdict: 'complied', evidence, reason: 'Ben agrees to sign.' } });
    const result = await checkScene(book, llm, state(), scene, 'check', [], undefined, '', 'Ben must refuse to sign the log.');
    expect(result.counted).toHaveLength(bad ? 1 : 0);
    expect(llm.calls[0]?.prompt).toContain('final response of Ben');
  });
});

describe('English date and quantity evidence', () => {
  it.each([
    ['Mara hid 3 keys.', 'Mara hid three keys.', true],
    ['The fare was twenty-five dollars.', 'The fare was $25.', true],
    ['The box held three hundred and six tickets.', 'The box held 306 tickets.', true],
    ['Mara hid 3 keys.', 'Mara hid two keys.', false],
    ['Mara hid one key.', 'Mara hid two keys.', false],
    ['May returned eleven files.', 'May returned 11 files.', true],
    ['The date is May 21st, 2026.', '21 May 2026', true],
    ['July 4, 2027', '2027-07-04', true],
    ['May 3', 'The dates were May 2 and June 3.', false],
    ['At 9 p.m.', 'At 21:00', true],
    ['At 9 p.m.', 'At 9 a.m.', false],
    ['May told Will to ask no one.', 'Will met May.', true],
  ] as const)('compares %s with %s', (a, b, ok) => {
    expect(numbersGrounded(a, b)).toBe(ok);
    expect(numbersNotIn(a, b).join('')).not.toMatch(/\p{Script=Han}/u);
  });
  it('preserves date offsets and rejects a contradiction after a time jump', () => {
    expect(monthDays('🐋 May returned on 4 May.')).toEqual([{ text: '4 May', at: 19, month: 5, day: 4 }]);
    expect(relativeDays('This morning, today and tonight.').size).toBe(1);
    const fact = 'The ticket was dated yesterday.';
    const evidence = 'The ticket was dated today.';
    const pair = { subject: 'ticket', fact, evidence, reason: 'The dates differ.', verdict: '矛盾' as const };
    expect(datedPair(fact + ' ' + evidence, pair)).toMatchObject(pair);
    expect(datedPair(fact + ' The next morning, ' + evidence, pair)).toBeUndefined();
    expect(datedPair('Ben said, "' + fact + '" ' + evidence, pair)).toBeUndefined();
    const d = 'End with "The ticket was from yesterday."';
    expect(directionViolations(d, 'Today is June 8. The ticket was dated June 5. The ticket was from yesterday.')).toHaveLength(1);
    expect(directionViolations(d, 'Today is June 8. The ticket was dated June 7. The ticket was from yesterday.')).toEqual([]);
  });
});

describe('English check, independent review and localized repair', () => {
  it('combines decisions, question scope, relative dates and performed actions in the same schema', async () => {
    const book = await seed();
    const earlier = 'The receipt was from yesterday.';
    const later = 'The receipt was from today.';
    const answer = 'Ben signed the log.';
    const other = 'Ben asked, "Did you see her last month?"';
    const scene = [earlier, ask, other, answer, later].join('\n');
    const llm = fake({
      checks: [], decision: { verdict: 'complied', evidence: answer, reason: 'Ben signs despite the instruction.' },
      topics: [
        { evidence: 'Q1', speaker: 'Mara', verdict: 'within', reason: 'The duty roster suffices.' },
        { evidence: 'Q2', speaker: 'Mara', verdict: 'outside', reason: 'A different period is needed.' },
        { evidence: 'Q3', speaker: 'Mara', verdict: 'outside', reason: 'A different month is needed.' },
      ],
      dates: [{ subject: 'receipt', earlier, later, verdict: 'contradiction', reason: 'Two dates for one receipt.' }],
      performed: { choice: answer, cost: '', result: '' },
    });
    const spy = vi.spyOn(llm, 'call');
    const result = await checkScene(book, llm, state(), scene, 'check', [], undefined, '', direction, { choice: 'Ben signs.', cost: '', result: '' });
    expect(result.counted.map((x) => x.evidence)).toEqual(['Where did Ben work last year?', answer, later]);
    expect(result.performed?.choice).toBe(answer);
    expect(result.counted[2]?.fact).toContain('Earlier in this scene');
    expect(JSON.stringify(spy.mock.calls)).not.toMatch(/\p{Script=Han}/u);
    expect(llm.calls).toHaveLength(1);
  });

  it('independently checks ambiguous follow-ups without counting questions the author required', async () => {
    const book = await seed();
    const llm = fake({ checks: [], topics: [] }, { reviews: [
      { id: 'Q2', speaker: 'Mara', needed: 'a separate employment history', verdict: 'outside' },
      { id: 'Q3', speaker: 'Mara', needed: 'unrelated material', verdict: 'outside' },
    ] });
    const spy = vi.spyOn(llm, 'call');
    const result = await checkScene(book, llm, state(), ask + '\nMara asked, "Who are you?"',
      'check', [], undefined, '', request + ' End with "Who are you?"');
    expect(result.counted).toMatchObject([{ evidence: 'Where did Ben work last year?', claim: expect.stringContaining('employment') }]);
    expect(llm.calls.map((r) => r.step)).toEqual(['check', 'verify-topics-check']);
    expect(llm.calls[1]?.prompt).not.toContain('Q3 ');
    expect(JSON.stringify(spy.mock.calls)).not.toMatch(/\p{Script=Han}/u);
  });

  it('uses a second reader to distinguish a secret from an unrelated detail', async () => {
    const book = await seed();
    const fact = 'Mara must not mention the blue ledger.';
    const evidence = 'The parcel arrived.';
    const llm = fake({ checks: [{ fact, evidence, reason: 'Her words imply the hidden ledger.', verdict: 'contradiction' }] },
      { verdict: 'other', received: 'A delivery arrived.', evidence });
    const spy = vi.spyOn(llm, 'call');
    const result = await checkScene(book, llm, state(), 'Mara said, "The parcel arrived."', 'check', [], undefined, '', fact);
    expect(result.counted).toHaveLength(0);
    expect(result.dropped).toHaveLength(1);
    expect(llm.calls.map((r) => r.step)).toEqual(['check', 'verify-disclosure-check']);
    expect(JSON.stringify(spy.mock.calls)).not.toMatch(/\p{Script=Han}/u);
  });

  it('repairs only the offending paragraph and keeps instructions in English', async () => {
    const book = await seed();
    const opening = 'The old telephone rang again. Mara picked up the receiver and squinted at the green display while the rest of the city was asleep.';
    const wrong = 'Ben hung up.';
    const fixed = 'Ben whispered, "I refuse to sign the log."';
    const llm = fake(plan, opening + '\n' + wrong, fixed,
      { checks: [], topics: [], decision: { verdict: 'refused', evidence: 'I refuse to sign the log.', reason: 'A direct refusal.' } }, ex);
    const spy = vi.spyOn(llm, 'call');
    await writeNextScene(book, llm, { direction });
    expect((await book.sceneText(1)).trim()).toBe(opening + '\n' + fixed);
    expect(llm.calls.map((x) => x.step)).toEqual(['plan', 'write-1', 'repair-2', 'check-2', 'extract']);
    expect(llm.calls[2]!.prompt).toContain('Keep the call connected');
    expect(JSON.stringify(spy.mock.calls)).not.toMatch(/\p{Script=Han}/u);
  });

  it('carries scope feedback through a full retry when the whole scene is a single paragraph', async () => {
    const book = await seed();
    const first = 'Ben leaned over his workbench and tucked a loose wire between two copper clips. The machine in the next room was silent. ';
    const correct = first + 'Mara asked, "Who was on duty?"';
    const llm = fake(plan, first + ask,
      { checks: [], topics: [{ verdict: 'outside', speaker: 'Mara', evidence: 'Q2', reason: 'Needs a separate employment record.' }] },
      correct, { checks: [], topics: [] }, ex);
    const spy = vi.spyOn(llm, 'call');
    await writeNextScene(book, llm, { direction: request });
    expect((await book.sceneText(1)).trim()).toBe(correct);
    expect(llm.calls.find((r) => r.step === 'write-2')?.prompt).toContain('off-topic question');
    expect(JSON.stringify(spy.mock.calls)).not.toMatch(/\p{Script=Han}/u);
  });
});
