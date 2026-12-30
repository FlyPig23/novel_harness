import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Book, type Language } from '../src/book.js';
import { diagnostic, withDiagnostics } from '../src/diagnostics.js';
import { Llm, LlmError } from '../src/llm.js';
import { requestedLorePairs } from '../src/lore.js';
import { hasMetaText } from '../src/metrics.js';
import { serve } from '../src/server.js';
import { parseRange } from '../src/session.js';
import { runCli } from './helpers/audit-p.js';
import { bookWith, cleanup, fake, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);

const noHan = (text: string) => expect(text).not.toMatch(/\p{Script=Han}/u);

async function editor(book: Book, test: (url: string) => Promise<void>) {
  const { server, url } = await serve(book, { port: 0, makeLlm: async () => fake() });
  try { await test(url); }
  finally { server.closeAllConnections(); server.close(); }
}

function api(url: string, path: string, lang?: Language, body?: string) {
  return fetch(url + 'api/' + path, {
    headers: { 'content-type': 'application/json', ...(lang ? { 'X-NH-UI-Language': lang } : {}) },
    ...(body === undefined ? {} : { method: 'POST', body }),
  });
}
async function act(url: string, input: string, lang: Language) {
  const response = await api(url, 'act', lang, JSON.stringify({ input }));
  return (await response.text()).trim().split('\n').map((line) => JSON.parse(line));
}

describe('Localized errors without altering author content', () => {
  it('keeps parallel tabs independent even with broken JSON and removes local paths from both variants', async () => {
    const book = await Book.create(await tempDir(), 'Ferry', { language: 'en' });
    await writeFile(book.configPath, '{"title":"Ferry","language":"en",');
    await editor(book, async (url) => {
      const results = await Promise.all((['zh', 'en', undefined] as const).map(async (lang) => {
        const response = await api(url, 'book', lang);
        expect(response.status).toBe(500);
        return response.json();
      }));
      const [zh, en, fallback] = results;
      expect(zh.error).toContain('不是合法的 JSON');
      expect(en.error).toContain('Invalid JSON');
      expect(en.i18n).toEqual(zh.i18n);
      expect(en.i18n.en.error).toBe(en.error);
      expect(en.i18n.zh.error).toBe(zh.error);
      expect(fallback).toEqual({ error: en.error });
      noHan(en.error);
      expect(JSON.stringify(results)).not.toContain(book.dir);
    });
  });

  it('returns bilingual HTTP errors and stream events, with untouched titles, search results and literal document text', async () => {
    const book = await bookWith(1);
    const original = '当前重点已更新，之后每一场都会参考。';
    await book.setControlDoc('intent', original);
    await book.setControlDoc('lore', '## Broken\nTriggers: bell');
    await editor(book, async (url) => {
      for (const [route, body] of [
        ['act', '{'], ['act', '[]'], ['act', '{"input":"/bad-command"}'], ['language', '{}'],
        ['scenes/1/paragraph', '{"revision":"rev-1"}'], ['removed', '{}'], ['accept', '{}'],
        ['act', '{"input":"/polish"}'], ['act', '{"input":"/find"}'], ['act', '{"input":"/genre-check 2-1"}'],
      ] as const) {
        const response = await api(url, route, 'en', body);
        expect(response.status).toBe(400);
        const data = await response.json();
        noHan(data.error);
        expect(data.error).toBe(data.i18n.en.error);
        expect(data.i18n.zh.error).toMatch(/\p{Script=Han}/u);
      }
      const state = await (await api(url, 'book', 'en')).json();
      expect(state.intent).toBe(original);
      expect(state.language).toBe('zh');
      expect(state.loreInfo.problems[0]).toContain('description');
      const conflict = await api(url, 'doc', 'en', JSON.stringify({ which: 'intent', text: 'new', base: 'stale' }));
      expect(conflict.status).toBe(409);
      const data = await conflict.json();
      expect(data.current).toBe(original);
      noHan(data.error);
      const status = await act(url, '/status', 'en');
      expect(status[0].label).toBe('Book status');
      expect(status[1].text).toContain('Cast');
      expect(status[1].text).toContain(state.title);
      expect(status[1].text).toContain('Glossary');
      expect(status[1].i18n.zh.text).toContain('人物关系');
      const records = await act(url, '/find scene 1', 'en');
      expect(records[1].text).toContain('Fact, scene 1');
      expect(records[1].text).toContain(state.state.facts[0].text);
      expect((await api(url, 'scenes/1', 'en')).status).toBe(200);
      expect((await (await api(url, 'scenes/1', 'en')).json()).rawText.trim()).toBe((await book.sceneText(1)).trim());
    });
  });

  it('can display Chinese diagnostics for English books without changing their writing language', async () => {
    const book = await Book.create(await tempDir(), 'Ferry', { language: 'en' });
    await editor(book, async (url) => {
      for (const command of ['/undo', '/genre-check', '/rewrite']) {
        const stream = await act(url, command, 'zh');
        const e = stream.at(-1);
        expect(e.type).toBe('error');
        expect(e.message).toMatch(/\p{Script=Han}/u);
        noHan(e.i18n.en.message);
        expect(e.i18n.zh.message).toBe(e.message);
      }
    });
    expect((await book.config()).language).toBe('en');
  });

  it('keeps review failures readable in both languages across a page refresh', async () => {
    const book = await bookWith(1);
    await book.setControlDoc('genre', 'Mystery.');
    await book.setLanguage('en');
    const llm = fake();
    llm.json = async () => { throw new LlmError(diagnostic('超时了', 'Timed out.')); };
    const { url, server } = await serve(book, { port: 0, makeLlm: async () => llm });
    try {
      const events = await act(url, '/genre-check', 'zh');
      const progress = events.find((e) => e.type === 'step' && e.text.includes('超时了'));
      expect(progress.i18n.en.text).toContain('Timed out.');
      noHan(progress.i18n.en.text);
      for (const lang of ['zh', 'en'] as const) {
        const current = await (await api(url, 'book', lang)).json();
        expect(current.genreCheck.scenes[0].error).toBe(lang === 'zh' ? '超时了' : 'Timed out.');
      }
    } finally { server.closeAllConnections(); server.close(); }
  });

  it('localizes model configuration errors without losing the class or exposing credentials', async () => {
    const book = await Book.create(await tempDir(), 'Ferry', { language: 'en' });
    const config = { ...await book.config(), baseUrl: 'file:///tmp' };
    expect(() => Llm.fromConfig(config)).toThrow(LlmError);
    expect(() => Llm.fromConfig(config)).toThrow(/must start with http/);
    expect(() => withDiagnostics('zh', () => Llm.fromConfig(config))).toThrow(/只能是/);
    const endpoint = 'https://remote.example.invalid/v1';
    const remote = { ...config, baseUrl: endpoint, apiKeyEnv: 'NH_BOOK_PARITY_TEST_KEY' };
    expect(() => Llm.fromConfig(remote)).toThrow(/NH_ALLOW_REMOTE/);
  });

  it('keeps repair instructions, chat encoding errors, invalid eval flags and repetition reports in English', async () => {
    const dir = await tempDir();
    const book = await Book.create(dir, 'River', { language: 'en' });
    const draft = join(dir, 'draft.txt');
    await writeFile(draft, 'A gull crossed the bay. A gull crossed the bay.');
    const text = await runCli(['check', draft, '--language', 'en']);
    expect(text.status).toBe(0);
    expect(text.stderr).toContain('repetition');
    noHan(text.stderr);
    const chat = await runCli(['chat', dir, '--encoding', 'invalid-encoding'], { input: `/polish ${draft}\n` });
    expect(chat.stderr).toContain('restart with bin/nh chat');
    noHan(chat.stderr);
    noHan((await runCli(['next', dir, '--help'])).stderr);
    const before = await readFile(book.configPath, 'utf8');
    for (const args of [
      ['eval', dir, '--language', 'en'], ['eval', dir, '--language', 'en', '--seed', draft, '--facts', draft, '-r', '0'],
      ['next', dir, '--wordz', '100'], ['next', dir, '-n'], ['status', dir, '--language', 'zh'], ['undo', dir], ['import', dir, draft, '--encoding', 'invalid-encoding'],
    ]) {
      const r = await runCli(args);
      expect(r.status, args.join(' ')).toBe(1);
      noHan(r.stderr);
    }
    expect(await readFile(book.configPath, 'utf8')).toBe(before);
    await writeFile(book.configPath, JSON.stringify({ ...JSON.parse(before), maxRetries: -1 }));
    const config = await runCli(['status', dir]);
    expect(config.status).toBe(1);
    expect(config.stderr).toContain('maxRetries');
    noHan(config.stderr);
  }, 30_000);
});

