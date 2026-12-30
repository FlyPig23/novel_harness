import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Book, emptyState } from '../src/book.js';
import { diagnostic, diagnosticText, withDiagnostics } from '../src/diagnostics.js';
import { failedSceneOf, importText, keepText, writeNextScene, type PipelineEvent } from '../src/pipeline.js';
import { LlmError } from '../src/llm.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);
const plan = { goal: 'Leave the pier', beats: ['Board the ferry'], characters: [], newCharacter: '',
  advanceHooks: [], mustAvoid: [], ending: 'The light goes out.' };
const scene = 'At dusk the ferry slipped past the last buoy. A rope slapped against the deck. '
  + 'Only the birds on the pier heard it. Across the water a light flickered once in a crooked window, then went out.';
const ex = { summary: 'The ferry leaves.', characters: [], facts: [], newHooks: [], resolvedHooks: [] };
const direction = 'Show the ferry leaving.';
const make = async (options = {}) => {
  const book = await Book.create(await tempDir(), 'Crossing', { language: 'en', sceneChars: 200, maxRetries: 0, consistencyCheck: false, ...options });
  await book.setControlDoc('genre', 'A realistic mystery.');
  return book;
};
const notices = (events: PipelineEvent[]) => events.flatMap((e) => e.type === 'step' ? [e.text] : e.type === 'attempt' ? e.problems : []);

