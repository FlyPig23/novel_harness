import { readFile } from 'node:fs/promises';
import { afterEach, expect, it } from 'vitest';
import { LIMITS } from '../src/context.js';
import { writeNextScene } from '../src/pipeline.js';
import { chunkParagraphs } from '../src/retrieve.js';
import { askBook } from '../src/session.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';
import { twinBook, twins } from './helpers/twins.js';

afterEach(cleanup);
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