describe('English glossary rules and measurements', () => {
  const entries = [{ name: 'Lantern', triggers: ['lantern'], text: 'A light.', avoid: ['silk'] }];
  it.each(['Never use silk with the lantern.', 'Do not combine the lantern and silk.',
    'The lantern, silk, never together.', 'Keep silk away from the lantern.', 'Use a silk lantern. Do not put silk near the lantern.'])(
    'respects an explicit prohibition even when both words appear in the draft (%s)', (direction) => {
      expect(requestedLorePairs(entries, direction, 'A silk lantern.')).toEqual([]);
    });
  it('distinguishes positive directions from unrelated warnings and quoted dialogue', () => {
    expect(requestedLorePairs(entries, 'A silk lantern. Avoid long sentences.')).toHaveLength(1);
    expect(requestedLorePairs(entries, '', '“Do not touch the silk lantern.”')).toHaveLength(1);
    expect(requestedLorePairs(entries, 'The lantern flickered. She unfolded the silk.')).toEqual([]);
  });
  it('counts English boilerplate only in the intended contexts', () => {
    expect(hasMetaText('Sure! Here is the next scene:\nA gull cried.')).toBe(true);
    expect(hasMetaText('A gull cried.\n(Word count: 123)')).toBe(true);
    expect(hasMetaText('“Here is the next scene,” he told the stage manager.')).toBe(false);
    expect(hasMetaText('They argued about the word count until dawn.')).toBe(false);
    expect(parseRange('scenes 3 through 6')).toEqual({ type: 'genreCheck', from: 3, to: 6 });
  });
});
