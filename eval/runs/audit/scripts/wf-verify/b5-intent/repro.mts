import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const pi = await import('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js');
const { Book } = await import(`${ROOT}/src/book.ts`);
const { Llm } = await import(`${ROOT}/src/llm.ts`);
const { runAction, statusText } = await import(`${ROOT}/src/session.ts`);
const { serve } = await import(`${ROOT}/src/server.ts`);

const json = (x: unknown) => JSON.stringify(x);
function fake(responses: string[]): any {
  const faux = pi.fauxProvider();
  const models = pi.createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r: string) => pi.fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}
const opening = await readFile(`${ROOT}/test/fixtures/opening.txt`, 'utf8');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
const plan = json({ goal: '林晚追查', beats: ['a', 'b'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '结束' });
const noIssues = json({ checks: [] });
const T1 = `天亮以前，林晚搭上了去青石湾的头班渡轮。甲板上只有两个卖鱼的妇人，裹着塑料雨披，谁也不说话。船开出港口的时候，她看见防波堤尽头那座白色的塔，塔顶的灯已经很多年没有亮过。\n售票员是个缺了门牙的老头，接过零钱时多看了她一眼。“这个季节没人上岛，”他说，“旅馆都关了。”林晚没有回答，把车票折成小块塞进手套里。\n海面起了雾，汽笛响了三声。她想起小时候父亲说过，雾天听见三声笛，就是有船认不得路了。那时候妹妹总要捂住耳朵，躲到她背后去。\n靠岸的木栈桥有一半泡在水里。她踩着湿滑的木板往上走，远远看见坡顶站着一个撑黑伞的人，像是已经等了很久。`;
const T2 = `派出所的档案室在地下一层，日光灯坏了一半。周叙把一只纸箱搬到桌上，掀开盖子，灰尘呛得他咳了两声。箱子里是当年的询问笔录，纸页已经发黄，边角被老鼠啃过。\n他翻到第七份，停住了。签名栏里的字迹和别的几份不一样，笔画很重，几乎划破了纸。他记得那天下午来做笔录的是个修钟表的男人，左手少了一截小指，说话的时候眼睛一直盯着窗外。\n走廊里传来钥匙串的声音。管理员探进头来，问他还要多久。周叙说再给我十分钟，顺手把那一页抽出来，夹进了自己的记事本。\n出门的时候雨已经停了，街对面的修表铺拉着卷帘门，门上贴的转让启事被风掀起一个角。`;
const ex = (text: string, evidence: string) => json({ summary: '林晚继续追查。', characters: [], newHooks: [{ text, evidence }], resolvedHooks: [], facts: [] });

const dir = await mkdtemp(join(tmpdir(), 'nh-b5-intent-'));
const book = await Book.create(dir, '雨夜来信', { sceneChars: 500 });
await book.commit(opening, {
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到照片。', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
  hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
  facts: [], relations: [], nextHookId: 2,
});
await book.setControlDoc('genre', GENRE);
const noop = () => {};
await runAction(book, async () => fake([plan, T1, noIssues, ex('坡顶撑黑伞的人是谁', '远远看见坡顶站着一个撑黑伞的人')]), { type: 'next', direction: '去青石湾' }, noop);
console.log('after scene 2 v1: hooks', (await book.state()).hooks.map((h: any) => `${h.id}:${h.text}`), 'nextHookId', (await book.state()).nextHookId);
await runAction(book, async () => fake([
  json({ items: [] }),
  json({ items: [{ evidence: '塔顶的灯已经很多年没有亮过', kind: '违反', reason: '假设超出约定' }] }),
  json({ items: [{ id: 'H2', reason: '假设悬念超出约定' }] }),
]), { type: 'genreCheck' }, noop);
await runAction(book, async () => fake([plan, T2, noIssues, ex('签名栏里的字迹为什么不一样', '签名栏里的字迹和别的几份不一样')]), { type: 'rewrite', direction: '改成查档案' }, noop);
const st = await book.state();
console.log('after rewrite: hooks', st.hooks.map((h: any) => `${h.id}:${h.text}:${h.status}`), 'nextHookId', st.nextHookId);
const s2 = await book.sceneText(2);
console.log('scene 2 contains old flagged quote?', s2.includes('塔顶的灯已经很多年没有亮过'));
console.log('/status line:', (await statusText(book)).split('\n').find((l: string) => l.startsWith('题材检查')));

// server payload + panel filter logic copied from web/index.html:350 and :408
const { server, url } = await serve(book, { port: 0, makeLlm: async () => fake([]) });
try {
  const b = await (await fetch(`${url}api/book`)).json();
  const r = b.genreCheck;
  const v = (s: any) => s.findings.filter((f: any) => f.kind === '违反').length;
  const bad = r.scenes.filter((s: any) => v(s) || s.error);
  console.log('panel bad scenes:', bad.map((s: any) => `第${s.index}场 “${s.findings.map((f: any) => f.evidence).join('/')}”`));
  const hooks = r.threads.filter((t: any) => t.kind === 'hook' && b.state.hooks.some((h: any) => h.id === t.id && h.status === 'open'));
  console.log('panel hooks:', hooks.map((t: any) => `${t.id} 第${t.scene}场埋下 text=${t.text} reason=${t.reason}`));
  for (const t of hooks) console.log('addToFocus would draft:', `给这件旧事一个符合题材约定的解释：${t.text}`, '| text in current scene text?', (await book.sceneText(t.scene)).includes('撑黑伞'));
  // plain undo case
} finally {
  server.close(); (server as any).closeAllConnections?.();
}
// plain undo without rewrite: scene 2 gone
await runAction(book, async () => fake([]), { type: 'undo' }, noop);
console.log('after plain undo: scenes', (await book.state()).scenes.map((s: any) => s.index));
console.log('/status line after undo:', (await statusText(book)).split('\n').find((l: string) => l.startsWith('题材检查')));
await rm(dir, { recursive: true, force: true });
