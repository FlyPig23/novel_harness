// C6 skeptic reproduction: incomplete family records -> false alarms in verdict()/addressCheck()
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { addressCheck, buildFamily, findCandidates, verdict } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import type { Character, Relation, State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';

const ch = (name: string, aliases: string[] = []): Character => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const ALL = ['沈知秋', '沈立山', '沈立言', '周岚', '沈若溪', '沈立梅', '韩舟', '沈若川', '沈知远', '陆衡'];
const st = (relations: [string, string, string][], chars = ALL.map((n) => ch(n))): State => ({
  version: 1, scenes: [], characters: chars, hooks: [], facts: [],
  relations: relations.map(([a, b, relation], i) => ({ a, b, relation, since: i + 1 } as Relation)), nextHookId: 1,
});
const V = (info: ReturnType<typeof buildFamily>, s: string, form: string, target: string) =>
  verdict(s, { quote: '', at: 0, pos: 0, form, target }, info)?.claim ?? 'OK(no flag)';

function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models as any, faux.getModel(), true);
}
const T = '【人物】\n{{characters}}\n【正文】\n{{scene}}';

async function e2e(label: string, state: State, authored: string[], scene: string, names: string[], speaker: string, term: string, who: string) {
  const info = buildFamily(state, authored);
  const llm = fakeLlm([JSON.stringify({ lines: [{ n: 1, speaker, refers: [{ term, who }] }] })]);
  const r = await addressCheck(llm, T, state, info, scene, names);
  console.log(`  [e2e ${label}] llmCalls=${llm.calls.length} candidates=${r.candidates.map((c) => c.form + '->' + (c.target ?? '?')).join(',') || '-'} issues=${JSON.stringify(r.issues.map((i) => i.claim))}`);
}

console.log('=== (a) 表弟 recorded only by multi-path term (extracted relations) ===');
{
  const s = st([['沈立言', '沈知秋', '二叔'], ['韩舟', '沈知秋', '表弟']]);
  const info = buildFamily(s, []);
  console.log('  has(韩舟)=', info.family.has('韩舟'), 'named=', info.family.named());
  console.log('  韩舟 二舅->沈立言:', V(info, '韩舟', '二舅', '沈立言'));
  console.log('  韩舟 二叔->沈立言:', V(info, '韩舟', '二叔', '沈立言'));
  console.log('  韩舟 舅舅->沈立言 (no rank):', V(info, '韩舟', '舅舅', '沈立言'));
  console.log('  bare candidates in “二舅，你回来了。”:', JSON.stringify(findCandidates('“二舅，你回来了。”', s, info).map((c) => c.form)));
  await e2e('a-extracted', s, [], '韩舟进门就喊：“二舅，你回来了。”', ['韩舟', '沈立言'], '韩舟', '二舅', '沈立言');
}
console.log('=== (a2) same, but via authored relations.md lines ===');
{
  const s = st([]);
  const au = ['沈立言是沈知秋的二叔', '韩舟是沈知秋的表弟'];
  const info = buildFamily(s, au);
  console.log('  has(韩舟)=', info.family.has('韩舟'), '韩舟 二舅->沈立言:', V(info, '韩舟', '二舅', '沈立言'));
  await e2e('a-authored', s, au, '韩舟进门就喊：“二舅，你回来了。”', ['韩舟', '沈立言'], '韩舟', '二舅', '沈立言');
}
console.log('=== (a3) 外甥 recorded directly against the uncle: 韩舟是沈立言的外甥 ===');
{
  const s = st([['沈立言', '沈知秋', '二叔'], ['韩舟', '沈立言', '外甥']]);
  const info = buildFamily(s, []);
  console.log('  has(韩舟)=', info.family.has('韩舟'), '韩舟 二舅->沈立言:', V(info, '韩舟', '二舅', '沈立言'));
  await e2e('a3', s, [], '韩舟进门就喊：“二舅，你回来了。”', ['韩舟', '沈立言'], '韩舟', '二舅', '沈立言');
}
console.log('=== (a-control) complete record: 沈立梅是沈知秋的小姑、韩舟的母亲 ===');
{
  const s = st([]);
  const au = ['沈立言是沈知秋的二叔', '沈立梅是沈知秋的小姑，韩舟的母亲', '韩舟是沈知秋的表弟'];
  const info = buildFamily(s, au);
  console.log('  has(韩舟)=', info.family.has('韩舟'), '韩舟 二舅->沈立言:', V(info, '韩舟', '二舅', '沈立言'), '| 韩舟 二叔->沈立言:', V(info, '韩舟', '二叔', '沈立言'));
  await e2e('a-control', s, au, '韩舟进门就喊：“二舅，你回来了。”', ['韩舟', '沈立言'], '韩舟', '二舅', '沈立言');
}
console.log('=== (a-outsider control) genuine outsider 陆衡 with same tree ===');
{
  const info = buildFamily(st([['沈立言', '沈知秋', '二叔']]), []);
  console.log('  陆衡 二舅->沈立言:', V(info, '陆衡', '二舅', '沈立言'));
}

console.log('\n=== (b) child has recorded mother, cousin via 堂哥; parents not a couple ===');
{
  const s = st([['周岚', '沈若川', '母亲'], ['沈知远', '沈若川', '堂哥']]);
  const info = buildFamily(s, []);
  console.log('  kin(沈知远->周岚)=', info.family.kin('沈知远', '周岚'));
  console.log('  沈知远 婶婶->周岚:', V(info, '沈知远', '婶婶', '周岚'));
  console.log('  沈知远 伯母->周岚:', V(info, '沈知远', '伯母', '周岚'));
  await e2e('b', s, [], '沈知远笑着说：“婶婶，若川在家吗？”', ['沈知远', '周岚'], '沈知远', '婶婶', '周岚');
}
console.log('=== (b2) both parents named, no spouse line (typical relations.md omission) ===');
{
  const s = st([]);
  const au = ['沈立言是沈若溪的父亲', '周岚是沈若溪的母亲', '沈立言是沈知秋的二叔'];
  const info = buildFamily(s, au);
  console.log('  kin(沈知秋->周岚)=', info.family.kin('沈知秋', '周岚'), ' kin(沈立言->周岚)=', info.family.kin('沈立言', '周岚'));
  console.log('  沈知秋 二婶->周岚:', V(info, '沈知秋', '二婶', '周岚'));
  console.log('  沈知秋 婶婶->周岚:', V(info, '沈知秋', '婶婶', '周岚'));
  await e2e('b2', s, au, '沈知秋放下包：“婶婶，我回来了。”', ['沈知秋', '周岚'], '沈知秋', '婶婶', '周岚');
}
console.log('=== (b-control) add 周岚是沈立言的妻子 ===');
{
  const s = st([]);
  const au = ['沈立言是沈若溪的父亲', '周岚是沈立言的妻子，沈若溪的母亲', '沈立言是沈知秋的二叔'];
  const info = buildFamily(s, au);
  console.log('  沈知秋 二婶->周岚:', V(info, '沈知秋', '二婶', '周岚'), '| 婶婶:', V(info, '沈知秋', '婶婶', '周岚'));
  const s2 = st([['周岚', '沈若川', '母亲'], ['沈知远', '沈若川', '堂哥'], ['沈立言', '沈若川', '父亲'], ['周岚', '沈立言', '妻子']]);
  console.log('  (b with father+wife) 沈知远 婶婶->周岚:', V(buildFamily(s2, []), '沈知远', '婶婶', '周岚'));
}
