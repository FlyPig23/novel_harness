import { afterEach, describe, expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { Book, sceneContentHash, type State } from '../src/book.js';
import { applyExtract } from '../src/pipeline.js';
import { askBook, runAction } from '../src/session.js';
import { directKnowledgeAnswer, locateQuotedSource } from '../src/knowledge-answer.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);
const subject = '林月';
const topic = '码头口令';
const question = '林月知道码头口令吗？';
const sentences = ['林月不知道码头口令。', '林月终于知道了码头口令。'];

async function setup(lines = sentences) {
  const book = await Book.create(await tempDir(), '夜渡');
  for (const [i, line] of lines.entries()) {
    const prose = i ? line : '林月的乳名叫小月。' + line;
    const { next } = applyExtract(await book.state(), {
      summary: line, characters: [{ name: subject, aliases: ['小月'], traits: '', status: '' }],
      newHooks: [], resolvedHooks: [], relations: [],
      facts: [{ evidence: line, text: line, kind: line.includes('不知道') ? 'unaware' : 'knows', holder: subject }],
    }, prose, i + 1, 'imported');
    next.scenes.at(-1)!.contentHash = sceneContentHash(prose);
    await book.commit(prose, next);
  }
  return book;
}

describe('Chinese knowledge with a verifiable citation', () => {
  it('answers from the source as of the question, keeping a history of the change', async () => {
    const book = await setup();
    const state = await book.state();
    expect(state.characters[0]!.aliases).toContain('小月');
    expect(state.facts.map(f => f.kind)).toEqual(['unaware', 'knows']);
    expect(state.facts[0]!.until).toMatchObject({ scene: 2, reason: 'replaced' });
    const llm = fake();
    for (const q of [question, '小月是否已知道码头口令？', '截至第二场，林月知道码头口令了吗？']) {
      expect(await askBook(book, llm, q), q).toBe('林月已知情。\n第2场原文“林月终于知道了码头口令。”');
    }
    for (const q of ['第一场，林月知道码头口令吗？', '在第2场之前，林月知道码头口令吗？', '到第一场结束，林月知道码头口令吗？']) {
      expect(await askBook(book, llm, q)).toBe('林月当时并不知情。\n第1场原文“林月不知道码头口令。”');
    }
    expect(llm.calls).toHaveLength(0);
    expect(await book.state()).toEqual(state);
  });

  it('attaches the source and revision to a verified answer, never to model prose', async () => {
    const book = await setup();
    const events: unknown[] = [];
    const ask = (q: string) => runAction(book, async () => fake('第1场原文“编造的引语”'),
      { type: 'ask', question: q }, e => { if (e.type === 'answer') events.push(e); });
    await ask('到第一场结束，林月知道码头口令吗？');
    expect(events[0]).toMatchObject({ source: { origin: { scene: 1, revision: expect.any(String) }, quote: sentences[0] } });
    await ask('口令是什么？');
    expect(events[1]).not.toHaveProperty('source');
    expect(events[1]).toMatchObject({ quoteNotLocated: true });
  });

  it('links an exact quote in scope and refuses a false scene, stale file or ambiguous occurrence', async () => {
    const book = await setup();
    const state = await book.state();
    const ref = await locateQuotedSource(book, state, '可见第 1 场：“林月不知道码头口令。”');
    expect(ref?.origin.scene).toBe(1);
    expect((await book.sceneText(1)).slice(ref!.origin.start, ref!.origin.end)).toBe(sentences[0]);
    const noLink = (s: string) => expect(locateQuotedSource(book, state, s)).resolves.toBeUndefined();
    await noLink('林月不知道码头口令。');
    await noLink('据第 2 场：“林月不知道码头口令。”');
    await noLink('第1场“林月根本不知道码头口令。”');
    await expect(locateQuotedSource(book, { ...state, scenes: state.scenes.slice(0, 1) },
      '第 2 场：“林月终于知道了码头口令。”')).resolves.toBeUndefined();
    await writeFile(book.scenePath(1), '改过了。' + sentences[0]);
    await noLink('第1场：“林月不知道码头口令。”');
    const english = await setup(['She looked away. She looked away.']);
    await expect(locateQuotedSource(english, await english.state(), 'Scene 1 reads "She looked away."')).resolves.toBeUndefined();
    const unique = await setup(['The usher heard her.']);
    expect(await locateQuotedSource(unique, await unique.state(), 'Scene #1 reads "The usher heard her."'))
      .toMatchObject({ quote: 'The usher heard her.', origin: { scene: 1 } });
  });

  it('links the manuscript’s original dialogue marks only when the nested quote matches uniquely', async () => {
    const exact = '那天傍晚，守门人告诉杜青：“口令变了。”';
    const cited = '那天傍晚，守门人告诉杜青：‘口令变了。’';
    const ask = '第1场原文“' + cited + '”';
    const book = await setup([exact]);
    const state = await book.state();
    const hit = await locateQuotedSource(book, state, ask);
    expect(hit?.quote).toBe(exact);
    const raw = await book.sceneText(1);
    expect(raw.slice(hit!.origin.start, hit!.origin.end)).toBe(exact);
    expect(await locateQuotedSource(book, state, ask.replace('变了', '变的'))).toBeUndefined();
    const duplicate = await setup([exact + cited]);
    expect(await locateQuotedSource(duplicate, await duplicate.state(), ask)).toBeUndefined();
  });

  it('keeps a similar, different secret separate', async () => {
    const book = await setup([sentences[0]!, '林月知道码头口令的长度。']);
    const state = await book.state();
    expect(state.facts).toHaveLength(2);
    expect(state.facts[0]!.until).toBeUndefined();
    expect(await directKnowledgeAnswer(book, state, question)).toContain('并不知情');
    expect(await directKnowledgeAnswer(book, state, '林月知道码头口令的长度吗？')).toContain('已知情');
  });

  it('does not invent an answer for a complicated or ambiguous question', async () => {
    const book = await setup();
    const state = await book.state();
    for (const q of ['林月不知道码头口令吗？', '林月知道码头口令还是不知情？', '林月怎么知道码头口令？',
      '林月知道口令吗？', '林月知道码头口令吗？她怎么知道的？', '林月知道码头口令和暗号吗？', '林月知道旧的码头口令吗？']) {
      expect(await directKnowledgeAnswer(book, state, q)).toBeUndefined();
    }
    const alt: State = structuredClone(state);
    alt.characters.push({ ...alt.characters[0]!, name: '阿月', aliases: ['小月'] });
    expect(await directKnowledgeAnswer(book, alt, '小月知道码头口令吗？')).toBeUndefined();
    const llm = fake('先理一理时间。');
    await askBook(book, llm, question, undefined, []);
    expect(llm.calls.map(c => c.step)).toEqual(['discuss']);
  });

  it('falls back on ambiguity, missing citations, stale evidence and out-of-book edits', async () => {
    const book = await setup(['林月知道码头口令。']);
    const state = await book.state();
    const fact = state.facts[0]!;
    expect(await directKnowledgeAnswer(book, state, question)).toContain('已知情');
    for (const facts of [[{ ...fact, origin: undefined }], [{ ...fact, evidence: '林月知道别的事。' }],
      [{ ...fact, origin: { ...fact.origin!, start: 1 } }], [{ ...fact, kind: 'belief' as const }],
      [fact, { ...fact, kind: 'unaware' as const }]]) {
      expect(await directKnowledgeAnswer(book, { ...state, facts }, question)).toBeUndefined();
    }
    await writeFile(book.scenePath(1), '林月不知道' + topic + '。');
    expect(await directKnowledgeAnswer(book, state, question)).toBeUndefined();
  });
});
