import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const pi = await import(`${ROOT}/node_modules/@earendil-works/pi-ai/dist/index.js`);
const { Book } = await import(`${ROOT}/src/book.ts`);
const { Llm } = await import(`${ROOT}/src/llm.ts`);
const { runAction } = await import(`${ROOT}/src/session.ts`);

const opening = await readFile(`${ROOT}/test/fixtures/opening.txt`, 'utf8');
const clean = await readFile(`${ROOT}/test/fixtures/clean.txt`, 'utf8');
const j = (x: unknown) => JSON.stringify(x);
const plan = j({ goal: '林晚回想往事', beats: ['翻看照片', '找到日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' });
const extract = (s: string) => j({ summary: s, characters: [{ name: '林晚', status: '决定不睡', traits: '' }], newHooks: [], resolvedHooks: [], facts: [] });
const noIssues = j({ checks: [] });
const text2 = `天亮以前，林晚搭上了去青石湾的头班渡轮。甲板上只有两个卖鱼的妇人，裹着塑料雨披，谁也不说话。船开出港口的时候，她看见防波堤尽头那座白色的塔，塔顶的灯已经很多年没有亮过。\n售票员是个缺了门牙的老头，接过零钱时多看了她一眼。“这个季节没人上岛，”他说，“旅馆都关了。”林晚没有回答，把车票折成小块塞进手套里。\n海面起了雾，汽笛响了三声。她想起小时候父亲说过，雾天听见三声笛，就是有船认不得路了。那时候妹妹总要捂住耳朵，躲到她背后去。\n靠岸的木栈桥有一半泡在水里。她踩着湿滑的木板往上走，远远看见坡顶站着一个撑黑伞的人，像是已经等了很久。`;

function fake(msgs: any[]): any {
  const faux = pi.fauxProvider();
  const models = pi.createModels();
  models.setProvider(faux.provider);
  faux.setResponses(msgs.map((m) => typeof m === 'string' ? pi.fauxAssistantMessage(m) : m));
  return new Llm(models, faux.getModel(), true);
}
// Ollama down: the stream ends with stopReason 'error' and a connection message
const ollamaDown = () => fake([pi.fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'fetch failed: connect ECONNREFUSED 127.0.0.1:11434' })]);

async function book0() {
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-b1-')), '雨夜来信', { sceneChars: 500 });
  await book.commit(opening, {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [], relations: [], nextHookId: 2,
  });
  await book.setControlDoc('genre', '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。');
  return book;
}
const ls = async (d: string) => (await readdir(d).catch(() => [])).sort();
async function snap(book: any) {
  const s = await book.state();
  return `state=[${s.scenes.map((x: any) => x.index).join(',')}] scenes/=[${await ls(join(book.dir, 'scenes'))}] history/=[${await ls(join(book.dir, 'history'))}] trash/=[${await ls(join(book.dir, 'trash'))}] summaries=${JSON.stringify(s.scenes.map((x: any) => x.summary))}`;
}

const book = await book0();
await runAction(book, async () => fake([plan, clean, noIssues, extract('第二场摘要')]), { type: 'next', direction: '翻出旧日记' }, () => {});
await runAction(book, async () => fake([plan, text2, noIssues, extract('第三场摘要')]), { type: 'next', direction: '去青石湾' }, () => {});
console.log('start      ', await snap(book));
for (const n of [1, 2]) {
  const events: any[] = [];
  const err = await runAction(book, async () => ollamaDown(), { type: 'rewrite', direction: '' }, (e: any) => events.push(e)).then(() => null, (e: Error) => e.message);
  console.log(`rewrite #${n} events:`, events.filter((e) => e.type === 'info').map((e) => e.text));
  console.log(`rewrite #${n} error :`, err);
  console.log(`after #${n}   `, await snap(book));
}
// Does /undo or /next still work afterward, and can the author get scene 3 back via the tool?
const s = await book.state();
console.log('can /undo again?', s.scenes.at(-1)?.source);
