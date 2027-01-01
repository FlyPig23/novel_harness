import { afterEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { readdir, writeFile } from 'node:fs/promises';
import { Book } from '../src/book.js';
import { startBook, writerModel } from '../src/start.js';
import { cleanup, tempDir } from './helpers/audit-s.js';

afterEach(async () => { vi.unstubAllGlobals(); await cleanup(); });

describe('first run', () => {
  it('chooses a local writer without guessing between multiple installed alternatives', () => {
    expect(writerModel(['nomic-embed-text:latest', 'llama:8b'])).toBe('llama:8b');
    expect(writerModel(['model:cloud', 'embed', 'qwen3-embedding:1b'])).toBeUndefined();
    expect(writerModel(['llama:8b', 'qwen3:8b', 'other:8b'])).toBe('qwen3:8b');
    expect(writerModel(['qwen3:8b', 'qwen3.8-novel:latest'])).toBe('qwen3.8-novel:latest');
    expect(writerModel(['qwen3:4b', 'qwen3:8b'])).toBeUndefined();
    expect(writerModel(['a', 'b'])).toBeUndefined();
  });

  it('uses only the local model list when creating a book and reopens it unchanged', async () => {
    const get = vi.fn(async () => Response.json({ models: [{ name: 'qwen:7b' }, {}] }));
    vi.stubGlobal('fetch', get);
    const book = new Book(join(await tempDir(), 'hello'));
    const cfg = await startBook(book, { language: 'en', title: 'A name' });
    expect(get).toHaveBeenCalledWith(new URL('http://127.0.0.1:11434/api/tags'), expect.objectContaining({ redirect: 'error' }));
    expect(cfg).toMatchObject({ model: 'qwen:7b', language: 'en', title: 'A name' });
    const state = await book.state();
    expect(await startBook(book, { language: 'zh', model: 'unused', title: 'new title' })).toEqual(cfg);
    expect(get).toHaveBeenCalledTimes(1);
    expect(await book.state()).toEqual(state);
  });

  it('uses an optional search model for this session only, including inside write locks', async () => {
    const dir = await tempDir();
    const book = await Book.create(dir, '旧书', { language: 'zh', model: 'old', retrievalModel: 'old-search' });
    const session = new Book(dir, { model: 'draft', retrievalModel: 'lookup' });
    expect(await startBook(session, { language: 'zh' })).toMatchObject({ model: 'draft', retrievalModel: 'lookup' });
    await session.withWriteLock(async locked => {
      expect(await locked.config()).toMatchObject({ model: 'draft', retrievalModel: 'lookup' });
    });
    await session.setLanguage('en');
    expect(await book.config()).toMatchObject({ language: 'en', model: 'old', retrievalModel: 'old-search' });
  });

  it('accepts an explicit model without calling a provider or downloading weights', async () => {
    const get = vi.fn();
    vi.stubGlobal('fetch', get);
    const book = new Book(join(await tempDir(), 'hello'));
    expect(await startBook(book, { language: 'zh', model: 'chosen' })).toMatchObject({ model: 'chosen', language: 'zh' });
    expect(get).not.toHaveBeenCalled();
  });

  it('leaves incomplete folders intact and gives instructions in the chosen language', async () => {
    const get = vi.fn(async () => Response.json({ models: [] }));
    vi.stubGlobal('fetch', get);
    const folder = await tempDir();
    const book = new Book(folder);
    await expect(startBook(book, { language: 'en' })).rejects.toThrow(/ollama list/);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED'); }));
    await expect(startBook(book, { language: 'zh' })).rejects.toThrow(/启动 Ollama/);
    expect(await readdir(folder)).toEqual([]);
    await writeFile(join(folder, 'draft.txt'), 'Do not touch.');
    await expect(startBook(book, { language: 'en', model: 'chosen' })).rejects.toThrow(/empty folder/);
    expect(await readdir(folder)).toEqual(['draft.txt']);
  });
});
