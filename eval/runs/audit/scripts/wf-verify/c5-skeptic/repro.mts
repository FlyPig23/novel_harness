import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { addressCheck, buildFamily, findCandidates, verdict } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';

const ch = (name: string, aliases: string[] = []) => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const characters = [
  ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪', ['堂妹']),
  ch('沈立梅', ['小姑']), ch('韩舟'), ch('陆衡'),
];
const state: any = { version: 1, scenes: [], characters, hooks: [], facts: [], relations: [], nextHookId: 1 };
const AUTHORED = [
  '沈立山是沈知秋的父亲，十二年前出车祸去世',
  '沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲',
  '周岚是沈立言的妻子，沈若溪的母亲，沈知秋的二婶',
  '沈立梅是沈知秋的小姑，韩舟的母亲',
  '韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公',
  '陆衡是沈知秋的前男友，现在是沈若溪的未婚夫',
  '林青（青姨）不是沈家的亲戚，把沈知秋带大',
];
const info = buildFamily(state, AUTHORED);

function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models as any, faux.getModel(), true);
}

console.log('== Section A: findCandidates + verdict ==');
const cases: [string, string][] = [
  ['韩舟', '“知秋姐的二叔不就是我二舅吗？”'],
  ['沈若溪', '“知秋的二叔昨天来过。”'],
  ['韩舟', '“沈知秋的二叔不就是我二舅吗？”'],
  ['韩舟', '“你二叔不就是我二舅吗？”'],          // control: pronoun possessor
  ['韩舟', '“她的二叔不就是我二舅吗？”'],        // control
  ['韩舟', '“二叔昨天来过。”'],                  // control: genuine error
];
for (const [sp, q] of cases) {
  const cs = findCandidates(q, state, info);
  console.log(`\n[${sp}] ${q}`);
  for (const c of cs) {
    const v = c.target ? verdict(sp, c, info) : undefined;
    console.log(`  cand form=${c.form} target=${c.target ?? '?'} pos=${c.pos} -> ${v ? 'FLAG: ' + v.claim : 'ok/needs referent'}`);
  }
  if (!cs.length) console.log('  (no candidates)');
}

console.log('\n== Section B: addressCheck end-to-end with faux LLM ==');
const T = '【人物】\n{{characters}}\n【正文】\n{{scene}}';
{
  const scene = '韩舟挠挠头：“知秋姐的二叔不就是我二舅吗？”';
  const llm = fakeLlm([JSON.stringify({ lines: [{ n: 1, speaker: '韩舟', refers: [{ term: '二舅', who: '沈立言' }] }] })]);
  const r = await addressCheck(llm, T, state, info, scene, ['韩舟', '沈知秋']);
  console.log('prompt marked scene:', llm.calls[0]?.prompt.split('【正文】\n')[1]);
  console.log('issues:', JSON.stringify(r.issues, null, 1));
}
{
  const scene = '沈若溪对陆衡说：“知秋的二叔昨天来过。”';
  const llm = fakeLlm([JSON.stringify({ lines: [{ n: 1, speaker: '沈若溪' }] })]);
  const r = await addressCheck(llm, T, state, info, scene, ['沈若溪', '陆衡']);
  console.log('prompt marked scene:', llm.calls[0]?.prompt.split('【正文】\n')[1]);
  console.log('issues:', JSON.stringify(r.issues, null, 1));
}
{
  // control: pronoun possessor should be skipped
  const scene = '韩舟挠挠头：“你二叔不就是我二舅吗？”';
  const llm = fakeLlm([JSON.stringify({ lines: [{ n: 1, speaker: '韩舟', refers: [{ term: '二舅', who: '沈立言' }] }] })]);
  const r = await addressCheck(llm, T, state, info, scene, ['韩舟', '沈知秋']);
  console.log('control (你二叔) calls:', llm.calls.length, 'issues:', JSON.stringify(r.issues));
}
