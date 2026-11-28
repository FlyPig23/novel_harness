import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, emptyState } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { applyExtract, importText, type Extract } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { numbersGrounded } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
import { countIssues } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/metrics.ts';

console.log('=== A. numbersGrounded pairs (claim | source) ===');
const pairs: [string, string][] = [
  ['林晓失踪那年二十岁', '林晓失踪那年二十五岁。'],
  ['欠款三百万', '他欠了一千三百万。'],
  ['17年那场火', '2017年那场火烧掉了半条街。'],
  ['约定十月十七日见面', '约定十一月十七日在老地方见面。'],
  // reverse direction sanity: bigger claim vs smaller source
  ['林晓失踪那年二十五岁', '林晓失踪那年二十岁。'],
  ['约定十一月十七日见面', '约定十月十七日在老地方见面。'],
  // general "anywhere" weakness
  ['林晓失踪那年二十岁', '林晓失踪那年十五岁。他走了二十分钟。'],
  // single Chinese numeral never checked
  ['三天后再见', '五天后再见。'],
];
for (const [c, s] of pairs) console.log(numbersGrounded(c, s), '|', c, '|', s);

console.log('\n=== B. applyExtract: fact stored? ===');
const scene = '雨下了一整夜。林晚翻着旧相册，林晓失踪那年二十五岁，那是二〇一七年的十一月十七日。她记得那天父亲说家里欠了一千三百万。';
const ex: Extract = {
  summary: '林晚翻看旧相册，回想林晓失踪的那天。',
  characters: [{ name: '林晚', aliases: [], status: '回想往事', traits: '姐姐' }],
  newHooks: [], resolvedHooks: [],
  facts: [
    { text: '林晓失踪那年二十岁', evidence: '林晓失踪那年二十五岁' }, // verbatim evidence
    { text: '林晓失踪于十月十七日', evidence: '那是二〇一七年的十一月十七日' },
    { text: '家里欠了三百万', evidence: '她记得那天父亲说家里欠了一千三百万' },
    { text: '林晓失踪那年二十岁', evidence: '林晓失踪那年二十岁' }, // evidence itself miscopied
  ],
  relations: [],
};
const r = applyExtract(emptyState(), ex, scene, 1, 'generated', undefined, null);
console.log('facts stored:', r.next.facts.map((f) => f.text));
console.log('rejected:', r.rejected);

console.log('\n=== C. end to end via importText + faux LLM, state.json on disk ===');
const dir = await mkdtemp(join(tmpdir(), 'nh-a4-'));
const book = await Book.create(dir, '测试');
await book.setControlDoc('genre', '写实悬疑。');
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([fauxAssistantMessage(JSON.stringify(ex))]);
const llm = new Llm(models, faux.getModel(), true);
const imp = await importText(book, llm, scene);
const saved = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'));
console.log('import rejected:', imp.rejected);
console.log('state.json facts:', saved.facts.map((f: { text: string }) => f.text));

console.log('\n=== D. downstream: consistency check counts a correct later scene as contradiction ===');
const reference = saved.facts.map((f: { text: string }) => `- ${f.text}`).join('\n');
const later = '她又想起，林晓失踪那年二十五岁，正是最好的年纪。';
const check = { fact: '林晓失踪那年二十岁', evidence: '林晓失踪那年二十五岁', reason: '资料说二十岁', verdict: '矛盾' };
const ci = countIssues([check] as never, later, reference);
console.log('counted issues:', ci.counted.length, ci.counted);
