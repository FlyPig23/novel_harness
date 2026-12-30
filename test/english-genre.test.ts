import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Book, emptyState } from '../src/book.js';
import { LIMITS } from '../src/context.js';
import { checkGenre, genreCheckText, readGenreCheck, summarize, violations } from '../src/genre-check.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);

const genre = 'A realistic mystery. Strange events need a physical explanation.';
const event = 'The shadow slipped away from her body and crouched in the doorway.';
const scene = 'Mara did not see a ghost. ' + event + ' It whispered her name.';
const none = { items: [] };
const one = { items: [{ id: 'H1', reason: 'This shadow needs a physical explanation.' }] };

async function shadow() {
  const book = await Book.create(await tempDir(), 'Shadow', { language: 'en' });
  const s = emptyState();
  s.scenes.push({ index: 1, createdAt: 'r1', source: 'imported', chars: scene.length, summary: scene });
  s.hooks.push({ id: 'H1', text: 'How did the shadow detach itself?', status: 'open', opened: 1 });
  s.nextHookId = 2;
  s.facts.push({ text: event, scene: 1, kind: 'world' });
  s.facts.push({ text: 'Mara saw a ghost.', scene: 1, kind: 'belief', holder: 'Mara' });
  await book.commit(scene, s);
  return book;
}

describe('English genre checks', () => {
  it('writes rules, checks a scene and active threads, and reports in English', async () => {
    const book = await shadow();
    const violation = { evidence: event, kind: 'violation', reason: 'A shadow cannot move independently.' };
    const uncertain = { evidence: 'It whispered her name.', kind: 'uncertain', reason: 'A nearby speaker could explain the voice.' };
    const llm = fake(genre, { items: [violation, uncertain,
      { ...violation, evidence: 'see a ghost.' }, { ...violation, evidence: 'shadow slipped away from he' },
      { ...violation, evidence: event.replace('away', '  away') }] },
    { items: [...one.items, { id: 'F1', reason: 'A detached shadow breaks the rules.' }, { id: 'F2', reason: 'Only a belief.' }] });
    const calls = vi.spyOn(llm, 'call');
    const progress: string[] = [];
    const report = await checkGenre(book, llm, { emit(e) { if (e.type === 'step') progress.push(e.text); } });
    expect(llm.calls.map((x) => x.step)).toEqual(['genre', 'genre-check', 'genre-threads']);
    for (const [call] of calls.mock.calls) expect(JSON.stringify(call)).not.toMatch(/\p{Script=Han}/u);
    expect(JSON.stringify(calls.mock.calls[1]![0].json)).toContain('["violation","uncertain"]');
    const prompt = llm.calls.at(-1)!.prompt;
    expect(prompt).toContain('H1 (open question, scene 1)');
    expect(prompt).toContain('F1 (fact, scene 1)');
    expect(prompt).not.toContain('F2 (fact');
    expect(report.language).toBe('en');
    expect(report.scenes[0]).toMatchObject({ dropped: 3, findings: [
      { ...violation, kind: '违反' }, { ...uncertain, kind: '存疑' },
    ] });
    expect(violations(report.scenes[0]!)).toBe(1);
    expect(report.threads.map((t) => t.id)).toEqual(['H1', 'F1']);
    expect(await readGenreCheck(book)).toEqual(report);
    expect(await book.controlDoc('genre')).toBe(genre);
    expect(summarize(report)).toContain('1 open question and 1 fact');
    const printed = genreCheckText(report, 'Fantasy');
    expect(printed).toContain(event);
    expect(printed).toContain('The genre rules have changed');
    expect(printed + progress.join('')).not.toMatch(/\p{Script=Han}/u);
  });

  it('isolates scans and failed-batch fallbacks even under a shared prompt and identical scene text', async () => {
    const book = await shadow();
    await book.setControlDoc('genre', genre);
    await mkdir(join(book.dir, 'prompts'), { recursive: true });
    await writeFile(join(book.dir, 'prompts', 'genre-check.md'), '{{genre}}\n{{scene}}');
    await book.setLanguage('zh');
    const zh = await checkGenre(book, fake(none, { items: [{ id: 'H1', reason: '影子独立活动。' }] }));
    expect(zh.language).toBeUndefined();
    expect(await readGenreCheck(book)).toEqual(zh);
    await book.setLanguage('en');
    expect(await readGenreCheck(book)).toBeNull();
    const invalid = fake(none, 'invalid', 'invalid', 'invalid');
    const en = await checkGenre(book, invalid);
    expect(invalid.calls[0]!.step).toBe('genre-check');
    expect(en.threadErrors).toBe(1);
    expect(en.threads).toEqual([]);
    expect(await readGenreCheck(book)).toEqual(en);
    const repeat = fake(one);
    const current = await checkGenre(book, repeat);
    expect(repeat.calls.map((x) => x.step)).toEqual(['genre-threads']);
    expect(current.threads[0]?.reason).toBe(one.items[0]!.reason);
    expect((await checkGenre(book, fake('bad', 'bad', 'bad'))).threads).toEqual(current.threads);
    await book.setLanguage('zh');
    expect(await readGenreCheck(book)).toBeNull();
  });

  it('includes English labels in the budget when splitting long lists of questions', async () => {
    const book = await shadow();
    await book.setControlDoc('genre', genre);
    await book.updateState((s) => ({ ...s,
      hooks: [{ ...s.hooks[0]!, text: 'What ' + 'unusual detail '.repeat(200) + '?' }] }));
    const llm = fake(none, none, none);
    await checkGenre(book, llm);
    const batches = llm.calls.filter((c) => c.step === 'genre-threads');
    expect(batches).toHaveLength(2);
    for (const { prompt } of batches) {
      const section = prompt.split('## Open questions and facts\n')[1]!.split('\n\n')[0]!;
      expect(section.length).toBeLessThanOrEqual(LIMITS.threads);
    }
  });
});
