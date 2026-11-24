import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { afterEach, describe, expect, it } from 'vitest';
import { Book, type State } from '../src/book.js';
import { Llm } from '../src/llm.js';
import { serve } from '../src/server.js';
import { parseInput, runAction, type ChatEvent } from '../src/session.js';

const opening = await readFile(new URL('./fixtures/opening.txt', import.meta.url), 'utf8');
const clean = await readFile(new URL('./fixtures/clean.txt', import.meta.url), 'utf8');
const json = (x: unknown) => JSON.stringify(x);

function fake(responses: string[]): Llm {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}

const plan = json({ goal: '林晚回想往事', beats: ['翻看照片', '找到日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' });
const extract = json({ summary: '林晚找到林晓的日记。', characters: [{ name: '林晚', status: '决定不睡', traits: '' }], newHooks: [], resolvedHooks: [], facts: [] });
const noIssues = json({ checks: [] });
/** 写一场需要的四次回复：规划、正文、一致性检查、提取 */
const oneScene = [plan, clean, noIssues, extract];

async function seededBook(): Promise<Book> {
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-chat-')), '雨夜来信', { sceneChars: 500 });
  const state: State = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [],
    nextHookId: 2,
  };
  await book.commit(opening, state);
  return book;
}

describe('parseInput：一句话变成一个固定动作', () => {
  it('命令、方向和问题', () => {
    expect(parseInput('让林晚去灯塔')).toEqual({ type: 'next', direction: '让林晚去灯塔' });
    expect(parseInput('林晚现在知道哪些事？')).toEqual({ type: 'ask', question: '林晚现在知道哪些事？' });
    expect(parseInput('/next')).toEqual({ type: 'next', direction: '' });
    expect(parseInput('/重写 结尾让她没接电话')).toEqual({ type: 'rewrite', direction: '结尾让她没接电话' });
    expect(parseInput('／撤回')).toEqual({ type: 'undo' });
    expect(parseInput('/focus 先别揭开灯塔的秘密')).toEqual({ type: 'focus', text: '先别揭开灯塔的秘密' });
    expect(parseInput('/ask 周叙是谁')).toEqual({ type: 'ask', question: '周叙是谁' });
    expect(parseInput('/STATUS')).toEqual({ type: 'status' });
  });
  it('不认识的命令和空输入不执行', () => {
    expect(parseInput('/delete-all').type).toBe('error');
    expect(parseInput('/focus').type).toBe('error');
    expect(parseInput('   ').type).toBe('error');
  });
});

describe('撤回', () => {
  it('状态恢复到写这一场之前，正文移到 trash/', async () => {
    const book = await seededBook();
    const before = await readFile(book.statePath, 'utf8');
    await runAction(book, async () => fake(oneScene), { type: 'next', direction: '翻出旧日记' }, () => {});
    const after = await book.state();
    expect(after.scenes.map((s) => s.index)).toEqual([1, 2]);
    expect(after.scenes[1]!.direction).toBe('翻出旧日记');

    const r = await book.undo();
    expect(r.index).toBe(2);
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    expect(await readFile(r.trashed, 'utf8')).toBe(clean.trim() + '\n');
    expect(await book.orphanScenes(await book.state())).toEqual([]);
  });

  it('没有撤回记录时不动任何文件', async () => {
    const book = await seededBook();
    await book.undo();                                  // 撤回导入的开头，书变成空的
    await expect(book.undo()).rejects.toThrow('还没有任何一场');
  });

  it('重写：撤回最后一场，沿用原来的方向再写', async () => {
    const book = await seededBook();
    await runAction(book, async () => fake(oneScene), { type: 'next', direction: '翻出旧日记' }, () => {});
    const llm = fake(oneScene);
    const events: ChatEvent[] = [];
    await runAction(book, async () => llm, { type: 'rewrite', direction: '' }, (e) => events.push(e));
    expect(llm.calls[0]!.prompt).toContain('翻出旧日记');
    expect((await book.state()).scenes.map((s) => s.index)).toEqual([1, 2]);
    expect(events.find((e) => e.type === 'scene')).toMatchObject({ scene: { index: 2, chosenAttempt: 1 } });
    expect(await readdir(join(book.dir, 'trash'))).toHaveLength(1);
  });

  it('导入的开头不能重写', async () => {
    const book = await seededBook();
    await expect(runAction(book, async () => fake([]), { type: 'rewrite', direction: '' }, () => {})).rejects.toThrow('不是写出来的');
  });
});

