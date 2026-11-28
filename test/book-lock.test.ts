import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Book } from '../src/book.js';

let dir: string;
let book: Book;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'nh-lock-'));
  book = await Book.create(join(dir, 'book'), '测试');
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

it('事务内可连续写入，同进程的另一个操作只可写其他书', async () => {
  const other = await Book.create(join(dir, 'other'), '另一本');
  await book.withWriteLock(async (locked) => {
    await locked.setControlDoc('focus', '第一次');
    await locked.withWriteLock((again) => again.setControlDoc('focus', '第二次'));
    await expect(book.setControlDoc('focus', '竞争写入')).rejects.toThrow('这本书正在写入');
    await other.setControlDoc('focus', '另一本仍然可写');
  });
  expect(await book.controlDoc('focus')).toBe('第二次');
  expect(await other.controlDoc('focus')).toBe('另一本仍然可写');
});

it('中断正在导入的子进程后，操作系统会释放写锁', async () => {
  const script = `
    import { Book } from './src/book.ts';
    import { importText } from './src/pipeline.ts';
    const llm = { calls: [], json: async () => {
      process.send('extracting');
      await new Promise(() => setInterval(() => {}, 60_000));
    }};
    await importText(new Book(process.argv[1]), llm, '他把信放进口袋。');
  `;
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', script, book.dir], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const exit = once(child, 'exit');
  try {
    const first = await Promise.race([once(child, 'message'), exit]);
    expect(first[0]).toBe('extracting');
    await expect(book.undo()).rejects.toThrow('这本书正在写入');
  } finally {
    child.kill('SIGKILL');
    await exit;
  }
  await book.setControlDoc('focus', '继续写');
  expect(await book.controlDoc('focus')).toBe('继续写');
  expect((await book.state()).scenes).toHaveLength(0);
});

it('同一秒的两次撤回会留下各自的原稿和运行记录', async () => {
  vi.setSystemTime(new Date('2026-11-26T12:00:00Z'));
  const state = await book.state();
  state.scenes = [{ index: 1, source: 'generated', chars: 2, summary: '初稿', createdAt: new Date().toISOString() }];
  await book.commit('初稿', state);
  const firstRun = await book.newRunDir('scene-0001');
  const first = await book.undo();
  await book.commit('再稿', state);
  const secondRun = await book.newRunDir('scene-0001');
  const second = await book.undo();
  expect(secondRun).not.toBe(firstRun);
  expect(await readFile(first.trashed, 'utf8')).toBe('初稿\n');
  expect(await readFile(second.trashed, 'utf8')).toBe('再稿\n');
});
