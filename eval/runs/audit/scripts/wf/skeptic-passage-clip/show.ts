import { readFile } from 'node:fs/promises';
import { chunkParagraphs } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { clip } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
const R = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs/';
for (const [b, s, k] of [['address/with-check', 9, 5], ['leak-check/book', 29, 1], ['leak-check/book', 22, 4], ['pullback/book', 15, 2]] as const) {
  const t = (await readFile(`${R}${b}/scenes/${String(s).padStart(4, '0')}.txt`, 'utf8')).trim();
  const c = chunkParagraphs(t)[k - 1]!;
  const shown = clip(c, 200).replace(/……$/, '');
  console.log(b, s, k, 'paras in chunk:', c.split('\n').length, 'para lens:', c.split('\n').map((p) => p.length).join('+'));
  console.log('  hidden tail:', c.slice(shown.length).replace(/\n/g, '⏎'));
  const st = JSON.parse(await readFile(`${R}${b}/state.json`, 'utf8'));
  const tail = c.slice(shown.length);
  for (const key of ['十月', '纽扣', '出细', '暗中']) if (tail.includes(key)) {
    const facts = st.facts.filter((f: any) => f.text.includes(key)).map((f: any) => f.text.slice(0, 40));
    const sums = st.scenes.filter((x: any) => x.summary.includes(key)).map((x: any) => x.index);
    console.log(`  "${key}" in facts:`, facts.length, facts.slice(0, 2), 'in summaries of scenes:', sums.slice(0, 8));
  }
}
