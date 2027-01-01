/** 审查之后给本地网页的服务端（src/server.ts）补的回归测试。 */
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { Agent, request, type Server } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Book, sceneContentHash, type State } from '../src/book.js';
import { LIMITS } from '../src/context.js';
import { genreCheckPath } from '../src/genre-check.js';
import { Llm } from '../src/llm.js';
import { pageSecurityPolicy, serve } from '../src/server.js';

const json = (x: unknown) => JSON.stringify(x);

function fake(responses: string[]): Llm {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}
const noModel = async (): Promise<Llm> => { throw new Error('这条测试不该调用模型'); };
/** 改段以后重新整理资料时，模型每次都回这一份 */
const extraction = json({ summary: '正文已核对。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const undo of cleanups.splice(0).reverse()) await undo();
});

const sceneBody = (title: string, i: number) => `${title}第 ${i} 场的第一段。\n${title}第 ${i} 场的第二段。`;

/**
 * 一本有 scenes 场的书。场次的版本只跟场号有关：两本这样的书就像“复制文件夹得到的另一本书”，
 * 场次版本完全相同，只有书的标识分得开。
 */
async function makeBook(title: string, scenes = 2, generatedFirst = false): Promise<Book> {
  const dir = await mkdtemp(join(tmpdir(), 'nh-audit-server-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const book = await Book.create(dir, title, { sceneChars: 500, consistencyCheck: false, maxRetries: 0 });
  let state: State = await book.state();
  for (let i = 1; i <= scenes; i++) {
    state = {
      ...state,
      scenes: [...state.scenes, { index: i, source: generatedFirst && i === 1 ? 'generated' : 'imported', chars: 20, summary: `第 ${i} 场的摘要`, createdAt: `2026-11-2${i}T00:00:00Z`, revision: `rev-${i}` }],
      facts: [...state.facts, { text: `第 ${i} 场记下的事实`, scene: i }],
    };
    await book.commit(sceneBody(title, i), state);
  }
  await book.setControlDoc('intent', `${title}的作者意图：写实悬疑，基调冷峻。`);
  await book.setControlDoc('focus', `${title}接下来两场写码头。`);
  await book.setControlDoc('genre', '写实的悬疑故事，不出现超自然现象。');
  return book;
}

async function start(book: Book, makeLlm: () => Promise<Llm> = noModel): Promise<{ server: Server; url: string; bookId: string }> {
  const { server, url } = await serve(book, { port: 0, makeLlm });
  cleanups.push(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  const bookId: string = (await (await fetch(`${url}api/book`)).json()).bookId;
  return { server, url, bookId };
}

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const lines = async (r: Response) => (await r.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));

/** 书的文件夹里每个文件的指纹：用来确认“一个字节都没变” */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    out[relative(dir, path)] = createHash('sha256').update(await readFile(path)).digest('hex');
  }
  return out;
}

describe('author originals survive model and browser failures', () => {
  const draft = '  “I put it here.”  \r\n\r\n\t就在书里。📕\n';

  it('saves the exact text before preparing a model and can reopen it on a restarted server', async () => {
    const b = await makeBook('原稿', 0);
    const original = await b.state();
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    const initial = await start(b, async () => { await ready; throw Error('offline'); });
    try {
      const res = await post(initial.url + 'api/act', { input: '/keep', draft });
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      let stream = '';
      while (!stream.includes('"type":"original"')) {
        const next = await reader.read();
        if (next.done) throw Error('no original confirmation');
        stream += next.value;
      }
      const { file } = stream.trim().split('\n').map(line => JSON.parse(line)).find(e => e.type === 'original');
      expect(await readFile(join(b.dir, 'drafts', file), 'utf8')).toBe(draft);
      expect(await b.state()).toEqual(original);
      await reader.cancel();
      release();
      const fresh = await start(new Book(b.dir));
      const headers = { 'x-nh-book': fresh.bookId };
      const url = fresh.url + 'api/originals';
      expect((await fetch(url)).status).toBe(409);
      expect((await fetch(url + '/' + file, { headers: { 'x-nh-book': 'other' } })).status).toBe(409);
      expect((await (await fetch(url, { headers })).json()).originals).toEqual([{ name: file, at: expect.any(Number) }]);
      expect(await (await fetch(url + '/' + file, { headers })).json()).toEqual({ draft });
      expect(await b.state()).toEqual(original);
    } finally { release(); }
  });

  it('saves a draft without a model or publication, even while an earlier scene is being checked', async () => {
    const b = await makeBook('在写', 0);
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const makeLlm = vi.fn(async () => { await wait; return fake([extraction]); });
    const { url, bookId } = await start(b, makeLlm);
    const headers = { 'x-nh-book': bookId };
    const dest = url + 'api/originals';
    expect((await post(dest, { draft })).status).toBe(409);
    expect((await post(dest, { draft: '  ' }, headers)).status).toBe(400);
    expect((await post(dest, { draft: '\ud800' }, headers)).status).toBe(400);
    const first = await post(dest, { draft }, headers);
    expect(first.status).toBe(201);
    expect(makeLlm).not.toHaveBeenCalled();
    const { file } = await first.json();
    const saving = await post(url + 'api/act', { input: '/keep', draft: '第一场。' }, headers);
    try {
      const second = await post(dest, { draft: '还没写完的第二场。' }, headers);
      expect(second.status).toBe(201);
      const secondName = (await second.json()).file;
      expect(secondName).not.toEqual(file);
      const entries = (await (await fetch(dest, { headers })).json()).originals;
      expect(entries).toHaveLength(3);
      expect(entries.map((x: { at: number }) => x.at)).toEqual([...entries].map(x => x.at).sort((a, b) => b - a));
      const rest = (await (await fetch(dest + '?before=' + entries[0].name, { headers })).json()).originals;
      expect(rest).toEqual(entries.slice(1));
      expect((await b.state()).scenes).toHaveLength(0);
      expect((await (await fetch(dest + '/' + file, { headers })).json()).draft).toBe(draft);
    } finally { release(); }
    expect((await lines(saving)).at(-1).type).toBe('done');
    expect((await b.state()).scenes).toHaveLength(1);
    expect(makeLlm).toHaveBeenCalledTimes(1);
    expect((await b.sceneText(1)).trim()).toBe('第一场。');
  });

  it('preserves a backup when indexing fails. Empty or stale drafts write nothing', async () => {
    const b = await makeBook('失联', 0);
    const { url, bookId } = await start(b);
    const headers = { 'x-nh-book': bookId, 'x-nh-ui-language': 'en' };
    const act = (text: string) => post(url + 'api/act', { input: '/keep', draft: text }, headers);
    expect((await lines(await act(' \n'))).at(-1).type).toBe('error');
    expect((await post(url + 'api/act', { input: '/keep', draft, language: 'en' }, headers)).status).toBe(409);
    expect((await (await fetch(url + 'api/originals', { headers })).json()).originals).toHaveLength(0);
    const result = await lines(await act(draft));
    expect(result.map(e => e.type)).toEqual(['action', 'original', 'error']);
    expect(await readFile(join(b.dir, 'drafts', result[1].file), 'utf8')).toBe(draft);
    expect((await b.state()).scenes).toHaveLength(0);
  });

  it('keeps separate backups even on success, and never exposes unrelated files or symlinks', async () => {
    const b = await makeBook('备份', 0);
    const { url, bookId } = await start(b, async () => fake([extraction]));
    const headers = { 'x-nh-book': bookId };
    const index = url + 'api/originals';
    for (const text of ['第一份的原文。', '第二份的原文。']) {
      const events = await lines(await post(url + 'api/act', { input: '/keep', draft: text }, headers));
      expect(events.at(-1).type).toBe('done');
      expect(events[1].type).toBe('original');
    }
    const folder = join(b.dir, 'drafts');
    await writeFile(join(folder, 'notes.txt'), 'private');
    const link = 'keep-1700000000000-bd904bce-0d3b-4673-ae2d-356abf7df0f9.txt';
    await symlink(join(folder, 'notes.txt'), join(folder, link));
    const { originals } = await (await fetch(index, { headers })).json();
    expect(originals).toHaveLength(2);
    expect((await (await fetch(index + '?before=' + originals[0].name, { headers })).json()).originals).toEqual(originals.slice(1));
    for (const name of ['notes.txt', link, '..%2Fnotes.txt']) expect((await fetch(index + '/' + name, { headers })).status).toBe(404);
    expect((await b.state()).scenes).toHaveLength(2);
  });

  it('fails closed on unsafe storage without calling the model or leaking a path', async () => {
    const b = await makeBook('书', 0), other = await makeBook('另一书', 0);
    const makeLlm = vi.fn(noModel);
    const { url, bookId } = await start(b, makeLlm);
    const before = await snapshot(other.dir);
    await symlink(other.dir, join(b.dir, 'drafts'), 'dir');
    const headers = { 'x-nh-ui-language': 'en', 'x-nh-book': bookId };
    const events = await lines(await post(url + 'api/act', { input: '/keep', draft }, headers));
    expect(events.map(e => e.type)).toEqual(['action', 'error']);
    expect(events.at(-1).message).toMatch(/original/);
    expect(events.at(-1).message).not.toContain(other.dir);
    expect(makeLlm).not.toHaveBeenCalled();
    expect((await fetch(url + 'api/originals', { headers })).status).toBe(500);
    await expect(b.saveDraft(1, draft)).rejects.toThrow(/drafts/);
    expect(await snapshot(other.dir)).toEqual(before);
  });
});

