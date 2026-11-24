/**
 * 裁判自检：在正常正文里埋几处明确的矛盾（阳性对照），再用原文（阴性对照），看裁判能不能分清。
 * 用法：npm run judge-check [-- 模型名]
 */
import { readFile } from 'node:fs/promises';
import { Book, DEFAULT_CONFIG } from '../src/book.js';
import { fill, loadPrompt } from '../src/context.js';
import { Llm } from '../src/llm.js';
import { JudgeSchema, countIssues } from '../src/metrics.js';

const root = new URL('..', import.meta.url).pathname;
const facts = await readFile(`${root}eval/linwan/facts.md`, 'utf8');
const clean = await readFile(`${root}test/fixtures/clean.txt`, 'utf8');
const planted = clean
  .replace('思绪飘回了十二年前。', '思绪飘回了十年前。')                                   // 年数：设定是十二年
  .replace('她转身回到客厅。', '她转身回到客厅。周叙上周还来家里吃过饭，碗还没洗。')          // 设定：十二年没联系
  .replace('无人应答。', '无人应答。窗外，林晓的鬼魂穿过玻璃飘了进来，对她招手。');            // 设定：没有超自然
const llm = Llm.fromConfig({ ...DEFAULT_CONFIG, title: 'judge-check', model: process.argv[2] ?? DEFAULT_CONFIG.model });
const template = await loadPrompt(new Book(root), 'judge');

for (const [name, scene, expected] of [['阳性对照（埋了 3 处）', planted, 3], ['阴性对照（原文）', clean, 0]] as const) {
  const out = await llm.json({ step: 'judge-check', prompt: fill(template, { facts, scene }), temperature: 0.1, maxTokens: 1500 }, JudgeSchema);
  const { counted, dropped } = countIssues(out.checks, scene, facts);
  console.log(`${name}：计入 ${counted.length} 条（应为 ${expected}），未计入 ${dropped.length} 条`);
  for (const i of counted) console.log(`  ✓ ${i.type}｜${i.claim}｜正文：${i.evidence}`);
  for (const c of dropped) console.log(`  · 未计入（${c.verdict}）｜${c.reason}｜正文：${c.evidence}`);
}
