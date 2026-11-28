/**
 * B4 impact check: page loaded while server busy never leaves 正在处理.
 * Temp book under os.tmpdir(), fake LLM, server on port 0 (127.0.0.1), headless Chrome with temp profile.
 */
import { ROOT, fake, sceneN, seededBook, snapshot } from './lib.mts';
import { launch } from './cdp.mts';
const { serve } = await import(`${ROOT}/src/server.ts`);

const book = await seededBook({}, 'nh-b4impact-');
let gate: Promise<void> = Promise.resolve();
let n = 0;
const { server, url } = await serve(book, {
  port: 0,
  makeLlm: async () => {
    const llm = fake(sceneN(n++ % 4));
    const call = llm.call.bind(llm);
    llm.call = async (o: unknown) => { await gate; return call(o); };
    return llm;
  },
});
console.log('server', url, 'book', book.dir);
const browser = await launch();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const api = async () => (await (await fetch(`${url}api/book`)).json());
const status = `document.getElementById('statusText').textContent`;
const ui = `${status} + ' | send=' + (document.getElementById('send').disabled ? 'disabled' : 'enabled') + ' | quick=' + ([...document.querySelectorAll('.quick button')].every((b) => b.disabled) ? 'all-disabled' : 'enabled') + ' | meta=' + document.getElementById('meta').textContent.split(' · ')[0]`;
const waitIdleServer = async () => { for (let i = 0; i < 200 && (await api()).busy !== null; i++) await sleep(50); };
let release!: () => void;
const hold = () => { gate = new Promise<void>((r) => { release = r; }); };
const free = () => { release(); gate = Promise.resolve(); };

try {
  const page = await browser.open(url);
  await page.until(`document.getElementById('title').textContent === '雨夜来信'`);
  console.log('initial:', await page.eval(ui));

  // ---- A. reload mid-generation ----
  console.log('\n== A. reload while server writing ==');
  hold();
  await page.eval(`document.querySelector('[data-cmd="/next"]').click()`);
  await page.until(`${status}.startsWith('正在处理')`);
  await page.reload();
  console.log('after reload (server busy=' + (await api()).busy + '):', await page.eval(ui));
  free();
  await waitIdleServer();
  console.log('server done: busy=', (await api()).busy, 'scenes', (await api()).state.scenes.map((s: any) => s.index));
  await sleep(5000);
  console.log('5s later page:', await page.eval(ui));
  console.log('book on disk:', await snapshot(book));
  await page.reload();
  console.log('after 2nd reload:', await page.eval(ui));

  // ---- B. second tab opened while first tab is writing ----
  console.log('\n== B. second tab opened during generation ==');
  hold();
  await page.eval(`document.querySelector('[data-cmd="/next"]').click()`);
  await page.until(`${status}.startsWith('正在处理')`);
  const page2 = await browser.open(url);
  await page2.until(`document.getElementById('title').textContent === '雨夜来信'`);
  console.log('tab2 at open:', await page2.eval(ui));
  free();
  await waitIdleServer();
  await page.until(`${status} === '空闲'`);
  await sleep(3000);
  console.log('tab1 after done:', await page.eval(ui));
  console.log('tab2 after done:', await page2.eval(ui));

  // ---- C. stream breaks mid-generation (no reload): act() catch -> finish -> refresh() ----
  console.log('\n== C. action stream breaks while server still writing ==');
  const page3 = await browser.open(url);
  await page3.until(`document.getElementById('title').textContent === '雨夜来信'`);
  // wrap fetch so the /api/act body errors after the first chunk; server keeps running
  await page3.eval(`(() => { const of = window.fetch; window.fetch = async (u, o) => { const r = await of(u, o); if (String(u) !== '/api/act' || !r.ok) return r; const rd = r.body.getReader(); let k = 0; const body = new ReadableStream({ async pull(c) { if (k++ >= 1) { c.error(new TypeError('network error')); return; } const x = await rd.read(); if (x.done) c.close(); else c.enqueue(x.value); } }); return new Response(body, { status: r.status, headers: r.headers }); }; return true; })()`);
  hold();
  await page3.eval(`document.querySelector('[data-cmd="/next"]').click()`);
  await page3.until(`[...document.querySelectorAll('.error')].some((x) => x.textContent.includes('连接断开'))`);
  await sleep(500);
  console.log('page3 after disconnect (server busy=' + (await api()).busy + '):', await page3.eval(ui));
  free();
  await waitIdleServer();
  await sleep(3000);
  console.log('page3 after server done:', await page3.eval(ui));
  console.log('book on disk:', await snapshot(book));
  const st = await api();
  console.log('server state scenes', st.state.scenes.map((s: any) => s.index), 'orphans', st.orphans);
} finally {
  await browser.close();
  server.close();
  server.closeAllConnections?.();
}
