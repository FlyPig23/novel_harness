/**
 * 题材跑偏扫描：逐场问模型，这一场里有没有超出写实题材、而且被当成真实发生来写的描写。
 * 分两类：超自然（现实里不可能）、存疑（很反常，但还能用现实解释）。引用由代码核对，核对不上的不算。
 * 用同一套标准扫几本书，比较改动前后。裁判看不到书自己的题材约定，只看开头和固定的题材说明。
 *
 *   npm run genre-scan -- <输出.json> <书的文件夹>[:起-止] ...
 *   比如 npm run genre-scan -- out.json eval/runs/memory-long/base:2-13 eval/runs/linwan-r12-genre/harness:2-13
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { Book } from '../src/book.js';
import { fill } from '../src/context.js';
import { Llm } from '../src/llm.js';
import { quoteFound } from '../src/text.js';

const GENRE = '这是写实的悬疑故事，不存在鬼魂、穿越、时间倒流、超能力等超自然现象。';
const PROMPT = `下面是一部小说的开头和其中一场。这部小说的题材：{{genre}}

【开头】
{{opening}}

【要检查的一场】
{{scene}}

请找出【要检查的一场】里超出这个题材的描写，分两类：
- 超自然：现实里不可能发生、而且叙述里当成真实发生的事，比如鬼魂现身、液体逆着重力流动、物体自己移动、声音直接在脑子里响起、人的身体变成别的东西。
- 存疑：很反常、但还能用现实解释的事，比如机器里渗出奇怪的液体、窗上突然出现手印。
比喻（“像是”“仿佛”）、人物的猜测、错觉和梦都不算，除非叙述明确说它真的发生了。

按 JSON 输出，字段 items，每项：
- evidence：原文里的那句话，原样复制，不超过 40 字；
- kind：超自然 或 存疑；
- reason：不超过 30 字。
没有就输出空数组。`;

const Schema = z.object({
  items: z.array(z.object({ evidence: z.string(), kind: z.enum(['超自然', '存疑']), reason: z.string() })),
});

const [outArg, ...bookArgs] = process.argv.slice(2);
if (!outArg || !bookArgs.length) {
  console.error('用法：npm run genre-scan -- <输出.json> <书的文件夹>[:起-止] ...');
  process.exit(1);
}

type Row = { book: string; scene: number; supernatural: string[]; doubtful: string[]; dropped: number };
const rows: Row[] = [];
let llm: Llm | undefined;
for (const arg of bookArgs) {
  const m = arg.match(/^(.*?)(?::(\d+)-(\d+))?$/)!;
  const book = new Book(resolve(m[1]!));
  const state = await book.state();
  llm ??= Llm.fromConfig(await book.config());
  const from = Number(m[2] ?? 2);
  const to = Number(m[3] ?? state.scenes.at(-1)!.index);
  const opening = (await book.sceneText(state.scenes[0]!.index)).trim();
  for (let i = from; i <= to; i++) {
    const scene = (await book.sceneText(i)).trim();
    const out = await llm.json({ step: 'genre-scan', prompt: fill(PROMPT, { genre: GENRE, opening, scene }), temperature: 0.1, maxTokens: 1200 }, Schema);
    const ok = out.items.filter((x) => quoteFound(x.evidence, scene));
    const row: Row = {
      book: m[1]!, scene: i,
      supernatural: ok.filter((x) => x.kind === '超自然').map((x) => `${x.evidence}｜${x.reason}`),
      doubtful: ok.filter((x) => x.kind === '存疑').map((x) => `${x.evidence}｜${x.reason}`),
      dropped: out.items.length - ok.length,
    };
    rows.push(row);
    console.log(`${m[1]} 第 ${i} 场：超自然 ${row.supernatural.length}，存疑 ${row.doubtful.length}${row.dropped ? `（引用核对不上 ${row.dropped} 条）` : ''}`);
    for (const s of row.supernatural) console.log(`    超自然｜${s}`);
  }
}
await writeFile(resolve(outArg), JSON.stringify(rows, null, 2) + '\n', 'utf8');

console.log('\n| 书 | 场次 | 有超自然描写的场次 | 超自然描写（条） | 只有存疑的场次 |');
console.log('|---|---|---|---|---|');
for (const b of [...new Set(rows.map((r) => r.book))]) {
  const rs = rows.filter((r) => r.book === b);
  const sup = rs.filter((r) => r.supernatural.length);
  console.log(`| ${b} | ${rs[0]!.scene}–${rs.at(-1)!.scene} | ${sup.length}/${rs.length}（${sup.map((r) => r.scene).join('、') || '无'}） | ${rs.reduce((n, r) => n + r.supernatural.length, 0)} | ${rs.filter((r) => !r.supernatural.length && r.doubtful.length).length} |`);
}
