import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js');
const { Book } = await import(`${ROOT}/src/book.ts`);
const { Llm } = await import(`${ROOT}/src/llm.ts`);
const { runAction } = await import(`${ROOT}/src/session.ts`);

const opening = await readFile(`${ROOT}/test/fixtures/opening.txt`, 'utf8');
const clean = await readFile(`${ROOT}/test/fixtures/clean.txt`, 'utf8');
const json = (x: unknown) => JSON.stringify(x);
function fake(responses: string[]) {
  const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}
const plan = json({ goal: '林晚回想往事', beats: ['翻看照片', '找到日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' });
const extract = json({ summary: '林晚找到林晓的日记。', characters: [{ name: '林晚', status: '决定不睡', traits: '' }], newHooks: [], resolvedHooks: [], facts: [] });
const oneScene = [plan, clean, json({ checks: [] }), extract];
const other = `周叙在码头边的小面馆里坐到打烊。老板娘收碗的时候问他是不是在等人，他摇摇头，把一张折过很多次的车票压在醋瓶底下。\n窗外的路灯一盏一盏熄掉，只剩渡口那一盏还亮着，灯罩里积了一层死去的飞蛾。他想起十二年前的那个冬天，也是在这里，有个穿红格子围巾的女孩向他借过火柴。\n后厨传来剁骨头的声音，一下一下，像有人在敲门。周叙站起来付了钱，出门时顺手把那张车票揣回口袋。\n江面上起了风，一条空船在缆绳的尽头慢慢打转。他沿着防汛墙往北走，走到第三根电线杆底下停住，那里用粉笔画着一个歪歪扭扭的箭头，指向废弃的灯塔。`;
const scene2 = [plan, other, json({ checks: [] }), extract];

const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-b1-')), '雨夜来信', { sceneChars: 300 });
await book.commit(opening, { version: 1, scenes: [{ index: 1, source: 'imported', chars: 387, summary: 's', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '姐姐', status: 'x', firstScene: 1, lastScene: 1 }], hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }], facts: [], relations: [], nextHookId: 2 });
await book.setControlDoc('genre', '写实的悬疑故事。');
await runAction(book, async () => fake(oneScene), { type: 'next', direction: '翻出旧日记' }, () => {});
{ const l = fake([...scene2, extract, extract]); const evs2: any[] = []; await runAction(book, async () => l, { type: 'next', direction: '去灯塔' }, (e: any) => evs2.push(e)).catch((e: Error) => { console.log('scene2 fail', e.message, l.calls.map((c: any) => c.step), evs2.filter((e) => e.type==='attempt' || e.type==='rejected').map((e)=>JSON.stringify(e).slice(0,200))); }); }
const snap = async () => ({ scenes: (await book.state()).scenes.map((s: any) => `${s.index}:${s.source}`), sceneFiles: await readdir(join(book.dir, 'scenes')), trash: (await readdir(join(book.dir, 'trash')).catch(() => [])).length });
console.log('start', await snap());
// failure A: makeLlm throws
const evs: any[] = [];
const e1 = await runAction(book, async () => { throw new Error('API key env unset'); }, { type: 'rewrite', direction: '' }, (e: any) => evs.push(e)).then(() => null, (e: Error) => e.message);
console.log('rewrite#1 err=', e1, 'events=', evs.map((e) => e.type + (e.text ? `(${e.text})` : '')));
console.log('after1', await snap());
// failure B: model returns nothing
const e2 = await runAction(book, async () => fake([]), { type: 'rewrite', direction: '' }, () => {}).then(() => null, (e: Error) => e.message);
console.log('rewrite#2 err=', e2?.slice(0, 120));
console.log('after2', await snap());
// try third: now only imported scene 1 left
const e3 = await runAction(book, async () => fake([]), { type: 'rewrite', direction: '' }, () => {}).then(() => null, (e: Error) => e.message);
console.log('rewrite#3 err=', e3?.slice(0, 120));
console.log('after3', await snap());
