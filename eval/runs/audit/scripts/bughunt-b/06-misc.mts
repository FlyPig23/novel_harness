/** 一些没发现问题的检查，留作记录：旧书、空书、Windows 换行、页面断开。运行：cd <项目根目录> && npx tsx <本文件> */
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, Book, fake, oneScene, sceneN, seededBook, snapshot, opening } from './lib.mts';
const { runAction, statusText } = await import(`${ROOT}/src/session.ts`);
const { serve } = await import(`${ROOT}/src/server.ts`);
const { writeNextScene } = await import(`${ROOT}/src/pipeline.ts`);
const tryIt = async (label: string, f: () => Promise<unknown>) => {
  try { const r = await f(); console.log(`ok   ${label}${typeof r === 'string' ? `：${r}` : ''}`); } catch (e: any) { console.log(`FAIL ${label}：${String(e.message).slice(0, 300)}`); }
};

// ---- 旧书：book.json 只有最早的几项，state.json 没有 relations，没有 genre.md / relations.md / history ----
const dir = await mkdtemp(join(tmpdir(), 'nh-bughunt-old-'));
await mkdir(join(dir, 'scenes'), { recursive: true });
await writeFile(join(dir, 'book.json'), JSON.stringify({ title: '旧书', model: 'm', baseUrl: 'http://127.0.0.1:9/v1', disableThinking: true, sceneChars: 500, recentChars: 2400, importChunk: 3000, maxRetries: 2, selfRepeatMax: 0.05, overlapPrevMax: 0.06 }));
await writeFile(join(dir, 'state.json'), JSON.stringify({ version: 1, scenes: [{ index: 1, source: 'generated', chars: 387, summary: '林晚收到照片。', createdAt: '2026-11-01T00:00:00Z', metrics: { selfRepeat: 0, overlapPrev: 0, attempts: 1 } }], characters: [{ name: '林晚', traits: '', status: '', firstScene: 1, lastScene: 1 }], hooks: [], facts: [], nextHookId: 1 }));
await writeFile(join(dir, 'scenes', '0001.txt'), opening);
await writeFile(join(dir, 'intent.md'), '# 作者意图\r\n\r\n（这本书长期想写成什么：题材、基调、主线、结局方向。写作时每一场都会参考这里。）\r\n写实悬疑。\r\n不出现超自然。\r\n');
await writeFile(join(dir, 'focus.md'), '');
const old = new Book(dir);
await tryIt('旧书 config()', async () => JSON.stringify(await old.config()).slice(0, 80));
await tryIt('旧书 statusText', async () => (await statusText(old)).split('\n')[0]);
await tryIt('旧书 intent（CRLF）', async () => JSON.stringify(await old.controlDoc('intent')));
await tryIt('旧书 undo（没有 history）', async () => { try { await old.undo(); return '撤回了？'; } catch (e: any) { return e.message; } });
await tryIt('旧书 写下一场', async () => { const r = await writeNextScene(old, fake(['写实的悬疑故事。不出现超自然现象。', ...sceneN(1)]), {}); return `第 ${r.index} 场`; });
await tryIt('旧书 之后', async () => snapshot(old));
await tryIt('旧书 /undo', async () => { await old.undo(); return snapshot(old); });

// ---- 空书 ----
const empty = await Book.create(await mkdtemp(join(tmpdir(), 'nh-bughunt-empty-')), '空书', { sceneChars: 500 });
await tryIt('空书 status', async () => (await statusText(empty)).split('\n')[0]);
await tryIt('空书 ask', async () => { const ev: any[] = []; await runAction(empty, async () => fake(['还没有内容。']), { type: 'ask', question: '谁是主角？' }, (e: any) => ev.push(e)); return ev.at(-1).text; });
await tryIt('空书 undo', async () => { try { await empty.undo(); return '?'; } catch (e: any) { return e.message; } });
await tryIt('空书 rewrite', async () => { try { await runAction(empty, async () => fake([]), { type: 'rewrite', direction: '' }, () => {}); return '?'; } catch (e: any) { return e.message; } });

// ---- 页面断开：正在写的一场照常保存，busy 清掉 ----
const book = await seededBook();
let release!: () => void;
const gate = new Promise<void>((r) => { release = r; });
const { server, url } = await serve(book, { port: 0, makeLlm: async () => { const llm = fake(oneScene); const call = llm.call.bind(llm); llm.call = async (o: unknown) => { await gate; return call(o); }; return llm; } });
const ac = new AbortController();
const r = await fetch(`${url}api/act`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input: '翻出旧日记' }), signal: ac.signal });
const reader = r.body!.getReader();
await reader.read();
ac.abort();
await new Promise((x) => setTimeout(x, 200));
release();
for (let i = 0; i < 50 && (await (await fetch(`${url}api/book`)).json()).busy !== null; i++) await new Promise((x) => setTimeout(x, 100));
await tryIt('断开后 busy / 场次', async () => { const i = await (await fetch(`${url}api/book`)).json(); return `busy=${i.busy} ${await snapshot(book)}`; });
server.close(); server.closeAllConnections?.();
