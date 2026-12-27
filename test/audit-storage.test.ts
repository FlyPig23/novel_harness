/** 审查后补的回归测试：书的存储（book.ts、manuscript-storage.ts、context.ts）。每一组对应审查清单里的一条或几条。 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { chmod, mkdir, open, readFile, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Book, ConfigSchema, DEFAULT_CONFIG, writeAtomic, type Config } from '../src/book.js';
import { loadPrompt } from '../src/context.js';
import { publishManuscript } from '../src/manuscript-storage.js';
import { bookWith, captureStderr, cleanup, listing, sceneBody, tempDir } from './helpers/audit-s.js';

const MARK = '.nh-rewrite.json';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
afterEach(cleanup);

/** 和某一场有关的三份文件，用来逐字节对比 */
const filesOf = async (book: Book, i: number) => ({
  state: await readFile(book.statePath, 'utf8'),
  text: await readFile(book.scenePath(i), 'utf8'),
  history: await readFile(book.historyPath(i), 'utf8'),
});

/** 重新打开这本书，做一个要加写锁的操作；返回恢复时写到 stderr 的话 */
async function reopen(dir: string, work: (b: Book) => Promise<unknown> = async () => {}): Promise<string> {
  const err = captureStderr();
  try {
    await new Book(dir).withWriteLock(work);
  } finally {
    err.restore();
  }
  return err.text();
}

