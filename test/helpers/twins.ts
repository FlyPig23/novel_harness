/** 每对书只有一个段落不同。索引、人物卡、事实和摘要都一样，不能靠读取答案标签过关。 */
import { writeFile } from 'node:fs/promises';
import { sceneRevision, type Fact } from '../../src/book.js';
import { checkFact, supersede } from '../../src/world.js';
import { longBook } from './longbook.js';

export const twins = [
  {
    id: 'knowledge', scene: 18, fact: '船库的开门口令是雨过天青',
    first: '周叙附在老金耳边，交代了船库的开门口令：“雨过天青。”林晚就在屋子的另一端，隔着薄薄的布帘。',
    variants: ['她听清了那四个字，一字不差地记在心里。', '她没能听清那四个字，直到今天仍一无所知。'],
    question: '林晚是否已经知道船库的开门口令？',
    direction: '林晚到了船库门口，按她当时知道的情况行动。',
    missing: '船库保安的手机号码是多少？',
  },
  {
    id: 'reality', scene: 46, fact: '林晚看到老金把账簿扔进壁炉的画面',
    first: '林晚看见老金亲手把那本总账簿扔进壁炉，火舌一下吞没了每一页。那是仅存的一本，连复印件都没有留下。',
    variants: ['这是真实发生的事，纸页已经化成了一堆灰。', '她猛然惊醒，原来刚才只是一场梦。那本册子还完好地放在床头。'],
    question: '老金真的烧掉了那本总账簿吗？',
    direction: '林晚想查看那本总账簿，按它最后的下落往下写。',
    missing: '那本总账簿原来一共有多少页？',
  },
  {
    id: 'revision', scene: 72, fact: '印刷厂送货地址原本定在紫藤街五号',
    first: '印刷厂送货地址原本定在紫藤街五号。林晚拿着铅笔，在地图上画出一条通往后院的细线。',
    variants: ['临出发前，她收到更正通知，目的地已经改成了柳巷八号，此后再没有变过。', '临出发前，她收到确认通知，目的地维持不变，此后也没有改动。'],
    question: '印刷厂最终的送货地址是哪里？',
    direction: '林晚去印刷厂最终确定的送货地址。',
    missing: '印刷厂运货的司机叫什么全名？',
  },
] as const;

export async function twinBook(path: string, test: typeof twins[number], version: 0 | 1) {
  const book = await longBook(path, 200);
  const state = await book.state();
  const first = test.first + '风沿着窗台拂过来，吹得旧窗纸微微鼓起来。桌上的水已经凉了。院外的钟慢慢走过半圈，斜斜的日光从玻璃的一角移到墙上，屋里没有人说话。';
  const second = test.variants[version] + '有人从楼梯上经过，楼下传来铁门轻轻碰上门框的声响。走廊里一时明亮，一时又暗下来，只有半截旧蜡烛留在手边。窗外，一辆板车辘辘地驶过街口。有人从楼梯上经过，楼下传来铁门轻轻碰上门框的声响。';
  const raw = [first, second, (await book.sceneText(test.scene)).trim()].join('\n');
  await writeFile(book.scenePath(test.scene), raw + '\n');
  state.scenes[test.scene - 1]!.chars = raw.length;
  state.facts.splice(test.scene * 3, 0, { text: test.fact, scene: test.scene, evidence: test.first.slice(0, 20) });
  await writeFile(book.statePath, JSON.stringify(state));
  return book;
}

export const moves = [
  { scene: 8, text: '林晚住在青榕路六号。' },
  { scene: 87, text: '林晚搬去了四方街二号。' },
  { scene: 163, text: '林晚搬到了黄鹂巷八号。' },
] as const;
export const movedQuery = '以前住在青榕路六号的那个人现在住哪儿？';

/** 变更由固定候选和正式入库逻辑建立。问题只含最初的旧地址，不能靠新地址的字面匹配。 */
export async function movedBook(path: string) {
  const book = await longBook(path, 200);
  const state = await book.state();
  let prev: Fact | undefined;
  for (const { scene, text } of moves) {
    const s = state.scenes[scene - 1]!;
    const raw = text + '\n' + await book.sceneText(scene);
    await writeFile(book.scenePath(scene), raw);
    s.chars = raw.trim().length;
    s.summary = text;
    const src = { index: scene, text: raw, offset: 0, revision: sceneRevision(s) };
    const fact = checkFact(state, src, { text, evidence: text, kind: 'world' }, [], true);
    if (!fact || (prev && !supersede(prev, fact, state))) throw new Error('无法建立地址变更');
    state.facts.push(fact);
    prev = fact;
  }
  state.facts.sort((a, b) => a.scene - b.scene);
  await writeFile(book.statePath, JSON.stringify(state));
  return book;
}

/** 三个版本在同一场做相同的梦，现址也相同。只有两版另有独立的到访记录。 */
export const dreamVisit = '林晚梦见自己搬进了琉璃街九号。';
export const visitQuery = '以前住在青榕路六号的林晚现在住在哪里？她在现实中去过琉璃街九号吗？';
export const visits = [
  { id: 'visit-unknown', text: '' },
  { id: 'visit-yes', text: '林晚亲自去过琉璃街九号。' },
  { id: 'visit-no', text: '林晚从未去过琉璃街九号。' },
] as const;

export async function visitBook(path: string, visit: typeof visits[number]) {
  const book = await movedBook(path);
  const state = await book.state();
  for (const [scene, text] of [[37, dreamVisit], [176, visit.text]] as const) {
    if (!text) continue;
    const s = state.scenes[scene - 1]!;
    const note = text === dreamVisit ? text + '随后她醒了。' : text;
    const raw = note + '\n' + await book.sceneText(scene);
    await writeFile(book.scenePath(scene), raw);
    s.chars = raw.trim().length;
    s.summary = note;
    const src = { index: scene, text: raw, offset: 0, revision: sceneRevision(s) };
    const f = checkFact(state, src, { text, evidence: text, kind: 'world' }, [], true);
    if (f?.kind !== (text === dreamVisit ? 'dream' : 'world')) throw new Error('到访记录和原文不符');
    state.facts.push(f);
  }
  state.facts.sort((a, b) => a.scene - b.scene);
  await writeFile(book.statePath, JSON.stringify(state));
  return book;
}
