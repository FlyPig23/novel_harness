import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