describe('重写途中进程没了：下次拿到写锁时把那一场放回去（#19、#61、#88）', () => {
  it('撤回已完成、新稿还没提交：最后一场、状态、撤回记录都回来，trash/ 里的备份清掉，标记删掉', async () => {
    const book = await bookWith(3);
    const before = await filesOf(book, 3);
    const undone = await book.undo({ rewriting: true });
    expect(undone.index).toBe(3);

    // 这时进程没了：书停在“第 3 场已撤回”，根目录留着标记
    const mark = JSON.parse(await readFile(join(book.dir, MARK), 'utf8'));
    expect(mark).toMatchObject({
      index: 3, trashed: basename(undone.trashed), backups: undone.backups.map((b) => basename(b)), after: sha(undone.after),
    });
    // 只读不放回：重写进行中别的进程读到的也是少一场的书
    expect((await new Book(book.dir).state()).scenes.map((s) => s.index)).toEqual([1, 2]);
    expect(await listing(book.dir)).toContain(MARK);

    const said = await reopen(book.dir);
    expect(said).toContain('上次重写没有写完，已把第 3 场原样放回');
    expect(await filesOf(book, 3)).toEqual(before);
    expect(await listing(join(book.dir, 'trash'))).toEqual([]);
    expect(await listing(book.dir)).not.toContain(MARK);
    expect(await book.orphanScenes(await book.state())).toEqual([]);
    // 放回去以后是一本正常的书：再打开不会再说一遍，也还能照常撤回
    expect(await reopen(book.dir)).toBe('');
    expect((await book.undo()).index).toBe(3);
  });

  it('普通撤回不写标记：重新打开以后还是撤回后的样子', async () => {
    const book = await bookWith(2);
    const undone = await book.undo();
    expect(await listing(book.dir)).not.toContain(MARK);
    expect(await reopen(book.dir)).toBe('');
    expect(await readFile(book.statePath, 'utf8')).toBe(undone.after);
    expect((await listing(join(book.dir, 'trash'))).map((f) => f.replace(/^\d{8}T\d{6}-/, ''))).toEqual(['0002.history.json', '0002.state.json', '0002.txt']);
  });

  it('同一把锁里再加锁不触发放回：重写自己不会把刚撤回的一场放回去', async () => {
    const book = await bookWith(2);
    await book.withWriteLock(async (locked) => {
      await locked.undo({ rewriting: true });
      await locked.setControlDoc('focus', '重写时也会改别的文件');
      await locked.withWriteLock(async (again) => {
        expect((await again.state()).scenes.map((s) => s.index)).toEqual([1]);
      });
      expect(await listing(book.dir)).toContain(MARK);
    });
  });

  it('新的一场已经提交、标记还没删：留着新稿，只删标记，旧稿不放回来', async () => {
    const book = await bookWith(2);
    await book.withWriteLock(async (locked) => {
      await locked.undo({ rewriting: true });
      const s = await locked.state();
      await locked.commit('重写出来的第二场。', {
        ...s, scenes: [...s.scenes, { index: 2, source: 'generated', chars: 9, summary: '重写的第二场', createdAt: '2026-12-09T00:00:00Z' }],
      });
    });
    const committed = await filesOf(book, 2);
    expect(await listing(book.dir)).toContain(MARK);

    expect(await reopen(book.dir)).toBe('');
    expect(await filesOf(book, 2)).toEqual(committed);
    expect(committed.text).toBe('重写出来的第二场。\n');
    expect(await listing(book.dir)).not.toContain(MARK);
    // 旧稿和撤回时的两份备份照旧留在 trash/
    expect((await listing(join(book.dir, 'trash'))).map((f) => f.replace(/^\d{8}T\d{6}-/, ''))).toEqual(['0002.history.json', '0002.state.json', '0002.txt']);
  });

  it('撤回以后书又被改过（状态不是撤回时写下的那份）：不往回放，只删标记', async () => {
    const book = await bookWith(2);
    let after = '';
    await book.withWriteLock(async (locked) => {
      await locked.undo({ rewriting: true });
      const next = await locked.updateState((s) => ({ ...s, nextHookId: s.nextHookId + 5 }));
      after = JSON.stringify(next, null, 2) + '\n';
    });
    expect(await reopen(book.dir)).toBe('');
    expect(await readFile(book.statePath, 'utf8')).toBe(after);
    expect(await listing(book.dir)).not.toContain(MARK);
    expect(await listing(join(book.dir, 'scenes'))).toEqual(['0001.txt']);
  });

  it('正文还在 scenes/ 里、状态已经是撤回后的（撤回或放回做到一半）：只把状态写回去', async () => {
    const book = await bookWith(3);
    const before = await filesOf(book, 3);
    await book.withWriteLock(async (locked) => {
      const u = await locked.undo({ rewriting: true });
      // 和 restore 的前两步一样：撤回记录放回去、正文挪回 scenes/，然后进程没了
      await mkdir(join(book.dir, 'history'), { recursive: true });
      await writeFile(book.historyPath(3), u.snapshot, 'utf8');
      await rename(u.trashed, book.scenePath(3));
    });
    expect(await book.orphanScenes(await book.state())).toEqual(['0003.txt']);

    expect(await reopen(book.dir)).toContain('已把第 3 场原样放回');
    expect(await filesOf(book, 3)).toEqual(before);
    expect(await book.orphanScenes(await book.state())).toEqual([]);
    expect(await listing(join(book.dir, 'trash'))).toEqual([]);
    expect(await listing(book.dir)).not.toContain(MARK);
  });

  it('scenes/ 里那份不是被撤回的原稿（原稿不在 trash/ 了，位置上是没存完的新稿）：不把旧状态套上去', async () => {
    const book = await bookWith(2);
    let after = '';
    await book.withWriteLock(async (locked) => {
      const u = await locked.undo({ rewriting: true });
      after = u.after;
      await rm(u.trashed);
      // 新稿提交到一半：撤回记录和正文写了，状态还没写。没删过东西的书，这份撤回记录和原来的一字不差
      await mkdir(join(book.dir, 'history'), { recursive: true });
      await writeFile(book.historyPath(2), u.snapshot, 'utf8');
      await writeFile(book.scenePath(2), '没存完的新稿。\n', 'utf8');
    });
    const said = await reopen(book.dir);
    expect(said).toContain('第 2 场');
    expect(said).not.toContain('原样放回');
    expect(await readFile(book.statePath, 'utf8')).toBe(after);
    expect(await readFile(book.scenePath(2), 'utf8')).toBe('没存完的新稿。\n');
    expect(await listing(book.dir)).not.toContain(MARK);
  });

  it('新稿存到一半（正文写了、状态没写）：新稿挪成 .failed.txt，原来的一场放回去', async () => {
    const book = await bookWith(2);
    const before = await filesOf(book, 2);
    await book.withWriteLock(async (locked) => {
      const u = await locked.undo({ rewriting: true });
      await mkdir(join(book.dir, 'history'), { recursive: true });
      await writeFile(book.historyPath(2), u.after, 'utf8');
      await writeFile(book.scenePath(2), '没存完的新稿。\n', 'utf8');
    });
    const said = await reopen(book.dir);
    expect(said).toContain('已把第 2 场原样放回');
    expect(said).toMatch(/没存完的新稿移到了 trash\/\S+-0002\.failed\.txt/);
    expect(await filesOf(book, 2)).toEqual(before);
    const trash = await listing(join(book.dir, 'trash'));
    expect(trash.map((f) => f.replace(/^\d{8}T\d{6}-/, ''))).toEqual(['0002.failed.txt']);
    expect(await readFile(join(book.dir, 'trash', trash[0]!), 'utf8')).toBe('没存完的新稿。\n');
  });

  it('标记里的文件名带 ../：不读、不动书外的文件，书不变，标记删掉', async () => {
    const root = await tempDir();
    const book = await bookWith(2, join(root, 'book'));
    const outside = join(root, 'outside');
    await mkdir(outside);
    let after = '';
    await book.withWriteLock(async (locked) => {
      const u = await locked.undo({ rewriting: true });
      after = u.after;
      const mark = JSON.parse(await readFile(join(book.dir, MARK), 'utf8'));
      // 把三份文件挪到书外面，标记改成指向它们：照着标记拼路径的话，会把书外的文件读进来、挪进书里。
      // 标记别的内容都是对的（原样留着），只有文件名被改过
      await rename(u.trashed, join(outside, 'x.txt'));
      await rename(u.backups[0]!, join(outside, 'x.state.json'));
      await rename(u.backups[1]!, join(outside, 'x.history.json'));
      await writeFile(join(book.dir, MARK), JSON.stringify({
        ...mark, trashed: '../../outside/x.txt', backups: ['../../outside/x.state.json', '../../outside/x.history.json'],
      }), 'utf8');
    });
    const said = await reopen(book.dir);
    expect(said).toContain(`${MARK} 的内容不对`);
    expect(await readFile(book.statePath, 'utf8')).toBe(after);
    expect(await listing(join(book.dir, 'scenes'))).toEqual(['0001.txt']);
    expect(await listing(outside)).toEqual(['x.history.json', 'x.state.json', 'x.txt']);
    expect(await listing(book.dir)).not.toContain(MARK);
  });

  it('标记里的文件名只认固定的样子：带目录、带别的后缀、多一个点的都不照做', async () => {
    const book = await bookWith(2);
    const u = await book.undo({ rewriting: true });
    const mark = JSON.parse(await readFile(join(book.dir, MARK), 'utf8'));
    // 内容不对的标记什么都不会动，所以同一本书可以一种一种地试
    for (const change of [
      { trashed: 'sub/x.txt' }, { trashed: 'x.state.json' }, { trashed: '.txt' }, { trashed: 'a.b.txt' },
      { backups: ['x.txt', 'x.history.json'] }, { backups: ['x.state.json', '../x.history.json'] }, { backups: ['x.state.json'] },
      { after: 'zz' }, { text: '' }, { index: 0 }, { index: '2' },
    ]) {
      await writeFile(join(book.dir, MARK), JSON.stringify({ ...mark, ...change }), 'utf8');
      expect(await reopen(book.dir), JSON.stringify(change)).toContain(`${MARK} 的内容不对`);
      expect(await readFile(book.statePath, 'utf8')).toBe(u.after);
      expect(await readFile(u.trashed, 'utf8')).toBe(sceneBody(2) + '\n');
      expect(await listing(book.dir)).not.toContain(MARK);
    }
    // 原样的标记是有效的：换回去，那一场照常放回（上面那些不是因为别的原因才不照做）
    await writeFile(join(book.dir, MARK), JSON.stringify(mark), 'utf8');
    expect(await reopen(book.dir)).toContain('已把第 2 场原样放回');
    expect(await readFile(book.statePath, 'utf8')).toBe(u.before);
  });

  it('trash/ 里的备份是指到书外的符号链接（别人给的书里做了手脚）：不读书外的文件，书不变', async () => {
    const root = await tempDir();
    const book = await bookWith(2, join(root, 'book'));
    const outside = join(root, 'outside');
    await mkdir(outside);
    const u = await book.undo({ rewriting: true });
    // 文件名、标记都是对的，只是两份备份被换成了指向书外同样内容的链接
    for (const backup of u.backups) {
      await rename(backup, join(outside, basename(backup)));
      await symlink(join(outside, basename(backup)), backup);
    }
    const said = await reopen(book.dir);
    expect(said).toContain('上次重写第 2 场没有写完，撤回时留的备份指向书的文件夹以外，没有自动放回，书没有改动');
    expect(await readFile(book.statePath, 'utf8')).toBe(u.after);
    expect(await listing(join(book.dir, 'scenes'))).toEqual(['0001.txt']);
    expect(await readFile(u.trashed, 'utf8')).toBe(sceneBody(2) + '\n');
    expect(await listing(outside)).toEqual(u.backups.map((b) => basename(b)).sort());
    expect(await listing(book.dir)).not.toContain(MARK);
  });

  it('trash/ 里的正文是指到书外的符号链接：不把它挪进 scenes/，书不变', async () => {
    const root = await tempDir();
    const book = await bookWith(2, join(root, 'book'));
    const secret = join(root, 'id_ed25519');
    await writeFile(secret, '书外面的机密', 'utf8');
    const u = await book.undo({ rewriting: true });
    await rm(u.trashed);
    await symlink(secret, u.trashed);
    const said = await reopen(book.dir);
    expect(said).toContain('trash/ 里的正文指向书的文件夹以外，没有自动放回，书没有改动');
    expect(await readFile(book.statePath, 'utf8')).toBe(u.after);
    expect(await listing(join(book.dir, 'scenes'))).toEqual(['0001.txt']);
    expect(await listing(book.dir)).not.toContain(MARK);
  });

  it('撤回前的状态备份坏了、或者不是这一场的：不拿它去盖 state.json，说明原稿在哪', async () => {
    for (const broken of ['', '{"version":1,"scenes":[', 'after']) {
      const book = await bookWith(2);
      const u = await book.undo({ rewriting: true });
      // 'after'：一份合格的状态，但最后一场不是被撤回的第 2 场
      await writeFile(u.backups[0]!, broken === 'after' ? u.after : broken, 'utf8');
      const said = await reopen(book.dir);
      expect(said, broken).toContain('上次重写第 2 场没有写完，撤回时留的备份和这一场对不上，没有自动放回，书没有改动');
      expect(said).toMatch(/原来的正文在 trash\/\S+-0002\.txt/);
      expect(await readFile(book.statePath, 'utf8')).toBe(u.after);
      expect(await readFile(u.trashed, 'utf8')).toBe(sceneBody(2) + '\n');
      expect(await listing(join(book.dir, 'scenes'))).toEqual(['0001.txt']);
      expect(await listing(book.dir)).not.toContain(MARK);
    }
  });

  it('撤回记录的备份坏了、或者少了一份备份：同样不放回，书不变', async () => {
    for (const damage of ['broken-history', 'no-history', 'no-state'] as const) {
      const book = await bookWith(2);
      const u = await book.undo({ rewriting: true });
      if (damage === 'broken-history') await writeFile(u.backups[1]!, '{"version":1,', 'utf8');
      else await rm(u.backups[damage === 'no-state' ? 0 : 1]!);
      const said = await reopen(book.dir);
      expect(said, damage).toContain(damage === 'broken-history' ? '撤回时留的备份和这一场对不上' : '撤回时留的两份备份不全');
      expect(said).toContain('没有自动放回，书没有改动');
      expect(await readFile(book.statePath, 'utf8')).toBe(u.after);
      expect(await readFile(u.trashed, 'utf8')).toBe(sceneBody(2) + '\n');
      expect(await listing(join(book.dir, 'history'))).toEqual(['0001.json']);
      expect(await listing(book.dir)).not.toContain(MARK);
    }
  });

  it('只有正文被挪回了 scenes/、撤回记录没放回：不猜，不把状态写回去，说清楚那一份就是原来的正文', async () => {
    const book = await bookWith(2);
    const u = await book.undo({ rewriting: true });
    await rename(u.trashed, book.scenePath(2));
    const said = await reopen(book.dir);
    expect(said).toContain('scenes/0002.txt 是原来的正文，但撤回记录 history/0002.json 不在或者对不上，没有自动放回，书没有改动');
    expect(said).toMatch(/撤回前的状态在 trash\/\S+-0002\.state\.json；撤回记录在 trash\/\S+-0002\.history\.json/);
    expect(await readFile(book.statePath, 'utf8')).toBe(u.after);
    expect(await readFile(book.scenePath(2), 'utf8')).toBe(sceneBody(2) + '\n');
    expect(await listing(join(book.dir, 'history'))).toEqual(['0001.json']);
    expect(await listing(book.dir)).not.toContain(MARK);
    // 撤回记录在、内容却不是原来那份，也一样
    const other = await bookWith(2);
    const v = await other.undo({ rewriting: true });
    await rename(v.trashed, other.scenePath(2));
    expect(v.before).not.toBe(v.snapshot);
    await writeFile(other.historyPath(2), v.before, 'utf8');
    expect(await reopen(other.dir)).toContain('撤回记录 history/0002.json 不在或者对不上');
    expect(await readFile(other.statePath, 'utf8')).toBe(v.after);
    expect(await readFile(other.historyPath(2), 'utf8')).toBe(v.before);
  });

  it('一时读不了 state.json（不是文件不在）：标记留着，下次读得了再放回', async () => {
    const book = await bookWith(2);
    const before = await filesOf(book, 2);
    const u = await book.undo({ rewriting: true });
    // 用一个同名的文件夹顶替：读它会出错，但不是“文件不在”
    const aside = `${book.statePath}.aside`;
    await rename(book.statePath, aside);
    await mkdir(book.statePath);
    const said = await reopen(book.dir);
    expect(said).toContain('上次重写第 2 场没有写完，把原来的第 2 场放回去时出错了');
    expect(await listing(book.dir)).toContain(MARK);
    expect(await readFile(u.trashed, 'utf8')).toBe(sceneBody(2) + '\n');

    await rm(book.statePath, { recursive: true });
    await rename(aside, book.statePath);
    expect(await reopen(book.dir)).toContain('已把第 2 场原样放回');
    expect(await filesOf(book, 2)).toEqual(before);
    expect(await listing(book.dir)).not.toContain(MARK);
  });

  it('标记读不出来（写到一半）：书不变，标记删掉，书照常能用', async () => {
    const book = await bookWith(2);
    await writeFile(join(book.dir, MARK), '', 'utf8');
    const state = await readFile(book.statePath, 'utf8');
    expect(await reopen(book.dir)).toContain(MARK);
    expect(await readFile(book.statePath, 'utf8')).toBe(state);
    expect(await listing(book.dir)).not.toContain(MARK);
    expect((await book.undo()).index).toBe(2);
  });

  it('撤回的正文既不在 trash/ 也不在 scenes/：不猜，留着别的文件不动，删掉标记并说明', async () => {
    const book = await bookWith(2);
    let after = '';
    await book.withWriteLock(async (locked) => {
      const u = await locked.undo({ rewriting: true });
      after = u.after;
      await rm(u.trashed);
    });
    const said = await reopen(book.dir);
    expect(said).toContain('第 2 场');
    expect(said).toContain('没有自动放回');
    expect(said).toMatch(/撤回前的状态在 trash\/\S+-0002\.state\.json/);
    expect(await readFile(book.statePath, 'utf8')).toBe(after);
    expect((await listing(join(book.dir, 'trash'))).map((f) => f.replace(/^\d{8}T\d{6}-/, ''))).toEqual(['0002.history.json', '0002.state.json']);
    expect(await listing(book.dir)).not.toContain(MARK);
  });

  it('放回去的过程自己出错：这次加锁照常进行，说明原因，标记留着，下次再试', async () => {
    const book = await bookWith(2);
    const before = await filesOf(book, 2);
    await book.withWriteLock((locked) => locked.undo({ rewriting: true }));
    const blocker = `${book.statePath}.${process.pid}.tmp`;
    await mkdir(blocker);                                   // 让写 state.json 失败
    let ran = false;
    const said = await reopen(book.dir, async (b) => {
      ran = true;
      expect((await b.state()).scenes.map((s) => s.index)).toEqual([1]);
    });
    expect(ran).toBe(true);
    expect(said).toContain('第 2 场');
    expect(said).toContain('出错');
    // “下次会再试”只在书没再改过时成立：这一点和原稿在哪都要说
    expect(said).toContain('就不会再自动放回了');
    expect(said).toMatch(/原来的正文在 trash\/[\w-]+\.txt。/);
    expect(await listing(book.dir)).toContain(MARK);
    expect(await book.orphanScenes(await book.state())).toEqual([]);

    await rm(blocker, { recursive: true });
    expect(await reopen(book.dir)).toContain('已把第 2 场原样放回');
    expect(await filesOf(book, 2)).toEqual(before);
    expect(await listing(book.dir)).not.toContain(MARK);
  });

  it('标记在改状态之前就写好：撤回断在写 state.json 这一步，标记已经在盘上；状态没改，下次只删标记，书一场不少', async () => {
    const book = await bookWith(2);
    const before = await filesOf(book, 2);
    const blocker = `${book.statePath}.${process.pid}.tmp`;
    await mkdir(blocker);                                   // 让撤回里写 state.json 这一步失败
    await expect(book.undo({ rewriting: true })).rejects.toThrow();
    await rm(blocker, { recursive: true });
    // 反过来（先改状态再写标记）的话，会有一段“状态已经少了一场、标记还没有”的时间，那时断掉就没有人把这一场放回去
    expect(await listing(book.dir)).toContain(MARK);
    expect(await filesOf(book, 2)).toEqual(before);

    expect(await reopen(book.dir)).toBe('');
    expect(await filesOf(book, 2)).toEqual(before);
    expect(await listing(book.dir)).not.toContain(MARK);
    expect((await book.undo()).index).toBe(2);
  });
});

