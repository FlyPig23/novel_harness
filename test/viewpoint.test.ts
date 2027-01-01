import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { Book, emptyState, sceneContentHash, sceneRevision, type SceneMeta } from '../src/book.js';
import { Sections } from '../src/context.js';
import { applyExtract, ExtractSchema } from '../src/pipeline.js';
import { reviewStory } from '../src/story-review.js';
import { askBook } from '../src/session.js';
import { directKnowledgeAnswer } from '../src/knowledge-answer.js';
import { checkFact, narratedKnowledge } from '../src/world.js';
import { Memory } from '../src/retrieve.js';
import { serve } from '../src/server.js';
import { previewEdit } from '../src/selection.js';
import { previewParagraph } from '../src/manuscript.js';
import { flagViewpoint, restoreViewpoints, viewpoints } from '../src/viewpoint.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);
const who = '杜青';
const first = '杜青不知道仓库口令。';
const second = '门卫告诉杜青：“今晚的口令是雁塔。”';
const question = '杜青知道仓库口令吗？';
const note = '只听清了雁字，后面被汽笛盖住。';
const character = { name: who, aliases: [], traits: '', status: '' };
const source = (text: string) => ({ text, index: 2, revision: 'r2', offset: 0 });

async function setup() {
  const book = await Book.create(await tempDir(), '车站');
  for (const [i, line] of [first, second, '杜青隔着栅栏递出了钥匙。'].entries()) {
    const { next } = applyExtract(await book.state(), ExtractSchema.parse({ summary: line, characters: [character], newHooks: [],
      facts: i ? [] : [{ evidence: first, text: first, holder: who, kind: 'unaware' }],
    }), line, i + 1, 'imported');
    next.scenes[i]!.contentHash = sceneContentHash(line);
    await book.commit(line, next);
  }
  return book;
}