describe('旧页面不能写进同一地址上后来打开的另一本书（#1、#9、#83）', () => {
  /**
   * 甲书的页面还开着，这个地址上现在是乙书。请求体都照页面实际会发的写，而且对乙书全都有效
   * （两本书的场次版本相同，模型也准备得好）：不核对标识的话，这些请求真的会改到乙书。
   */
  async function twoBooks(makeLlm?: () => Promise<Llm>) {
    const jia = await start(await makeBook('甲书'));
    const yiBook = await makeBook('乙书');
    const model = { asked: 0 };
    const yi = await start(yiBook, makeLlm ?? (async () => { model.asked++; return fake(Array.from({ length: 8 }, () => extraction)); }));
    expect(jia.bookId).toMatch(/^[a-f0-9]{64}$/);
    expect(yi.bookId).not.toBe(jia.bookId);
    const stale = { 'x-nh-book': jia.bookId };
    const line = '乙书第 1 场的第一段。';
    const paragraph = { revision: 'rev-1', start: 0, end: line.length, original: line, replacement: '旧页面改的一段。' };
    const record = { op: 'remove', kind: 'fact', scene: 1, text: '第 1 场记下的事实', revision: 'rev-1' };
    return { jia, yi, yiBook, stale, paragraph, record, model };
  }
  const refused = async (r: Response) => {
    expect(r.status).toBe(409);
    const body = await r.json();
    expect(body.otherBook).toBe(true);
    expect(body.error).toContain('另一本书');
    expect(body.error).toContain('刷新页面');
  };

  it('请求头带着别的书的标识：保存、命令、删记录、改稿、读场次、搜索都是 409，书里一个字节都没变', async () => {
    const { yi, yiBook, stale, paragraph, record, model } = await twoBooks();
    const before = await snapshot(yiBook.dir);
    await refused(await post(`${yi.url}api/doc`, { which: 'intent', text: '甲书的作者意图：都市言情。再加几个字' }, stale));
    await refused(await post(`${yi.url}api/doc`, { which: 'lore', text: '' }, stale));
    await refused(await post(`${yi.url}api/act`, { input: '/undo' }, stale));
    await refused(await post(`${yi.url}api/act`, { input: '/focus 甲书接下来两场写婚礼' }, stale));
    await refused(await post(`${yi.url}api/act`, { input: '/undo', expectedScene: { index: 2, revision: 'rev-2' } }, stale));
    await refused(await post(`${yi.url}api/removed`, record, stale));
    await refused(await post(`${yi.url}api/scenes/1/paragraph`, paragraph, stale));
    await refused(await post(`${yi.url}api/scenes/1/remove`, { revision: 'rev-1', expectedLast: { index: 2, revision: 'rev-2' } }, stale));
    await refused(await post(`${yi.url}api/scenes/1/truncate`, { revision: 'rev-1', expectedLast: { index: 2, revision: 'rev-2' } }, stale));
    await refused(await fetch(`${yi.url}api/scenes/1`, { headers: stale }));
    await refused(await fetch(`${yi.url}api/scenes/search?q=${encodeURIComponent('第一段')}`, { headers: stale }));
    expect(await snapshot(yiBook.dir)).toEqual(before);
    expect(await yiBook.controlDoc('intent')).toBe('乙书的作者意图：写实悬疑，基调冷峻。');
    expect((await yiBook.state()).scenes.map((s) => s.index)).toEqual([1, 2]);
    expect(model.asked).toBe(0);
  });

  it('请求体里带着别的书的标识也一样；请求头对、请求体不对也不执行', async () => {
    const { jia, yi, yiBook, paragraph, record, model } = await twoBooks();
    const bookId = jia.bookId;
    const before = await snapshot(yiBook.dir);
    await refused(await post(`${yi.url}api/doc`, { which: 'focus', text: '甲书的重点', bookId }));
    await refused(await post(`${yi.url}api/act`, { input: '/undo', bookId }));
    await refused(await post(`${yi.url}api/act`, { input: '/keep', draft: '只给甲书的一场。', bookId }));
    await refused(await post(`${yi.url}api/removed`, { ...record, bookId }));
    await refused(await post(`${yi.url}api/scenes/1/paragraph`, { ...paragraph, bookId }));
    await refused(await post(`${yi.url}api/act`, { input: '/undo', bookId }, { 'x-nh-book': yi.bookId }));
    await refused(await post(`${yi.url}api/act`, { input: '/undo', bookId: yi.bookId }, { 'x-nh-book': bookId }));
    // 标识只认原样的字符串
    await refused(await post(`${yi.url}api/doc`, { which: 'focus', text: 'x', bookId: null }));
    await refused(await post(`${yi.url}api/doc`, { which: 'focus', text: 'x' }, { 'x-nh-book': '' }));
    await refused(await post(`${yi.url}api/doc`, { which: 'focus', text: 'x' }, { 'x-nh-book': yi.bookId.toUpperCase() }));
    expect(await snapshot(yiBook.dir)).toEqual(before);
    expect(model.asked).toBe(0);
  });

  it('页面和 /api/book 不比标识：旧页面要靠它知道现在是哪本书', async () => {
    const { yi, stale } = await twoBooks();
    const page = await fetch(yi.url, { headers: stale });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<title>novel-harness</title>');
    const info = await fetch(`${yi.url}api/book`, { headers: stale });
    expect(info.status).toBe(200);
    expect(await info.json()).toMatchObject({ title: '乙书', bookId: yi.bookId });
  });

  it('带着这本书自己的标识，或者不带标识（终端、脚本），照常执行', async () => {
    const { yi, yiBook, record } = await twoBooks();
    const own = { 'x-nh-book': yi.bookId };
    for (const [n, headers] of [own, {}].entries()) {
      const text = `乙书的新意图 ${n}`;
      expect((await post(`${yi.url}api/doc`, { which: 'intent', text }, headers)).status).toBe(200);
      expect(await yiBook.controlDoc('intent')).toBe(text);
      expect((await lines(await post(`${yi.url}api/act`, { input: `/focus 新的重点 ${n}` }, headers))).at(-1)).toEqual({ type: 'done' });
      expect(await yiBook.controlDoc('focus')).toBe(`新的重点 ${n}`);
      expect(await (await post(`${yi.url}api/removed`, record, headers)).json()).toEqual({ ok: true });
      expect(await (await post(`${yi.url}api/removed`, { ...record, op: 'putBack' }, headers)).json()).toEqual({ ok: true });
      const scene = await fetch(`${yi.url}api/scenes/1`, { headers });
      expect(scene.status).toBe(200);
      expect((await scene.json()).text).toBe(sceneBody('乙书', 1));
      const found = await (await fetch(`${yi.url}api/scenes/search?q=${encodeURIComponent('第一段')}`, { headers })).json();
      expect(found.matches.map((m: { index: number }) => m.index)).toEqual([1, 2]);
    }
    // 请求体里带自己的标识也行（辅助创作一直是这样带的）
    expect((await post(`${yi.url}api/doc`, { which: 'genre', text: '写实悬疑。', bookId: yi.bookId }, own)).status).toBe(200);
    // 改稿：最后一场改一段，要重新整理这一场的资料
    const last = await (await fetch(`${yi.url}api/scenes/2`, { headers: own })).json();
    const original = '乙书第 2 场的第二段。';
    const at = last.rawText.indexOf(original);
    const edited = await post(`${yi.url}api/scenes/2/paragraph`, {
      revision: last.meta.revision, start: at, end: at + original.length, original, replacement: '乙书的作者自己改的一段。',
    }, own);
    expect(await edited.json()).toEqual({ ok: true });
    expect(await yiBook.sceneText(2)).toContain('乙书的作者自己改的一段。');
    expect((await lines(await post(`${yi.url}api/act`, { input: '/undo' }, own))).at(-1)).toEqual({ type: 'done' });
    expect((await lines(await post(`${yi.url}api/act`, { input: '/undo' }))).at(-1)).toEqual({ type: 'done' });
    expect((await yiBook.state()).scenes).toEqual([]);
  });

  it('服务端正忙时，旧页面得到的仍然是“另一本书”，不是“正在处理”', async () => {
    const gate = Promise.withResolvers<void>();
    const { yi, yiBook, stale, paragraph, record } = await twoBooks(async () => { await gate.promise; throw new Error('到此为止，不写'); });
    const running = await post(`${yi.url}api/act`, { input: '乙书写下一场' });      // 响应头已经回来，模型还在等
    try {
      expect((await (await fetch(`${yi.url}api/book`)).json()).busy).toBe('写下一场：乙书写下一场');
      const before = await snapshot(yiBook.dir);
      await refused(await post(`${yi.url}api/doc`, { which: 'intent', text: '甲书的意图' }, stale));
      await refused(await post(`${yi.url}api/act`, { input: '/undo' }, stale));
      await refused(await post(`${yi.url}api/removed`, record, stale));
      await refused(await post(`${yi.url}api/scenes/1/paragraph`, paragraph, stale));
      expect(await snapshot(yiBook.dir)).toEqual(before);
      // 这本书自己的页面照旧得到“正在处理”，没有 otherBook
      for (const r of [await post(`${yi.url}api/doc`, { which: 'intent', text: 'x' }, { 'x-nh-book': yi.bookId }), await post(`${yi.url}api/act`, { input: '/undo' })]) {
        expect(r.status).toBe(409);
        const body = await r.json();
        expect(body.error).toContain('正在处理');
        expect(body).not.toHaveProperty('otherBook');
      }
    } finally {
      gate.resolve();
    }
    expect((await lines(running)).at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('到此为止') });
  });

  it('/api/doc 的 text 必须是文字：缺了或者不是文字就不动文档', async () => {
    const { yi, yiBook } = await twoBooks();
    const before = await readFile(yiBook.docPath('intent'), 'utf8');
    for (const body of [{ which: 'intent' }, { which: 'intent', text: null }, { which: 'intent', text: { a: 1 } }, { which: 'intent', text: 12 }]) {
      const r = await post(`${yi.url}api/doc`, body);
      expect(r.status).toBe(400);
      expect((await r.json()).error).toContain('text');
    }
    expect(await readFile(yiBook.docPath('intent'), 'utf8')).toBe(before);
    // 清空一份文档要明说：发空字符串
    expect((await post(`${yi.url}api/doc`, { which: 'intent', text: '' })).status).toBe(200);
    expect(await yiBook.controlDoc('intent')).toBe('');
  });
});

