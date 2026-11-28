import { buildFamily, findCandidates, verdict, addressCheck } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';

const ch = (name: string, aliases: string[] = []) => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const characters = [
  ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪', ['堂妹']),
  ch('沈立梅', ['小姑']), ch('韩舟'), ch('陆衡'),
];
const stateWith = (relations: any[], chars = characters): any => ({ version: 1, scenes: [], characters: chars, hooks: [], facts: [], relations, nextHookId: 1 });
const AUTHORED = [
  '沈立山是沈知秋的父亲，十二年前出车祸去世',
  '沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲',
  '周岚是沈立言的妻子，沈若溪的母亲，沈知秋的二婶',
  '沈立梅是沈知秋的小姑，韩舟的母亲',
  '韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公',
  '陆衡是沈知秋的前男友，现在是沈若溪的未婚夫',
  '林青（青姨）不是沈家的亲戚，把沈知秋带大',
];
const info = buildFamily(stateWith([{ a: '沈立梅', b: '沈立言', relation: '妹妹', since: 1 }]), AUTHORED);
const state = stateWith([]);
for (const [s, sp] of [['“那个小姑娘是谁？”', '韩舟'], ['“二叔公昨天来过。”', '沈若溪'], ['“堂妹夫明天到。”', '沈知秋'], ['“小姑子回来了。”', '韩舟'], ['“那姑娘是谁？”', '韩舟']] as const) {
  const cs = findCandidates(s, state, info);
  console.log(s, JSON.stringify(cs.map((c) => ({ form: c.form, target: c.target, pos: c.pos }))));
  for (const c of cs) console.log('  verdict', sp, verdict(sp, c, info)?.claim);
}
// end to end
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([fauxAssistantMessage(JSON.stringify({ lines: [{ n: 1, speaker: '韩舟' }] }))]);
const llm = new Llm(models, faux.getModel(), true);
const r = await addressCheck(llm, '【人物】\n{{characters}}\n【正文】\n{{scene}}', state, info, '韩舟指着窗外：“那个小姑娘是谁？”', ['韩舟', '沈立梅']);
console.log('e2e issues', JSON.stringify(r.issues));
// bare-term comparison (no alias): does STOP_AFTER cover 公 / 夫?
const bareState = stateWith([], [ch('沈知秋'), ch('沈立言'), ch('沈立梅'), ch('韩舟'), ch('沈若溪')]);
for (const s of ['“二伯公昨天来过。”', '“表妹夫明天到。”', '“大姑娘家家的。”', '“小姑姑回来了。”', '“二叔叔回来了。”']) console.log('bare', s, JSON.stringify(findCandidates(s, bareState, info).map((c) => c.form)));
for (const s of ['“小姑姑回来了。”', '“二叔叔回来了。”']) console.log('known', s, JSON.stringify(findCandidates(s, state, info).map((c) => [c.form, c.target])));
