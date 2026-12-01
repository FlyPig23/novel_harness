import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Book, type SceneTarget } from '../src/book.js';
import { Llm } from '../src/llm.js';
import { serve } from '../src/server.js';

const prose = await readFile(new URL('./fixtures/clean.txt', import.meta.url), 'utf8');
const makeLlm = vi.fn(async () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses([
    JSON.stringify({ goal: '找出日记', beats: ['翻开日记'], characters: [], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' }),
    prose,
    JSON.stringify({ summary: '她找到了日记。', characters: [], newHooks: [], resolvedHooks: [], facts: [] }),
  ].map((s) => fauxAssistantMessage(s)));
  return new Llm(models, faux.getModel(), true);
});

let book: Book;
let server: Server;
let url: string;
beforeEach(async () => {
  makeLlm.mockClear();
  book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-scene-actions-')), '测试', { sceneChars: 500, consistencyCheck: false, maxRetries: 0 });
  await book.setControlDoc('genre', '写实悬疑。');
  // 空书没写作者意图、也不给方向的话，/next 只提醒不写
  await book.setControlDoc('intent', '一个发生在海边小城的悬疑故事。');
  ({ server, url } = await serve(book, { port: 0, makeLlm }));
});
afterEach(async () => {
  if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (book) await rm(book.dir, { recursive: true, force: true });
});

function post(input: string, expectedScene?: unknown) {
  return fetch(`${url}api/act`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input, expectedScene }),
  });
}
async function act(input: string, expectedScene?: SceneTarget) {
  const r = await post(input, expectedScene);
  expect(r.status).toBe(200);
  return (await r.text()).trim().split('\n').map((line) => JSON.parse(line));
}

it('旧阅读器不能撤回后来追加的场次，旧书仍可通过当前阅读器撤回', async () => {
  const state = await book.state();
  const previous = { index: 1, createdAt: '2026-11-23T00:00:00Z', source: 'imported' as const, chars: 2, summary: '开头' };
  state.scenes.push(previous);
  await book.commit('开头', state);
  const { meta } = await (await fetch(`${url}api/scenes/1`)).json();
  const reader = { index: meta.index, revision: meta.createdAt };
  const events = await act('/next');
  const latest = events.find((e) => e.type === 'scene').scene;
  const before = await book.state();
  for (const cmd of ['/undo', '/rewrite']) {
    expect((await act(cmd, reader)).at(-1)).toMatchObject({ type: 'error' });
  }
  expect(makeLlm).toHaveBeenCalledTimes(1);
  expect(await book.state()).toEqual(before);
  expect((await act('/undo', { index: latest.index, revision: latest.revision })).at(-1)?.type).toBe('done');
  expect((await act('/undo', reader)).at(-1)?.type).toBe('done');
  expect((await book.state()).scenes).toEqual([]);
});

it('同一场以相同正文重写后，旧卡片和旧阅读器均不能修改新稿', async () => {
  const events = await act('/next');
  const first = events.find((e) => e.type === 'scene').scene;
  const card = { index: first.index, revision: first.revision };
  const read = await (await fetch(`${url}api/scenes/1`)).json();
  expect(read.meta).toMatchObject(card);
  const rewritten = await act('/rewrite', card);
  const latest = rewritten.find((e) => e.type === 'scene').scene;
  expect(latest.index).toBe(card.index);
  expect(latest.revision).toEqual(expect.any(String));
  expect(latest.revision).not.toBe(card.revision);
  expect((await book.sceneText(1)).trim()).toBe(read.text);
  expect((await act('/undo', card)).at(-1)?.type).toBe('error');
  expect((await act('/rewrite', { index: read.index, revision: read.meta.revision })).at(-1)?.type).toBe('error');
  expect((await post('/undo', { index: 1 })).status).toBe(400);
  expect(makeLlm).toHaveBeenCalledTimes(2);
  expect((await book.state()).scenes.at(-1)?.revision).toBe(latest.revision);
});

it('网页按原文件定位重复段落，保存期间拒绝删除，保存后支持单删和截尾', async () => {
  const line = '同一行。';
  const raw = `  🗝️ 开头\r\n${line}\r\n\r\n${line}\r\n`;
  const state = await book.state();
  for (const [i, text] of [raw, '中间一场。', '最后一场。'].entries()) {
    state.scenes.push({ index: i + 1, source: 'imported', createdAt: `v${i}`, chars: text.length, summary: text.trim() });
    await book.commit(text, state);
  }
  await writeFile(book.scenePath(1), raw);
  const read = async (index: number) => (await fetch(`${url}api/scenes/${index}`)).json();
  const change = (index: number, op: string, body: unknown, accept = 'application/json') => fetch(`${url}api/scenes/${index}/${op}`, {
    method: 'POST', headers: { 'content-type': 'application/json', accept }, body: JSON.stringify(body),
  });
  const first = await read(1);
  expect(first.text).toBe(raw.trim());
  expect(first.rawText).toBe(raw);
  expect(first.last).toEqual({ index: 3, revision: 'v2' });
  const search = () => fetch(`${url}api/scenes/search?q=${encodeURIComponent(line)}`).then((r) => r.json());
  const found = await search();
  expect(found.matches.map((hit: { paragraph: number }) => hit.paragraph)).toEqual([2, 3]);
  const { start } = found.matches[1];
  expect(start).toBe(raw.lastIndexOf(line));
  const edit = { start, end: start + line.length, original: line, replacement: '改动的那一行。', revision: 'v0' };
  expect((await change(1, 'paragraph', { ...edit, start: -1 })).status).toBe(400);
  expect((await change(1, 'remove', { revision: 'v0' })).status).toBe(400);

  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const extraction = JSON.stringify({ summary: '正文已核对。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
  faux.setResponses(Array.from({ length: 4 }, () => fauxAssistantMessage(extraction)));
  const llm = new Llm(models, faux.getModel(), true);
  makeLlm.mockImplementationOnce(async () => { entered.resolve(); await resume.promise; return llm; });
  const saving = change(1, 'paragraph', edit);
  try {
    await Promise.race([entered.promise, saving.then((r) => { throw new Error(`保存意外结束 ${r.status}`); })]);
    expect((await change(1, 'truncate', { revision: 'v0', expectedLast: first.last })).status).toBe(409);
  } finally {
    resume.resolve();
  }
  expect(await (await saving).json()).toEqual({ ok: true });
  expect((await read(1)).rawText).toBe(raw.slice(0, start) + edit.replacement + raw.slice(edit.end));
  expect((await search()).matches).toHaveLength(1);
  expect((await change(1, 'truncate', { revision: 'v0', expectedLast: first.last })).status).toBe(409);
  const middle = await read(2);
  makeLlm.mockResolvedValueOnce(llm);
  const removing = await change(2, 'remove', { revision: middle.meta.revision, expectedLast: middle.last }, 'application/x-ndjson');
  expect(removing.headers.get('content-type')).toContain('application/x-ndjson');
  const messages = (await removing.text()).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  expect(messages[0].progress).toContain('第 2 场');
  expect(messages.at(-1)).toEqual({ ok: true });
  const last = await read(2);
  expect(last.text).toBe('最后一场。');
  expect((await fetch(`${url}api/scenes/3`)).status).toBe(404);
  const current = await read(1);
  expect((await change(1, 'truncate', { revision: current.meta.revision, expectedLast: last.last })).status).toBe(200);
  expect((await (await fetch(`${url}api/book`)).json()).state.scenes).toEqual([]);
});
