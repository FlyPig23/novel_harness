import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { addressCheck, buildFamily, findCandidates, verdict } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import type { Character, State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';

const ch = (name: string, aliases: string[] = []): Character => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const characters = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪', ['堂妹']), ch('沈立梅', ['小姑']), ch('韩舟'), ch('陆衡')];
const state: State = { version: 1, scenes: [], characters, hooks: [], facts: [], relations: [], nextHookId: 1 } as State;
const AUTHORED = [
  '沈立山是沈知秋的父亲，十二年前出车祸去世',
  '沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲',
  '周岚是沈立言的妻子，沈若溪的母亲，沈知秋的二婶',
  '沈立梅是沈知秋的小姑，韩舟的母亲',
  '韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公',
  '陆衡是沈知秋的前男友，现在是沈若溪的未婚夫',
];
const info = buildFamily(state, AUTHORED);

console.log('--- findCandidates (unit) ---');
for (const s of ['“那个小姑娘是谁？”', '“二叔公昨天来过。”', '“堂妹夫也来了。”', '“小姑今天来了。”', '“二叔们都来了。”']) {
  const cs = findCandidates(s, state, info);
  console.log(s, JSON.stringify(cs.map((c) => ({ form: c.form, target: c.target, pos: c.pos }))));
}

function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}
const T = '【人物】\n{{characters}}\n【正文】\n{{scene}}';
console.log('\n--- addressCheck end to end (fake LLM correctly names speaker) ---');
const cases: [string, string, string[]][] = [
  ['韩舟指着窗外：“那个小姑娘是谁？”', '韩舟', ['韩舟']],
  ['沈若溪说：“二叔公昨天来过。”', '沈若溪', ['沈若溪']],
  ['韩舟说：“堂妹夫也来了。”', '韩舟', ['韩舟']],
];
for (const [scene, sp, names] of cases) {
  const { llm } = fakeLlm([JSON.stringify({ lines: [{ n: 1, speaker: sp }] })]);
  const r = await addressCheck(llm, T, state, info, scene, names);
  console.log(scene);
  console.log('  prompt scene line:', llm.calls[0]?.prompt.split('【正文】\n')[1]);
  console.log('  issues:', JSON.stringify(r.issues));
}
