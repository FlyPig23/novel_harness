import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Book, type State } from '../src/book.js';

let dir: string;
let book: Book;
let state: State;
const old = ['  门开了。\r\n', '\t风从门外吹进来。', '信还在桌上。\r\n\r\n'];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'nh-manuscript-'));
  book = await Book.create(dir, '原稿');
  state = await book.state();
  for (const [k, text] of old.entries()) {
    state.scenes.push({ index: k + 1, chars: text.length, summary: text.trim(), source: 'imported', createdAt: '2026-01-01' });
    await book.commit(text, state);
    await writeFile(book.scenePath(k + 1), text, 'utf8');
  }
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
const savedArchives = async () => (await readdir(join(dir, 'trash'))).filter((name) => name.startsWith('manuscript-'));

it('只替换指定的文件，保留原稿字节、未改正文及快照', async () => {
  const originalState = await readFile(book.statePath);
  const untouched = await Promise.all([book.scenePath(1), book.scenePath(3), book.historyPath(2)].map((p) => stat(p)));
  const history = await readFile(book.historyPath(3));
  const revised = '\t风从窗外吹进来。\r\n  下一段没有句号  ';
  const next = structuredClone(state);
  next.scenes[1]!.summary = '窗外的风';
  const snapshot = { ...next, scenes: next.scenes.slice(0, 2) };
  await book.replaceManuscript({ scenes: new Map([[2, revised]]), history: new Map([[3, snapshot]]), state: next });
  expect(await book.sceneText(2)).toBe(revised);
  expect(await book.state()).toEqual(next);
  expect(JSON.parse(await readFile(book.historyPath(3), 'utf8'))).toEqual(snapshot);
  const current = await Promise.all([book.scenePath(1), book.scenePath(3), book.historyPath(2)].map((p) => stat(p)));
  expect(current.map((s) => [s.ino, s.mtimeMs])).toEqual(untouched.map((s) => [s.ino, s.mtimeMs]));
  const [name] = await savedArchives();
  const archive = join(dir, 'trash', name!);
  expect(await readFile(join(archive, 'scenes/0002.txt'), 'utf8')).toBe(old[1]);
  expect(await readFile(join(archive, 'history/0003.json'))).toEqual(history);
  expect(await readFile(join(archive, 'state.json'))).toEqual(originalState);
  expect(await readdir(join(archive, 'scenes'))).toEqual(['0002.txt']);
  await book.undo();
  expect(await book.state()).toEqual(snapshot);
});

it('截尾归档每一场，以原始字节保存旧稿并兼容没有快照的旧书', async () => {
  await rm(book.historyPath(2));
  const next = { ...state, scenes: state.scenes.slice(0, 1) };
  await book.replaceManuscript({
    scenes: new Map([[2, null], [3, null]]), history: new Map([[2, null], [3, null]]), state: next,
  });
  expect(await book.state()).toEqual(next);
  expect(await readdir(join(dir, 'scenes'))).toEqual(['0001.txt']);
  expect(await readdir(join(dir, 'history'))).toEqual(['0001.json']);
  const [name] = await savedArchives();
  expect(await readFile(join(dir, 'trash', name!, 'scenes/0003.txt'), 'utf8')).toBe(old[2]);
});

it('后一个文件发布失败时撤销已写的正文及新创建的快照', async () => {
  const original = await readFile(book.statePath);
  await rm(book.historyPath(1));
  await mkdir(book.historyPath(2) + `.${process.pid}.tmp`);
  await expect(book.replaceManuscript({
    scenes: new Map([[1, '改过的开头']]),
    history: new Map([[1, state], [2, state]]), state,
  })).rejects.toThrow();
  expect(await readFile(book.statePath)).toEqual(original);
  expect(await book.sceneText(1)).toBe(old[0]);
  await expect(stat(book.historyPath(1))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('发布中阻止并发读取和写入，杀掉进程后第一次读取恢复原稿', async () => {
  const script = `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import { join } from 'node:path';
    const dir = process.argv[1];
    const rename = fs.rename;
    fs.rename = async (from, to) => {
      await rename(from, to);
      if (to === join(dir, 'scenes/0001.txt')) {
        process.send('first-scene-written');
        await new Promise(() => setInterval(() => {}, 60_000));
      }
    };
    syncBuiltinESMExports();
    const { Book } = await import('./src/book.ts');
    const book = new Book(dir);
    const state = await book.state();
    state.scenes[0].summary = '尚未发布';
    await book.replaceManuscript({scenes: new Map([[1, '部分发布'], [2, '第二场']]), history: new Map(), state});
  `;
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', script, dir], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const exit = once(child, 'exit');
  try {
    expect((await Promise.race([once(child, 'message'), exit]))[0]).toBe('first-scene-written');
    expect(await readFile(book.scenePath(1), 'utf8')).toBe('部分发布');
    await expect(book.state()).rejects.toMatchObject({ status: 409 });
    await expect(book.undo()).rejects.toMatchObject({ status: 409 });
  } finally {
    child.kill('SIGKILL');
    await exit;
  }
  expect(await new Book(dir).sceneText(1)).toBe(old[0]);
  expect(await book.sceneText(2)).toBe(old[1]);
  expect(await book.state()).toEqual(state);
  expect((await book.undo()).index).toBe(3);
});

it('读取多份文件时遇到改稿提交，按同一个新版本重新读取', async () => {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let calls = 0;
  const reading = book.readConsistent(async () => {
    const first = await book.sceneText(1);
    if (++calls === 1) {
      started.resolve();
      await resume.promise;
    }
    return [first, await book.sceneText(2)];
  });
  try {
    await started.promise;
    await book.replaceManuscript({ scenes: new Map([[1, '一'], [2, '二']]), history: new Map(), state });
  } finally {
    resume.resolve();
  }
  expect(await reading).toEqual(['一', '二']);
  expect(calls).toBe(2);
});
