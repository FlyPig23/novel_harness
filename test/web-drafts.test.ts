import { randomUUID } from 'node:crypto';
import { access, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { Book } from '../src/book.js';
import { serve } from '../src/server.js';

class MemoryStorage {
  data = new Map<string, string>();
  get length() { return this.data.size; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  getItem(key: string) { return this.data.get(key) ?? null; }
  setItem(key: string, value: string) { this.data.set(key, value); }
  removeItem(key: string) { this.data.delete(key); }
}

const page = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');
const storeScript = page.match(/<script id="draft-storage">([\s\S]*?)<\/script>/)![1];
function openEditor(bookId: string, sessionStorage: MemoryStorage, localStorage: MemoryStorage) {
  const window = { sessionStorage, localStorage };
  return runInNewContext(storeScript + '\nnew DraftStore(bookId);', {
    ...window, window, bookId, crypto: { randomUUID },
  });
}

describe('网页未提交的原稿', () => {
  it('两个标签页的文字和要求分别刷新恢复，提交只清对应版本', () => {
    const local = new MemoryStorage();
    const a = new MemoryStorage(), b = new MemoryStorage();
    const first = openEditor('book', a, local), second = openEditor('book', b, local);
    first.save('第一份', '缩短');
    const submitted = first.current;
    second.save('第一份', '缩短'); // 即使两份内容完全相同，也应分别保存
    first.save('下一场', '写对话');
    first.clear(submitted);
    expect(openEditor('book', a, local).current).toMatchObject({ draft: '下一场', note: '写对话' });
    expect(openEditor('book', b, local).current).toMatchObject({ draft: '第一份', note: '缩短' });
    second.clear(second.current);
    expect(openEditor('book', b, local).current).toBeNull();
    const fresh = openEditor('book', new MemoryStorage(), local);
    expect(fresh.current).toBeNull();
    expect(fresh.backups()).toMatchObject([{ draft: '下一场', note: '写对话' }]);
  });

  it('复制标签页或手动恢复同一份备份以后可以分别编辑，旧书名缓存须手动选书', () => {
    const local = new MemoryStorage(), originalSession = new MemoryStorage();
    local.setItem('nh-draft:untitled', '来自旧版本');
    const original = openEditor('书甲', originalSession, local);
    expect(original.current).toBeNull();
    original.save('起点', '');
    const clonedSession = new MemoryStorage();
    clonedSession.data = new Map(originalSession.data);
    const duplicate = openEditor('书甲', clonedSession, local);
    original.save('原标签继续', '');
    duplicate.save('复制页另写', '换人称');
    const fresh = openEditor('书甲', new MemoryStorage(), local);
    expect(fresh.backups()).toHaveLength(2);
    fresh.recover(duplicate.current);
    expect(fresh.current.note).toBe('换人称');
    original.clear(original.current);
    expect(fresh.backups()).toMatchObject([{ draft: '复制页另写' }]);
    const otherBook = openEditor('书乙', clonedSession, local);
    expect(otherBook.current).toBeNull();
    expect(otherBook.backups()).toEqual([]);
    expect(local.getItem('nh-draft:untitled')).toBe('来自旧版本');
  });

  it('目录别名指向同一本书，同名的两本书有不同标识，旧页面不能把原稿提交进另一本书', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nh-web-draft-books-'));
    const servers = [];
    try {
      const a = await Book.create(join(dir, 'a'), 'untitled');
      const b = await Book.create(join(dir, 'b'), 'untitled');
      await symlink(a.dir, join(dir, 'alias'), 'dir');
      for (const book of [a, b, new Book(join(dir, 'alias'))]) {
        servers.push(await serve(book, { port: 0, makeLlm: async () => { throw new Error('不应调用模型'); } }));
      }
      const ids = await Promise.all(servers.map(async ({ url }) => (await (await fetch(url + 'api/book')).json()).bookId));
      expect(ids[0]).toMatch(/^[a-f0-9]{64}$/);
      expect(ids[2]).toBe(ids[0]);
      expect(ids[1]).not.toBe(ids[0]);
      const response = await fetch(servers[1].url + 'api/act', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ bookId: ids[0], input: '/keep', draft: '只给第一本书。' }),
      });
      expect(response.status).toBe(409);
      expect((await b.state()).scenes).toHaveLength(0);
    } finally {
      for (const { server } of servers) server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('不分大小写的文件系统上，同一本书的路径换一种大小写写法，标识不变，旧页面照常能保存', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nh-web-draft-case-'));
    const servers = [];
    try {
      const typed = join(dir, 'My-Book');
      const retyped = join(dir, 'my-book');
      const book = await Book.create(typed, '灯塔');
      // 分大小写的文件系统上第二种写法是另一个（不存在的）文件夹，这条不适用
      if (!(await access(join(retyped, 'book.json')).then(() => true, () => false))) return;
      for (const b of [book, new Book(retyped)]) {
        servers.push(await serve(b, { port: 0, makeLlm: async () => { throw new Error('不应调用模型'); } }));
      }
      const ids = await Promise.all(servers.map(async ({ url }) => (await (await fetch(url + 'api/book')).json()).bookId));
      expect(ids[1]).toBe(ids[0]);
      // 重启前打开的页面带着原来的标识来保存：是同一本书，不能当成“另一本书”拒绝
      const response = await fetch(servers[1].url + 'api/doc', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-nh-book': ids[0] },
        body: JSON.stringify({ which: 'focus', text: '接下来写码头。', base: '' }),
      });
      expect(response.status).toBe(200);
      expect(await book.controlDoc('focus')).toBe('接下来写码头。');
    } finally {
      for (const { server } of servers) server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('对照原稿保留两边的首尾空白，以及改段后留下的缩进和空行', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nh-web-draft-diff-'));
    let server;
    try {
      const book = await Book.create(dir, '原稿对照');
      const original = '\r\n　旧句。\t\r\n';
      const edited = '\n　新句。  \n';
      const draft = await book.saveDraft(1, original);
      const state = await book.state();
      state.scenes.push({ index: 1, source: 'generated', chars: 3, summary: '新句。', createdAt: 'today', assist: { mode: 'polish', draft } });
      await book.commit('新句。', state);
      await writeFile(book.scenePath(1), edited + '\n');
      const started = await serve(book, { port: 0, makeLlm: async () => { throw new Error('不应调用模型'); } });
      server = started.server;
      const result = await (await fetch(started.url + 'api/scenes/1')).json();
      expect(result.draft).toBe(original);
      const diff: { type: string; text: string }[] = result.diff;
      expect(diff.filter((op) => op.type !== 'ins').map((op) => op.text).join('')).toBe(original);
      expect(diff.filter((op) => op.type !== 'del').map((op) => op.text).join('')).toBe(edited);
    } finally {
      server?.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
