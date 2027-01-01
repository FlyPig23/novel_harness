import { lstat, readFile, rename, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Book, ChangedScene, sceneContentHash } from '../src/book.js';
import { Index, Memory, bigrams, buildQuery, pick, type Candidate } from '../src/retrieve.js';
import { cleanup, tempDir } from './helpers/audit-s.js';
import { longBook } from './helpers/longbook.js';

afterEach(cleanup);

const fixture = async () => {
  const book = await longBook(await tempDir(), 36);
  const state = await book.state();
  const load = () => Memory.load(book, state, { passages: true });
  return { book, state, load };
};

describe('open manuscript index', () => {
  it('reuses a verified snapshot across the write lock but never across book handles', async () => {
    const { book, state, load } = await fixture();
    const first = await load();
    const locked = await book.withWriteLock(async b => Memory.load(b, await b.state(), { passages: true }));
    expect(locked).toBe(first);
    expect(await Memory.load(new Book(book.dir), state, { passages: true })).not.toBe(first);
    state.characters[0]!.aliases = ['金桂'];
    const next = await load();
    expect(next).not.toBe(first);
    expect(first.state.characters[0]!.aliases).toBeUndefined();
    expect(next.characters.items[0]!.line).toContain('金桂');
  });

  it('can alternate discussion and writing, dropping the least recently used view', async () => {
    const { book, state, load } = await fixture();
    const chat = () => Memory.load(book, state, { passages: true, skipText: 'recent', factScenes: true });
    const first = await chat();
    const second = await load();
    expect(second).not.toBe(first);
    expect(await chat()).toBe(first);
    await Memory.load(book, state, { passages: true, skipText: ['opening', 'recent'] });
    expect(await chat()).toBe(first);
    expect(await load()).not.toBe(second);
  });

  it('does not reuse a snapshot after a same-length edit with its mtime restored', async () => {
    const { book, load } = await fixture();
    const first = await load();
    const path = book.scenePath(5);
    const before = await lstat(path);
    const text = await book.sceneText(5);
    expect(text).toContain('4027');
    await writeFile(path, (await readFile(path, 'utf8')).replace('4027', '1936'));
    await utimes(path, before.atime, before.mtime);
    const next = await load();
    expect(next.passages.items.some(p => p.text.includes('1936'))).toBe(true);
    expect(next.passages.items.some(p => p.text.includes('4027'))).toBe(false);
    expect(first.passages.items.some(p => p.text.includes('4027'))).toBe(true);
  });

  it('checks sealed scenes, atomic replacements, removed files and outside links on every reuse', async () => {
    const { book, state, load } = await fixture();
    const target = book.scenePath(5);
    const text = await book.sceneText(5);
    state.scenes[4]!.contentHash = sceneContentHash(text);
    await load();
    await writeFile(target + '.new', text.replace('4027', '7412'));
    await rename(target + '.new', target);
    await expect(load()).rejects.toBeInstanceOf(ChangedScene);
    await unlink(target);
    await expect(load()).rejects.toThrow();
    const other = join(await tempDir(), 'chapter.txt');
    await writeFile(other, text);
    await symlink(other, target);
    await expect(load()).rejects.toThrow();
  });

  it('separates relation notes, historical cutoffs, hidden context and configuration', async () => {
    const { book, state, load } = await fixture();
    const first = await load();
    await book.setControlDoc('relations', '林晚是林晓的姐姐。');
    const updated = await load();
    expect(updated).not.toBe(first);
    expect(updated.relations.items.some(row => row.line.includes('姐姐'))).toBe(true);
    const past = await Memory.load(book, state, { passages: true, passagesBefore: 5, omitAuthored: true });
    expect(past.relations.items.some(row => row.line.includes('姐姐'))).toBe(false);
    expect(past.passages.items.every(p => p.order < 50000)).toBe(true);
    const skipped = await Memory.load(book, state, { passages: true, skipText: await book.sceneText(5) });
    expect(skipped.passages.items.some(p => p.key.startsWith('P5-'))).toBe(false);
    const restored = await load();
    expect(restored.passages.items.some(p => p.key.startsWith('P5-'))).toBe(true);
    await writeFile(book.configPath, JSON.stringify({ ...await book.config(), retrieval: false }));
    const off = await load();
    expect(off.query([{ text: '林晚', weight: 1 }]).size).toBe(0);
    expect(off.passageHints('林晚', [])).toBeUndefined();
  });
});

