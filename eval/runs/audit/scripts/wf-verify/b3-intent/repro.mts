import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const pi = await import(`${ROOT}/node_modules/@earendil-works/pi-ai/dist/index.js`);
const { Book } = await import(`${ROOT}/src/book.ts`);
const { Llm } = await import(`${ROOT}/src/llm.ts`);
const { serve } = await import(`${ROOT}/src/server.ts`);

const opening = await readFile(`${ROOT}/test/fixtures/opening.txt`, 'utf8');
const clean = await readFile(`${ROOT}/test/fixtures/clean.txt`, 'utf8');
const json = (x: unknown) => JSON.stringify(x);
function fake(responses: string[]) {
  const faux = pi.fauxProvider(); const models = pi.createModels(); models.setProvider(faux.provider);
  faux.setResponses(responses.map((r: string) => pi.fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}
const plan = json({ goal: '林晚回想往事', beats: ['翻看照片', '找到日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' });
const extract = json({ summary: '林晚找到林晓的日记。', characters: [{ name: '林晚', status: '决定不睡', traits: '' }], newHooks: [], resolvedHooks: [], facts: [] });
const noIssues = json({ checks: [] });
const T2 = `天亮以前，林晚搭上了去青石湾的头班渡轮。甲板上只有两个卖鱼的妇人，裹着塑料雨披，谁也不说话。船开出港口的时候，她看见防波堤尽头那座白色的塔，塔顶的灯已经很多年没有亮过。\n售票员是个缺了门牙的老头，接过零钱时多看了她一眼。“这个季节没人上岛，”他说，“旅馆都关了。”林晚没有回答，把车票折成小块塞进手套里。\n海面起了雾，汽笛响了三声。她想起小时候父亲说过，雾天听见三声笛，就是有船认不得路了。那时候妹妹总要捂住耳朵，躲到她背后去。`;
const T3 = `派出所的档案室在地下一层，日光灯坏了一半。周叙把一只纸箱搬到桌上，掀开盖子，灰尘呛得他咳了两声。箱子里是当年的询问笔录，纸页已经发黄，边角被老鼠啃过。\n他翻到第七份，停住了。签名栏里的字迹和别的几份不一样，笔画很重，几乎划破了纸。他记得那天下午来做笔录的是个修钟表的男人，左手少了一截小指，说话的时候眼睛一直盯着窗外。\n走廊里传来钥匙串的声音。管理员探进头来，问他还要多久。周叙说再给我十分钟，顺手把那一页抽出来，夹进了自己的记事本。`;
const { TEXTS, GENRE } = await import('/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/bughunt-b/lib.mts');
const texts = TEXTS;
let n = 0;

const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-b3verify-')), '雨夜来信', { sceneChars: 500 });
await book.commit(opening, { version: 1, scenes: [{ index: 1, source: 'imported', chars: 387, summary: '开头', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
  hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }], facts: [], relations: [], nextHookId: 2 });

await book.setControlDoc('genre', GENRE);
const { server, url } = await serve(book, { port: 0, makeLlm: async () => fake([plan, texts[n++ % texts.length]!, noIssues, extract]) });
const act = async (input: string) => {
  const r = await fetch(`${url}api/act`, { method: 'POST', headers: { 'content-type': 'application/json', origin: url.replace(/\/$/, '') }, body: JSON.stringify({ input }) });
  const t = await r.text();
  return t.split('\n').filter(Boolean).map((l) => JSON.parse(l));
};
const scenes = async () => (await book.state()).scenes.map((s: any) => s.index);
try {
  console.log('url', url);
  for (const _ of [2, 3]) { const ev = await act('/next'); console.log('wrote scene', ev.find((e: any) => e.type === 'scene')?.scene.index, JSON.stringify(ev.filter((e: any) => e.type === 'error' || e.type === 'attempt').map((e: any) => e.message ?? e.problems))); }
  console.log('scenes', await scenes());
  // what the "第 2 场已保存" card's 撤回 button sends: act('/undo') -- no index
  let ev = await act('/undo');
  console.log('card-2 撤回 ->', ev.filter((e: any) => e.type === 'info').map((e: any) => e.text));
  console.log('scenes', await scenes());
  // what the stale "第 3 场已保存" card's 重写这一场 sends: act('/rewrite')
  ev = await act('/rewrite');
  console.log('card-3 重写这一场 ->', ev.filter((e: any) => e.type === 'info').map((e: any) => e.text), 'new scene', ev.find((e: any) => e.type === 'scene')?.scene.index, 'last', ev.at(-1).type);
  console.log('scenes', await scenes());
} finally { server.close(); server.closeAllConnections?.(); }