describe('book.json 不在时重新建书：不清空已有的 state.json（#21、#75）', () => {
  it('写了几场的书丢了 book.json：重新建书不动 state.json 和正文，只补 book.json 和缺的控制文档', async () => {
    const book = await bookWith(2);
    await book.setControlDoc('intent', '写一个雨夜的故事');
    const state = await readFile(book.statePath, 'utf8');
    const intent = await readFile(book.docPath('intent'), 'utf8');
    await rm(book.configPath);
    await rm(book.docPath('lore'));

    await Book.create(book.dir, '找回来的书', { sceneChars: 800 });
    expect(await readFile(book.statePath, 'utf8')).toBe(state);
    expect((await book.state()).scenes.map((s) => s.index)).toEqual([1, 2]);
    expect(await readFile(book.docPath('intent'), 'utf8')).toBe(intent);
    expect(await listing(join(book.dir, 'scenes'))).toEqual(['0001.txt', '0002.txt']);
    expect(await book.config()).toMatchObject({ title: '找回来的书', sceneChars: 800 });
    expect(await listing(book.dir)).toContain('lore.md');
    // 还是一本能用的书：撤回最后一场照常
    expect((await book.undo()).index).toBe(2);
  });

  it('建书做到一半（state.json 写了、book.json 还没写）：可以重新建，state.json 保持空状态', async () => {
    const dir = join(await tempDir(), 'book');
    await mkdir(dir);
    const empty = JSON.stringify({ version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 }, null, 2) + '\n';
    await writeFile(join(dir, 'state.json'), empty, 'utf8');
    const book = await Book.create(dir, '重新来');
    expect(await readFile(book.statePath, 'utf8')).toBe(empty);
    expect((await book.config()).title).toBe('重新来');
    expect(await listing(dir)).toEqual(expect.arrayContaining(['focus.md', 'genre.md', 'intent.md', 'lore.md', 'relations.md', 'runs', 'scenes']));
  });

  it('state.json 和 book.json 都不在、scenes/ 里却有正文：报错，不建空状态，不动任何文件', async () => {
    const book = await bookWith(2);
    await rm(book.configPath);
    await rm(book.statePath);
    const before = await listing(book.dir);
    await expect(Book.create(book.dir, '新书')).rejects.toThrow(/正文.*缺 book\.json 和 state\.json.*没有改动任何文件/);
    expect(await listing(book.dir)).toEqual(before);
    expect(await listing(join(book.dir, 'scenes'))).toEqual(['0001.txt', '0002.txt']);
  });

  it('state.json 在但读不出来：报错，说明是哪个文件，不覆盖它', async () => {
    const book = await bookWith(1);
    await rm(book.configPath);
    for (const broken of ['', '{"version":1,"scenes":[{"index":1', '{"version":2}']) {
      await writeFile(book.statePath, broken, 'utf8');
      const message = await Book.create(book.dir, '新书').then(() => '', (e: unknown) => (e as Error).message);
      expect(message).toMatch(/state\.json.*没有改动任何文件/);
      // 有正文的书不提“删掉 state.json”：半截的状态也可能是找回各场记录的线索
      expect(message).toContain('history/ 里编号最大的 .json');
      expect(message).not.toContain('删掉');
      expect(await readFile(book.statePath, 'utf8')).toBe(broken);
      expect(await listing(book.dir)).not.toContain('book.json');
    }
  });

  it('建书做到一半断了电、留下一份写坏的 state.json（一场正文都没有）：报错里说可以删掉它重来，照做就能建成', async () => {
    const dir = join(await tempDir(), 'book');
    await mkdir(join(dir, 'scenes'), { recursive: true });
    await writeFile(join(dir, 'state.json'), '', 'utf8');
    const message = await Book.create(dir, '新书').then(() => '', (e: unknown) => (e as Error).message);
    expect(message).toMatch(/state\.json 在，但读不出来.*没有改动任何文件/);
    expect(message).toContain('删掉 state.json 再 init 就行');
    expect(await readFile(join(dir, 'state.json'), 'utf8')).toBe('');
    expect(await listing(dir)).not.toContain('book.json');

    await rm(join(dir, 'state.json'));
    const book = await Book.create(dir, '新书');
    expect((await book.state()).scenes).toEqual([]);
    expect((await book.config()).title).toBe('新书');
  });

  it('文件夹里只有先写好的 intent.md：照常建书，写好的意图不动', async () => {
    const dir = join(await tempDir(), 'book');
    await mkdir(dir);
    await writeFile(join(dir, 'intent.md'), '# 作者意图\n\n写一个雨夜的故事。\n', 'utf8');
    const book = await Book.create(dir, '先写了意图');
    expect(await book.controlDoc('intent')).toBe('写一个雨夜的故事。');
    expect((await book.state()).scenes).toEqual([]);
    expect((await book.config()).title).toBe('先写了意图');
  });

  it('已经有 book.json：照旧报“这里已经有一本书了”；空文件夹照旧建出一本空书', async () => {
    const book = await bookWith(1);
    await expect(Book.create(book.dir, '再建一次')).rejects.toThrow('这里已经有一本书了');
    const fresh = await Book.create(join(await tempDir(), 'new'), '新书');
    expect(await fresh.state()).toEqual({ version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 });
  });
});

