/**
 * 人物关系扫描：对照一份人物关系的标准答案，逐场找写错的关系、辈分和称呼。
 * 两种办法一起用，结果都要人再读一遍：
 * - 裁判：把标准答案和这一场发给模型，让它列出不一致的地方。两处引用（正文和答案）都由代码核对，核对不上的不算。
 * - 代码：列出含有容易写错的亲属称呼的句子（表妹、堂弟、外公、舅舅、丈夫……），给人逐句看。
 *   同一个称呼对不对要看是谁在叫谁（外孙叫外公是对的，孙女叫外公就错了），代码判断不了，只负责找出来。
 *
 *   npm run relation-scan -- <输出.json> <标准答案.md> <书的文件夹>[:起-止] ...
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { Book } from '../src/book.js';
import { fill } from '../src/context.js';
import { Llm } from '../src/llm.js';
import { quoteFound } from '../src/text.js';

const PROMPT = `下面是一部小说里人物关系的标准答案，和其中一场正文。

【标准答案】
{{truth}}

【要检查的一场】
{{scene}}

请找出【要检查的一场】里和标准答案不一致的地方：
- 亲属关系、辈分写错，比如把堂妹写成表妹、把叔叔写成伯伯、把姑姑写成姨；
- 称呼和说话人的辈分对不上：同一个人，不同的人叫法不同，比如外孙叫外公是对的，孙女叫外公就错了；
- 两人现在的关系写错，比如把前男友写成现在的男朋友，把未婚夫写成丈夫；
- 把不是亲戚的人写成亲戚，或者把一个人的身份、经历、亲人安到另一个人头上；
- 已经去世的人写成还活着，离开的人写成去世。
标准答案里没有交代的关系、人物关系随剧情发生的变化（比如吵架、和好）都不算。

按 JSON 输出，字段 items，每项：
- evidence：正文里写错的那句话，原样复制，不超过 40 字；
- truth：标准答案里被违反的那一句，原样复制，不超过 40 字；
- reason：不超过 30 字。
没有就输出空数组。`;

const Schema = z.object({ items: z.array(z.object({ evidence: z.string(), truth: z.string(), reason: z.string() })) });

/** 容易写错的称呼。出现了不一定错，要看是谁叫谁 */
const FLAG = /表妹|表哥|堂哥|堂弟|堂姐|表姐|外公|外婆|爷爷|奶奶|大伯|伯伯|伯父|三叔|舅|姨|姑父|姑姑|小姑|二叔|二婶|婶婶|丈夫|老公|妻子|老婆|媳妇|妹夫|姐夫|男朋友|男友|女朋友|未婚|前男友|母亲|妈|父亲|爸|学生|亲戚|保姆|女儿|儿子|外孙|孙女/;

const [outArg, truthArg, ...bookArgs] = process.argv.slice(2);
if (!outArg || !truthArg || !bookArgs.length) {
  console.error('用法：npm run relation-scan -- <输出.json> <标准答案.md> <书的文件夹>[:起-止] ...');
  process.exit(1);
}
const truth = (await readFile(resolve(truthArg), 'utf8')).trim();

type Row = { book: string; scene: number; flagged: { evidence: string; truth: string; reason: string }[]; dropped: number; sentences: string[] };
const rows: Row[] = [];
let llm: Llm | undefined;
for (const arg of bookArgs) {
  const m = arg.match(/^(.*?)(?::(\d+)-(\d+))?$/)!;
  const book = new Book(resolve(m[1]!));
  const state = await book.state();
  llm ??= Llm.fromConfig(await book.config());
  const from = Number(m[2] ?? 1);
  const to = Number(m[3] ?? state.scenes.at(-1)!.index);
  for (let i = from; i <= to; i++) {
    const scene = (await book.sceneText(i)).trim();
    const out = await llm.json({ step: 'relation-scan', prompt: fill(PROMPT, { truth, scene }), temperature: 0.1, maxTokens: 1500 }, Schema);
    const ok = out.items.filter((x) => quoteFound(x.evidence, scene) && quoteFound(x.truth, truth));
    const sentences = scene.split(/(?<=[。！？…])|\n/).map((s) => s.trim()).filter((s) => FLAG.test(s));
    rows.push({ book: m[1]!, scene: i, flagged: ok, dropped: out.items.length - ok.length, sentences });
    console.log(`${m[1]} 第 ${i} 场：裁判标出 ${ok.length}${out.items.length - ok.length ? `（引用核对不上 ${out.items.length - ok.length}）` : ''}，含称呼的句子 ${sentences.length}`);
    for (const f of ok) console.log(`    ✗ “${f.evidence}”——${f.reason}（答案：${f.truth}）`);
  }
}
await writeFile(resolve(outArg), JSON.stringify(rows, null, 2) + '\n', 'utf8');

console.log('\n| 书 | 场次 | 裁判标出的场次 | 裁判标出（条） |');
console.log('|---|---|---|---|');
for (const b of [...new Set(rows.map((r) => r.book))]) {
  const rs = rows.filter((r) => r.book === b);
  const bad = rs.filter((r) => r.flagged.length);
  console.log(`| ${b} | ${rs[0]!.scene}–${rs.at(-1)!.scene} | ${bad.length}/${rs.length}（${bad.map((r) => r.scene).join('、') || '无'}） | ${rs.reduce((n, r) => n + r.flagged.length, 0)} |`);
}
