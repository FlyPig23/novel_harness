import { readFile } from 'node:fs/promises';
import { afterEach, expect, it } from 'vitest';
import { LIMITS } from '../src/context.js';
import { writeNextScene } from '../src/pipeline.js';
import { chunkParagraphs } from '../src/retrieve.js';
import { askBook } from '../src/session.js';
import { replacedFacts } from '../src/world.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';
import { movedBook, movedQuery, moves, twinBook, twins } from './helpers/twins.js';

afterEach(cleanup);
it('已被推翻、修订过期、多个解释共用出处的历史都不能挂到新地址上', async () => {
  const book = await movedBook(await tempDir());
  const state = await book.state();
  const initial = state.facts.find((v) => v.text === moves[0].text)!;
  const mid = state.facts.find((v) => v.text === moves[1].text)!;
  const last = state.facts.findIndex((v) => v.text === moves[2].text);
  expect(replacedFacts(state).get(last)).toEqual([mid, initial]);
  initial.until!.reason = 'retracted';
  expect(replacedFacts(state).get(last)).toEqual([mid]);
  initial.until!.reason = 'replaced';
  initial.until!.revision = '另一版';
  expect(replacedFacts(state).get(last)).toEqual([mid]);
  initial.until!.revision = mid.origin!.revision;
  state.facts.push({ ...mid, text: '同一句的另一条记录', until: undefined });
  expect(replacedFacts(state).get(last)).toEqual([mid]);
  state.scenes[moves[1].scene - 1]!.revision = '新稿';
  expect(replacedFacts(state).get(last)).toBeUndefined();
});

it('只提最初的旧地址，问答、规划和写作都能追到两次搬家后的最新住址', async () => {
  const book = await movedBook(await tempDir());
  const clean = await readFile('test/fixtures/clean.txt', 'utf8');
  const llm = fake('收到。', { goal: movedQuery, beats: [movedQuery, '邻居指了指对面'], characters: [],
    newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '邻居关上门。' }, clean, { checks: [] },
    { characters: [], newHooks: [], resolvedHooks: [], summary: '夜深了。', facts: [], relations: [] });
  await askBook(book, llm, movedQuery);
  await writeNextScene(book, llm, { direction: movedQuery, sceneChars: 500 });
  for (const step of ['ask', 'plan', 'write-1']) {
    const prompt = llm.calls.find((c) => c.step === step)!.prompt;
    const passages = prompt.split(/【较早场次里相关的原文[^】]*】/)[1]!.split('【')[0]!.trim();
    expect(passages.length).toBeLessThanOrEqual(LIMITS.passages);
    expect(passages, step).toContain(moves[2].text);
    const facts = prompt.split('【已经确立的事实】')[1]!.split('【')[0]!;
    expect(facts, step).toContain(moves[2].text);
    expect(facts).not.toContain(moves[0].text);
    expect(facts).not.toContain(moves[1].text);
  }
}, 15_000);

it.each(twins)('第 200 场后的问答、规划和正文都能分清两版前情 $id', async (test) => {
  const clean = await readFile('test/fixtures/clean.txt', 'utf8');
  for (const version of [0, 1] as const) {
    const book = await twinBook(await tempDir(), test, version);
    const blocks = chunkParagraphs(await book.sceneText(test.scene));
    expect(blocks[0]).toContain(test.first);
    expect(blocks[0]).not.toContain(test.variants[version]);
    expect(blocks[1]).toContain(test.variants[version]);
    const llm = fake('收到。', { goal: test.direction, beats: [test.direction, '她停下来想了想'], characters: ['林晚'],
      newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '窗外的雨停了。' }, clean, { checks: [] },
      { characters: [], newHooks: [], resolvedHooks: [], summary: '林晚合上日记。', facts: [], relations: [] });
    await askBook(book, llm, test.question);
    await writeNextScene(book, llm, { direction: test.direction, sceneChars: 500 });
    for (const step of ['ask', 'plan', 'write-1']) {
      const prompt = llm.calls.find((c) => c.step === step)!.prompt;
      const passages = prompt.split(/【较早场次里相关的原文[^】]*】/)[1]!.split('【')[0]!.trim();
      expect(passages.length).toBeLessThanOrEqual(LIMITS.passages);
      expect(passages).toContain(test.first);
      expect(passages).toContain(test.variants[version]);
      expect(prompt).not.toContain(test.variants[1 - version]);
    }
  }
}, 15_000);