describe('保存控制文档带基准：别处改过就不覆盖（#2、#13）', () => {
  const CONFLICT = '这份文档在别处改过，页面上的不是最新的。已保存的内容没有动。';

  it('基准和已保存的内容一样才写；盘上被别处改过以后，带旧基准的保存得到 409 和现在的内容，文件不变', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    const base: string = (await (await fetch(`${url}api/book`)).json()).intent;
    expect(base).toBe('灯塔的作者意图：写实悬疑，基调冷峻。');
    const first = await post(`${url}api/doc`, { which: 'intent', text: `${base}!`, base });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true });
    expect(await book.controlDoc('intent')).toBe(`${base}!`);

    // 作者在编辑器里直接给 intent.md 加了三行；页面没刷新，还拿着上一次读到的内容
    const page = `${base}!`;
    const onDisk = `# 作者意图\n\n${page}\n主线：林晚追查妹妹失踪。\n结局：真相大白但留有遗憾。\n禁忌：不写超自然。\n`;
    await writeFile(book.docPath('intent'), onDisk, 'utf8');
    const stale = await post(`${url}api/doc`, { which: 'intent', text: `${page}?`, base: page });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({
      error: CONFLICT, conflict: true, current: `${page}\n主线：林晚追查妹妹失踪。\n结局：真相大白但留有遗憾。\n禁忌：不写超自然。`,
    });
    expect(await readFile(book.docPath('intent'), 'utf8')).toBe(onDisk);

    // 页面拿到现在的内容，作者明确选了“用我的覆盖”：以它为基准再存
    const current: string = (await (await fetch(`${url}api/book`)).json()).intent;
    expect((await post(`${url}api/doc`, { which: 'intent', text: `${page}?`, base: current })).status).toBe(200);
    expect(await book.controlDoc('intent')).toBe(`${page}?`);
  });

  it('别的标签页、终端的 /focus 改过也一样；每份文档各比各的', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    const loaded = await (await fetch(`${url}api/book`)).json();
    // 另一个标签页加了一条词条并保存
    expect((await post(`${url}api/doc`, { which: 'lore', text: '## 金花\n写法：茯砖茶上长的益生菌。', base: loaded.lore })).status).toBe(200);
    // 对话里改了当前重点（明确的覆盖，不核对基准）
    expect((await lines(await post(`${url}api/act`, { input: '/focus 先写码头，别揭开谜底' }))).at(-1)).toEqual({ type: 'done' });
    for (const [which, text] of [['lore', '## 暗礁\n写法：退潮时可见。'], ['focus', '灯塔接下来两场写码头。再补一句']] as const) {
      const before = await readFile(book.docPath(which), 'utf8');
      const r = await post(`${url}api/doc`, { which, text, base: loaded[which] });
      expect(r.status).toBe(409);
      expect(await r.json()).toEqual({ error: CONFLICT, conflict: true, current: await book.controlDoc(which) });
      expect(await readFile(book.docPath(which), 'utf8')).toBe(before);
    }
    // 没被别处动过的那几份照常保存
    expect((await post(`${url}api/doc`, { which: 'intent', text: '新的意图', base: loaded.intent })).status).toBe(200);
    expect((await post(`${url}api/doc`, { which: 'relations', text: '周叙是林晚的表哥', base: loaded.relations })).status).toBe(200);
    expect(await book.controlDoc('relations')).toBe('周叙是林晚的表哥');
  });

  it('不带基准的保存照旧覆盖（终端、脚本和旧页面）', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    await writeFile(book.docPath('intent'), '# 作者意图\n\n别处刚改过的意图。\n', 'utf8');
    const r = await post(`${url}api/doc`, { which: 'intent', text: '不带基准的保存' });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    expect(await book.controlDoc('intent')).toBe('不带基准的保存');
  });

  it('CRLF 换行的文档、还没有文件的词条：/api/book 给的内容原样带回来就对得上', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    await writeFile(book.docPath('intent'), '# 作者意图\r\n\r\n（这本书长期想写成什么：题材、基调、主线、结局方向。写作时每一场都会参考这里。）\r\n第一行\r\n\r\n第二行  \r\n', 'utf8');
    await rm(book.docPath('lore'));
    const loaded = await (await fetch(`${url}api/book`)).json();
    expect(loaded.intent).toBe('第一行\r\n\r\n第二行');
    expect(loaded.lore).toBe('');
    expect((await post(`${url}api/doc`, { which: 'intent', text: '第一行\n\n第二行\n第三行', base: loaded.intent })).status).toBe(200);
    expect(await book.controlDoc('intent')).toBe('第一行\n\n第二行\n第三行');
    expect((await post(`${url}api/doc`, { which: 'lore', text: '## 金花\n写法：益生菌。', base: loaded.lore })).status).toBe(200);
    expect(await book.controlDoc('lore')).toBe('## 金花\n写法：益生菌。');
    // 换行不一样就是不一样：页面不能拿 textarea 里规范过换行的文字当基准
    await writeFile(book.docPath('focus'), '# 当前重点\r\n\r\n一\r\n二\r\n', 'utf8');
    const r = await post(`${url}api/doc`, { which: 'focus', text: '三', base: '一\n二' });
    expect(r.status).toBe(409);
    expect((await r.json()).current).toBe('一\r\n二');
  });

  it('基准不是文字：当成请求有误，不写也不当成“没带”', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    const before = await readFile(book.docPath('intent'), 'utf8');
    for (const base of [null, 0, false, ['灯塔的作者意图：写实悬疑，基调冷峻。'], { text: 'x' }]) {
      const r = await post(`${url}api/doc`, { which: 'intent', text: '要保存的文字', base });
      expect(r.status).toBe(400);
      expect(await r.json()).not.toHaveProperty('conflict');
    }
    expect(await readFile(book.docPath('intent'), 'utf8')).toBe(before);
  });

  it('比较和写入在同一把写锁里：比较的时候别的写入进不来', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    const base = await book.controlDoc('intent');
    const read = Book.prototype.controlDoc;
    const lockedOut: unknown[] = [];
    let watching = false;
    vi.spyOn(Book.prototype, 'controlDoc').mockImplementation(async function (this: Book, which) {
      // 服务端核对基准的那一次读取：这时另一个写入者应当拿不到锁
      if (watching && which === 'intent') {
        lockedOut.push(await new Book(this.dir).setControlDoc('intent', '趁比较和写入之间插进来的修改').then(() => 'written', (e: { status?: number }) => e.status));
      }
      return read.call(this, which);
    });
    watching = true;
    const r = await post(`${url}api/doc`, { which: 'intent', text: '页面要保存的文字', base });
    watching = false;
    expect(r.status).toBe(200);
    expect(lockedOut).toEqual([409]);
    expect(await book.controlDoc('intent')).toBe('页面要保存的文字');
  });

  it('另一个进程正在写这本书：409 里没有 conflict，文档没动；服务端自己正忙时也一样', async () => {
    const gate = Promise.withResolvers<void>();
    const book = await makeBook('灯塔');
    const { url } = await start(book, async () => { await gate.promise; throw new Error('到此为止，不写'); });
    const base = await book.controlDoc('intent');
    const before = await readFile(book.docPath('intent'), 'utf8');
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const writing = new Book(book.dir).withWriteLock(async () => { entered.resolve(); await release.promise; });
    await entered.promise;
    try {
      const r = await post(`${url}api/doc`, { which: 'intent', text: '页面要保存的文字', base });
      expect(r.status).toBe(409);
      const body = await r.json();
      expect(body.error).toContain('正在写入');
      expect(body).not.toHaveProperty('conflict');
    } finally {
      release.resolve();
      await writing;
    }
    const running = await post(`${url}api/act`, { input: '写下一场' });
    try {
      const r = await post(`${url}api/doc`, { which: 'intent', text: '页面要保存的文字', base: '过期的基准' });
      expect(r.status).toBe(409);
      const body = await r.json();
      expect(body.error).toContain('处理完再保存');
      expect(body).not.toHaveProperty('conflict');
    } finally {
      gate.resolve();
    }
    await running.text();
    expect(await readFile(book.docPath('intent'), 'utf8')).toBe(before);
  });
});