describe('knowable evidence', () => {
  it('preserves a sole omitted subject across a short time clause only after verification', () => {
    const state = emptyState();
    state.characters.push({ ...character, firstScene: 1, lastScene: 1 });
    const claim = { text: '杜青不知道是谁替她订房', kind: 'unaware' as const, holder: who };
    const evidence = '杜青拎着包，直到下车也不知道是谁替她订的房。';
    expect(checkFact(state, source(evidence), { ...claim, evidence }, [])).toBeUndefined();
    expect(checkFact(state, source(evidence), { ...claim, evidence }, [], true)).toMatchObject({ holder: who, evidence });
    expect(checkFact(state, source(evidence), { ...claim, evidence: evidence.split('，')[1]! }, [], true)).toMatchObject({ evidence });
    for (const prefix of ['杜青的父亲提包，', '司机看着杜青，', '杜青说，', '杜青下车。', '杜青提包，直到乘务员进场才']) {
      const line = prefix + (prefix.endsWith('才') ? '' : '直到下车也') + '不知道是谁替她订的房。';
      expect(checkFact(state, source(line), { ...claim, evidence: line }, [], true), line).toBeUndefined();
    }
  });

  it('uses a verified, complete narrative sentence after a report, never the paraphrase', async () => {
    const book = await setup();
    const state = await book.state();
    const confirmation = '杜青这才知道口令是雁塔。';
    const scene = second + confirmation;
    const f = { text: '口令是雁塔', kind: 'knows' as const, holder: who, evidence: second };
    const ex = ExtractSchema.parse({ summary: scene, characters: [], facts: [f], newHooks: [] });
    const review = await reviewStory(book, fake({ checks: [{ key: 'F0', answer: confirmation.slice(0, -1),
      evidence: scene, missing: '', verdict: 'confirmed' }] }), state, ex, scene, new Sections());
    const { next } = applyExtract(state, ex, scene, 4, 'imported', undefined, undefined, undefined, { review });
    expect(next.facts.at(-1)).toMatchObject({ text: confirmation, evidence: confirmation, kind: 'knows', holder: who });
    expect(next.scenes.at(-1)?.knowledgeChecks?.[0]?.evidence).toBe(confirmation);
    expect(next.facts[0]!.until).toBeUndefined();
    expect(checkFact(state, source(second), f, [], true)).toBeUndefined();
    for (const line of [confirmation + confirmation, '如果' + confirmation, '他说：“' + confirmation + '”', '梦里，' + confirmation]) {
      expect(narratedKnowledge(state, source(line), f, confirmation), line).toBeUndefined();
    }
    expect(narratedKnowledge(state, source(scene), { ...f, replaces: 'F0' }, confirmation)).toBeUndefined();
  });

  it('keeps a reported reversal out of the factual ledger and carries its exact offsets', async () => {
    const book = await setup();
    const state = await book.state();
    const f = { text: '杜青知道仓库口令', kind: 'knows' as const, holder: who, evidence: second, replaces: 'F0' };
    const ex = ExtractSchema.parse({ summary: second, characters: [], newHooks: [], facts: [f] });
    const review = await reviewStory(book, fake({ checks: [{ key: 'F0', answer: second,
      evidence: second, missing: '', verdict: 'confirmed' }] }), state, ex, second, new Sections());
    const replay = () => applyExtract(state, ex, second, 4, 'imported', undefined, undefined, undefined, { review, offset: 14, revision: 'rev' }).next;
    expect(viewpoints(replay())).toHaveLength(0);
    review.visibleFacts.add('F0');
    const result = replay();
    expect(result.facts).toEqual(state.facts);
    expect(viewpoints(result)).toEqual([{ holder: who, evidence: second,
      origin: { scene: 4, revision: 'rev', start: 14, end: 14 + second.length } }]);
    review.facts.clear();
    expect(viewpoints(replay())).toHaveLength(0);
    expect(flagViewpoint(state, source(second + second), f, state.facts[0])).toBeUndefined();
    expect(flagViewpoint(state, source(second), { ...f, holder: '门卫' }, state.facts[0])).toBeUndefined();
  });

  it('shows the preceding English passage for an ambiguous pronoun without resolving it', () => {
    const state = emptyState();
    state.characters.push({ ...character, name: 'May', firstScene: 1, lastScene: 1 });
    const evidence = 'Only then did she realise he had hidden it.';
    const f = { text: 'May knew about the forged deed.', kind: 'knows' as const, holder: 'May', evidence };
    const old = { holder: 'May', text: 'May had no idea.', scene: 1, kind: 'unaware' as const,
      origin: { scene: 1, revision: 'r1', start: 0, end: 16 } };
    const text = '“You hid it,” May said. ' + evidence;
    expect(flagViewpoint(state, source(text), f, old)).toMatchObject({ evidence: text, holder: 'May' });
    expect(flagViewpoint(state, source('May waved.\n' + evidence), f, old)).toBeUndefined();
  });
});

