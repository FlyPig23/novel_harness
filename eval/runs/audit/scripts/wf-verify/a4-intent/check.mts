import { numbersGrounded } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
import { applyExtract } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { emptyState } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';

const pairs: [string, string][] = [
  ['林晓失踪那年二十岁', '林晓失踪那年二十五岁。'],
  ['他欠了三百万', '他欠了一千三百万。'],
  ['那是17年', '那是2017年。'],
  ['约定在十月十七日见面', '约定在十一月十七日见面。'],
  ['约定在十一月十七日见面', '约定在十月十七日见面。'],  // test direction
  ['他二十五岁', '他二十岁。'],
];
for (const [claim, src] of pairs) console.log(JSON.stringify({ claim, src, ok: numbersGrounded(claim, src) }));

const scene = '雨下了一夜。林晓失踪那年二十五岁，没人知道她去了哪里。周叙欠了一千三百万。那是2017年的事，约定在十一月十七日见面。';
const ex = {
  summary: '林晓二十岁失踪，周叙欠下三百万，17年的约定。',
  characters: [], newHooks: [], resolvedHooks: [],
  facts: [
    { text: '林晓失踪那年二十岁', evidence: '林晓失踪那年二十五岁' },
    { text: '周叙欠了三百万', evidence: '周叙欠了一千三百万' },
    { text: '那是17年的事', evidence: '那是2017年的事' },
    { text: '约定在十月十七日见面', evidence: '约定在十一月十七日见面' },
    { text: '林晓失踪那年二十六岁', evidence: '林晓失踪那年二十五岁' },
  ],
  relations: [],
};
const { next, rejected } = applyExtract(emptyState(), ex as any, scene, 1, 'generated', undefined, null);
console.log('facts:', JSON.stringify(next.facts.map((f) => f.text)));
console.log('summary:', next.scenes[0]!.summary);
console.log('rejected:', JSON.stringify(rejected));

// strict variant: compare against maximal numeric runs in source
const RE = /[0-9０-９]+|[零〇一二三四五六七八九十百千万两]{2,}/g;
const strict = (c: string, s: string) => { const t = new Set(s.match(RE) ?? []); return (c.match(RE) ?? []).every((x) => t.has(x)); };
for (const [claim, src] of pairs) console.log('strict', JSON.stringify({ claim, src, ok: strict(claim, src) }));
const fpCases: [string, string][] = [
  ['她统一了二十年', '她统一二十年来的说法。'],
  ['他十七岁', '他十七八岁的样子。'],
  ['来了三百人', '来了两三百人。'],
  ['她一直在等', '十月十七日，老地方。'],
];
for (const [claim, src] of fpCases) console.log('fp', JSON.stringify({ claim, src, includes: numbersGrounded(claim, src), strict: strict(claim, src) }));
