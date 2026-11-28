// 找“正文里有、但不在情节词里”的具体细节：前几场原文段落里出现、在全部段落里只出现 1–2 段、又不在人物/悬念/事实/摘要里的两字片段。
// 用法：npx tsx candidates.mts <书目录> <最多看到第几场>
import { bigrams } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { copyBook, writeMemory } from './common.mts';

const [src, upto] = [process.argv[2]!, Number(process.argv[3] ?? 9)];
const book = await copyBook(src);
const state = await book.state();
const mem = await writeMemory(book, state);
const df = new Map<string, Set<string>>();
for (const c of mem.passages.items) for (const g of new Set(bigrams(c.text))) {
  if (!df.has(g)) df.set(g, new Set());
  df.get(g)!.add(c.key);
}
console.log(`${src}: ${state.scenes.length} 场，可检索段落 ${mem.passages.items.length}，情节词 ${mem.plotTerms.size}`);
// 全部段落里的两字片段有多少不在情节词里（按种类）
const all = [...df.keys()];
console.log(`可检索段落里的两字片段 ${all.length} 种，不在情节词里 ${all.filter((g) => !mem.plotTerms.has(g)).length} 种`);
for (const c of mem.passages.items) {
  const sc = Number(c.key.slice(1).split('-')[0]);
  if (sc > upto) break;
  const rare = [...new Set(bigrams(c.text))].filter((g) => !mem.plotTerms.has(g) && df.get(g)!.size <= 2);
  if (rare.length) console.log(c.key, rare.join(' '));
}
