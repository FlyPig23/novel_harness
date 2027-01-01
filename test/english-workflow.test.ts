import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Book, sceneContentHash } from '../src/book.js';
import { LIMITS, Sections, loadPrompt } from '../src/context.js';
import { directionViolations, performedTurns } from '../src/intent.js';
import { loreSection, parseLore } from '../src/lore.js';
import { searchManuscript } from '../src/manuscript-search.js';
import { countIssues } from '../src/metrics.js';
import { applyExtract, checkScene, keepText, writeNextScene } from '../src/pipeline.js';
import { buildQuery, Index, Memory, nameBigrams } from '../src/retrieve.js';
import { serve } from '../src/server.js';
import { askBook } from '../src/session.js';
import { leakedNotes, splitAtSentences } from '../src/text.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);
const englishBook = async () => Book.create(await tempDir(), 'The Crossing', { language: 'en' });
const empty = { characters: [], facts: [], newHooks: [], resolvedHooks: [], relations: [] };

describe('Manuscript language', () => {
  it('keeps old books in Chinese and changes only the language, rejecting stale actions', async () => {
    const book = await Book.create(await tempDir(), '灯塔');
    const raw = JSON.parse(await readFile(book.configPath, 'utf8'));
    delete raw.language;
    await writeFile(book.configPath, JSON.stringify({ ...raw, custom: 'keep me' }));
    await book.setControlDoc('intent', '留住这段原文。');
    const original = await loadPrompt(book, 'write');
    expect(original).toMatch(/中文|正文/);
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => fake() });
    const info = async () => (await fetch(url + 'api/book')).json();
    const post = (path: string, body: object) => fetch(url + 'api/' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    try {
      expect((await info()).language).toBe('zh');
      expect((await post('language', { language: 'fr' })).status).toBe(400);
      expect((await post('language', { language: 'en', base: 'zh' })).status).toBe(200);
      expect(await info()).toMatchObject({ language: 'en', intent: '留住这段原文。', totalWords: 0 });
      expect(JSON.parse(await readFile(book.configPath, 'utf8'))).toEqual({ ...raw, language: 'en', custom: 'keep me' });
      expect((await post('language', { language: 'zh', base: 'zh' })).status).toBe(409);
      expect((await post('act', { input: '/status', language: 'zh' })).status).toBe(409);
      expect((await info()).busy).toBeNull();
      expect(await loadPrompt(book, 'write')).toContain('English prose');
      await book.setLanguage('zh');
      expect(await loadPrompt(book, 'write')).toBe(original);
    } finally { server.close(); }
  });

  it('uses the same context fields for every English template and honors per-book overrides safely', async () => {
    const book = await englishBook();
    const keys = (s: string) => [...new Set(s.match(/\{\{\w+\}\}/g))].sort();
    const files = (await readdir('prompts')).filter((f) => f.endsWith('.md'));
    expect((await readdir('prompts/en')).sort()).toEqual(files.sort());
    for (const file of files) {
      const prompt = await loadPrompt(book, file.slice(0, -3));
      expect(prompt).toEqual(await readFile('prompts/en/' + file, 'utf8'));
      expect(keys(prompt), file).toEqual(keys(await readFile('prompts/' + file, 'utf8')));
    }
    const local = join(book.dir, 'prompts');
    await mkdir(join(local, 'en'), { recursive: true });
    await writeFile(join(local, 'ask.md'), 'Generic');
    expect(await loadPrompt(book, 'ask')).toBe('Generic');
    await writeFile(join(local, 'en', 'ask.md'), 'Specific');
    expect(await loadPrompt(book, 'ask')).toBe('Specific');
    const other = join(await tempDir(), 'outside.md');
    await writeFile(other, 'Not a book file');
    await symlink(other, join(local, 'en', 'write.md'));
    await expect(loadPrompt(book, 'write')).rejects.toThrow();
  });

  it('plans, drafts, reviews and saves a scene with English instructions and attributed evidence', async () => {
    const book = await englishBook();
    await book.setControlDoc('genre', 'Historical fiction.');
    await book.setControlDoc('lore', '## Crossing\nTriggers: ferry\nDescription: The last departure is at dusk.');
    const scene = 'At dusk the ferry slipped past the last buoy. A rope slapped against the deck. '
      + 'Only the birds on the pier heard it. Across the water a light flickered once in a crooked window, then went out.';
    const plan = { goal: 'Leave the pier', beats: ['Board the ferry'], characters: [], newCharacter: '',
      advanceHooks: [], mustAvoid: [], ending: 'The light goes out.' };
    const llm = fake(plan, scene, { checks: [] }, { ...empty, summary: 'The ferry leaves.' });
    const spy = vi.spyOn(llm, 'call');
    await writeNextScene(book, llm, { direction: 'Show the ferry leaving.', sceneChars: 195 });
    expect((await book.sceneText(1)).trim()).toBe(scene);
    expect((await book.state()).scenes[0]?.summary).toBe('The ferry leaves.');
    for (const [o] of spy.mock.calls) expect(o.prompt, o.step).not.toMatch(/\p{Script=Han}/u);
    const later = 'The last departure is at dawn.';
    const conflict = { fact: 'The last departure is at dusk.', evidence: later, reason: 'The departure time changed.', verdict: 'contradiction' };
    const review = await checkScene(book, fake({ checks: [conflict] }), await book.state(), later + ' The ferry was full.');
    expect(review.counted).toHaveLength(1);
  });

  it('imports verbatim, records words independently of character budgets, and preserves them on language changes', async () => {
    const book = await englishBook();
    await book.setControlDoc('genre', 'Realistic fiction.');
    const line = "A salt-stained coat wasn't enough.";
    const llm = fake({ ...empty, summary: line });
    const spy = vi.spyOn(llm, 'call');
    await keepText(book, llm, line);
    expect(spy.mock.calls[0]![0].prompt).toContain('English novel');
    expect((await book.state()).scenes[0]).toMatchObject({ words: 5, chars: line.replace(/ /g, '').length });
    await book.setLanguage('zh');
    expect((await book.sceneText(1)).trim()).toBe(line);
    expect((await searchManuscript(book, 'SALT-STAINED')).matches[0]).toMatchObject({ start: 0, snippet: line });
  });
});