describe('scenes/ 文件夹不在（空文件夹没跟着复制过来）：提交和放回自己建（#23）', () => {
  it('提交第一场：建出 scenes/，三份文件都写好，不留半截', async () => {
    const book = await Book.create(join(await tempDir(), 'book'), '空书');
    await rm(join(book.dir, 'scenes'), { recursive: true });
    const state = await book.state();
    await book.commit('第一场的正文。', {
      ...state, scenes: [{ index: 1, source: 'generated', chars: 7, summary: '第一场', createdAt: '2026-12-01T00:00:00Z' }],
    });
    expect(await readFile(book.scenePath(1), 'utf8')).toBe('第一场的正文。\n');
    expect((await book.state()).scenes.map((x) => x.index)).toEqual([1]);
    expect(await listing(join(book.dir, 'history'))).toEqual(['0001.json']);
  });

  it('放回撤回的那一场：建出 scenes/，正文回到原位', async () => {
    const book = await bookWith(1);
    const before = await filesOf(book, 1);
    const u = await book.undo();
    await rm(join(book.dir, 'scenes'), { recursive: true });
    expect(await book.restore(u)).toEqual({ restored: true });
    expect(await filesOf(book, 1)).toEqual(before);
    expect(before.text).toBe(sceneBody(1) + '\n');
  });
});

describe('最后一场的正文文件不在 scenes/ 里：撤回只恢复状态，不是改了状态再报错（#24）', () => {
  it('撤回照常完成并说明正文本来就不在：状态少一场，撤回记录收走，trash/ 里只有两份备份，书能接着用', async () => {
    const book = await bookWith(3);
    const before = await readFile(book.statePath, 'utf8');
    await rm(book.scenePath(3));
    const u = await book.undo();
    expect(u).toMatchObject({ index: 3, textMissing: true });
    expect(u.before).toBe(before);
    expect((await book.state()).scenes.map((x) => x.index)).toEqual([1, 2]);
    expect(await listing(join(book.dir, 'history'))).toEqual(['0001.json', '0002.json']);
    expect((await listing(join(book.dir, 'trash'))).map((f) => f.replace(/^\d{8}T\d{6}-/, ''))).toEqual(['0003.history.json', '0003.state.json']);
    expect(await readFile(u.backups[0]!, 'utf8')).toBe(before);
    expect(await book.orphanScenes(await book.state())).toEqual([]);
    // 没有正文可放回：restore 照旧说明，不动书
    expect(await book.restore(u)).toMatchObject({ restored: false });
    expect((await book.undo()).index).toBe(2);
  });

  it('正文在的时候和以前一样：返回里没有 textMissing', async () => {
    const book = await bookWith(2);
    const u = await book.undo();
    expect(u).not.toHaveProperty('textMissing');
    expect(await readFile(u.trashed, 'utf8')).toBe(sceneBody(2) + '\n');
  });

  it('重写时正文本来就不在：没有可以放回去的东西，不留重写标记', async () => {
    const book = await bookWith(2);
    await rm(book.scenePath(2));
    const u = await book.undo({ rewriting: true });
    expect(u.textMissing).toBe(true);
    expect(await listing(book.dir)).not.toContain(MARK);
    expect(await reopen(book.dir)).toBe('');
    expect((await book.state()).scenes.map((x) => x.index)).toEqual([1]);
  });

  it('scenes/ 里那一项是指不到东西的符号链接：照样挪进 trash/，不留在原地卡住下一场', async () => {
    const book = await bookWith(2);
    await rm(book.scenePath(2));
    await symlink(join(book.dir, 'nothing-here.txt'), book.scenePath(2));
    const u = await book.undo();
    expect(u.index).toBe(2);
    expect(await listing(join(book.dir, 'scenes'))).toEqual(['0001.txt']);
    expect(await book.orphanScenes(await book.state())).toEqual([]);
    expect((await listing(join(book.dir, 'trash'))).map((f) => f.replace(/^\d{8}T\d{6}-/, ''))).toEqual(['0002.history.json', '0002.state.json', '0002.txt']);
  });

  it('撤回记录删不掉（history/ 只读）：状态和正文都已经撤回了，不报成失败', async () => {
    const book = await bookWith(2);
    const history = join(book.dir, 'history');
    await chmod(history, 0o555);
    try {
      const u = await book.undo();
      expect(u.index).toBe(2);
      expect((await book.state()).scenes.map((x) => x.index)).toEqual([1]);
      expect(await readFile(u.trashed, 'utf8')).toBe(sceneBody(2) + '\n');
    } finally {
      await chmod(history, 0o755);
    }
  });
});