describe('提问', () => {
  it('只把状态和最近的原文发给模型，回答流式返回', async () => {
    const book = await seededBook();
    const llm = fake(['林晚刚收到照片（第 1 场）。']);
    const events: ChatEvent[] = [];
    await runAction(book, async () => llm, { type: 'ask', question: '林晚现在知道哪些事？' }, (e) => events.push(e));
    expect(llm.calls[0]!.step).toBe('ask');
    expect(llm.calls[0]!.prompt).toContain('照片是谁寄来的');
    expect(llm.calls[0]!.prompt).toContain('林晚现在知道哪些事？');
    expect(events.at(-1)).toEqual({ type: 'answer', text: '林晚刚收到照片（第 1 场）。' });
  });
});

describe('本地网页的服务', () => {
  let close: (() => void) | undefined;
  afterEach(() => close?.());

  async function start(responses: string[], gate?: Promise<void>) {
    const book = await seededBook();
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => { await gate; return fake(responses); } });
    close = () => server.close();
    return { book, url };
  }
  const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const lines = async (r: Response) => (await r.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));

  it('页面、书的状态、单场正文', async () => {
    const { url } = await start([]);
    expect(await (await fetch(url)).text()).toContain('<title>novel-harness</title>');
    const info = await (await fetch(`${url}api/book`)).json();
    expect(info).toMatchObject({ title: '雨夜来信', busy: null, totalChars: 387, consistencyCheck: true });
    const scene = await (await fetch(`${url}api/scenes/1`)).json();
    expect(scene.text).toContain('雨夜来信');
    expect((await fetch(`${url}api/scenes/9`)).status).toBe(404);
  });

  it('写一场：进度按行返回，最后是 done', async () => {
    const { book, url } = await start(oneScene);
    const events = await lines(await post(`${url}api/act`, { input: '翻出旧日记' }));
    const types = events.map((e) => e.type);
    expect(types[0]).toBe('action');
    expect(types).toContain('draft');
    expect(types).toContain('delta');
    expect(types).toContain('check');
    expect(types.at(-1)).toBe('done');
    expect(events.find((e) => e.type === 'scene').scene).toMatchObject({ index: 2, issues: [] });
    expect((await book.state()).scenes).toHaveLength(2);
  });

  it('出错时返回 error 事件，书不变', async () => {
    const { book, url } = await start([]);
    const events = await lines(await post(`${url}api/act`, { input: '/rewrite' }));
    expect(events.at(-1)).toMatchObject({ type: 'error' });
    expect((await book.state()).scenes).toHaveLength(1);
  });

  it('同一时间只执行一个动作', async () => {
    let release!: () => void;
    const { url } = await start(oneScene, new Promise<void>((r) => { release = r; }));
    const first = await post(`${url}api/act`, { input: '翻出旧日记' });     // 响应头已经回来，模型还在等
    const second = await post(`${url}api/act`, { input: '/status' });
    expect(second.status).toBe(409);
    expect((await second.json()).error).toContain('写下一场');
    expect((await (await fetch(`${url}api/book`)).json()).busy).toBe('写下一场：翻出旧日记');
    release();
    expect((await lines(first)).at(-1)).toEqual({ type: 'done' });
    expect((await post(`${url}api/act`, { input: '/status' })).status).toBe(200);
  });

  it('改当前重点', async () => {
    const { book, url } = await start([]);
    expect((await post(`${url}api/doc`, { which: 'focus', text: '先别揭开灯塔的秘密' })).status).toBe(200);
    expect(await book.controlDoc('focus')).toBe('先别揭开灯塔的秘密');
    expect((await post(`${url}api/doc`, { which: 'book.json', text: 'x' })).status).toBe(400);
  });

  it('挡住跨站请求和非本机地址', async () => {
    const { url } = await start([]);
    // 别的网站能直接发的“简单请求”（不是 JSON）
    const form = await fetch(`${url}api/act`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"input":"/undo"}' });
    expect(form.status).toBe(415);
    expect((await post(`${url}api/act`, { input: '/undo' }, { origin: 'https://evil.example' })).status).toBe(403);
    // 借别的域名指向本机
    const status = await new Promise<number>((resolve, reject) => {
      const u = new URL(url);
      request({ host: u.hostname, port: u.port, path: '/api/book', headers: { host: `evil.example:${u.port}` } }, (res) => { res.resume(); resolve(res.statusCode!); })
        .on('error', reject).end();
    });
    expect(status).toBe(403);
  });
});