describe('Story-time retrieval', () => {
  it.each(['Will', 'Will Smith', 'Élodie', 'Zoë'])('recognizes %s as the subject of an explicit reveal', async (name) => {
    const book = await englishBook();
    const line = name + ' learned the passphrase from Ben.';
    const { next } = applyExtract(await book.state(), {
      ...empty, characters: [name, 'Ben'].map((name) => ({ name, aliases: [], traits: '', status: '' })),
      summary: line, facts: [{ evidence: line, text: line, kind: 'knows', holder: name }],
    }, line, 1, 'imported');
    expect(next.facts[0]?.holder).toBe(name);
    await book.commit(line, next);
    expect(await askBook(book, fake(), 'Does ' + name + ' know the passphrase?')).toContain('Yes, ' + name);
    const llm = fake('No, the source was Ben.');
    expect(await askBook(book, llm, 'Did ' + name + ' learn the passphrase from ' + name + '?')).toContain('source was Ben');
  });

  it('uses the state at the requested scene, including before a reveal, without leaking future notes', async () => {
    const book = await englishBook();
    const first = 'Mara did not know the boathouse passphrase.';
    const second = 'Mara learned the boathouse passphrase from Ben.';
    for (const [i, line] of [first, second].entries()) {
      const { next } = applyExtract(await book.state(), {
        ...empty, characters: (i ? ['Mara', 'Ben'] : ['Mara']).map((name) => ({ name, aliases: [], traits: '', status: '' })),
        summary: line, facts: [{ evidence: line, text: line, kind: i ? 'knows' : 'unaware', holder: 'Mara' }],
      }, line, i + 1, 'imported');
      await book.commit(line, next);
    }
    await book.setControlDoc('focus', 'Blue Harbor is the answer.');
    const received: string[] = [];
    const now = await askBook(book, fake(), 'Does Mara know the boathouse passphrase?', (d) => received.push(d));
    expect(now).toMatch(/^Yes, .*Scene 2/s);
    expect(received.join('')).toBe(now);
    for (const q of ['By the end of the first scene, did Mara know the boathouse passphrase?',
      'At the start of the 2nd scene, did Mara know the boathouse passphrase?', 'In scene 1, did Mara know the boathouse passphrase?', 'Did Mara know the boathouse passphrase before scene 2?',
      'Did Mara know the boathouse passphrase by scene one?', 'Before the start of scene 2, did Mara know the boathouse passphrase?', 'At the start of scene 2, did Mara know the boathouse passphrase?', 'Did Mara know the boathouse passphrase right after scene 1?']) {
      const then = await askBook(book, fake(), q);
      expect(then).toMatch(/^No, .*Scene 1/s);
      expect(then).not.toMatch(/Ben|Blue Harbor/);
    }
    const llm = fake('Unknown.');
    const spy = vi.spyOn(llm, 'call');
    await askBook(book, llm, 'What happened by the end of scene 1?');
    const prompt = spy.mock.calls[0]![0].prompt;
    const current = fake('Unknown.');
    const latest = vi.spyOn(current, 'call');
    await askBook(book, current, 'What happened as of the end of scene 2?');
    expect(latest.mock.calls[0]![0].prompt).not.toContain('Blue Harbor is the answer.');
    expect(prompt).toContain(first);
    expect(prompt).not.toMatch(/Ben|Blue Harbor|第二场|learned the boathouse/);
    expect(prompt).not.toMatch(/\p{Script=Han}/u);
  });

  it('recovers a copied previous record only if the new evidence independently passes review', async () => {
    const book = await englishBook();
    await book.setControlDoc('genre', 'Realism.');
    const hidden = 'Ben hid a brass key under the blue bench.';
    const moved = 'Ben took the brass key from under the blue bench and put it in his coat pocket.';
    const characters = [{ name: 'Ben', aliases: [], status: '', traits: '' }];
    const old = applyExtract(await book.state(), { ...empty, characters, summary: hidden,
      facts: [{ text: hidden, evidence: hidden, kind: 'world' }] }, hidden, 1, 'imported');
    await book.commit(hidden, old.next);
    const candidate = { ...empty, characters, summary: moved, facts: [{
      text: hidden, evidence: moved, kind: 'knows', holder: 'Ben', replaces: 'F0 Scene 1 Fact: ' + hidden,
    }] };
    const review = (verdict: string) => ({ checks: [{ key: 'F0', verdict, evidence: moved, answer: moved, missing: '' }] });
    await keepText(book, fake(candidate, review('false')), moved);
    expect((await book.state()).facts[0]?.until).toBeUndefined();
    await book.undo();
    await keepText(book, fake(candidate, review('confirmed')), moved);
    const state = await book.state();
    expect(state.facts[0]?.until).toMatchObject({ scene: 2, reason: 'replaced' });
    expect(state.facts[1]).toMatchObject({ scene: 2, text: moved, evidence: moved, kind: 'world' });
  });

  it('does not promote a plan or a remembered event to an actual transfer in the summary', async () => {
    const book = await englishBook();
    for (const line of ['Mara stood beside the bench.', 'Mara planned to retrieve the brass key.', 'Mara thought Ben took the key.']) {
      const { next } = applyExtract(await book.state(), { ...empty, summary: 'Mara entered the shed and retrieved a brass key.' }, line, 1, 'imported');
      expect(next.scenes[0]?.summary).toBe('[Excerpt] ' + line);
    }
    const text = 'Mara picked up the brass key.';
    const { next } = applyExtract(await book.state(), { ...empty, summary: 'Mara retrieved the key.' }, text, 1, 'imported');
    expect(next.scenes[0]?.summary).toBe('Mara retrieved the key.');
  });

  it('brings back the old passage and its reversal within a fixed budget across 200 scenes', async () => {
    const book = await englishBook();
    const state = await book.state();
    const clue = 'Mara hid the brass lighthouse key in the blue locker.';
    const reversal = 'A stranger took it out and slipped it into a coat pocket.';
    for (let index = 1; index <= 200; index++) {
      const line = index === 1 ? clue + ' The clock struck midnight. Outside, the ferry blew its horn twice.\n\n' + reversal
        : 'On day ' + index + ', Mara checked the ferry timetable and left her cabin key in the office.';
      const revision = 'r' + index;
      state.scenes.push({ index, chars: line.length, source: 'imported', createdAt: '2026-01-01', revision,
        summary: index === 1 ? 'Mara visited the quay.' : 'Another ferry trip.', contentHash: sceneContentHash(line) });
      state.facts.push({ scene: index, text: index === 1 ? clue : line, evidence: index === 1 ? clue : line, kind: 'world',
        origin: { scene: index, revision, start: 0, end: index === 1 ? clue.length : line.length } });
      await writeFile(book.scenePath(index), line + '\n');
    }
    const mem = await Memory.load(book, state, { passages: true });
    const question = 'Where did Mara hide the brass lighthouse key?';
    const query = mem.query([{ text: question, weight: 1 }]);
    const sections = new Sections('en').picked('facts', mem.facts, { max: LIMITS.facts, query })
      .passages(mem, query, question);
    expect(sections.vars.facts).toContain(clue);
    expect(sections.vars.passages).toContain(clue);
    expect(sections.vars.passages).toContain(reversal);
    expect(sections.vars.passages!.length).toBeLessThanOrEqual(LIMITS.passages);
  });
});