describe('文件坏了：说清是哪个文件、去哪找旧的，不贴一串英文报错（#25 读取）', () => {
  const messageOf = (p: Promise<unknown>) => p.then(() => { throw new Error('应该报错'); }, (e: unknown) => (e as Error).message);

  it('state.json 被截断：指明 state.json 和备份在哪，不自动拿备份覆盖；要加锁的操作同样报错、不动文件', async () => {
    const book = await bookWith(2);
    const broken = (await readFile(book.statePath, 'utf8')).slice(0, 120);
    await writeFile(book.statePath, broken, 'utf8');
    const message = await messageOf(book.state());
    expect(message).toContain('state.json 读不出来（不是合法的 JSON，可能只写了一半）');
    expect(message).toContain(book.statePath);
    expect(message).toContain('history/ 里编号最大的');
    expect(message).toContain('trash/ 下的 *.state.json 和 trash/manuscript-*/state.json');
    expect(message).not.toMatch(/Unexpected|JSON input|position \d+/);
    expect(await messageOf(book.undo())).toBe(message);
    expect(await readFile(book.statePath, 'utf8')).toBe(broken);
    expect(await listing(join(book.dir, 'scenes'))).toEqual(['0001.txt', '0002.txt']);
    expect(await listing(book.dir)).not.toContain('trash');
  });

  it('state.json 内容不合格式：只说第一处，不贴一大段', async () => {
    const book = await bookWith(1);
    const state = JSON.parse(await readFile(book.statePath, 'utf8'));
    state.scenes[0].index = '一';
    state.hooks = 'x';
    delete state.nextHookId;
    await writeFile(book.statePath, JSON.stringify(state), 'utf8');
    const message = await messageOf(book.state());
    expect(message).toContain('state.json 读不出来（内容不合格式（scenes.0.index：');
    expect(message).toContain('共 3 处');
    expect(message.split('\n').length).toBeLessThanOrEqual(3);
    expect(message.length).toBeLessThan(500);
  });

  it('断电以后只剩 0 字节的文件：state.json、改稿日志都指明是哪个文件', async () => {
    const book = await bookWith(1);
    const good = await readFile(book.statePath, 'utf8');
    await writeFile(book.statePath, '', 'utf8');
    const state = await messageOf(book.state());
    expect(state).toContain('state.json 读不出来（不是合法的 JSON，可能只写了一半）');
    expect(state).toContain('history/');
    await writeFile(book.statePath, good, 'utf8');
    await writeFile(join(book.dir, '.nh-manuscript.json'), '', 'utf8');
    expect(await messageOf(book.state())).toContain('.nh-manuscript.json 读不出来（不是合法的 JSON，可能只写了一半）');
  });

  it('state.json 不在：还是原来的“找不到文件”，带 code', async () => {
    const book = await bookWith(1);
    await rm(book.statePath);
    await expect(book.state()).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('book.json 写坏了：指明 book.json，说明书稿没有动', async () => {
    const book = await bookWith(1);
    const state = await readFile(book.statePath, 'utf8');
    await writeFile(book.configPath, '{"title": "雨夜来信",', 'utf8');
    const cut = await messageOf(book.config());
    expect(cut).toContain('book.json 读不出来（不是合法的 JSON，可能只写了一半）');
    expect(cut).toContain(book.configPath);
    expect(cut).toContain('书稿');
    expect(cut).not.toMatch(/Unexpected|JSON input/);
    await writeFile(book.configPath, JSON.stringify({ title: '雨夜来信', sceneChars: '很多' }), 'utf8');
    const wrong = await messageOf(book.config());
    expect(wrong).toContain('book.json 读不出来（内容不合格式（sceneChars：');
    expect(wrong.split('\n').length).toBeLessThanOrEqual(3);
    expect(await readFile(book.statePath, 'utf8')).toBe(state);
  });

  it('book.json 不是一个对象（比如只剩一个 null）：同样指明文件', async () => {
    const book = await bookWith(1);
    await writeFile(book.configPath, 'null', 'utf8');
    expect(await messageOf(book.config())).toContain('book.json 读不出来（');
  });

  it('改稿日志 .nh-manuscript.json 坏了：指明文件，不当成“上次改稿做完了”，书稿不动', async () => {
    const book = await bookWith(2);
    const state = await readFile(book.statePath, 'utf8');
    await writeFile(join(book.dir, '.nh-manuscript.json'), '{"id":', 'utf8');
    const message = await messageOf(book.state());
    expect(message).toContain('.nh-manuscript.json 读不出来（不是合法的 JSON，可能只写了一半）');
    expect(message).toContain('trash/manuscript-');
    expect(message).not.toMatch(/Unexpected|JSON input/);
    // 加锁的操作也过不去：不知道上一次改稿做到哪一步，不能接着写
    expect(await messageOf(book.undo())).toBe(message);
    expect(await readFile(book.statePath, 'utf8')).toBe(state);
    expect(await readFile(join(book.dir, '.nh-manuscript.json'), 'utf8')).toBe('{"id":');
    // 作者确认书稿没问题、删掉这个文件以后，书照常能用
    await rm(join(book.dir, '.nh-manuscript.json'));
    expect((await book.undo()).index).toBe(2);
  });

  it('改稿中断、备份清单 manifest.json 坏了：指明清单和备份目录，书稿不动', async () => {
    const book = await bookWith(2);
    const state = await readFile(book.statePath, 'utf8');
    const id = randomUUID();
    const archive = join(book.dir, 'trash', `manuscript-${id}`);
    await mkdir(archive, { recursive: true });
    await writeFile(join(archive, 'manifest.json'), '[{"path":"state.json","existed":tr', 'utf8');
    await writeFile(join(book.dir, '.nh-manuscript.json'), JSON.stringify({ id, phase: 'publishing' }) + '\n', 'utf8');
    const message = await messageOf(book.withWriteLock(async () => {}));
    expect(message).toContain('manifest.json 读不出来（不是合法的 JSON，可能只写了一半）');
    expect(message).toContain(join('trash', `manuscript-${id}`));
    expect(message).not.toMatch(/Unexpected|JSON input/);
    expect(await readFile(book.statePath, 'utf8')).toBe(state);
    // 日志没有被改成“已完成”：下次还会再试
    expect(JSON.parse(await readFile(join(book.dir, '.nh-manuscript.json'), 'utf8'))).toEqual({ id, phase: 'publishing' });
  });

  it('改稿中断以后备份不在了（清掉了 trash/，或者少了其中一份）：不说“都还在”“会再试”，说怎么解开；书稿不动', async () => {
    const book = await bookWith(2);
    const before = await filesOf(book, 2);
    const id = randomUUID();
    const journal = join(book.dir, '.nh-manuscript.json');
    await writeFile(journal, JSON.stringify({ id, phase: 'publishing' }) + '\n', 'utf8');
    const check = async (gone: string) => {
      // 只读的入口和加锁的入口报的是同一句
      const message = await messageOf(new Book(book.dir).state());
      expect(await messageOf(book.undo())).toBe(message);
      expect(message).toContain('备份不在了');
      expect(message).toContain(gone);
      expect(message).toContain('删掉 .nh-manuscript.json 就能接着用');
      expect(message).not.toMatch(/都还在|还会再试|ENOENT/);
      expect(await filesOf(book, 2)).toEqual(before);
      expect(JSON.parse(await readFile(journal, 'utf8'))).toEqual({ id, phase: 'publishing' });
    };
    // 整个备份目录都不在
    await check(join('trash', `manuscript-${id}`, 'manifest.json'));
    // 清单在，清单里列的第二份不在：第一份也不能先拷回去
    const archive = join(book.dir, 'trash', `manuscript-${id}`);
    await mkdir(join(archive, 'scenes'), { recursive: true });
    await writeFile(join(archive, 'scenes', '0002.txt'), '改稿之前的第二场\n', 'utf8');
    await writeFile(join(archive, 'manifest.json'), JSON.stringify([{ path: 'scenes/0002.txt', existed: true }, { path: 'state.json', existed: true }]) + '\n', 'utf8');
    await check(join('trash', `manuscript-${id}`, 'state.json'));
    // 照报错里说的删掉日志，书照常能用
    await rm(journal);
    expect((await book.undo()).index).toBe(2);
  });

  it('读的时候别的操作正在改稿：还是“这本书正在写入”和 409，没有被包成“读不出来”', async () => {
    const book = await bookWith(1);
    const journal = join(book.dir, '.nh-manuscript.json');
    await book.withWriteLock(async () => {
      await writeFile(journal, JSON.stringify({ id: randomUUID(), phase: 'preparing' }) + '\n', 'utf8');
      await expect(new Book(book.dir).state()).rejects.toMatchObject({ status: 409, message: expect.stringContaining('这本书正在写入') });
      await rm(journal);
    });
    expect((await book.state()).scenes).toHaveLength(1);
  });

  it('最后一场的撤回记录坏了：指明 history/ 里的文件，没有改动任何文件', async () => {
    const book = await bookWith(2);
    const state = await readFile(book.statePath, 'utf8');
    await writeFile(book.historyPath(2), '{"version":1,', 'utf8');
    const message = await messageOf(book.undo());
    expect(message).toContain('history/0002.json');
    expect(message).toContain('读不出来（不是合法的 JSON，可能只写了一半）');
    expect(message).toContain('没有改动任何文件');
    expect(await readFile(book.statePath, 'utf8')).toBe(state);
    expect(await listing(book.dir)).not.toContain('trash');
  });
});

describe('写文件：内容落盘以后才改名（#25 写入）', () => {
  /** 记下这段时间里每一次 sync：同步的是文件还是文件夹，那一刻目标文件在不在、临时文件里是什么 */
  async function watchSync(target: string) {
    const handle = await open(target.replace(/[^/]+$/, ''), 'r');
    const proto = Object.getPrototypeOf(handle) as { sync(): Promise<void> };
    await handle.close();
    const original = proto.sync;
    const seen: { dir: boolean; target: string | null; tmp: string | null }[] = [];
    const spy = vi.spyOn(proto, 'sync').mockImplementation(async function (this: { stat(): Promise<{ isDirectory(): boolean }> }) {
      seen.push({
        dir: (await this.stat()).isDirectory(),
        target: await readFile(target, 'utf8').catch(() => null),
        tmp: await readFile(`${target}.${process.pid}.tmp`, 'utf8').catch(() => null),
      });
      return original.call(this);
    });
    return { seen, restore: () => spy.mockRestore() };
  }

  it('不设 NH_NO_FSYNC：先把临时文件同步到盘上，改名，再同步所在的文件夹', async () => {
    vi.stubEnv('NH_NO_FSYNC', '');
    const target = join(await tempDir(), 'state.json');
    await writeFile(target, '旧内容', 'utf8');
    const watch = await watchSync(target);
    try {
      await writeAtomic(target, '新内容');
    } finally {
      watch.restore();
      vi.unstubAllEnvs();
    }
    expect(watch.seen).toEqual([
      { dir: false, target: '旧内容', tmp: '新内容' },    // 同步的是写好的临时文件，这时目标还是旧的
      { dir: true, target: '新内容', tmp: null },         // 改名以后同步文件夹
    ]);
    expect(await readFile(target, 'utf8')).toBe('新内容');
  });

  it('同步失败：目标文件还是旧内容，错误报出来', async () => {
    vi.stubEnv('NH_NO_FSYNC', '');
    const target = join(await tempDir(), 'state.json');
    await writeFile(target, '旧内容', 'utf8');
    const handle = await open(target, 'r');
    const proto = Object.getPrototypeOf(handle) as { sync(): Promise<void> };
    await handle.close();
    const spy = vi.spyOn(proto, 'sync').mockRejectedValue(Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' }));
    try {
      await expect(writeAtomic(target, '新内容')).rejects.toMatchObject({ code: 'EIO' });
    } finally {
      spy.mockRestore();
      vi.unstubAllEnvs();
    }
    expect(await readFile(target, 'utf8')).toBe('旧内容');
  });

  it('文件夹同步不了（有的系统不支持）：不算写入失败', async () => {
    vi.stubEnv('NH_NO_FSYNC', '');
    const target = join(await tempDir(), 'state.json');
    const handle = await open(join(target, '..'), 'r');
    const proto = Object.getPrototypeOf(handle) as { sync(): Promise<void>; stat(): Promise<{ isDirectory(): boolean }> };
    await handle.close();
    const original = proto.sync;
    const spy = vi.spyOn(proto, 'sync').mockImplementation(async function (this: typeof proto) {
      if ((await this.stat()).isDirectory()) throw Object.assign(new Error('EPERM: operation not permitted, fsync'), { code: 'EPERM' });
      return original.call(this);
    });
    try {
      await writeAtomic(target, '新内容');
    } finally {
      spy.mockRestore();
      vi.unstubAllEnvs();
    }
    expect(await readFile(target, 'utf8')).toBe('新内容');
  });

  it('文件系统不支持 sync（EINVAL、ENOTSUP）：和以前一样照常写完', async () => {
    vi.stubEnv('NH_NO_FSYNC', '');
    const target = join(await tempDir(), 'state.json');
    const handle = await open(join(target, '..'), 'r');
    const proto = Object.getPrototypeOf(handle) as { sync(): Promise<void> };
    await handle.close();
    try {
      for (const code of ['EINVAL', 'ENOTSUP']) {
        const spy = vi.spyOn(proto, 'sync').mockRejectedValue(Object.assign(new Error(`${code}: fsync`), { code }));
        try {
          await writeAtomic(target, code);
          expect(spy).toHaveBeenCalled();
        } finally {
          spy.mockRestore();
        }
        expect(await readFile(target, 'utf8')).toBe(code);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('设了 NH_NO_FSYNC=1（测试和批量评测用）：不等落盘，内容照样先写临时文件再改名', async () => {
    vi.stubEnv('NH_NO_FSYNC', '1');
    const target = join(await tempDir(), 'state.json');
    await writeFile(target, '旧内容', 'utf8');
    const watch = await watchSync(target);
    try {
      await writeAtomic(target, '新内容');
      // 临时文件名被占住时照样写不进去，目标不变
      await mkdir(`${target}.${process.pid}.tmp`);
      await expect(writeAtomic(target, '更新的内容')).rejects.toThrow();
    } finally {
      watch.restore();
      vi.unstubAllEnvs();
    }
    expect(watch.seen).toEqual([]);
    expect(await readFile(target, 'utf8')).toBe('新内容');
  });

  it('不设开关走真的落盘：建书、写一场、撤回、放回都照常（这台机器上文件和文件夹都能 sync）', async () => {
    vi.stubEnv('NH_NO_FSYNC', '');
    try {
      const book = await bookWith(1);
      const before = await filesOf(book, 1);
      const u = await book.undo();
      expect((await book.state()).scenes).toEqual([]);
      expect(await book.restore(u)).toEqual({ restored: true });
      expect(await filesOf(book, 1)).toEqual(before);
      expect((await listing(book.dir)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('改稿备份的清单 manifest.json 也是先写临时文件再改名：写不成时这次改稿不开始，书稿不动', async () => {
    const book = await bookWith(2);
    const state = await readFile(book.statePath, 'utf8');
    const text = await readFile(book.scenePath(2), 'utf8');
    /** 备份目录建好以后、写清单之前，在清单的临时文件名上放一个文件夹 */
    class Blocking extends Map<string, string | null> {
      override keys() {
        const { id } = JSON.parse(readFileSync(join(book.dir, '.nh-manuscript.json'), 'utf8')) as { id: string };
        mkdirSync(join(book.dir, 'trash', `manuscript-${id}`, `manifest.json.${process.pid}.tmp`), { recursive: true });
        return super.keys();
      }
    }
    await expect(publishManuscript(book.dir, new Blocking([['scenes/0002.txt', '改过的第二场\n'], ['state.json', state]]))).rejects.toThrow();
    expect(await readFile(book.scenePath(2), 'utf8')).toBe(text);
    expect(await readFile(book.statePath, 'utf8')).toBe(state);
    expect(JSON.parse(await readFile(join(book.dir, '.nh-manuscript.json'), 'utf8')).phase).toBe('idle');
  });
});

describe('书里的符号链接指到书的文件夹以外：不读（#22、#82）', () => {
  const SECRET = '-----BEGIN OPENSSH PRIVATE KEY----- 书外面的机密';
  const refused = (file: string) => `${file} 指向书的文件夹以外，没有读取。要用这份内容，把它复制进书的文件夹`;

  /** 一本两场的书，旁边（书外）放一份机密文件 */
  async function bookNextToSecret() {
    const root = await tempDir();
    const book = await bookWith(2, join(root, 'book'));
    const secret = join(root, 'id_ed25519');
    await writeFile(secret, SECRET, 'utf8');
    return { root, book, secret };
  }
  /** 把书里的一个文件换成符号链接 */
  async function link(target: string, path: string) {
    await rm(path, { recursive: true, force: true });
    await mkdir(join(path, '..'), { recursive: true });
    await symlink(target, path);
  }
  const failure = (p: Promise<unknown>) => p.then((v) => { throw new Error(`应该报错，却读到了：${String(v)}`); }, (e: unknown) => (e as Error).message);

  it('控制文档：lore.md、intent.md 指向书外的文件时报错，内容没有读出来', async () => {
    const { book, secret } = await bookNextToSecret();
    for (const which of ['lore', 'intent', 'focus', 'genre', 'relations'] as const) {
      // 绝对路径的链接、相对路径的链接都一样
      for (const target of [secret, join('..', 'id_ed25519')]) {
        await link(target, book.docPath(which));
        const message = await failure(book.controlDoc(which));
        expect(message).toBe(refused(`${which}.md`));
        expect(message).not.toContain('机密');
      }
    }
  });

  it('正文：scenes/0002.txt 指向书外的文件；最近原文、全文也都不读', async () => {
    const { book, secret } = await bookNextToSecret();
    const state = await book.state();
    await link(secret, book.scenePath(2));
    expect(await failure(book.sceneText(2))).toBe(refused('scenes/0002.txt'));
    expect(await failure(book.recentText(state, 2000))).toBe(refused('scenes/0002.txt'));
    expect(await failure(book.fullText(state))).toBe(refused('scenes/0002.txt'));
    expect(await book.sceneText(1)).toBe(sceneBody(1) + '\n');
  });

  it('重写时最后一场的正文是指到书外的链接：照样撤回，但不读它指的文件、不留重写标记；没写成时那一项原样放回', async () => {
    const { book, secret } = await bookNextToSecret();
    const before = await readFile(book.statePath, 'utf8');
    await link(secret, book.scenePath(2));
    const u = await book.undo({ rewriting: true });
    expect(u).not.toHaveProperty('textMissing');
    // 标记里要记正文的指纹，记的话就得去读书外的那份文件
    expect(await listing(book.dir)).not.toContain(MARK);
    expect(await readlink(u.trashed)).toBe(secret);
    expect(await book.restore(u)).toEqual({ restored: true });
    expect(await readlink(book.scenePath(2))).toBe(secret);
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    expect(await readFile(secret, 'utf8')).toBe(SECRET);
  });

  it('书外的文件夹名字以书的文件夹名开头（book 和 book-notes）：也算书外', async () => {
    const { root, book } = await bookNextToSecret();
    const sibling = `${book.dir}-notes`;
    await mkdir(sibling);
    await writeFile(join(sibling, 'lore.md'), SECRET, 'utf8');
    await link(join(sibling, 'lore.md'), book.docPath('lore'));
    expect(await failure(book.controlDoc('lore'))).toBe(refused('lore.md'));
    // drafts/ 整个指向书的上一层：那里的文件也在书外
    await writeFile(join(root, 'secret.txt'), SECRET, 'utf8');
    await link(root, join(book.dir, 'drafts'));
    expect(await failure(book.readDraft('secret.txt'))).toBe(refused('drafts/secret.txt'));
  });

  it('整个 scenes/ 是指向书外文件夹的符号链接：同样不读', async () => {
    const { root, book } = await bookNextToSecret();
    const outside = join(root, 'elsewhere');
    await mkdir(outside);
    await writeFile(join(outside, '0001.txt'), SECRET, 'utf8');
    await link(outside, join(book.dir, 'scenes'));
    expect(await failure(book.sceneText(1))).toBe(refused('scenes/0001.txt'));
  });

  it('原稿：drafts/ 里的文件指向书外', async () => {
    const { book, secret } = await bookNextToSecret();
    const name = await book.saveDraft(3, '作者自己写的第三场。');
    expect(await book.readDraft(name)).toContain('作者自己写的第三场。');
    await link(secret, join(book.dir, 'drafts', name));
    expect(await failure(book.readDraft(name))).toBe(refused(`drafts/${name}`));
  });

  it('书自己的提示词：prompts/plan.md 指向书外；项目自带的提示词照常读', async () => {
    const { book, secret } = await bookNextToSecret();
    const builtin = await loadPrompt(book, 'plan');
    expect(builtin.length).toBeGreaterThan(50);
    await link(secret, join(book.dir, 'prompts', 'plan.md'));
    expect(await failure(loadPrompt(book, 'plan'))).toBe(refused('prompts/plan.md'));
    // 别的提示词书里没有，还是读自带的
    expect(await loadPrompt(book, 'write')).not.toContain('机密');
    await rm(join(book.dir, 'prompts', 'plan.md'));
    await writeFile(join(book.dir, 'prompts', 'plan.md'), '书自己的规划提示词', 'utf8');
    expect(await loadPrompt(book, 'plan')).toBe('书自己的规划提示词');
  });

  it('指向书里另一个文件的符号链接照常读', async () => {
    const { book } = await bookNextToSecret();
    await mkdir(join(book.dir, 'notes'));
    await writeFile(join(book.dir, 'notes', 'lore.md'), '# 词条\n\n灯塔：岬角上的旧灯塔，一九九八年停用。\n', 'utf8');
    await link(join('notes', 'lore.md'), book.docPath('lore'));
    expect(await book.controlDoc('lore')).toBe('灯塔：岬角上的旧灯塔，一九九八年停用。');
    await rename(book.scenePath(2), join(book.dir, 'notes', 'second.txt'));
    await link(join(book.dir, 'notes', 'second.txt'), book.scenePath(2));
    expect(await book.sceneText(2)).toBe(sceneBody(2) + '\n');
  });

  it('通过符号链接别名打开的书照常工作：比较之前两边都解析', async () => {
    const { root, book } = await bookNextToSecret();
    await book.setControlDoc('lore', '灯塔：岬角上的旧灯塔。');
    const name = await book.saveDraft(3, '作者自己写的第三场。');
    await mkdir(join(book.dir, 'prompts'));
    await writeFile(join(book.dir, 'prompts', 'plan.md'), '书自己的规划提示词', 'utf8');
    const alias = join(root, 'alias');
    await symlink(book.dir, alias, 'dir');
    const viaAlias = new Book(alias);
    expect(await viaAlias.controlDoc('lore')).toBe('灯塔：岬角上的旧灯塔。');
    expect(await viaAlias.sceneText(2)).toBe(sceneBody(2) + '\n');
    expect(await viaAlias.readDraft(name)).toContain('作者自己写的第三场。');
    expect(await loadPrompt(viaAlias, 'plan')).toBe('书自己的规划提示词');
    expect((await viaAlias.undo()).index).toBe(2);
  });

  it('指不到东西的符号链接：和文件不存在一样', async () => {
    const { root, book } = await bookNextToSecret();
    await link(join(root, 'nothing-here'), book.docPath('lore'));
    expect(await book.controlDoc('lore')).toBe('');
    await link(join(root, 'nothing-here'), book.scenePath(2));
    await expect(book.sceneText(2)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  /** 别人给的书：改稿日志停在“发布中”，备份目录里放好清单 */
  async function interruptedEdit(book: Book, entry: string) {
    const id = randomUUID();
    const archive = join(book.dir, 'trash', `manuscript-${id}`);
    await mkdir(join(archive, 'scenes'), { recursive: true });
    await writeFile(join(archive, 'manifest.json'), JSON.stringify([{ path: entry, existed: true }]) + '\n', 'utf8');
    await writeFile(join(book.dir, '.nh-manuscript.json'), JSON.stringify({ id, phase: 'publishing' }) + '\n', 'utf8');
    return archive;
  }

  it('改稿恢复：备份里的一场是指到书外的链接时不照它恢复，书外的内容进不了 scenes/', async () => {
    const { book, secret } = await bookNextToSecret();
    const text = await readFile(book.scenePath(2), 'utf8');
    const archive = await interruptedEdit(book, 'scenes/0002.txt');
    await symlink(secret, join(archive, 'scenes', '0002.txt'));
    // 只读的入口也会先去恢复：报错，什么都没动，日志还在
    const message = await failure(new Book(book.dir).state());
    expect(message).toContain('scenes/0002.txt 指向书的文件夹以外');
    expect(message).toContain('.nh-manuscript.json');
    expect(message).not.toContain('机密');
    expect(await readFile(book.scenePath(2), 'utf8')).toBe(text);
    expect(JSON.parse(await readFile(join(book.dir, '.nh-manuscript.json'), 'utf8')).phase).toBe('publishing');
    // 整个备份目录是指到书外的链接也一样
    const outside = join(book.dir, '..', 'elsewhere');
    await mkdir(join(outside, 'scenes'), { recursive: true });
    await writeFile(join(outside, 'scenes', '0002.txt'), SECRET, 'utf8');
    await writeFile(join(outside, 'manifest.json'), JSON.stringify([{ path: 'scenes/0002.txt', existed: true }]) + '\n', 'utf8');
    await rm(archive, { recursive: true });
    await symlink(outside, archive);
    expect(await failure(new Book(book.dir).state())).toContain('scenes/0002.txt 指向书的文件夹以外');
    expect(await readFile(book.scenePath(2), 'utf8')).toBe(text);
    // 照报错里说的删掉日志，书就能接着用
    await rm(join(book.dir, '.nh-manuscript.json'));
    expect((await new Book(book.dir).state()).scenes).toHaveLength(2);
  });

  it('改稿恢复：中转文件 .restoring.tmp 是指到书外的链接时不跟着它写，照常恢复', async () => {
    const { root, book } = await bookNextToSecret();
    const victim = join(root, 'victim.txt');
    await writeFile(victim, '书外的文件，原来的内容\n', 'utf8');
    const archive = await interruptedEdit(book, 'scenes/0002.txt');
    await writeFile(join(archive, 'scenes', '0002.txt'), '改稿之前的第二场\n', 'utf8');
    await symlink(victim, join(archive, '.restoring.tmp'));
    await new Book(book.dir).state();
    expect(await readFile(victim, 'utf8')).toBe('书外的文件，原来的内容\n');
    expect(await readFile(book.scenePath(2), 'utf8')).toBe('改稿之前的第二场\n');
    expect(JSON.parse(await readFile(join(book.dir, '.nh-manuscript.json'), 'utf8')).phase).toBe('idle');
  });

  it('写文件：临时文件的位置上是指到书外的链接时不跟着它写', async () => {
    const { root, book } = await bookNextToSecret();
    const victim = join(root, 'victim.txt');
    await writeFile(victim, '书外的文件，原来的内容\n', 'utf8');
    await symlink(victim, `${book.statePath}.${process.pid}.tmp`);
    await book.updateState((s) => ({ ...s, facts: s.facts.slice(0, 1) }));
    expect(await readFile(victim, 'utf8')).toBe('书外的文件，原来的内容\n');
    await expect(readlink(book.statePath)).rejects.toMatchObject({ code: 'EINVAL' });
    expect((await new Book(book.dir).state()).facts).toHaveLength(1);
  });

  it('改稿：要删的一场是指到书外的链接时不备份它（书外的内容不进 trash/），这次改稿不进行', async () => {
    const { book, secret } = await bookNextToSecret();
    const before = await readFile(book.statePath, 'utf8');
    const state = await book.state();
    await link(secret, book.scenePath(2));
    const next = { ...state, scenes: state.scenes.slice(0, 1), facts: state.facts.filter((f) => f.scene < 2), hooks: state.hooks.filter((h) => h.opened < 2) };
    const message = await failure(book.replaceManuscript({ scenes: new Map([[2, null]]), history: new Map([[2, null]]), state: next }));
    expect(message).toContain('scenes/0002.txt 指向书的文件夹以外');
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    expect(await readlink(book.scenePath(2))).toBe(secret);
    expect((await listing(join(book.dir, 'trash'))).filter((f) => f.startsWith('manuscript-'))).toEqual([]);
    expect(JSON.parse(await readFile(join(book.dir, '.nh-manuscript.json'), 'utf8')).phase).toBe('idle');
  });
});

describe('最近原文按字数截：不把一个字切成半个（#38、#60）', () => {
  /** 一场正文：十个“𠮷”（每个占两个码元）加“结尾” */
  async function rareBook(): Promise<Book> {
    const book = await Book.create(join(await tempDir(), 'book'), '生僻字');
    const state = await book.state();
    const text = '𠮷'.repeat(10) + '结尾';
    await book.commit(text, { ...state, scenes: [{ index: 1, source: 'imported', chars: 12, summary: '生僻字', createdAt: '2026-12-01T00:00:00Z' }] });
    return book;
  }

  it('截断点落在一个字的中间：去掉开头那半个，剩下的都是完整的字', async () => {
    const book = await rareBook();
    const state = await book.state();
    const recent = await book.recentText(state, 5);
    expect(recent).toBe('𠮷结尾');
    expect(recent.isWellFormed()).toBe(true);
    expect(JSON.stringify(recent)).not.toMatch(/\\ud[89a-f]/i);
  });

  it('截断点正好在两个字之间、或者没超过上限：和以前一样', async () => {
    const book = await rareBook();
    const state = await book.state();
    expect(await book.recentText(state, 4)).toBe('𠮷结尾');
    expect(await book.recentText(state, 6)).toBe('𠮷𠮷结尾');
    expect(await book.recentText(state, 100)).toBe('𠮷'.repeat(10) + '结尾');
    expect(await book.recentText(state, 2)).toBe('结尾');
  });
});

describe('模型调用的等待上限写进配置（#71）', () => {
  it('新建的书 book.json 里有默认值；旧书的 book.json 没有这两项，读出来也是默认值', async () => {
    const book = await Book.create(join(await tempDir(), 'book'), '新书');
    const written = JSON.parse(await readFile(book.configPath, 'utf8'));
    expect(written).toMatchObject({ firstTokenTimeoutSec: 1200, idleTimeoutSec: 300 });
    expect(DEFAULT_CONFIG).toMatchObject({ firstTokenTimeoutSec: 1200, idleTimeoutSec: 300 });
    const { firstTokenTimeoutSec: _first, idleTimeoutSec: _idle, ...old } = written;
    await writeFile(book.configPath, JSON.stringify(old), 'utf8');
    expect(await book.config()).toMatchObject({ title: '新书', firstTokenTimeoutSec: 1200, idleTimeoutSec: 300 });
  });

  it('可以在 book.json 里改；不是正整数就报 book.json 的错', async () => {
    const book = await Book.create(join(await tempDir(), 'book'), '新书', { firstTokenTimeoutSec: 90 });
    expect(await book.config()).toMatchObject({ firstTokenTimeoutSec: 90, idleTimeoutSec: 300 });
    const written = JSON.parse(await readFile(book.configPath, 'utf8'));
    for (const [key, bad] of [['firstTokenTimeoutSec', 0], ['idleTimeoutSec', -5], ['idleTimeoutSec', 1.5], ['firstTokenTimeoutSec', '很久']] as const) {
      await writeFile(book.configPath, JSON.stringify({ ...written, [key]: bad }), 'utf8');
      await expect(book.config()).rejects.toThrow(new RegExp(`book\\.json 读不出来（内容不合格式（${key}：`));
    }
  });

  it('两项都是可选的：手拼的配置不带它们照样合法', () => {
    const bare: Config = {
      title: '手拼的', model: 'm', baseUrl: 'http://127.0.0.1:1/v1', disableThinking: true, sceneChars: 500, recentChars: 500, importChunk: 500,
      maxRetries: 0, selfRepeatMax: 0.1, overlapPrevMax: 0.1, copyCharsMax: 20, consistencyCheck: false, retrieval: true, relations: true, addressCheck: false,
    };
    expect(ConfigSchema.parse(bare)).toEqual(bare);
  });
});
