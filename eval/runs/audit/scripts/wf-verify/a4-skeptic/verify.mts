import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { numbersGrounded } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
import { applyExtract, importText, type Extract } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';

console.log('== 1. numbersGrounded direct ==');
const pairs: [string, string, string][] = [
  // [claim, source, label]
  ['林晓失踪那年二十岁', '林晓失踪那年二十五岁，再也没回来。', '二十 vs 二十五'],
  ['他欠了三百万', '他欠了一千三百万，债主天天上门。', '三百万 vs 一千三百万'],
  ['那是17年的事', '那是2017年的事。', '17 vs 2017'],
  ['约定在十月十七日见面', '约定在十一月十七日见面，老地方。', '十月十七日 vs 十一月十七日'],
  // controls: a genuinely absent number must fail
  ['林晓失踪那年三十岁', '林晓失踪那年二十五岁，再也没回来。', 'CONTROL 三十 vs 二十五'],
  ['那是2018年的事', '那是2017年的事。', 'CONTROL 2018 vs 2017'],
];
for (const [c, s, label] of pairs) console.log(label.padEnd(30), '=>', numbersGrounded(c, s));

console.log('\n== 2. applyExtract (pure) ==');
const scene = '雨下了一整夜。林晚翻开旧相册，指尖停在妹妹的照片上。林晓失踪那年二十五岁，再也没回来。他欠了一千三百万，债主天天上门。约定在十一月十七日见面，老地方。';
const state: State = { version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 } as State;
const ex: Extract = {
  summary: '林晚翻看妹妹的照片。', characters: [], newHooks: [], resolvedHooks: [], relations: [],
  facts: [
    { text: '林晓失踪那年二十岁', evidence: '林晓失踪那年二十五岁' },
    { text: '他欠了三百万', evidence: '他欠了一千三百万' },
    { text: '约定在十月十七日见面', evidence: '约定在十一月十七日见面' },
    { text: '林晓失踪那年三十岁', evidence: '林晓失踪那年二十五岁' }, // control
  ],
};
const r = applyExtract(state, ex, scene, 1, 'generated', undefined, null);
console.log('facts stored:', r.next.facts.map((f) => f.text));
console.log('rejected   :', r.rejected.map((x) => `${x.text} -- ${x.reason}`));

console.log('\n== 3. importText end-to-end with faux LLM, temp book ==');
const dir = await mkdtemp(join(tmpdir(), 'nh-a4-'));
try {
  const book = await Book.create(dir, '测试书');
  await book.setControlDoc('genre', '写实悬疑。');
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses([fauxAssistantMessage(JSON.stringify(ex))]);
  const llm = new Llm(models, faux.getModel(), true);
  const res = await importText(book, llm, scene);
  console.log('pending faux responses:', faux.getPendingResponseCount());
  console.log('import rejected:', res.rejected.map((x) => x.text));
  const onDisk = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'));
  console.log('state.json facts:', onDisk.facts);
} finally {
  await rm(dir, { recursive: true, force: true });
}
