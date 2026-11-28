/**
 * B4 check: load the real web/index.html in headless Chrome while the server is busy
 * (fake LLM gated on a promise), then let the server finish and see whether the page recovers.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const pi = await import(`${ROOT}/node_modules/@earendil-works/pi-ai/dist/index.js`);
const { Book } = await import(`${ROOT}/src/book.ts`);
const { Llm } = await import(`${ROOT}/src/llm.ts`);
const { serve } = await import(`${ROOT}/src/server.ts`);

const opening = await readFile(`${ROOT}/test/fixtures/opening.txt`, 'utf8');
const clean = await readFile(`${ROOT}/test/fixtures/clean.txt`, 'utf8');
const j = JSON.stringify;
const plan = j({ goal: '林晚回想往事', beats: ['翻看照片', '找到日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' });
const extract = j({ summary: '林晚找到林晓的日记。', characters: [{ name: '林晚', status: '决定不睡', traits: '' }], newHooks: [], resolvedHooks: [], facts: [] });
const responses = [plan, clean, j({ checks: [] }), extract];
function fake() {
  const faux = pi.fauxProvider();
  const models = pi.createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => pi.fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}

const dir = await mkdtemp(join(tmpdir(), 'nh-b4-verify-'));
const book = await Book.create(dir, '雨夜来信', { sceneChars: 500 });
await book.commit(opening, {
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片。', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
  hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
  facts: [], relations: [], nextHookId: 2,
});

await book.setControlDoc('genre', '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。');
let release!: () => void;
const gate = new Promise<void>((r) => { release = r; });
const { server, url } = await serve(book, { port: 0, makeLlm: async () => { await gate; return fake(); } });
console.log('server (temp book) at', url);

// Chrome via CDP, own temp profile
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = await mkdtemp(join(tmpdir(), 'nh-b4-chrome-'));
const proc = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
  '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync',
  '--disable-extensions', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise<string>((res, rej) => {
  let buf = '';
  const t = setTimeout(() => rej(new Error('chrome timeout')), 20000);
  proc.stderr!.on('data', (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(t); res(m[1]!); } });
});
const ws = new WebSocket(wsUrl);
await new Promise<void>((r) => { ws.onopen = () => r(); });
let id = 0;
const pending = new Map<number, (m: any) => void>();
ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); if (m.id && pending.has(m.id)) { pending.get(m.id)!(m); pending.delete(m.id); } };
const send = (method: string, params: object = {}, sessionId?: string) => new Promise<any>((r) => {
  const n = ++id; pending.set(n, r); ws.send(j({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }));
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

try {
  // 1. Start an action from "another tab" (or the same tab just before reload): server goes busy.
  const actResp = fetch(`${url}api/act`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: j({ input: '翻出旧日记' }) });
  await sleep(200);
  console.log('server busy before page load:', (await (await fetch(`${url}api/book`)).json()).busy);

  // 2. Load the page fresh while busy.
  const { result: { targetId } } = await send('Target.createTarget', { url });
  const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, sessionId);
  const ev = async (expr: string) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId)).result?.result?.value;
  for (let i = 0; i < 100 && (await ev(`document.getElementById('title')?.textContent`)) !== '雨夜来信'; i++) await sleep(100);
  const snap = `JSON.stringify({ status: document.getElementById('statusText').textContent, sendDisabled: document.getElementById('send').disabled,
    quickAllDisabled: [...document.querySelectorAll('.quick button')].every((b) => b.disabled), meta: document.getElementById('meta').textContent.split(' · ')[0] })`;
  console.log('page after load (server busy):', await ev(snap));

  // 3. Let the server finish.
  release();
  const lines = (await (await actResp).text()).trim().split('\n').map((l) => JSON.parse(l));
  console.log('action stream ended with:', lines.at(-1));
  console.log('server after finish: busy =', (await (await fetch(`${url}api/book`)).json()).busy, 'scenes =', (await book.state()).scenes.length);

  // 4. Wait and check the page again (does anything poll?).
  await sleep(10000);
  console.log('page 10s after server finished:', await ev(snap));
  // Count /api/book fetches the page made after load (via performance entries).
  console.log('page /api/book fetches total:', await ev(`performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/book')).length`));
  // 5. Try to submit.
  await ev(`(() => { const i = document.getElementById('input'); i.value = '/status'; document.getElementById('form').requestSubmit(); })()`);
  await sleep(500);
  console.log('after submitting /status: user msgs =', await ev(`document.querySelectorAll('.msg.user').length`), ' input still =', await ev(`document.getElementById('input').value`));
  // 6. A manual reload does recover.
  await send('Page.reload', {}, sessionId);
  await sleep(500);
  for (let i = 0; i < 100 && (await ev(`document.getElementById('title')?.textContent`)) !== '雨夜来信'; i++) await sleep(100);
  console.log('page after manual reload:', await ev(snap));
} finally {
  ws.close();
  proc.kill('SIGKILL');
  server.close();
  server.closeAllConnections?.();
  await sleep(300);
  await rm(profile, { recursive: true, force: true }).catch(() => {});
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
