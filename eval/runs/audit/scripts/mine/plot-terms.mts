// 开头几场正文里出现过的词，后面的检索认不认：只有进了人物/悬念/事实/摘要的两字片段才用来找原文
import { Book } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Memory, bigrams } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
for (const dir of process.argv.slice(2)) {
  const book = new Book(dir);
  const state = await book.state();
  const mem = await Memory.load(book, state, { passages: true });
  const early = (await Promise.all([1, 2, 3].map((i) => book.sceneText(i)))).join('\n');
  const count = new Map<string, number>();
  for (const g of bigrams(early)) count.set(g, (count.get(g) ?? 0) + 1);
  const all = [...count.keys()];
  const missing = all.filter((g) => !mem.plotTerms.has(g));
  console.log(`== ${dir}：${state.scenes.length} 场`);
  console.log(`前 3 场正文里的两字片段 ${all.length} 种，其中 ${missing.length} 种（${Math.round(missing.length / all.length * 100)}%）不在人物/悬念/事实/摘要里，找原文时不用`);
  console.log('出现 3 次以上、却不用的：', missing.filter((g) => count.get(g)! >= 3).sort((a, b) => count.get(b)! - count.get(a)!).slice(0, 40).map((g) => `${g}×${count.get(g)}`).join(' '));
}
