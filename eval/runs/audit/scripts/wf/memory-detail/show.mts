// 打印指定段落和某些两字片段是否在情节词里。用法：show.mts <书> <P键,...> <片段,...>
import { copyBook, writeMemory } from './common.mts';
const [src, keys, grams] = process.argv.slice(2);
const book = await copyBook(src!);
const state = await book.state();
const mem = await writeMemory(book, state);
for (const k of (keys ?? '').split(',').filter(Boolean)) console.log(`--- ${k}\n${mem.passages.items.find((c) => c.key === k)?.text}`);
for (const g of (grams ?? '').split(',').filter(Boolean)) console.log(g, mem.plotTerms.has(g) ? '在情节词里' : '不在');
