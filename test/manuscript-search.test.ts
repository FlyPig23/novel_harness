import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Book } from '../src/book.js';
import { searchManuscript } from '../src/manuscript-search.js';

let book: Book;
beforeEach(async () => { book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-search-')), '搜原稿'); });
afterEach(async () => { await rm(book.dir, { recursive: true, force: true }); });

async function append(text: string, revision?: string) {
  const state = await book.state();
  const index = state.scenes.length + 1;
  state.scenes.push({ index, source: 'imported', chars: text.length, summary: '', createdAt: '旧版日期', revision });
  await book.commit(text, state);
  await writeFile(book.scenePath(index), text);
}

it('字面查找每个非空段一次，段号和 UTF-16 起点与编辑器一致', async () => {
  const first = '\r\n🌧推门。\r\n\t \r\n　　留下 *? 字样，重复 *?。\r另一段。';
  const long = '😀'.repeat(80) + ' *? ' + '哦'.repeat(100);
  await append(first);
  await append(long, '新版');
  const { matches, truncated } = await searchManuscript(book, ' *? ');
  expect(truncated).toBe(false);
  expect(matches[0]).toEqual({ index: 1, revision: '旧版日期', paragraph: 2, start: first.indexOf('　　'), snippet: '　　留下 *? 字样，重复 *?。' });
  expect(matches[1]).toMatchObject({ index: 2, revision: '新版', paragraph: 1, start: 0 });
  expect(matches[1]!.snippet).toMatch(/^…😀+ \*\? 哦+…$/u);
  expect(matches).toHaveLength(2);
  expect(await searchManuscript(book, ' \t ')).toEqual({ matches: [], truncated: false });
  expect((await searchManuscript(book, '*?')).matches).toHaveLength(2);
});

it('恰好 80 段时完整返回，找到第 81 段才标为截断', async () => {
  await append(Array.from({ length: 80 }, () => '灯塔').join('\n'));
  expect((await searchManuscript(book, '灯')).truncated).toBe(false);
  await append('最后一座灯塔。');
  const result = await searchManuscript(book, '灯');
  expect(result.truncated).toBe(true);
  expect(result.matches).toHaveLength(80);
  expect(result.matches.at(-1)).toMatchObject({ index: 1, paragraph: 80 });
});