describe('English prose checks', () => {
  it('matches verbs and names as words, not substrings', () => {
    const keep = nameBigrams(['Will', 'Theodore']);
    const query = buildQuery([{ text: 'Was Will hiding the Keys?', weight: 1 }], keep);
    expect([...query.keys()]).toEqual(['will', 'hide', 'key']);
    const index = new Index(['Will hid a key.', 'Willing monkeys waited.'].map((text, order) => ({ key: '' + order, order, line: text, text })), keep);
    const scores = index.score(query);
    expect(scores[0]?.terms.sort()).toEqual(['hide', 'key', 'will']);
    expect(scores[1]?.score).toBe(0);
  });

  it('preserves punctuation and offsets across chunks and reads English lore', () => {
    const text = 'The door closed. Dr. Lane paid $5.25. "Gone."\n🌙 The lights went out.';
    const lore = parseLore('## Key\nTriggers: code\nDescription: A passphrase.').entries;
    expect(loreSection(lore, ['The monkey slept.'], 500, 'en').used).toEqual([]);
    expect(loreSection(lore, ['The code is secret.'], 500, 'en').text).toContain('Key (also called code)');
    expect(leakedNotes('## Planned choice and consequence\nAdvance H1')).not.toHaveLength(0);
    const pieces = splitAtSentences(text, 24);
    expect(pieces.join('')).toBe(text);
    expect(pieces.some((p) => p.endsWith('Dr.') || p.endsWith('$5.'))).toBe(false);
    expect(parseLore('## Seaglass\nTriggers: Seaglass, ferry\nDescription: A fishing boat.\nAvoid: warship').entries).toHaveLength(1);
  });

  it('requires a real action, enforces the exact ending, and rejects self-cleared contradictions', () => {
    const goal = { choice: 'Mara hides the key', cost: '', result: '' };
    const proof = (text: string) => performedTurns({ text, index: 1, revision: 'r1', offset: 0 }, goal, [{ ...goal, choice: text }], ['Mara']);
    expect(proof('Mara hid the key.')).toHaveLength(1);
    expect(proof('Mara did not hide the key.')).toHaveLength(0);
    expect(proof('Mara planned to hide the key.')).toHaveLength(0);
    expect(proof('Mara sold the key.')).toHaveLength(0);
    expect(directionViolations('End with "The boat was gone."', 'She looked up. The boat was gone.')).toHaveLength(0);
    expect(directionViolations('End with "The boat was gone."', 'The boat was gone. She cried.')).toHaveLength(1);
    expect(directionViolations('Do not mention "Blue Harbor".', 'Blue Harbor.')).toHaveLength(1);
    expect(countIssues([{ fact: 'The door closed.', evidence: 'She opened it.', reason: 'There is no contradiction.', verdict: '矛盾' }],
      'She opened it.', 'The door closed.').counted).toEqual([]);
  });
});