describe('页面不能被别的网站嵌进 iframe，响应不让别的来源当成资源读（#4、#15、#84）', () => {
  it('页面的响应头禁止嵌入；脚本只放行页面自己的那几段，别的来源一概不连', async () => {
    const { url } = await start(await makeBook('灯塔'));
    const r = await fetch(url);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('x-frame-options')).toBe('DENY');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    const html = await r.text();
    expect(html).toContain('<title>novel-harness</title>');

    const policy = new Map(r.headers.get('content-security-policy')!.split('; ').map((d) => {
      const [name, ...values] = d.split(' ');
      return [name!, values];
    }));
    expect(policy.get('frame-ancestors')).toEqual(["'none'"]);
    expect(policy.get('default-src')).toEqual(["'none'"]);
    expect(policy.get('connect-src')).toEqual(["'self'"]);
    expect(policy.get('base-uri')).toEqual(["'none'"]);
    expect(policy.get('form-action')).toEqual(["'none'"]);
    // 图片只收同源的（页面现在一张也没有）；样式只有页面里那一段内联的，不从别处加载
    expect(policy.get('img-src')).toEqual(["'self'"]);
    expect(policy.get('style-src')).toEqual(["'unsafe-inline'"]);
    expect([...policy.keys()].sort()).toEqual(['base-uri', 'connect-src', 'default-src', 'form-action', 'frame-ancestors', 'img-src', 'script-src', 'style-src']);
    // 页面里每一段内联脚本各有一个 sha256，对不上的那一段浏览器不执行，整页就是空的。
    // 这里不用服务端那条正则，自己按位置把每一段找出来再算（开始标签里带引号的属性值可以有 >）
    const hashes: string[] = [];
    for (let at = html.indexOf('<script'); at >= 0; at = html.indexOf('<script', at + 1)) {
      let from = at + '<script'.length;
      for (let quote = ''; from < html.length && (quote || html[from] !== '>'); from++) {
        if (quote) quote = html[from] === quote ? '' : quote;
        else if (html[from] === '"' || html[from] === "'") quote = html[from]!;
      }
      from += 1;
      hashes.push(`'sha256-${createHash('sha256').update(html.slice(from, html.indexOf('</script>', from))).digest('base64')}'`);
    }
    expect(hashes.length).toBeGreaterThanOrEqual(2);
    expect(policy.get('script-src'), '策略放行的和页面里实际的脚本对不上：页面里除了脚本标签本身，别处不要出现 <script 字样').toEqual(hashes);
    // 页面要配得上这份策略：没有外部资源，没有写在标签上的事件和 javascript: 地址（这些按内容的 sha256 放行不了）
    expect(html).not.toMatch(/<(?:script|img|link|iframe|audio|video|source|object|embed)\b[^>]*\s(?:src|href|data)\s*=/i);
    expect(html).not.toMatch(/<[a-z][^>]*\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/javascript:/i);
  });

  it('脚本的 sha256 和浏览器算的是同一个：标签之间的原文，换行统一成 \\n；没有脚本时一段都不放行', () => {
    // 两个期望值是用 openssl 单独算出来的（printf 'alert(1)' | openssl dgst -sha256 -binary | base64）
    expect(pageSecurityPolicy('<p>x</p><script>alert(1)</script>')).toContain("script-src 'sha256-bhHHL3z2vDgxUt0W3dWQOrprscmda2Y5pLsLg4GF+pI=';");
    expect(pageSecurityPolicy('<SCRIPT id="a">a\r\nb</SCRIPT >')).toContain("script-src 'sha256-fhj3NzEbLcOy8mndeDlrA1HxT7Zu+oefdoyyMYGIPHg=';");
    const two = pageSecurityPolicy('<script>alert(1)</script>\n<script>a\nb</script>');
    expect(two).toContain("script-src 'sha256-bhHHL3z2vDgxUt0W3dWQOrprscmda2Y5pLsLg4GF+pI=' 'sha256-fhj3NzEbLcOy8mndeDlrA1HxT7Zu+oefdoyyMYGIPHg=';");
    expect(pageSecurityPolicy('<p>没有脚本</p>')).toContain("script-src 'none';");
    expect(two).not.toContain('unsafe-inline\' \'sha256');
    expect(two.split('; ').find((d) => d.startsWith('script-src'))).not.toContain('unsafe');
    // 开始标签的属性值里有 >：脚本从标签真正结束的地方算起；<script-x> 这样的自定义元素不是脚本
    expect(pageSecurityPolicy('<script data-note="a>b" data-n=\'1>0\'>alert(1)</script>')).toContain("script-src 'sha256-bhHHL3z2vDgxUt0W3dWQOrprscmda2Y5pLsLg4GF+pI=';");
    expect(pageSecurityPolicy('<script-x>hi</script-x><script>alert(1)</script>')).toContain("script-src 'sha256-bhHHL3z2vDgxUt0W3dWQOrprscmda2Y5pLsLg4GF+pI=';");
  });

  it('页面里别处提到 <script 时，正则找到的和浏览器认的不是同一段：报错，不送出一张脚本被拦掉的页面', () => {
    for (const html of [
      '<!-- 下面的 <script> 是页面逻辑 -->\n<script>alert(1)</script>',
      '<style>/* 给 <script> 里的 el() 用 */ .a{}</style><script>alert(1)</script>',
      '<textarea placeholder="不要贴 <script> 这类代码">x</textarea><script>alert(1)</script>',
      '<p title="a <script b">x</p><script>var s = "x>1"; f()</script>',
      '<title>关于 <script> 的书</title><script>alert(1)</script>',
      '<script>var a = "<!-- <script>"; var b = "</script>"; // -->\nalert(1)</script>',
      '<script>alert(1)</script>\n<!-- 页面逻辑都在上面那段 <script> 里 -->',
      '<p>x</p><script>alert(1)',
    ]) {
      expect(() => pageSecurityPolicy(html), html).toThrow(/别处不能出现 <script 字样/);
    }
  });

  it('JSON 响应（成功和报错）和按行返回的进度都带 nosniff 和 same-origin', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book, async () => fake(Array.from({ length: 4 }, () => extraction)));
    const expectGuarded = (r: Response, type: string) => {
      expect(r.headers.get('content-type')).toBe(type);
      expect(r.headers.get('cache-control')).toBe('no-store');
      expect(r.headers.get('x-content-type-options')).toBe('nosniff');
      expect(r.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    };
    const JSON_TYPE = 'application/json; charset=utf-8';
    const STREAM_TYPE = 'application/x-ndjson; charset=utf-8';
    const responses: [Response, number, string][] = [
      [await fetch(`${url}api/book`), 200, JSON_TYPE],
      [await fetch(`${url}api/scenes/1`), 200, JSON_TYPE],
      [await fetch(`${url}api/scenes/search?q=${encodeURIComponent('第一段')}`), 200, JSON_TYPE],
      [await fetch(`${url}api/scenes/9`), 404, JSON_TYPE],
      [await fetch(`${url}nowhere`), 404, JSON_TYPE],
      [await fetch(`${url}api/book`, { method: 'PUT' }), 405, JSON_TYPE],
      [await fetch(`${url}api/act`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }), 415, JSON_TYPE],
      [await post(`${url}api/act`, { input: '/undo' }, { origin: 'https://evil.example' }), 403, JSON_TYPE],
      [await post(`${url}api/act`, { input: '/nope' }), 400, JSON_TYPE],
      [await post(`${url}api/doc`, { which: 'focus', text: '先写码头' }), 200, JSON_TYPE],
      [await post(`${url}api/doc`, { which: 'focus', text: 'x' }, { 'x-nh-book': 'someone-else' }), 409, JSON_TYPE],
      [await post(`${url}api/act`, { input: '/status' }), 200, STREAM_TYPE],
    ];
    for (const [r, status, type] of responses) {
      expect(r.status).toBe(status);
      expectGuarded(r, type);
      await r.arrayBuffer();
    }
    // 改稿时带进度的那种按行返回
    const last = await (await fetch(`${url}api/scenes/2`)).json();
    const original = '灯塔第 2 场的第二段。';
    const at = last.rawText.indexOf(original);
    const edited = await post(`${url}api/scenes/2/paragraph`, {
      revision: last.meta.revision, start: at, end: at + original.length, original, replacement: '改过的一段。',
    }, { accept: 'application/x-ndjson' });
    expect(edited.status).toBe(200);
    expectGuarded(edited, STREAM_TYPE);
    expect((await lines(edited)).at(-1)).toEqual({ ok: true });
  });
});

