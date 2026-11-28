import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { addressCheck, buildFamily, findCandidates, verdict } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';

const ch = (name: string, aliases: string[] = []) => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const characters = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪', ['堂妹']), ch('沈立梅', ['小姑']), ch('韩舟'), ch('陆衡')];
const state: any = { version: 1, scenes: [], characters, hooks: [], facts: [], relations: [], nextHookId: 1 };
const AUTHORED = [
  '沈立山是沈知秋的父亲，十二年前出车祸去世',
  '沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲',
  '周岚是沈立言的妻子，沈若溪的母亲，沈知秋的二婶',
  '沈立梅是沈知秋的小姑，韩舟的母亲',
  '韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公',
  '陆衡是沈知秋的前男友，现在是沈若溪的未婚夫',
];
const info = buildFamily(state, AUTHORED);
const cases: [string, string][] = [
  ['韩舟', '“知秋姐的二叔不就是我二舅吗？”'],
  ['沈若溪', '“知秋的二叔昨天来过。”'],
  ['沈若溪', '“沈知秋的二叔昨天来过。”'],
  ['韩舟', '“表姐的二叔昨天来过。”'],
  ['韩舟', '“她的二叔昨天来过。”'],
  ['韩舟', '“她二叔昨天来过。”'],
  ['韩舟', '“知秋她二叔昨天来过。”'],
  ['韩舟', '“知秋姐的二伯昨天来过。”'],
];
for (const [sp, scene] of cases) {
  const cands = findCandidates(scene, state, info);
  console.log(scene, sp, JSON.stringify(cands.map((c) => ({ form: c.form, target: c.target, pos: c.pos }))));
  for (const c of cands) if (c.target) console.log('   verdict', verdict(sp, c, info)?.claim);
}
// end-to-end with faux model tagging speaker
async function e2e(sp: string, scene: string) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses([fauxAssistantMessage(JSON.stringify({ lines: [{ n: 1, speaker: sp, refers: [{ term: '二舅', who: '沈立言' }] }] }))]);
  const llm = new Llm(models as any, faux.getModel(), true);
  const r = await addressCheck(llm, '{{characters}}\n{{scene}}', state, info, scene, [sp, '沈知秋']);
  console.log('E2E', scene, r.issues.map((i) => i.claim));
}
await e2e('韩舟', `韩舟笑道：“知秋姐的二叔不就是我二舅吗？”`);
await e2e('沈若溪', `沈若溪说：“知秋的二叔昨天来过。”`);
