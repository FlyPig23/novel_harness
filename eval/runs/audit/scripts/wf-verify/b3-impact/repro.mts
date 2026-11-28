/**
 * B3 impact check: realistic one-page-session author flow on a temp book with a fake LLM.
 * Run: cd <project> && npx tsx <this file>
 */
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch } from './cdp.mts';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const pi: any = await import(`${ROOT}/node_modules/@earendil-works/pi-ai/dist/index.js`);
const { Book } = await import(`${ROOT}/src/book.ts`);
const { Llm } = await import(`${ROOT}/src/llm.ts`);
const { serve } = await import(`${ROOT}/src/server.ts`);

const opening = await readFile(`${ROOT}/test/fixtures/opening.txt`, 'utf8');
const clean = await readFile(`${ROOT}/test/fixtures/clean.txt`, 'utf8');
const j = (x: unknown) => JSON.stringify(x);

const TEXTS = [
  clean,
  `天亮以前，林晚搭上了去青石湾的头班渡轮。甲板上只有两个卖鱼的妇人，裹着塑料雨披，谁也不说话。船开出港口的时候，她看见防波堤尽头那座白色的塔，塔顶的灯已经很多年没有亮过。\n售票员是个缺了门牙的老头，接过零钱时多看了她一眼。“这个季节没人上岛，”他说，“旅馆都关了。”林晚没有回答，把车票折成小块塞进手套里。\n海面起了雾，汽笛响了三声。她想起小时候父亲说过，雾天听见三声笛，就是有船认不得路了。那时候妹妹总要捂住耳朵，躲到她背后去。\n靠岸的木栈桥有一半泡在水里。她踩着湿滑的木板往上走，远远看见坡顶站着一个撑黑伞的人，像是已经等了很久。`,
  `派出所的档案室在地下一层，日光灯坏了一半。周叙把一只纸箱搬到桌上，掀开盖子，灰尘呛得他咳了两声。箱子里是当年的询问笔录，纸页已经发黄，边角被老鼠啃过。\n他翻到第七份，停住了。签名栏里的字迹和别的几份不一样，笔画很重，几乎划破了纸。他记得那天下午来做笔录的是个修钟表的男人，左手少了一截小指，说话的时候眼睛一直盯着窗外。\n走廊里传来钥匙串的声音。管理员探进头来，问他还要多久。周叙说再给我十分钟，顺手把那一页抽出来，夹进了自己的记事本。\n出门的时候雨已经停了，街对面的修表铺拉着卷帘门，门上贴的转让启事被风掀起一个角。`,
  `菜市场后面的诊所只开了一盏台灯。许医生摘下眼镜，用衣角慢慢擦着镜片，过了好一会儿才开口。“那孩子来过我这里，”她说，“不是看病，是来借电话。”\n陈默坐在诊床边上，侧着身子，用右边的耳朵对着她。窗台上的灰猫伸了个懒腰，跳到暖气片上去了。\n“她拨了一个外地的号码，没人接。挂掉以后在这儿坐了半个钟头，一句话也没说，走的时候把围巾落下了。”许医生拉开抽屉，取出一条叠得很整齐的红格子围巾，放在桌面上。\n陈默没有伸手去拿。楼下有人在收摊，铁架子拖过水泥地，声音刺得人牙根发酸。他问：“那天是几号？”许医生想了想，说记不清了，只记得第二天早上码头就封了。`,
];
const plan = j({ goal: '推进调查', beats: ['a', 'b'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '收尾' });
const extractFor = (k: number) => j({ summary: `第${k}次写出的摘要`, characters: [{ name: '林晚', status: `状态${k}`, traits: '' }], newHooks: [], resolvedHooks: [], facts: [] });
const noIssues = j({ checks: [] });

function fake(responses: string[]) {
  const faux = pi.fauxProvider();
  const models = pi.createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r: string) => pi.fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}

const book = await Book.create(await mkdtemp(join(tmpdir(), 'b3-impact-')), '雨夜来信', { sceneChars: 500 });
await book.commit(opening, {
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: 387, summary: '开头', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
  hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
  facts: [], relations: [], nextHookId: 2,
});

await book.setControlDoc('genre', '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象。');
let n = 0;
const { server, url } = await serve(book, { port: 0, makeLlm: async () => { const k = n++; return fake([plan, TEXTS[k % 4]!, noIssues, extractFor(k)]); } });
console.log('temp book', book.dir, 'server', url);

