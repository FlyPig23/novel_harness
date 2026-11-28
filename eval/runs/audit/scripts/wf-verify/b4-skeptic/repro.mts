/**
 * B4 skeptic check: does a page loaded/reloaded while the server is busy stay stuck on 正在处理?
 * Temp book in os.tmpdir(), fake LLM (fauxProvider), server on port 0 (127.0.0.1), private headless Chrome profile.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const pi = await import('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js');
const { Book } = await import(`${ROOT}/src/book.ts`);
const { Llm } = await import(`${ROOT}/src/llm.ts`);
const { serve } = await import(`${ROOT}/src/server.ts`);

const opening = await readFile(`${ROOT}/test/fixtures/opening.txt`, 'utf8');
const clean = await readFile(`${ROOT}/test/fixtures/clean.txt`, 'utf8');
const j = JSON.stringify;
const plan = j({ goal: '林晚回想往事', beats: ['翻看照片', '找到日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' });
const extract = j({ summary: '林晚找到林晓的日记。', characters: [{ name: '林晚', status: '决定不睡', traits: '' }], newHooks: [], resolvedHooks: [], facts: [] });
const noIssues = j({ checks: [] });
const T2 = `清晨的长途汽车站冷得像冰窖。林晚缩在候车室角落的塑料椅上，手里攥着一张去南港的车票，票面上的日期被汗水洇得发软。广播里断断续续地报着车次，有个抱孩子的女人在售票窗口和人吵架，声音尖利，盖过了喇叭。\n她想起妹妹十二岁那年，也是在这个车站走丢过一次。那天父亲找了整整一个下午，最后在小卖部后面的煤堆旁边找到她，她蹲在那里数蚂蚁，说自己只是想看看汽车开走以后会去哪里。\n检票口开了。林晚站起来，腿有些麻，扶着椅背缓了一会儿。司机是个四十来岁的胖男人，嘴里叼着没点的烟，接过车票随手撕掉一角。车厢里一股柴油和橘子皮混在一起的味道，她挑了靠窗的位置坐下，把背包抱在膝盖上。\n汽车驶出城区，路两边的稻田灰蒙蒙的，偶尔闪过一两座砖窑。她靠着玻璃，看着自己的影子在窗上忽明忽暗，心里反复默念着那个地址。`;
const T3 = `南港的旧邮局在一条斜坡街的尽头，墙皮剥落，门口的绿色邮筒锈出了一圈红边。周叙推门进去的时候，柜台后面只坐着一个戴老花镜的女职员，正低头往信封上贴邮票，贴一张，用拳头压一下。\n他把证件放在柜台上，说想查三年前的一张汇款单。女职员抬起眼皮看了看他，又看了看证件，慢吞吞地起身，去后面的铁皮柜里翻找。柜门吱呀作响，灰尘在斜射进来的光柱里打转。\n过了快二十分钟，她抱出一本厚厚的登记簿，翻到某一页，用指甲在一行字上划了划。汇款人一栏写着一个陌生的名字，地址却是城西的一家修车铺。周叙掏出本子抄下来，手指在纸上停了很久。\n走出邮局，街上起了风，一张旧报纸贴着地面翻滚过去。对面茶馆的老板娘探出头来，冲他喊了一声，问要不要进来喝碗热茶。他摇摇头，竖起衣领，朝坡下走去。`;
const TEXTS = [clean, T2, T3];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- temp book ----
const dir = await mkdtemp(join(tmpdir(), 'nh-b4-skeptic-'));
const book = await Book.create(dir, '雨夜来信', { sceneChars: 500 });
await book.commit(opening, {
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
  hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
  facts: [], relations: [], nextHookId: 2,
});
await book.setControlDoc('genre', '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象。');

// ---- fake LLM with a gate on every call ----
let gate: Promise<void> = Promise.resolve();
let release: () => void = () => {};
const closeGate = () => { gate = new Promise<void>((r) => { release = r; }); };
let llmCount = 0;
function makeFake() {
  llmCount++;
  const faux = pi.fauxProvider();
  const models = pi.createModels();
  models.setProvider(faux.provider);
  faux.setResponses([plan, TEXTS[(llmCount - 1) % TEXTS.length]!, noIssues, extract].map((r) => pi.fauxAssistantMessage(r)));
  const llm = new Llm(models, faux.getModel(), true);
  const orig = llm.call.bind(llm);
  llm.call = async (o: any) => { await gate; return orig(o); };
  return llm;
}
const { server, url } = await serve(book, { port: 0, makeLlm: async () => makeFake() });
console.log('server', url, 'book', dir);
const api = async () => (await (await fetch(`${url}api/book`)).json()) as any;

// ---- minimal CDP client over a private headless Chrome ----
const profile = await mkdtemp(join(tmpdir(), 'nh-b4-chrome-'));
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions',
  '--disable-default-apps', '--metrics-recording-only', '--window-size=1280,900', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
const ws: WebSocket = await new Promise((resolve, reject) => {
  let err = '';
  const t = setTimeout(() => reject(new Error('chrome timeout ' + err)), 20000);
  chrome.stderr!.on('data', (d) => {
    err += d;
    const m = err.match(/DevTools listening on (ws:\/\/\S+)/);
    if (m) { clearTimeout(t); const s = new WebSocket(m[1]!); s.onopen = () => resolve(s); s.onerror = () => reject(new Error('ws')); }
  });
});
let seq = 0;
const waiters = new Map<number, (m: any) => void>();
ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); if (m.id && waiters.has(m.id)) { waiters.get(m.id)!(m); waiters.delete(m.id); } };
const cdp = (method: string, params: object = {}, sessionId?: string) => new Promise<any>((res, rej) => {
  const id = ++seq;
  waiters.set(id, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});
async function newTab(u: string) {
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  await cdp('Runtime.enable', {}, sessionId);
  await cdp('Page.enable', {}, sessionId);
  const ev = async (expr: string) => {
    const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (expr: string, ms = 15000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (await ev(expr).catch(() => false)) return; await sleep(100); }
    throw new Error('timeout waiting for ' + expr);
  };
  const go = async () => {
    await cdp('Page.navigate', { url: u }, sessionId);
    await sleep(300);
    await waitFor(`document.readyState==='complete' && document.getElementById('title') && document.getElementById('title').textContent==='雨夜来信'`);
    await sleep(300); // let the initial refresh() finish
  };
  await go();
  return { ev, waitFor, go, sessionId, targetId };
}
const snap = `JSON.stringify({
  status: document.getElementById('statusText').textContent,
  dotBusy: document.getElementById('dot').classList.contains('busy'),
  sendDisabled: document.getElementById('send').disabled,
  quickAllDisabled: [...document.querySelectorAll('.quick button')].every(b => b.disabled),
  meta: document.getElementById('meta').textContent.split(' · ')[0],
  userMsgs: document.querySelectorAll('.msg.user').length,
})`;

try {
  // ================= Control: same tab, no reload =================
  const tab = await newTab(url);
  console.log('\n[control] initial:', await tab.ev(snap));
  await tab.ev(`document.querySelector('.quick button[data-cmd="/next"]').click()`);
  await tab.waitFor(`document.getElementById('statusText').textContent==='空闲' && document.querySelectorAll('.result').length===1`);
  console.log('[control] after own /next finished:', await tab.ev(snap), 'server scenes', (await api()).state.scenes.length);

  // ================= Scenario A: reload mid-generation =================
  closeGate();
  await tab.ev(`document.querySelector('.quick button[data-cmd="/next"]').click()`);
  await tab.waitFor(`document.getElementById('statusText').textContent.startsWith('正在处理')`);
  console.log('\n[A] busy before reload: server.busy =', (await api()).busy);
  await tab.go(); // reload (navigate to same URL) while server busy
  console.log('[A] after reload, server still busy:', await tab.ev(snap), 'server.busy =', (await api()).busy);
  release(); gate = Promise.resolve();
  for (let i = 0; i < 100 && (await api()).busy !== null; i++) await sleep(100);
  const a = await api();
  console.log('[A] server done: busy =', a.busy, 'scenes =', a.state.scenes.length);
  await sleep(5000);
  console.log('[A] page 5s later:', await tab.ev(snap));
  // try every in-page avenue that might recover
  await tab.ev(`(() => { const i = document.getElementById('input'); i.value='/status'; document.getElementById('form').requestSubmit(); return 1; })()`);
  await sleep(500);
  console.log('[A] after submitting /status:', await tab.ev(snap), 'input still =', JSON.stringify(await tab.ev(`document.getElementById('input').value`)));
  await tab.ev(`(() => { for (const b of document.querySelectorAll('[role=tab]')) b.click(); return 1; })()`);
  await sleep(300);
  console.log('[A] after clicking every pane tab:', await tab.ev(snap));
  await tab.ev(`(async () => { openDocs('focus', false); const ta = document.getElementById('doc-focus'); ta.value = '先别揭开谜底'; ta.dispatchEvent(new Event('input', {bubbles:true})); ta.parentElement.querySelector('.bar button').click(); await new Promise(r => setTimeout(r, 1000)); return 1; })()`);
  console.log('[A] after saving focus doc (calls refresh()):', await tab.ev(snap), 'server focus =', JSON.stringify((await api()).focus));
  // fire focus/visibility events in case something listens
  await tab.ev(`window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); 1`);
  await sleep(500);
  console.log('[A] after focus/visibilitychange events:', await tab.ev(snap));
  const scenesBeforeManual = (await api()).state.scenes.length;
  await tab.go();
  console.log('[A] after a second manual reload:', await tab.ev(snap), 'server scenes', scenesBeforeManual);

  // ================= Scenario B: fresh tab opened while another client is busy =================
  closeGate();
  const ctl = new AbortController();
  const streamDone = (async () => {
    const r = await fetch(`${url}api/act`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input: '/next' }), signal: ctl.signal });
    const t = await r.text();
    return t.split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((e: any) => e.type === 'error' ? 'error:' + e.message : e.type).filter((x: string) => x !== 'delta').join(',');
  })();
  for (let i = 0; i < 50 && (await api()).busy === null; i++) await sleep(50);
  const tab2 = await newTab(url);
  console.log('\n[B] new tab while other client busy:', await tab2.ev(snap));
  release(); gate = Promise.resolve();
  console.log('[B] other client stream events:', await streamDone);
  const b = await api();
  console.log('[B] server done: busy =', b.busy, 'scenes =', b.state.scenes.length);
  await sleep(5000);
  console.log('[B] new tab 5s later:', await tab2.ev(snap));
} finally {
  try { ws.close(); } catch {}
  chrome.kill('SIGKILL');
  server.close();
  (server as any).closeAllConnections?.();
  await sleep(300);
  await rm(profile, { recursive: true, force: true }).catch(() => {});
  await rm(dir, { recursive: true, force: true }).catch(() => {});
  console.log('\ncleaned up; llm instances made =', llmCount);
}