describe('supporting passages for questions that paraphrase a detail', () => {
  it('keeps a lexical hit first, ahead of weaker associations', () => {
    const rows = ['ink', 'ink pen', 'different'].map((text, i) => ({ key: 'P' + i, order: i, line: text, text }));
    const found = pick(new Index(rows), { max: 12, query: buildQuery([{ text: 'ink pen', weight: 1 }]),
      relatedPassages: [{ key: 'P2', why: 'relevant' }], fill: false });
    expect(found.picks[0]?.key).toBe('P1');
    expect(found.picks.map(h => h.key)).not.toContain('P2');
  });

  it('finds a distinctive detail without promoting it to evidence or guessing a name alone', async () => {
    const { book, state, load } = await fixture();
    const line = '许医生保留了祖传的黄铜怀表。';
    await writeFile(book.scenePath(7), line);
    state.facts.push({ text: line, scene: 7 });
    const mem = await load();
    expect(mem.relatedPassages('许医生')).toEqual([]);
    expect(mem.relatedPassages('许大夫带了什么铜器？')).toContainEqual({ key: 'P7-1', why: 'relevant' });
    state.characters.push({ name: '许文', traits: '', status: '', firstScene: 1, lastScene: 5 });
    expect((await load()).relatedPassages('许大夫带了什么铜器？')).toEqual([]);
    const past = await Memory.load(book, state, { passages: true, passagesBefore: 5 });
    expect(past.relatedPassages('许医生带了什么铜器？').some(p => p.key === 'P7-1')).toBe(false);
  });

  it('never substitutes another paragraph for a broken quote', async () => {
    const { book, state, load } = await fixture();
    const text = '老金在书架上收藏了二十台机械相机';
    await writeFile(book.scenePath(8), text);
    state.facts.push({ text, scene: 8, evidence: '失效的原文。' });
    expect((await load()).relatedPassages('老金有哪些相机？').some(p => p.key === 'P8-1')).toBe(false);
  });
});

describe('inverted BM25 postings', () => {
  it('matches exhaustive scoring, including ties, replaced terms and zero hits', () => {
    const rows: Candidate[] = ['银铃风铃风铃彩虹桥', '彩虹桥白塔', '无关内容', '', '银铃风铃彩虹桥白塔'].map((text, i) =>
      ({ text, key: String(i), order: i, line: text, history: i === 1 ? ['铜铃铜铃'] : [] }));
    const idx = new Index(rows);
    const query = buildQuery([{ text: '彩虹桥 白塔 铜铃 风铃 银铃', weight: 2 }, { text: '风铃', weight: 4 }]);
    const lengths = rows.map(r => bigrams(r.text).length);
    const avg = lengths.reduce((a, b) => a + b) / rows.length;
    const hits = idx.score(query);
    expect(hits).toHaveLength(rows.length);
    rows.forEach((_, i) => {
      const weights = [...query].map(([term, w]) => {
        const tf = rows.map(r => bigrams(r.text).filter(g => g === term).length
          || Number(r.history?.some(s => bigrams(s).includes(term)) ?? false));
        const df = tf.filter(Boolean).length;
        expect(idx.frequency(term)).toBe(df);
        const idf = Math.log(1 + (rows.length - df + 0.5) / (df + 0.5));
        const score = w * idf * 2.2 * tf[i]! / (tf[i]! + 1.2 * (0.25 + 0.75 * lengths[i]! / avg));
        return { term, score };
      }).filter(x => x.score);
      expect(hits[i]!.score).toBeCloseTo(weights.reduce((s, x) => s + x.score, 0), 12);
      expect(hits[i]!.terms).toEqual(weights.sort((a, b) => b.score - a.score).slice(0, 4).map(x => x.term));
    });
  });
});
