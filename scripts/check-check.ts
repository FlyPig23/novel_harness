/**
 * 写作中一致性检查的自检：和 judge-check 一样埋 3 处矛盾（阳性对照），再用原文（阴性对照）。
 * 区别是这里的检查看不到设定表，只能对照开头、人物、事实和摘要。
 * 用法：npm run check-check [-- 模型名 [次数]]
 */
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Book, DEFAULT_CONFIG, type State } from '../src/book.js';
import { Llm } from '../src/llm.js';
import { checkScene } from '../src/pipeline.js';

const root = new URL('..', import.meta.url).pathname;
const opening = await readFile(`${root}test/fixtures/opening.txt`, 'utf8');
const clean = await readFile(`${root}test/fixtures/clean.txt`, 'utf8');
const planted = clean
  .replace('思绪飘回了十二年前。', '思绪飘回了十年前。')
  .replace('她转身回到客厅。', '她转身回到客厅。周叙上周还来家里吃过饭，碗还没洗。')
  .replace('无人应答。', '无人应答。窗外，林晓的鬼魂穿过玻璃飘了进来，对她招手。');

// 一本只有开头的书，状态和导入开头后提取出来的差不多
const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-check-')), '雨夜来信');
const state: State = {
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到一封没有寄件人的信，里面是失踪十二年的妹妹林晓在灯塔下的照片，背面约她十月十七日去老地方。她给当年的警察周叙打了电话。', createdAt: new Date().toISOString() }],
  characters: [
    { name: '林晚', traits: '林晓的姐姐', status: '收到照片后给周叙打电话', firstScene: 1, lastScene: 1 },
    { name: '周叙', traits: '当年负责林晓案子的警察', status: '接起了电话', firstScene: 1, lastScene: 1 },
    { name: '林晓', traits: '林晚的妹妹，十二年前失踪', status: '下落不明', firstScene: 1, lastScene: 1 },
  ],
  hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
  facts: [{ text: '照片背面写着十月十七日在老地方见', scene: 1 }, { text: '收到信的那天是十月十五日', scene: 1 }],
  relations: [],
  nextHookId: 2,
};
await book.commit(opening, state);

const llm = Llm.fromConfig({ ...DEFAULT_CONFIG, title: 'check-check', model: process.argv[2] ?? DEFAULT_CONFIG.model });
const times = Number(process.argv[3] ?? 2);
for (const [name, scene, expected] of [['阳性对照（埋了 3 处）', planted, 3], ['阴性对照（原文）', clean, 0]] as const) {
  for (let k = 1; k <= times; k++) {
    const t0 = performance.now();
    const { counted, dropped } = await checkScene(book, llm, state, scene);
    console.log(`${name} 第 ${k} 次：计入 ${counted.length} 条（应为 ${expected}），未计入 ${dropped.length} 条，${((performance.now() - t0) / 1000).toFixed(0)} 秒`);
    for (const i of counted) console.log(`  ✓ ${i.type}｜${i.claim}｜正文：${i.evidence}｜资料：${i.fact}`);
    for (const c of dropped) console.log(`  · 未计入（${c.verdict}）｜${c.reason}｜正文：${c.evidence}｜资料：${c.fact}`);
  }
}