describe('the author controls the perspective', () => {
  it('saves only at an exact anchor, isolates time and never overwrites a concurrent edit', async () => {
    const book = await setup();
    const before = await book.state();
    const meta = before.scenes[1]!;
    const change = { index: 2, revision: sceneRevision(meta), holder: who, start: 0, evidence: second, note, previous: null };
    const makeLlm = vi.fn(async () => fake());
    const { server, url } = await serve(book, { port: 0, makeLlm });
    const post = (overrides = {}) => fetch(url + 'api/viewpoint', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...change, ...overrides }) });
    try {
      expect((await post({ start: 1 })).status).toBe(409);
      expect((await post({ revision: 'stale' })).status).toBe(409);
      expect((await post({ note: 'a\nb' })).status).toBe(400);
      expect((await post({ bookId: 'other-book' })).status).toBe(409);
      expect((await post({ evidence: 'a'.repeat(281) })).status).toBe(400);
      expect(await book.state()).toEqual(before);
      expect((await post()).status).toBe(200);
      expect((await post()).status).toBe(409);
      const state = await book.state();
      expect(state.facts).toEqual(before.facts);
      expect(viewpoints(state)).toHaveLength(1);
      const mem = await Memory.load(book, state, { passages: true });
      expect(mem.facts.items.map(x => x.text).join()).not.toContain(note);
      expect(mem.perspectives.items.map(x => x.line).join()).toContain(note);
      expect(mem.perspectives.items[0]!.line).toContain('仅限当时');
      expect(await directKnowledgeAnswer(book, state, question)).toBeUndefined();
      const llm = fake('没有完整听清。', '第二场的答复');
      await askBook(book, llm, question);
      await askBook(book, llm, '第二场结束，杜青知道仓库口令吗？');
      expect(llm.calls[0]!.prompt).toContain(note);
      expect(llm.calls[1]!.prompt).toContain(note);
      expect(await askBook(book, fake(), '第一场，杜青知道仓库口令吗？')).toContain('当时并不知情');
      await book.undo();
      expect(viewpoints(await book.state())[0]?.note).toBe(note);
      expect((await post({ slot: 0, note: '其他窗口的修改' })).status).toBe(409);
      expect((await post({ slot: 0, previous: note, note: '' })).status).toBe(200);
      expect(viewpoints(await book.state())).toHaveLength(0);
      expect(await book.sceneText(2)).toContain(second);
      expect(makeLlm).not.toHaveBeenCalled();
      await writeFile(book.scenePath(2), '正文在外部改了。');
      expect((await post()).status).toBe(409);
    } finally { server.closeAllConnections(); server.close(); }
  });

  it('rebases a unique note or keeps it for review without using it in prompts', async () => {
    const state = await (await setup()).state();
    const original = state.scenes[1]!;
    const origin = { scene: 2, revision: sceneRevision(original), start: 0, end: second.length };
    original.knowledgeChecks = [{ holder: who, origin, evidence: second, note, manual: true }];
    function restore(raw: string) {
      const next: SceneMeta = { ...original, contentHash: sceneContentHash(raw), revision: 'revision2' };
      delete next.knowledgeChecks;
      restoreViewpoints(next, original, raw);
      return next;
    }
    const added = restore('换行。\n' + second);
    expect(added.knowledgeChecks?.[0]?.origin).toMatchObject({ start: 4, revision: 'revision2' });
    for (const text of ['这句已不存在', second + second]) {
      const edited = restore(text);
      expect(edited.knowledgeChecks?.[0]).toMatchObject({ note, detached: true });
      expect(viewpoints({ ...state, scenes: [edited] })).toEqual([]);
    }
  });
});

