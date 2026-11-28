/**
 * Independent repro of claim B3: result-card buttons on older scene cards act on the newest scene.
 * Temp book in os.tmpdir(), fake LLM (fauxProvider), server on port 0 (127.0.0.1), own headless Chrome with temp profile.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const pi = await import(`${ROOT}/node_modules/@earendil-works/pi-ai/dist/index.js`);
const { Book } = await import(`${ROOT}/src/book.ts`);
const { Llm } = await import(`${ROOT}/src/llm.ts`);
const { serve } = await import(`${ROOT}/src/server.ts`);

const opening = await readFile(`${ROOT}/test/fixtures/opening.txt`, 'utf8');
const J = JSON.stringify;
const plan = J({ goal: '林晚继续追查', beats: ['出门', '发现线索'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '回家' });
const extract = J({ summary: '林晚又查到一点线索。', characters: [{ name: '林晚', status: '在追查', traits: '' }], newHooks: [], resolvedHooks: [], facts: [] });
const noIssues = J({ checks: [] });

// Distinct texts, each with a unique marker so we can tell which version sits in scenes/NNNN.txt
const TEXTS = [
  'MARK-A 清晨的雾还没有散开，林晚沿着防波堤一直走到尽头。潮水退得很远，礁石上挂满了墨绿色的海藻，几只白鹭在浅滩里低头找食。她在一块平整的石头上坐下，把那张照片又拿出来看了一遍。照片背后用铅笔写着一个日期，笔迹很淡，像是写的人不太确定。远处的渔船陆续回港，柴油机的声音一阵一阵传过来。她想起妹妹小时候最怕这种声音，每次都要捂住耳朵跑回家。太阳慢慢升起来，雾气被晒成一缕一缕的白烟，贴着水面往外飘。她站起身，拍掉裤子上的沙子，决定先去镇上的照相馆问问。照相馆的老板姓何，在这条街上开了三十年的店，镇上谁家办喜事都找他拍照。',
  'MARK-B 照相馆的门脸很窄，玻璃橱窗里摆着几张褪色的结婚照。门上的铃铛响了一下，柜台后面的老人抬起头，推了推老花镜。林晚把照片放在玻璃台面上，没有说话。老人拿起放大镜看了很久，又翻过来看背面的日期，手指在纸边上来回摸着。他说这种相纸早就不生产了，镇上只有他店里用过，后来厂子倒闭，剩下的几盒一直锁在库房里。林晚问他还记不记得是谁来冲洗的。老人摇摇头，起身走进里屋，过了一会儿抱出一本发黄的登记簿。纸页受过潮，很多字已经洇开，看不清楚。他一页一页往后翻，翻到中间停了下来，用指甲在某一行上划了一道浅浅的印子。',
  'MARK-C 傍晚下起了小雨，街边的排水沟很快积满了水。林晚撑着伞从邮局出来，手里多了一个牛皮纸信封。信封上没有寄件人的地址，邮戳也被雨水泡得模糊不清。她在公交站的棚子下面拆开信封，里面只有一把旧铜钥匙和一张手绘的地图。地图画得很潦草，几条歪歪扭扭的线条中间圈出了一个小方块，旁边写着灯塔两个字。公交车来了又走，她一直没有上车。雨越下越大，打在铁皮棚顶上，像有人在不停地敲门。她把钥匙攥在手心里，金属的凉意一点一点渗进皮肤。等她回过神来，街上的路灯已经全部亮了，水洼里映着一圈一圈昏黄的光。她终于站起来，沿着湿漉漉的人行道往家的方向走去，一路上反复想着地图上那个被圈起来的小方块，想着父亲当年为什么从来不让她们靠近那座灯塔，也想着寄信的人究竟是在帮她，还是在引她过去。',
];
let made = 0;
function fakeLlm() {
  const text = TEXTS[made++ % TEXTS.length]!;
  const faux = pi.fauxProvider();
  const models = pi.createModels();
  models.setProvider(faux.provider);
  faux.setResponses([plan, text, noIssues, extract].map((r: string) => pi.fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}

const dir = await mkdtemp(join(tmpdir(), 'nh-b3-skeptic-'));
const book = await Book.create(dir, '雨夜来信', { sceneChars: 500 });
await book.commit(opening, {
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片。', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
  hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
  facts: [], relations: [], nextHookId: 2,
});
await book.setControlDoc('genre', '写实的悬疑故事，不出现超自然现象。');

const { server, url } = await serve(book, { port: 0, makeLlm: async () => fakeLlm() });
console.log('server (temp book) at', url, 'book dir', dir);

// ---- minimal CDP client ----
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = await mkdtemp(join(tmpdir(), 'nh-b3-chrome-'));
const proc = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
  '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise<string>((res, rej) => {
  let b = '';
  const t = setTimeout(() => rej(new Error('chrome timeout ' + b)), 20000);
  proc.stderr!.on('data', (d) => { b += d; const m = b.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(t); res(m[1]!); } });
});
const ws = new WebSocket(wsUrl);
await new Promise((r) => (ws.onopen = r));
let seq = 0;
const waiting = new Map<number, (m: any) => void>();
ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); if (m.id && waiting.has(m.id)) { waiting.get(m.id)!(m); waiting.delete(m.id); } };
const cdp = (method: string, params: object = {}, sessionId?: string) => new Promise<any>((res, rej) => {
  const id = ++seq; waiting.set(id, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
  ws.send(J({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function bookState() { return (await (await fetch(`${url}api/book`)).json()); }
async function sceneFile(i: number) { try { return (await readFile(book.scenePath(i), 'utf8')).slice(0, 6); } catch { return '(missing)'; } }
async function snapshot(label: string) {
  const s = await bookState();
  const idx = s.state.scenes.map((x: any) => x.index);
  const files = await Promise.all(idx.map(async (i: number) => `${i}:${await sceneFile(i)}`));
  const trash = (await readdir(join(dir, 'trash')).catch(() => [])).sort();
  console.log(`[${label}] scenes=${J(idx)} files=${J(files)} trash=${J(trash)} busy=${s.busy}`);
}

try {
  const { targetId } = await cdp('Target.createTarget', { url });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  await cdp('Runtime.enable', {}, sessionId);
  const ev = async (expr: string) => {
    const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error('page error: ' + J(r.exceptionDetails).slice(0, 300));
    return r.result.value;
  };
  const until = async (expr: string, ms = 20000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { try { if (await ev(expr)) return; } catch {} await sleep(100); }
    throw new Error('timeout waiting for ' + expr);
  };
  const idle = `document.getElementById('statusText').textContent === '空闲'`;
  const cards = `[...document.querySelectorAll('.result')].map(r => r.querySelector('.tag').textContent + ' -> ' + [...r.querySelectorAll('button')].map(b => b.textContent + (b.disabled ? '[disabled]' : '[enabled]')).join(', '))`;
  const infos = `[...document.querySelectorAll('.card .info')].map(x => x.textContent).filter(t => t.startsWith('已撤回'))`;

  await until(`document.getElementById('title').textContent === '雨夜来信'`);
  await snapshot('start');

  // Write scenes 2 and 3 via the quick "写下一场" button, in one page session
  for (const n of [1, 2]) {
    await ev(`document.querySelector('.quick [data-cmd="/next"]').click()`);
    await until(`document.querySelectorAll('.result').length === ${n} && ${idle}`);
  }
  await snapshot('after writing 2 and 3');
  console.log('cards:', J(await ev(cards), null, 1));

  // Step A: click 撤回 on the "第 2 场已保存" card
  const c0 = await ev(`document.querySelectorAll('.result')[0].querySelector('.tag').textContent`);
  const b0 = await ev(`(() => { const b = document.querySelectorAll('.result')[0].querySelectorAll('button')[1]; const t = b.textContent + (b.disabled ? '[disabled]' : '[enabled]'); b.click(); return t; })()`);
  console.log(`\nClicked "${b0}" on card "${c0}"`);
  await until(`(${infos}).length >= 1 && ${idle}`);
  console.log('page says:', J(await ev(infos)));
  await snapshot('after 撤回 on scene-2 card');
  console.log('cards:', J(await ev(cards), null, 1));

  // Step B: click 重写这一场 on the stale "第 3 场已保存" card
  const c1 = await ev(`document.querySelectorAll('.result')[1].querySelector('.tag').textContent`);
  const b1 = await ev(`(() => { const b = document.querySelectorAll('.result')[1].querySelectorAll('button')[0]; const t = b.textContent + (b.disabled ? '[disabled]' : '[enabled]'); b.click(); return t; })()`);
  console.log(`\nClicked "${b1}" on card "${c1}"`);
  try { await until(`(${infos}).length >= 2 && document.querySelectorAll('.result').length === 3 && ${idle}`); }
  catch (e) { console.log('WAIT FAILED; last card text:', await ev(`[...document.querySelectorAll('.card')].at(-1).innerText.slice(0, 600)`)); await snapshot('on timeout'); throw e; }
  console.log('page says:', J(await ev(infos)));
  await snapshot('after 重写这一场 on stale scene-3 card');
  console.log('cards:', J(await ev(cards), null, 1));
} finally {
  ws.close();
  proc.kill('SIGKILL');
  server.close();
  (server as any).closeAllConnections?.();
  await sleep(300);
  await rm(profile, { recursive: true, force: true }).catch(() => {});
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