describe('Language of pipeline notices', () => {
  it('writes English review logs from a Chinese tab, leaving evidence and internal verdicts intact', async () => {
    const book = await make({ consistencyCheck: true });
    await book.setControlDoc('lore', '## Broken\nTriggers: bell');
    const evidence = 'A rope slapped against the deck.';
    const check = { verdict: 'consistent', fact: 'The ferry sails at dusk.', reason: 'No contradiction.', evidence };
    const generated = fake({ ...plan, advanceHooks: ['H999'] }, scene, { checks: [check] }, ex);
    const report = await withDiagnostics('zh', () => writeNextScene(book, generated, { direction }), true);
    expect(report.rejected[0]?.kind).toBe('规划里的悬念');
    const log = async (name: string) => {
      const text = await readFile(join(report.runDir, name + '.json'), 'utf8');
      expect(text).not.toMatch(/\p{Script=Han}/u);
      return JSON.parse(text);
    };
    expect((await log('check'))[0].dropped[0]).toMatchObject({ evidence, verdict: 'consistent' });
    expect((await log('report')).rejected[0].reason).toContain('No open thread');
    expect((await log('lore')).problems[0]).toContain('description');
    await withDiagnostics('zh', () => keepText(book, fake({ ...ex, resolvedHooks: ['H998'] }), scene), true);
    const runs = join(book.dir, 'runs');
    const imported = (await readdir(runs)).find((n) => n.endsWith('-import'))!;
    const rejected = await readFile(join(runs, imported, 'rejected.json'), 'utf8');
    expect(rejected).toContain('No open thread');
    expect(rejected).not.toMatch(/\p{Script=Han}/u);
  });

  it('preserves the failed draft and the cause, and pairs both messages with the same recovery path', () =>
    withDiagnostics('zh', async () => {
      const book = await make();
      const llm = fake(scene);
      const cause = Object.assign(new LlmError(diagnostic('读取超时', 'Read timed out.')), { status: 504 });
      vi.spyOn(llm, 'json').mockResolvedValueOnce(plan).mockRejectedValueOnce(cause);
      const error = await writeNextScene(book, llm, { direction }).catch((e) => e);
      expect(error).toBeInstanceOf(LlmError);
      expect(error.status).toBe(504);
      expect(error.cause).toBe(cause);
      const file = failedSceneOf(error)!;
      expect(error.message).toContain('读取超时。选中的这一版正文存在 ' + file);
      const message = diagnosticText(error.message, 'en');
      expect(message).toContain('Read timed out. The draft is saved in ' + file);
      expect(message).not.toMatch(/\p{Script=Han}/u);
      expect((await readFile(join(book.dir, file), 'utf8')).trim()).toBe(scene);
      expect((await book.state()).scenes).toEqual([]);
    }, true));

  it('preserves partial import progress, reports the first missing chunk and resumes in English', async () => {
    const book = await make({ importChunk: 500 });
    const opening = 'From the boat they saw the cliffs and dark caves beneath them. '.repeat(10);
    const file = opening + '\n\n' + scene;
    const llm = fake();
    vi.spyOn(llm, 'json').mockResolvedValueOnce({ ...ex, relations: [] }).mockRejectedValueOnce(new LlmError('Model offline'));
    await expect(importText(book, llm, file)).rejects.toThrow(/Model offline\. Saved through scene 1\. Import stopped before chunk 2.*nh import/);
    expect((await book.state()).scenes).toHaveLength(1);
    const events: PipelineEvent[] = [];
    await importText(book, fake(ex), file, (e) => events.push(e));
    expect((await book.state()).scenes).toHaveLength(2);
    await importText(book, fake(), file, (e) => events.push(e));
    const notes = notices(events).join('\n');
    expect(notes).toContain('Resuming at chunk 2');
    expect(notes).toContain('already imported');
    expect(notes).not.toMatch(/\p{Script=Han}/u);
  });

  it('keeps all English prompts while one UI reads Chinese retry notices for the same book', async () => {
    const book = await make({ maxRetries: 1 });
    const state = emptyState();
    const previous = 'A brief telephone call from an unknown number woke Ben up.';
    state.scenes.push({ index: 1, chars: previous.length, createdAt: '1', source: 'imported', summary: previous });
    await book.commit(previous, state);
    const llm = fake(plan, 'Too short.', scene, ex);
    await withDiagnostics('zh', async () => {
      const events: PipelineEvent[] = [];
      await writeNextScene(book, llm, { direction, onEvent: (e) => events.push(e) });
      const steps = notices(events);
      expect(steps).toContain('重写（第 2 版）');
      const en = steps.map((s) => diagnosticText(s, 'en')).join('\n');
      expect(en).toContain('Too short');
      expect(en).toContain('Revising (draft 2)');
      expect(en).not.toMatch(/\p{Script=Han}/u);
    }, true);
    expect(llm.calls[0]!.prompt).toContain('Same as the start of the recent text.');
    for (const call of llm.calls) expect(call.prompt, call.step).not.toMatch(/\p{Script=Han}/u);
    expect((await book.sceneText(2)).trim()).toBe(scene);
  });

  it('reports unusable drafts, verbatim blocks and orphan files in the book language by default', async () => {
    const book = await make();
    await expect(importText(book, fake(), '')).rejects.toThrow(/no text to import/);
    await expect(keepText(book, fake(), '')).rejects.toThrow(/draft is empty/);
    await expect(writeNextScene(book, fake(), { assist: { mode: 'polish', draft: 'Tiny.' } })).rejects.toThrow(/at least 50/);
    await expect(writeNextScene(book, fake(plan, 'Too short.'), { direction })).rejects.toThrow(/Draft 1 — Too short/);
    const draft = 'Mara looked at Ben in the quiet of the office. She had no other questions.';
    const issue = await writeNextScene(book, fake(draft), {
      assist: { mode: 'expand', draft: 'Mara asks Ben, "Where is the ferry?"' }, sceneChars: 100,
    }).catch((e) => e);
    expect(issue.message).toContain('Missing exact lines');
    expect(issue.message).not.toMatch(/\p{Script=Han}/u);
    await writeFile(join(book.dir, 'scenes', '0001.txt'), 'Existing draft.');
    await expect(writeNextScene(book, fake(), { direction })).rejects.toThrow(/leftover files.*0001\.txt/);
    await expect(importText(book, fake(), scene)).rejects.toThrow(/leftover manuscript files.*0001\.txt/);
  });
});
