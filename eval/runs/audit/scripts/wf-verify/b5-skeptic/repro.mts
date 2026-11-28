/**
 * B5 skeptic repro: genre-check.json after undo / rewrite; hook-ID reuse in panel and /status.
 * Runs entirely on a temp book with a faux LLM. Starts the web server on a random high port bound to 127.0.0.1.
 */
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const pi = await import(`${ROOT}/node_modules/@earendil-works/pi-ai/dist/index.js`);
const { Book } = await import(`${ROOT}/src/book.ts`);
const { Llm } = await import(`${ROOT}/src/llm.ts`);
const { runAction, statusText } = await import(`${ROOT}/src/session.ts`);
const { readGenreCheck } = await import(`${ROOT}/src/genre-check.ts`);
const { serve } = await import(`${ROOT}/src/server.ts`);

const J = (x: unknown) => JSON.stringify(x);
function fake(responses: string[]) {
  const faux = pi.fauxProvider();
  const models = pi.createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r: string) => pi.fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}
const opening = await readFile(`${ROOT}/test/fixtures/opening.txt`, 'utf8');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
const plan = J({ goal: '林晚上岛', beats: ['坐船', '上岸'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '看见人影' });
const noIssues = J({ checks: [] });
const ext = (hookText: string, ev: string) => J({ summary: '林晚继续追查。', characters: [], newHooks: [{ text: hookText, evidence: ev }], resolvedHooks: [], facts: [] });

const V1 = `夜里的码头只剩一盏昏黄的灯。林晚拎着旅行包站在栈桥边上，等最后一班渡轮。海风很冷，吹得雨衣哗哗作响。\n对岸的山崖上有一座废弃的钟楼，钟楼里忽然传出一阵孩子的笑声，可那里早就没有人住了。林晚屏住呼吸，听见笑声在雾里绕了三圈才散。\n船来了。船老大是个沉默的中年人，收了钱，只说了一句坐稳。她在船尾坐下，盯着越来越近的钟楼，手心全是汗。\n上岸以后，她看见钟楼底下的铁门开着一条缝，门槛上放着一只湿漉漉的红色小鞋。`;
const V2 = `镇上的邮局八点才开门，林晚在门口的台阶上坐了一个多钟头。卖早点的推车从街角拐过来，蒸笼冒着白气，她买了两个包子，一口也没吃。\n柜台后面的女职员翻出一本登记簿，指着其中一行说，寄照片的人留的是假地址，但邮戳是本镇的。林晚把那一行抄在手背上，墨水被汗洇开了一点。\n她又问，那天下午是谁来寄的信。女职员想了很久，说记得是个戴毛线帽的男人，付钱的时候手一直在抖，找零都没拿就走了。\n走出邮局，街对面的理发店刚拉开卷帘门，镜子里映出一个戴毛线帽的背影，一闪就不见了。`;
const OLD_QUOTE = '钟楼里忽然传出一阵孩子的笑声';
const OLD_HOOK = '废弃钟楼里的孩子笑声是谁发出的';
const NEW_HOOK = '戴毛线帽的男人为什么要寄照片';

const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-b5skeptic-')), '雨夜来信', { sceneChars: 300 });
await book.commit(opening, {
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片。', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
  hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
  facts: [], relations: [], nextHookId: 2,
});
await book.setControlDoc('genre', GENRE);
console.log('temp book:', book.dir);

const events: any[] = [];
// scene 2 v1
await runAction(book, async () => fake([plan, V1, noIssues, ext(OLD_HOOK, '钟楼里忽然传出一阵孩子的笑声')]), { type: 'next', direction: '上岛' }, (e: any) => events.push(e));
let st = await book.state();
console.log('after v1: scenes', st.scenes.map((s: any) => s.index), 'hooks', st.hooks.map((h: any) => `${h.id}:${h.text}`), 'nextHookId', st.nextHookId);
console.log('scene2 v1 contains quote?', (await book.sceneText(2)).includes(OLD_QUOTE));

// genre check: scene1 none, scene2 violation, thread H2 flagged
await runAction(book, async () => fake([
  J({ items: [] }),
  J({ items: [{ evidence: OLD_QUOTE, kind: '违反', reason: '钟楼里无人却有笑声，像超自然' }] }),
  J({ items: [{ id: 'H2', reason: '默认了超自然的笑声' }] }),
]), { type: 'genreCheck' }, () => {});
const gc1 = await readGenreCheck(book);
console.log('genre-check after check: scenes', J(gc1.scenes.map((s: any) => ({ i: s.index, f: s.findings.map((f: any) => f.evidence) }))), 'threads', J(gc1.threads));

// ---- Variant A: undo only ----
const gcFileBefore = await readFile(join(book.dir, 'genre-check.json'), 'utf8');
await runAction(book, async () => fake([]), { type: 'undo' }, () => {});
st = await book.state();
console.log('\n[A: undo only] scenes', st.scenes.map((s: any) => s.index), 'hooks', st.hooks.map((h: any) => h.id), 'nextHookId', st.nextHookId);
console.log('[A] genre-check.json unchanged by undo?', gcFileBefore === await readFile(join(book.dir, 'genre-check.json'), 'utf8'));
console.log('[A] /status genre line:', (await statusText(book)).split('\n').find((l: string) => l.startsWith('题材检查')));

// ---- write new scene 2 (V2) — equivalent of rewrite after undo; new hook gets reused ID ----
await runAction(book, async () => fake([plan, V2, noIssues, ext(NEW_HOOK, '戴毛线帽的男人')]), { type: 'next', direction: '去邮局' }, () => {});
st = await book.state();
const s2 = await book.sceneText(2);
console.log('\n[B: new scene 2] hooks', st.hooks.map((h: any) => `${h.id}:${h.text}`), 'nextHookId', st.nextHookId);
console.log('[B] new scene 2 contains old quote?', s2.includes(OLD_QUOTE));
console.log('[B] /status genre line:', (await statusText(book)).split('\n').find((l: string) => l.startsWith('题材检查')));
console.log('[B] /status open hooks:', (await statusText(book)).split('\n').filter((l: string) => /^\s+H\d/.test(l)).join(' | '));

// ---- Also exercise the real rewrite action on top (undo + write V1-like again? no: rewrite V2 -> V2b) ----

// ---- Panel: fetch /api/book from the server, run the real genreCheckPanel/addToFocus source with a tiny DOM stub ----
const port = 40000 + Math.floor(Math.random() * 20000);
const { server, url } = await serve(book, { port, makeLlm: async () => fake([]) });
const get = (path: string) => new Promise<any>((res, rej) => {
  const u = new URL(path, url);
  request({ host: '127.0.0.1', port: Number(u.port), path: u.pathname, headers: { host: `127.0.0.1:${u.port}` } }, (r) => {
    let b = ''; r.on('data', (d) => b += d); r.on('end', () => res(JSON.parse(b)));
  }).on('error', rej).end();
});
let info: any;
try { info = await get('/api/book'); } finally { server.close(); (server as any).closeAllConnections?.(); }
console.log('\nserver url', url, '(stopped)');

const html = await readFile(`${ROOT}/web/index.html`, 'utf8');
const extract = (name: string) => {
  const start = html.indexOf(`function ${name}(`);
  let i = html.indexOf('{', start), depth = 0;
  for (; i < html.length; i++) { if (html[i] === '{') depth++; else if (html[i] === '}' && --depth === 0) break; }
  return html.slice(start, i + 1);
};
class N { tag: string; attrs: any; kids: any[]; listeners: any = {}; constructor(t: string, a: any) { this.tag = t; this.attrs = a; this.kids = []; }
  append(...c: any[]) { for (const x of c.flat()) if (x !== null && x !== undefined && x !== false) this.kids.push(x); }
  text(): string { return this.kids.map((k) => k instanceof N ? k.text() : String(k)).join(' '); } }
const el = (tag: string, attrs: any = {}, ...children: any[]) => { const n = new N(tag, attrs); n.append(...children); for (const [k, v] of Object.entries(attrs)) if (k.startsWith('on')) n.listeners[k.slice(2)] = v; return n; };
const docDrafts: any = { intent: null, genre: null, focus: null, relations: null };
const docNotes: any = { intent: '', genre: '', focus: '', relations: '' };
const fn = new Function('book', 'busy', 'el', 'docDrafts', 'docNotes', 'openDocs', 'act', 'openScene', '$',
  `${extract('addToFocus')}\n${extract('genreCheckPanel')}\nreturn genreCheckPanel();`);
const box = fn(info, false, el, docDrafts, docNotes, () => {}, () => {}, () => {}, () => null) as N;
console.log('\n[panel] items:');
for (const k of box.kids.slice(2)) console.log('   ', k instanceof N ? k.text() : String(k));
// click 加到当前重点
const find = (n: any): N | null => { if (!(n instanceof N)) return null; if (n.tag === 'button' && n.text() === '加到当前重点') return n; for (const k of n.kids) { const r = find(k); if (r) return r; } return null; };
const btn = find(box);
if (btn) { btn.listeners.click(); console.log('[panel] after 加到当前重点, focus draft =', JSON.stringify(docDrafts.focus)); }
else console.log('[panel] no 加到当前重点 button');
console.log('[panel] current state H2 =', info.state.hooks.find((h: any) => h.id === 'H2')?.text);

// ---- Variant C: real `rewrite` action from v2 to a v1 replica scene, to confirm rewrite path too ----
await runAction(book, async () => fake([plan, V1.replace(OLD_QUOTE, '钟楼的方向传来一阵海鸟的叫声'), noIssues, ext('钟楼铁门为什么开着', '铁门开着一条缝')]), { type: 'rewrite', direction: '改回上岛' }, () => {});
st = await book.state();
console.log('\n[C: rewrite action] hooks', st.hooks.map((h: any) => `${h.id}:${h.text}`));
console.log('[C] scene2 contains old quote?', (await book.sceneText(2)).includes(OLD_QUOTE));
console.log('[C] /status genre line:', (await statusText(book)).split('\n').find((l: string) => l.startsWith('题材检查')));
const gc2 = await readGenreCheck(book);
console.log('[C] genre-check.json threads:', J(gc2.threads), 'scene2 findings:', J(gc2.scenes.find((s: any) => s.index === 2)?.findings));