describe('请求体超限：回 413 以后这条连接还能接着用（#6、#87）', () => {
  /** port 是客户端这一头的端口：两次请求的 port 一样，就是走的同一条连接 */
  interface Reply { status: number; text: string; ms: number; port: number | undefined; connection: string | undefined }
  /** 同一条 keep-alive 连接上依次发请求：maxSockets 为 1，前一个请求的连接坏了，后一个就得等它 */
  function oneConnection(base: string) {
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    cleanups.push(() => agent.destroy());
    const u = new URL(base);
    return (path: string, o: { method?: string; body?: Buffer; chunks?: Buffer[] } = {}): Promise<Reply> => {
      const t0 = performance.now();
      return new Promise<Reply>((resolve, reject) => {
        const sending = o.body ?? o.chunks;
        const req = request({
          host: u.hostname, port: u.port, path, agent, method: o.method ?? (sending ? 'POST' : 'GET'),
          headers: {
            ...(sending ? { 'content-type': 'application/json' } : {}),
            ...(o.body ? { 'content-length': String(o.body.length) } : {}),
            ...(o.chunks ? { 'transfer-encoding': 'chunked' } : {}),
          },
        }, (res) => {
          const parts: Buffer[] = [];
          const port = res.socket.localPort;
          res.on('data', (c: Buffer) => parts.push(c));
          res.on('error', reject);
          res.on('end', () => resolve({
            status: res.statusCode!, text: Buffer.concat(parts).toString('utf8'), ms: performance.now() - t0,
            port, connection: res.headers.connection,
          }));
        });
        req.on('error', reject);
        for (const c of o.chunks ?? []) req.write(c);
        req.end(o.body);
      });
    };
  }
  /** 一个刚好 bytes 字节的 JSON 请求体 */
  const padded = (bytes: number, fields: Record<string, unknown> = {}) => {
    const head = JSON.stringify({ ...fields, pad: '' }).slice(0, -2);
    return Buffer.from(head + 'a'.repeat(bytes - Buffer.byteLength(head) - 2) + '"}', 'utf8');
  };
  /** 切成几块发：不带 content-length，服务端要读到才知道有多大 */
  const pieces = (body: Buffer, size = 64 * 1024) => Array.from({ length: Math.ceil(body.length / size) }, (_, i) => body.subarray(i * size, (i + 1) * size));
  const KIB = 1024;
  const MIB = 1024 * KIB;

  it.each([
    ['/api/removed', 200 * KIB, '声明了长度'],
    ['/api/removed', 200 * KIB, '分块发送'],
    ['/api/removed', MIB, '声明了长度'],
    ['/api/act', 4 * MIB + 300 * KIB, '声明了长度'],
    ['/api/act', 4 * MIB + 300 * KIB, '分块发送'],
    ['/api/doc', 4 * MIB + 300 * KIB, '分块发送'],
    ['/api/scenes/1/paragraph', 6 * MIB, '声明了长度'],
    ['/api/scenes/1/remove', 100 * KIB, '分块发送'],
  ] as const)('%s 收到 %i 字节（%s）：413“请求太大”，同一条连接上紧接着的请求马上有回应', async (path, bytes, how) => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    const before = await snapshot(book.dir);
    const call = oneConnection(url);
    const first = await call('/api/book');
    expect(first.status).toBe(200);
    expect(first.port).toEqual(expect.any(Number));
    const body = padded(bytes, { input: '/undo', which: 'intent', text: '不该被保存' });
    expect(body.length).toBe(bytes);
    const big = await call(path, how === '声明了长度' ? { body } : { chunks: pieces(body) });
    expect(big.status).toBe(413);
    expect(JSON.parse(big.text)).toEqual({ error: '请求太大' });
    expect(big.connection).not.toBe('close');
    expect(big.port).toBe(first.port);
    expect(big.ms).toBeLessThan(1000);
    const next = await call('/api/book');
    expect(next.status).toBe(200);
    expect(JSON.parse(next.text).title).toBe('灯塔');
    expect(next.port).toBe(first.port);
    expect(next.ms).toBeLessThan(1000);
    // 超限的请求没有执行
    expect(await snapshot(book.dir)).toEqual(before);
    // 这条连接上后面的写请求也照常
    const small = await call('/api/doc', { body: Buffer.from(json({ which: 'focus', text: '先写码头' })) });
    expect(small.status).toBe(200);
    expect(small.port).toBe(first.port);
    expect(await book.controlDoc('focus')).toBe('先写码头');
  });

  it('上限没有变：刚好到上限的请求照常处理，多一个字节才是 413', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    const call = oneConnection(url);
    for (const how of ['声明了长度', '分块发送']) {
      const send = (path: string, body: Buffer) => call(path, how === '声明了长度' ? { body } : { chunks: pieces(body) });
      // 普通请求 64 KiB：过了大小这一关，才轮到“内容不对”的 400
      expect((await send('/api/removed', padded(64 * KIB))).status).toBe(400);
      expect((await send('/api/removed', padded(64 * KIB + 1))).status).toBe(413);
      // 带正文的请求 4 MiB
      const ok = await send('/api/act', padded(4 * MIB, { input: '/help' }));
      expect(ok.status).toBe(200);
      expect(ok.text.trim().split('\n').map((l) => JSON.parse(l).type)).toEqual(['action', 'info', 'done']);
      expect((await send('/api/act', padded(4 * MIB + 1, { input: '/help' }))).status).toBe(413);
      expect((await send('/api/doc', padded(4 * MIB + 1, { which: 'intent', text: 'x' }))).status).toBe(413);
    }
    expect(await book.controlDoc('intent')).toBe('灯塔的作者意图：写实悬疑，基调冷峻。');
  });

  it('超限以后格式对不对都不看：先是 413，不是 400', async () => {
    const { url } = await start(await makeBook('灯塔'));
    const call = oneConnection(url);
    const garbage = Buffer.alloc(100 * KIB, 0x7b);       // 全是 “{”
    expect((await call('/api/removed', { body: garbage })).status).toBe(413);
    expect((await call('/api/removed', { chunks: pieces(garbage) })).status).toBe(413);
    const malformed = await call('/api/removed', { body: garbage.subarray(0, 100) });
    expect(malformed.status).toBe(400);
    expect((await call('/api/book')).port).toBe(malformed.port);
  });

  it('不保持连接的客户端（Connection: close）也稳定拿到 413，不是连接被重置', async () => {
    const { url } = await start(await makeBook('灯塔'));
    const u = new URL(url);
    const body = padded(16 * MIB, { input: '/help' });
    for (let i = 0; i < 3; i++) {
      const outcome = await new Promise<string>((resolve) => {
        const req = request({ host: u.hostname, port: u.port, path: '/api/act', method: 'POST', agent: false,
          headers: { 'content-type': 'application/json', 'content-length': String(body.length) } }, (res) => {
          const parts: Buffer[] = [];
          res.on('data', (c: Buffer) => parts.push(c));
          res.on('error', (e: NodeJS.ErrnoException) => resolve(`响应出错 ${e.code}`));
          res.on('end', () => resolve(`${res.statusCode} ${res.headers.connection} ${Buffer.concat(parts).toString('utf8')}`));
        });
        req.on('error', (e: NodeJS.ErrnoException) => resolve(`请求出错 ${e.code}`));
        req.end(body);
      });
      expect(outcome).toBe('413 close {"error":"请求太大"}');
    }
  });

  it('声明了长度的超限请求也是读完整个请求体才回 413：先回的话，不保持连接的客户端还在发，连接就被重置了', async () => {
    const { url } = await start(await makeBook('灯塔'));
    const u = new URL(url);
    const body = padded(5 * MIB, { input: '/help' });
    const sock = connect(Number(u.port), u.hostname);
    cleanups.push(() => sock.destroy());
    const parts: Buffer[] = [];
    let failure: string | undefined;
    const ended = new Promise<void>((resolve) => {
      sock.on('end', () => resolve());
      sock.on('error', (e: NodeJS.ErrnoException) => { failure = e.code ?? e.message; resolve(); });
    });
    sock.on('data', (d: Buffer) => parts.push(d));
    sock.write(`POST /api/act HTTP/1.1\r\nHost: ${u.host}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n`);
    // 发到这里已经超过 4 MiB 的上限，还差最后 64 KiB 没发
    await new Promise<void>((r) => sock.write(body.subarray(0, body.length - 64 * KIB), () => r()));
    await new Promise((r) => setTimeout(r, 150));
    expect(Buffer.concat(parts).toString('utf8')).toBe('');
    expect(failure).toBeUndefined();
    sock.write(body.subarray(body.length - 64 * KIB));
    await ended;
    expect(failure).toBeUndefined();
    const got = Buffer.concat(parts).toString('utf8');
    expect(got.split('\r\n')[0]).toBe('HTTP/1.1 413 Payload Too Large');
    expect(got).toMatch(/\r\nconnection: close\r\n/i);
    // 响应体是分块写的，前后还有块的长度和结束标记
    expect(got.slice(got.indexOf('\r\n\r\n') + 4)).toContain('{"error":"请求太大"}');
  });

  it('声明的长度大到不值得读完再丢：不等请求体，直接 413', async () => {
    const { url } = await start(await makeBook('灯塔'));
    const u = new URL(url);
    const sock = connect(Number(u.port), u.hostname);
    cleanups.push(() => sock.destroy());
    sock.on('error', () => {});
    const t0 = performance.now();
    const head = await new Promise<string>((resolve) => {
      let got = '';
      sock.on('data', (d: Buffer) => { got += d.toString('latin1'); if (got.includes('\r\n\r\n')) resolve(got); });
      sock.on('close', () => resolve(got || '连接被关闭，没有响应'));
      // 说要发 64 GiB，实际只发了开头几个字节
      sock.write(`POST /api/act HTTP/1.1\r\nHost: ${u.host}\r\nContent-Type: application/json\r\nContent-Length: ${64 * 1024 * MIB}\r\n\r\n{"input":`);
    });
    expect(head.split('\r\n')[0]).toBe('HTTP/1.1 413 Payload Too Large');
    expect(performance.now() - t0).toBeLessThan(1000);
    expect((await (await fetch(`${url}api/book`)).json()).title).toBe('灯塔');
  });

  it('一直发个不停的分块上传：读过硬上限就断开这条连接，不会无止境地读下去，服务照常', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    const u = new URL(url);
    const chunk = Buffer.alloc(MIB, 0x61);
    const WILLING = 200;                                  // 客户端打算发 200 MiB
    let sent = 0;
    const t0 = performance.now();
    const outcome = await new Promise<string>((resolve) => {
      const req = request({ host: u.hostname, port: u.port, path: '/api/removed', method: 'POST', agent: false,
        headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' } }, (res) => { res.resume(); resolve(`HTTP ${res.statusCode}`); });
      req.on('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? e.message));
      const pump = () => {
        while (sent < WILLING) {
          sent++;
          if (!req.write(chunk)) { req.once('drain', pump); return; }
        }
        req.end();
      };
      pump();
    });
    expect(['ECONNRESET', 'EPIPE']).toContain(outcome);
    // 服务端一直读到 64 MiB 才放弃（没读完的那些客户端发不出去）
    expect(sent).toBeGreaterThanOrEqual(64);
    expect(sent).toBeLessThan(WILLING);
    expect(performance.now() - t0).toBeLessThan(5000);
    expect((await (await fetch(`${url}api/book`)).json()).title).toBe('灯塔');
  });
});