const ls = async (d: string) => (await readdir(join(book.dir, d)).catch(() => [] as string[])).sort();
async function snap(tag: string) {
  const s = await book.state();
  const heads: string[] = [];
  for (const sc of s.scenes) heads.push(`${sc.index}:${(await book.sceneText(sc.index)).slice(0, 8)}|${sc.direction ?? ''}|${sc.summary}`);
  console.log(`[${tag}] scenes=${heads.join(' ; ')}  history=${(await ls('history')).join(',')} trash=${(await ls('trash')).join(',')}`);
}

const browser = await launch();
const status = `document.getElementById('statusText').textContent`;
const cards = `[...document.querySelectorAll('.result')].map((r) => r.querySelector('.tag').textContent + ' | ' + [...r.querySelectorAll('button')].map((b) => b.textContent + (b.disabled ? '(disabled)' : '(enabled)')).join(' '))`;
const typeAndSend = (text: string) => `(() => { const i = document.getElementById('input'); i.value = ${j(text)}; document.getElementById('form').requestSubmit(); return true; })()`;
try {
  const page = await browser.open(url); (globalThis as any).__page = page;
  await page.until(`document.getElementById('title').textContent === '雨夜来信'`);

  // Normal use: author types a direction for each scene
  await page.eval(typeAndSend('林晚去渡口'));
  await page.until(`document.querySelectorAll('.result').length === 1 && ${status} === '空闲'`);
  await page.eval(typeAndSend('周叙去查档案'));
  await page.until(`document.querySelectorAll('.result').length === 2 && ${status} === '空闲'`);
  await snap('after writing 2 and 3');
  console.log('cards:', await page.eval(cards));

  // Reader dialog for scene 2 (the intended per-scene UI): does it offer rewrite/undo?
  await page.eval(`openScene(2)`);
  await page.until(`document.getElementById('reader').open`);
  console.log('reader dialog for scene 2 buttons:', await page.eval(`[...document.getElementById('readerActions').querySelectorAll('button')].map(b=>b.textContent)`));
  await page.eval(`document.getElementById('reader').close(); true`);

  // Author scrolls back, decides scene 2 is bad, clicks 重写这一场 on the 第 2 场已保存 card
  await page.eval(`document.querySelectorAll('.result')[0].querySelectorAll('button')[0].click(); true`);
  await page.until(`document.querySelectorAll('.result').length === 3 && ${status} === '空闲'`);
  console.log('info after clicking 重写这一场 on scene-2 card:', await page.eval(`[...document.querySelectorAll('.info')].filter((x) => x.textContent.includes('开始重写')).at(-1).textContent`));
  console.log('user bubbles sent:', await page.eval(`[...document.querySelectorAll('.msg.user .bubble')].map(b=>b.textContent)`));
  await snap('after clicking rewrite on scene-2 card');
  console.log('cards:', await page.eval(cards));

  // Author now clicks 撤回 on the scene-2 card (wants scene 2 gone)
  await page.eval(`document.querySelectorAll('.result')[0].querySelectorAll('button')[1].click(); true`);
  await page.until(`[...document.querySelectorAll('.info')].filter((x) => x.textContent.startsWith('已撤回')).length >= 2 && ${status} === '空闲'`);
  console.log('info after clicking 撤回 on scene-2 card:', await page.eval(`[...document.querySelectorAll('.info')].filter((x) => x.textContent.startsWith('已撤回')).at(-1).textContent`));
  await snap('after clicking undo on scene-2 card');
  console.log('cards:', await page.eval(cards));
  // Stale scene-3 card (scene 3 no longer exists): click 重写这一场
  await page.eval(`document.querySelectorAll('.result')[2].querySelectorAll('button')[0].click(); true`);
  await page.until(`document.querySelectorAll('.result').length === 4 && ${status} === '空闲'`);
  console.log('info after clicking 重写这一场 on stale scene-3 card:', await page.eval(`[...document.querySelectorAll('.info')].filter((x) => x.textContent.includes('开始重写')).at(-1).textContent`));
  await snap('after clicking rewrite on stale scene-3 card');
} catch (e) {
  console.log('FAILED', e);
  try { console.log('LOG:', await (globalThis as any).__page.eval(`document.getElementById('log').innerText`)); } catch {}
} finally {
  await browser.close();
  server.close();
  server.closeAllConnections?.();
}