describe('scope a character note to the right edit', () => {
  it('uses the speaker’s source when replacing an English placeholder, without affecting other speakers', async () => {
    const book = await Book.create(await tempDir(), 'Side door', { language: 'en' });
    const line = 'Kit got a message from her brother.';
    const { next } = applyExtract(await book.state(), ExtractSchema.parse({
      summary: line, characters: [], facts: [], newHooks: [],
    }), line, 1, 'imported');
    const meta = next.scenes[0]!;
    const sourceNote = 'Kit heard from her brother that the shop had closed.';
    meta.contentHash = sceneContentHash(line);
    meta.knowledgeChecks = [{ holder: 'Kit', note: sourceNote, evidence: line, manual: true,
      origin: { scene: 1, revision: sceneRevision(meta), start: 0, end: line.length } }];
    await book.commit(line, next);
    const speaker = 'Kit said, ', speech = '“I heard.”', other = 'Mae said, ';
    const llm = fake('“My brother says the shop shut.”', '“I heard the same.”', '“My brother says it closed.”');
    for (const prefix of [speaker, other]) {
      const draft = prefix + speech;
      const edit = await previewEdit(book, async () => llm, draft, prefix.length, draft.length, 'Make her answer more useful.', 'en');
      if (prefix === speaker) expect(edit).toMatchObject({ references: [{ holder: 'Kit', scene: 1, note: sourceNote }] });
      else expect(edit).not.toHaveProperty('references');
    }
    expect(llm.calls[0]!.prompt).toContain(sourceNote);
    expect(llm.calls[0]!.prompt).toContain('Attribute a report');
    expect(llm.calls[0]!.prompt).not.toContain('precisely what the original said');
    expect(llm.calls[1]!.prompt).not.toContain(sourceNote);
    expect(llm.calls[1]!.prompt).toContain('precisely what the original said');
    const chosen = await previewEdit(book, async () => llm, speaker + speech, speaker.length, speaker.length + speech.length,
      'Use “the shop” verbatim in the dialogue.', 'en');
    expect(chosen).toMatchObject({ requested: ['the shop'] });
    expect(llm.calls[2]!.prompt.trimEnd().endsWith('“the shop”')).toBe(true);
    expect(await book.sceneText(1)).toContain(line);
  });

  it('shows only words the author selected from a verified note and leaves a missed phrase editable', async () => {
    const book = await setup();
    const chosen = '只听清了雁字';
    await book.updateState(s => {
      const meta = s.scenes[1]!;
      meta.knowledgeChecks = [{ holder: who, evidence: second, note, manual: true, origin: {
        scene: 2, revision: sceneRevision(meta), start: 0, end: second.length,
      } }];
      return s;
    });
    const llm = fake('“像是个雁字。”', '“听清楚了。”');
    const draft = '杜青问：“你说什么？”';
    const direction = '把“只听清了雁字”这几个字用进对白。 把“全听到了”这几个字用进对白。';
    const before = await book.state();
    const preview = () => previewEdit(book, async () => llm, draft, 4, draft.length, direction, 'zh');
    expect(await preview()).toMatchObject({ replacement: '“像是个雁字。”', requested: [chosen],
      references: [{ holder: who, scene: 2, note }] });
    expect(llm.calls[0]!.prompt.trimEnd().endsWith('“' + chosen + '”')).toBe(true);
    await writeFile(book.scenePath(2), '这一场已经改过了。');
    const stale = await preview();
    expect(stale).not.toHaveProperty('references');
    expect(stale).not.toHaveProperty('requested');
    expect(await book.state()).toEqual(before);
  });

  it('applies to a named character in a newer draft but stays out of an earlier paragraph', async () => {
    const book = await setup();
    const state = await book.updateState(s => {
      const meta = s.scenes[1]!;
      meta.knowledgeChecks = [{ holder: who, evidence: second, note, manual: true, origin: { scene: 2,
        revision: sceneRevision(meta), start: 0, end: second.length } }];
      return s;
    });
    const llm = fake('杜青抬起手。', '杜青摇头。', '胡海走了。', '杜青退了一步。', '杜青摇了摇手。');
    const target = { index: 1, revision: sceneRevision(state.scenes[0]!) };
    const draft = '杜青出了门。';
    await previewEdit(book, async () => llm, draft, 0, draft.length, '改成动作', 'zh');
    expect(llm.calls[0]!.prompt).toContain(note);
    await previewParagraph(book, async () => llm, target, { start: 0, end: first.length, original: first, replacement: first }, 0, first.length, '改个动作');
    expect(llm.calls[1]!.prompt).not.toContain(note);
    await previewEdit(book, async () => llm, '胡海进门了。', 0, 6, '改个动作', 'zh');
    expect(llm.calls[2]!.prompt).not.toContain(note);
    const beforeNote = await previewEdit(book, async () => llm, draft, 0, draft.length, '把动作写具体', 'zh', {
      before: '', after: second, scope: { scene: 2, revision: sceneRevision(state.scenes[1]!), through: 0 },
    });
    expect(llm.calls[3]!.prompt).not.toContain(note);
    expect(beforeNote).not.toHaveProperty('references');
    await writeFile(book.scenePath(2), '已改过');
    await previewEdit(book, async () => llm, draft, 0, draft.length, '改成动作', 'zh');
    expect(llm.calls[4]!.prompt).not.toContain(note);
  });
});