describe('“正在处理”的标签有上限（#7）', () => {
  it('很长的方向：busy、409 的提示和 action 事件的 label 都截短，完整的方向还在 action 里', async () => {
    const gate = Promise.withResolvers<void>();
    const book = await makeBook('灯塔');
    const { url } = await start(book, async () => { await gate.promise; throw new Error('到此为止，不写'); });
    const direction = '让林晚去码头找老船工问那年的事，'.repeat(30);
    expect(direction.length).toBe(480);
    const running = await post(`${url}api/act`, { input: direction });
    let busy: string;
    try {
      busy = (await (await fetch(`${url}api/book`)).json()).busy;
      expect(busy.startsWith('写下一场：让林晚去码头找老船工问那年的事，')).toBe(true);
      expect(busy.endsWith('……')).toBe(true);
      expect(busy.length).toBeLessThanOrEqual(62);
      const act = await post(`${url}api/act`, { input: '/status' });
      expect(act.status).toBe(409);
      expect(await act.json()).toEqual({ error: `正在处理：${busy}` });
      const doc = await post(`${url}api/doc`, { which: 'focus', text: '改主意了' });
      expect(doc.status).toBe(409);
      expect(await doc.json()).toEqual({ error: `正在处理“${busy}”，处理完再保存` });
      const record = await post(`${url}api/removed`, { op: 'remove', kind: 'fact', scene: 1, text: '第 1 场记下的事实', revision: 'rev-1' });
      expect(record.status).toBe(409);
      expect(await record.json()).toEqual({ error: `正在处理“${busy}”，处理完再改` });
      const edit = await post(`${url}api/scenes/1/remove`, { revision: 'rev-1', expectedLast: { index: 2, revision: 'rev-2' } });
      expect(edit.status).toBe(409);
      expect(await edit.json()).toEqual({ error: `正在处理：${busy}` });
    } finally {
      gate.resolve();
    }
    const events = await lines(running);
    expect(events[0]).toMatchObject({ type: 'action', action: { type: 'next', direction }, label: busy });
    expect((await (await fetch(`${url}api/book`)).json()).busy).toBeNull();
  });

  it('60 字以内的标签原样显示；当前重点、提问、润色要求也一样截短', async () => {
    const { url } = await start(await makeBook('灯塔'), async () => { throw new Error('到此为止，不写'); });
    const label = async (body: Record<string, unknown>) => (await lines(await post(`${url}api/act`, body)))[0].label as string;
    const exact = '码'.repeat(55);
    expect(await label({ input: exact })).toBe(`写下一场：${exact}`);
    expect(await label({ input: '翻出旧日记' })).toBe('写下一场：翻出旧日记');
    expect(await label({ input: '/undo', expectedScene: { index: 9, revision: 'x' } })).toBe('撤回最后一场');
    const long = '先别揭开灯塔的秘密'.repeat(20);
    for (const [input, head] of [
      [`/focus ${long}`, '改当前重点：先别揭开'], [`${long}？`, '提问：先别揭开'],
      [`/rewrite ${long}`, '重写最后一场：先别揭开'], [`/find ${long}`, '找事实和悬念：先别揭开'],
    ] as const) {
      const got = await label({ input });
      expect(got.startsWith(head)).toBe(true);
      expect(got.endsWith('……')).toBe(true);
      expect(got.length).toBeLessThanOrEqual(62);
    }
    const assist = await label({ input: `/polish ${long}`, draft: '她推开门，屋里没有人。' });
    expect(assist.startsWith('润色我写的这一场：11 字，要求：先别揭开')).toBe(true);
    expect(assist.length).toBeLessThanOrEqual(62);
  });
});

