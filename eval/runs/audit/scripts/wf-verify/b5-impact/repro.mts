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
const T1 = `天亮以前，林晚搭上了去青石湾的头班渡轮。甲板上只有两个卖鱼的妇人，裹着塑料雨披，谁也不说话。船开出港口的时候，她看见防波堤尽头那座白色的塔，塔顶的灯忽然自己亮了起来，照出水里一张女人的脸。\n售票员是个缺了门牙的老头，接过零钱时多看了她一眼。“这个季节没人上岛，”他说，“旅馆都关了。”林晚没有回答，把车票折成小块塞进手套里。\n海面起了雾，汽笛响了三声。她想起小时候父亲说过，雾天听见三声笛，就是有船认不得路了。那时候妹妹总要捂住耳朵，躲到她背后去。\n靠岸的木栈桥有一半泡在水里。她踩着湿滑的木板往上走，远远看见坡顶站着一个撑黑伞的人，像是已经等了很久。`;
const T2 = `派出所的档案室在地下一层，日光灯坏了一半。周叙把一只纸箱搬到桌上，掀开盖子，灰尘呛得他咳了两声。箱子里是当年的询问笔录，纸页已经发黄，边角被老鼠啃过。\n他翻到第七份，停住了。签名栏里的字迹和别的几份不一样，笔画很重，几乎划破了纸。他记得那天下午来做笔录的是个修钟表的男人，左手少了一截小指，说话的时候眼睛一直盯着窗外。\n走廊里传来钥匙串的声音。管理员探进头来，问他还要多久。周叙说再给我十分钟，顺手把那一页抽出来，夹进了自己的记事本。\n出门的时候雨已经停了，街对面的修表铺拉着卷帘门，门上贴的转让启事被风掀起一个角。`;
const ex = (hook: { text: string; evidence: string }, fact: string) => json({ summary: '林晚继续追查。', characters: [], newHooks: [hook], resolvedHooks: [], facts: [{ text: fact, evidence: fact === '灯塔的灯自己亮了' ? '塔顶的灯忽然自己亮了起来' : '签名栏里的字迹和别的几份不一样' }] });

async function seeded() {
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-b5-')), '雨夜来信', { sceneChars: 500 });
  await book.commit(opening, {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [], relations: [], nextHookId: 2,
  });
  await book.setControlDoc('genre', GENRE);
  return book;
}

// panel logic copied from web/index.html genreCheckPanel (lines ~346-352)
function panel(info: any) {
  const r = info.genreCheck;
  const v = (s: any) => s.findings.filter((f: any) => f.kind === '违反').length;
  const bad = r.scenes.filter((s: any) => v(s) || s.error);
  const hooks = r.threads.filter((t: any) => t.kind === 'hook' && info.state.hooks.some((h: any) => h.id === t.id && h.status === 'open'));
  const facts = r.threads.filter((t: any) => t.kind === 'fact');
  return { bad: bad.map((s: any) => ({ index: s.index, ev: s.findings.map((f: any) => f.evidence) })), hooks: hooks.map((t: any) => ({ id: t.id, text: t.text, focusLine: `给这件旧事一个符合题材约定的解释：${t.text}` })), facts: facts.map((t: any) => `${t.id}:${t.text}`) };
}

for (const mode of ['rewrite', 'undo+next', 'undo-only'] as const) {
  console.log(`\n===== ${mode} =====`);
  const book = await seeded();
  const sink: any[] = [];
  await runAction(book, async () => fake([plan, T1, noIssues, ex({ text: '灯塔里那张女人的脸是谁', evidence: '照出水里一张女人的脸' }, '灯塔的灯自己亮了')]), { type: 'next', direction: '去青石湾' }, (e: any) => sink.push(e));
  const s0 = await book.state();
  console.log('after scene 2 v1: hooks', s0.hooks.map((h: any) => `${h.id}:${h.text}`), 'facts', s0.facts.map((f: any) => f.text), 'nextHookId', s0.nextHookId);
  // genre check: scene1 clean, scene2 violates, H2 and F1 violate
  await runAction(book, async () => fake([
    json({ items: [] }),
    json({ items: [{ evidence: '塔顶的灯忽然自己亮了起来', kind: '违反', reason: '超自然' }] }),
    json({ items: [{ id: 'H2', reason: '超自然悬念' }, { id: 'F1', reason: '超自然事实' }] }),
  ]), { type: 'genreCheck' }, (e: any) => sink.push(e));

  if (mode === 'rewrite') {
    await runAction(book, async () => fake([plan, T2, noIssues, ex({ text: '签名栏里的字迹为什么不一样', evidence: '签名栏里的字迹和别的几份不一样' }, '第七份笔录签名笔迹不同')]), { type: 'rewrite', direction: '改成查档案' }, (e: any) => sink.push(e));
  } else {
    await runAction(book, async () => fake([]), { type: 'undo' }, (e: any) => sink.push(e));
    if (mode === 'undo+next') await runAction(book, async () => fake([plan, T2, noIssues, ex({ text: '签名栏里的字迹为什么不一样', evidence: '签名栏里的字迹和别的几份不一样' }, '第七份笔录签名笔迹不同')]), { type: 'next', direction: '改成查档案' }, (e: any) => sink.push(e));
  }
  const s = await book.state();
  console.log('current state hooks', s.hooks.map((h: any) => `${h.id}:${h.text}:${h.status}`), 'facts', s.facts.map((f: any) => f.text), 'scenes', s.scenes.map((x: any) => x.index));
  const sc2 = await book.sceneText(2).catch((e: any) => `ERR ${e.message}`);
  console.log('scene 2 contains flagged quote:', sc2.includes('塔顶的灯忽然自己亮了起来'));
  console.log('/status genre line:', (await statusText(book)).split('\n').find((l: string) => l.startsWith('题材检查')));
  const { server, url } = await serve(book, { port: 0, makeLlm: async () => fake([]) });
  try {
    const info = await (await fetch(url + 'api/book')).json();
    console.log('web panel (from /api/book + panel filter):', JSON.stringify(panel(info), null, 1));
  } finally {
    server.close(); (server as any).closeAllConnections?.();
  }
  await rm(book.dir, { recursive: true, force: true });
}