describe('Host 头里的端口可以省（80 端口时浏览器不带）（#8）', () => {
  /** 自己写 Host 头发一个请求（fetch 不让改 Host） */
  function withHost(base: string, host: string, o: { path?: string; body?: unknown; origin?: string } = {}): Promise<{ status: number; body: string }> {
    const u = new URL(base);
    const data = o.body === undefined ? undefined : JSON.stringify(o.body);
    return new Promise((resolve, reject) => {
      const req = request({
        host: u.hostname, port: u.port, path: o.path ?? '/api/book', method: data === undefined ? 'GET' : 'POST', agent: false,
        headers: { host, ...(data === undefined ? {} : { 'content-type': 'application/json' }), ...(o.origin ? { origin: o.origin } : {}) },
      }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => resolve({ status: res.statusCode!, body: Buffer.concat(parts).toString('utf8') }));
      });
      req.on('error', reject);
      req.end(data);
    });
  }

  it('本机地址带不带端口都接受；别的主机名、拿本机地址当前缀或后缀的都还是 403', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    const port = new URL(url).port;
    for (const host of ['127.0.0.1', 'localhost', '[::1]', `127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, '127.0.0.1:80']) {
      const r = await withHost(url, host);
      expect([host, r.status]).toEqual([host, 200]);
      expect(JSON.parse(r.body).title).toBe('灯塔');
      expect((await withHost(url, host, { path: '/' })).body).toContain('<title>novel-harness</title>');
    }
    for (const host of [
      'evil.example', `evil.example:${port}`, '127.0.0.1.evil.example', `127.0.0.1.evil.example:${port}`, 'localhost.evil.example:80',
      'evil.example.localhost', 'evil-127.0.0.1', 'xlocalhost', '127.0.0.11', '127.0.0.1:', '127.0.0.1:80:80', '127.0.0.1:8a', '127.0.0.1 x', '::1', '[::1', '0.0.0.0',
      `127.0.0.1:${port}/evil.example`, `127.0.0.1:${port}@evil.example`, `evil.example#127.0.0.1:${port}`, 'LOCALHOST.',
    ]) {
      const r = await withHost(url, host);
      expect([host, r.status, r.body]).toEqual([host, 403, '{"error":"只接受本机访问"}']);
    }
    // 空的 Host（node:http 的客户端发不出来，直接写连接）
    const sock = connect(Number(port), '127.0.0.1');
    cleanups.push(() => sock.destroy());
    const head = await new Promise<string>((resolve, reject) => {
      let got = '';
      sock.on('error', reject);
      sock.on('data', (d: Buffer) => { got += d.toString('latin1'); if (got.includes('\r\n\r\n')) resolve(got); });
      sock.write('GET /api/book HTTP/1.1\r\nHost:\r\n\r\n');
    });
    expect(head.split('\r\n')[0]).toBe('HTTP/1.1 403 Forbidden');
  });

  it('不带端口时，写请求的 Origin 照样要和 Host 对上', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    const save = (host: string, origin?: string) => withHost(url, host, { path: '/api/doc', body: { which: 'focus', text: `${host} ${origin}` }, ...(origin ? { origin } : {}) });
    // 80 端口时浏览器的 Host 和 Origin 都不带端口
    expect((await save('127.0.0.1', 'http://127.0.0.1')).status).toBe(200);
    expect(await book.controlDoc('focus')).toBe('127.0.0.1 http://127.0.0.1');
    expect((await save('localhost', 'http://localhost')).status).toBe(200);
    expect((await save('127.0.0.1')).status).toBe(200);
    const before = await book.controlDoc('focus');
    for (const [host, origin] of [
      ['127.0.0.1', 'http://localhost'], ['127.0.0.1', 'http://127.0.0.1:80'], ['127.0.0.1', 'https://127.0.0.1'],
      ['localhost', 'https://evil.example'], ['127.0.0.1', 'null'],
    ] as const) {
      const r = await save(host, origin);
      expect([host, origin, r.status]).toEqual([host, origin, 403]);
    }
    expect(await book.controlDoc('focus')).toBe(before);
  });
});

describe('页面拿得到提问的字数上限（#65）', () => {
  it('/api/book 的 limits 列出提问、讨论和所选原稿各自的上限', async () => {
    const { url } = await start(await makeBook('灯塔'));
    const { limits } = await (await fetch(`${url}api/book`)).json();
    expect(limits.question).toBe(LIMITS.question);
    expect(limits).toEqual({ draft: 6000, intent: 600, style: 600, genre: 200, focus: 400, relations: 500, direction: 500, lore: 600, loreText: 150, question: 200, request: 6000, excerpt: 3000 });
  });
});

describe('题材检查的结果读不出来时，页面照样打得开（#66、#86）', () => {
  /** 结构完整、但第 1 场的指纹对不上的一份结果：读的时候会去读第 1 场的正文 */
  const stored = {
    version: 1, genre: '写实悬疑。', checkedAt: '2026-12-01T00:00:00.000Z',
    scenes: [{ index: 1, hash: 'stale', findings: [], dropped: 0 }], threads: [], threadsChecked: 0, threadErrors: 0,
  };

  it.each([
    ['{"version":1}'], ['[]'], ['{"version":1,"scenes":{}}'], ['{}'], ['"x"'], ['{"version":1,"genre":"g","scenes":[]}'],
    ['{"scenes":[],"threads":{}}'], ['{"version":1,"genre":"g","scenes":[],"threads":[null]}'], ['{"version":1,"genre":"g","scenes":[null],"threads":[]}'],
  ])('genre-check.json 是 %s：/api/book 仍然是 200，当成没查过', async (content) => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    await writeFile(genreCheckPath(book), content, 'utf8');
    const r = await fetch(`${url}api/book`);
    expect(r.status).toBe(200);
    const info = await r.json();
    expect(info.genreCheck).toBeNull();
    expect(info).toMatchObject({ title: '灯塔', busy: null, intent: '灯塔的作者意图：写实悬疑，基调冷峻。' });
    expect(info.state.scenes).toHaveLength(2);
    // 这份文件只是不显示，没有被删掉或改写
    expect(await readFile(genreCheckPath(book), 'utf8')).toBe(content);
  });

  it('结果本身没问题、读它要用的别的东西读不出来（书里自带的提示词、某一场的正文）：也只是不显示', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    await writeFile(genreCheckPath(book), json(stored), 'utf8');
    const shown = (await (await fetch(`${url}api/book`)).json()).genreCheck;
    expect(shown).toMatchObject({ genre: '写实悬疑。', scenes: [], outdated: true });
    // 书里有 prompts/genre-check.md，但它是个文件夹
    await mkdir(join(book.dir, 'prompts', 'genre-check.md'), { recursive: true });
    const broken = await fetch(`${url}api/book`);
    expect(broken.status).toBe(200);
    expect(await broken.json()).toMatchObject({ title: '灯塔', genreCheck: null });
    await rm(join(book.dir, 'prompts'), { recursive: true });
    expect((await (await fetch(`${url}api/book`)).json()).genreCheck).toEqual(shown);
    // 第 1 场的正文读不了（不是“文件不在”）
    vi.spyOn(book, 'sceneText').mockRejectedValue(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
    const unreadable = await fetch(`${url}api/book`);
    expect(unreadable.status).toBe(200);
    expect((await unreadable.json()).genreCheck).toBeNull();
  });

  it('只接这一处：书正在写入的 409 照常给页面（页面会稍后再读），书本身读不出来照常报错', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    await writeFile(genreCheckPath(book), json(stored), 'utf8');
    const reading = vi.spyOn(book, 'sceneText').mockRejectedValue(Object.assign(new Error('这本书正在写入，等当前操作完成后再试。'), { status: 409 }));
    const locked = await fetch(`${url}api/book`);
    expect(locked.status).toBe(409);
    expect((await locked.json()).error).toContain('正在写入');
    reading.mockRestore();
    expect((await fetch(`${url}api/book`)).status).toBe(200);
    await writeFile(book.statePath, '{"version":1,"scenes":', 'utf8');
    expect((await fetch(`${url}api/book`)).ok).toBe(false);
  });
});

describe('打开某一场时，状态里有这一场、正文文件却不在（#56 的服务端一侧）', () => {
  it('读完状态、还没读到正文时这一场被撤回：连状态重读一遍，得到“没有这一场”，不是 500 加带路径的 ENOENT', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    const original = book.sceneText.bind(book);
    let reads = 0;
    vi.spyOn(book, 'sceneText').mockImplementation(async (i: number) => {
      // 撤回先改状态、再把正文移进 trash/，不经过改稿日志
      if (++reads === 1) await new Book(book.dir).undo();
      return original(i);
    });
    const r = await fetch(`${url}api/scenes/2`);
    expect(await r.json()).toEqual({ error: '没有第 2 场' });
    expect(r.status).toBe(404);
    // 重读时状态里已经没有第 2 场，不再去读正文
    expect(reads).toBe(1);
    expect((await (await fetch(`${url}api/scenes/1`)).json()).text).toBe(sceneBody('灯塔', 1));
  });

  it('撤回以后又原样放回去（重写没写成）：重读一遍就读到了，和平时读到的一样', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    const usual = await (await fetch(`${url}api/scenes/2`)).json();
    expect(usual).toMatchObject({ index: 2, text: sceneBody('灯塔', 2), last: { index: 2, revision: 'rev-2' } });
    const original = book.sceneText.bind(book);
    let reads = 0;
    vi.spyOn(book, 'sceneText').mockImplementation(async (i: number) => {
      if (++reads > 1) return original(i);
      const other = new Book(book.dir);
      const undone = await other.undo();
      try {
        return await original(i);
      } finally {
        expect(await other.restore(undone)).toEqual({ restored: true });
      }
    });
    const r = await fetch(`${url}api/scenes/2`);
    expect(await r.json()).toEqual(usual);
    expect(r.status).toBe(200);
    expect(reads).toBe(2);
  });

  it('正文文件真的不在了：只重读一次，409 加一句说得清的话，不带这台机器上的路径；书里的文件一个都不动', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    const kept = await readFile(book.scenePath(1), 'utf8');
    await rm(book.scenePath(1));
    const before = await snapshot(book.dir);
    const reading = vi.spyOn(book, 'sceneText');
    const r = await fetch(`${url}api/scenes/1`);
    const body = await r.json();
    expect(r.status).toBe(409);
    expect(body).toEqual({ error: '这一场刚被改动或撤回，请重新打开。一直打不开的话，是第 1 场的正文文件不见了。' });
    for (const part of [book.dir, 'ENOENT', tmpdir(), '0001.txt']) expect(json(body)).not.toContain(part);
    expect(reading).toHaveBeenCalledTimes(2);
    expect(await snapshot(book.dir)).toEqual(before);
    // 别的场次、整本书的信息照常
    expect((await fetch(`${url}api/scenes/2`)).status).toBe(200);
    expect((await fetch(`${url}api/book`)).status).toBe(200);
    // 文件放回来就又打得开
    await writeFile(book.scenePath(1), kept, 'utf8');
    expect((await (await fetch(`${url}api/scenes/1`)).json()).text).toBe(sceneBody('灯塔', 1));
  });

  it('书的文件读不出来时，给页面的报错只写相对书的文件夹的位置，不带这台机器上的路径', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    const state = await readFile(book.statePath, 'utf8');
    const clean = (text: string) => {
      for (const part of [book.dir, realpathSync(book.dir), tmpdir()]) expect(text).not.toContain(part);
      return text;
    };
    // 写了一半的 state.json：book.ts 的报错是给终端写的，带完整路径
    await writeFile(book.statePath, '{"version":1,"scenes":', 'utf8');
    for (const path of ['api/book', 'api/scenes/1', 'api/scenes/search?q=x']) {
      const r = await fetch(url + path);
      expect(r.status).toBe(500);
      const { error } = await r.json() as { error: string };
      expect(clean(error)).toMatch(/^state\.json 读不出来（不是合法的 JSON，可能只写了一半）：state\.json\n/);
    }
    // 命令的进度流里的报错也一样
    const events = await lines(await post(`${url}api/act`, { input: '/status' }));
    expect(events.at(-1)).toMatchObject({ type: 'error' });
    expect(clean(events.at(-1).message)).toContain('state.json 读不出来');
    // state.json 不在：Node 自己的 ENOENT
    await rm(book.statePath);
    const missing = await fetch(`${url}api/book`);
    expect(missing.status).toBe(500);
    expect(clean((await missing.json()).error)).toBe("ENOENT: no such file or directory, open 'state.json'");
    await writeFile(book.statePath, state, 'utf8');
    // book.json 不在：报错里是书的文件夹本身，只留文件夹的名字
    const config = await readFile(book.configPath, 'utf8');
    await rm(book.configPath);
    const noConfig = await fetch(`${url}api/book`);
    expect(noConfig.status).toBe(500);
    expect(clean((await noConfig.json()).error)).toBe(`不是一本书的文件夹（找不到 book.json）：${basename(book.dir)}`);
    await writeFile(book.configPath, config, 'utf8');
    expect((await fetch(`${url}api/book`)).status).toBe(200);
  });

  it('只接“正文文件不在”这一种：读不了的别的原因照常报错，书正在写入的 409 照常', async () => {
    const book = await makeBook('灯塔');
    const { url } = await start(book);
    const reading = vi.spyOn(book, 'sceneText').mockRejectedValue(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
    const denied = await fetch(`${url}api/scenes/1`);
    expect(denied.status).toBe(500);
    expect(await denied.json()).toEqual({ error: 'EACCES: permission denied' });
    expect(reading).toHaveBeenCalledTimes(1);
    reading.mockRejectedValue(Object.assign(new Error('这本书正在写入，等当前操作完成后再试。'), { status: 409 }));
    const locked = await fetch(`${url}api/scenes/1`);
    expect(locked.status).toBe(409);
    expect(await locked.json()).toEqual({ error: '这本书正在写入，等当前操作完成后再试。' });
    // 没有这一场的还是 404，不去读正文
    reading.mockClear();
    expect((await fetch(`${url}api/scenes/9`)).status).toBe(404);
    expect(reading).not.toHaveBeenCalled();
  });
});

describe('采纳绑定到打开时的正文版本和上一次采纳状态', () => {
  it('外部编辑不改变网页版本号，仍要核对正文再保存采纳', async () => {
    const book = await makeBook('外部编辑', 1, true);
    const raw = await book.sceneText(1);
    await book.updateState((s) => {
      s.scenes[0]!.contentHash = sceneContentHash(raw);
      return s;
    });
    const { url, bookId } = await start(book);
    const submit = () => post(url + 'api/accept', { index: 1, revision: 'rev-1', previous: null, accept: true }, { 'x-nh-book': bookId });
    await writeFile(book.scenePath(1), '编辑器里替换了整章。');
    const rejected = await submit();
    expect(rejected.status).toBe(409);
    expect((await rejected.json()).error).toContain('rebuild-memory');
    expect((await book.state()).scenes[0]!.acceptedAt).toBeUndefined();
    await writeFile(book.scenePath(1), raw);
    expect((await submit()).status).toBe(200);
  });
  it('拒绝旧页，撤回后保留较早场次的选择，取消采纳不能被旧快照复活', async () => {
    const book = await makeBook('采纳', 7, true);
    const { url, bookId } = await start(book);
    const change = { index: 1, revision: 'rev-1', previous: null, accept: true };
    const submit = (patch: object = {}) => post(url + 'api/accept', { ...change, ...patch }, { 'x-nh-book': bookId });
    expect((await submit({ revision: 'wrong' })).status).toBe(409);
    expect((await submit({ index: 2, revision: 'rev-2' })).status).toBe(400);
    expect((await submit({ previous: false })).status).toBe(400);
    const { acceptedAt } = await (await submit()).json();
    expect(acceptedAt).toBeTruthy();
    expect((await submit()).status).toBe(409);
    expect((await (await fetch(url + 'api/book')).json()).acceptance).toMatchObject({ accepted: 1, retained: 1 });
    await book.undo();
    expect((await book.state()).scenes[0]!.acceptedAt).toBe(acceptedAt);
    // 再写一场，快照里含“已采纳”。随后取消并撤回，不能从快照恢复旧选择。
    const before = await book.state();
    before.scenes.push({ ...before.scenes.at(-1)!, index: 7, revision: 'replacement' });
    await book.commit('新的结尾。', before);
    expect((await submit({ previous: acceptedAt, accept: false })).status).toBe(200);
    await book.undo();
    expect((await book.state()).scenes[0]!.acceptedAt).toBeUndefined();
  });
});
