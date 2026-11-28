import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { addressCheck, buildFamily, verdict, kinGuard } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import type { Character, Relation, State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';

const ch = (name: string, aliases: string[] = []): Character => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const rel = (a: string, b: string, relation: string, since = 1): Relation => ({ a, b, relation, since });
const st = (characters: Character[], relations: Relation[] = []): State => ({ version: 1, scenes: [], characters, hooks: [], facts: [], relations, nextHookId: 1 });
const v = (info: ReturnType<typeof buildFamily>, s: string, form: string, target: string) => verdict(s, { quote: '', at: 0, pos: 0, form, target }, info)?.claim ?? 'OK';

const chars = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪'), ch('沈立梅', ['小姑']), ch('韩舟'), ch('沈若川'), ch('沈知远')];

console.log('=== (a) authored: 二叔 + 表弟 ===');
let info = buildFamily(st(chars), ['沈立言是沈知秋的二叔', '韩舟是沈知秋的表弟']);
console.log('has 韩舟:', info.family.has('韩舟'));
console.log('韩舟 二舅->沈立言:', v(info, '韩舟', '二舅', '沈立言'));
console.log('韩舟 二叔->沈立言:', v(info, '韩舟', '二叔', '沈立言'));
console.log('韩舟 舅舅->沈立言:', v(info, '韩舟', '舅舅', '沈立言'));

console.log('=== (a2) authored adds 沈立梅 小姑 (still no mother link) ===');
info = buildFamily(st(chars), ['沈立言是沈知秋的二叔', '沈立梅是沈知秋的小姑', '韩舟是沈知秋的表弟']);
console.log('韩舟 二舅->沈立言:', v(info, '韩舟', '二舅', '沈立言'));
console.log('韩舟 小姑->沈立梅 (wrong in reality, mother):', v(info, '韩舟', '小姑', '沈立梅'));

console.log('=== (a3) authored with 韩舟的母亲 ===');
info = buildFamily(st(chars), ['沈立言是沈知秋的二叔', '沈立梅是沈知秋的小姑，韩舟的母亲', '韩舟是沈知秋的表弟']);
console.log('韩舟 二舅->沈立言:', v(info, '韩舟', '二舅', '沈立言'));

console.log('=== (a4) extraction only, no relations.md ===');
info = buildFamily(st(chars, [rel('沈立言', '沈知秋', '二叔'), rel('韩舟', '沈知秋', '表弟'), rel('沈立梅', '沈知秋', '小姑')]), []);
console.log('viewpoint', info.viewpoint, 'has 韩舟', info.family.has('韩舟'));
console.log('韩舟 二舅->沈立言:', v(info, '韩舟', '二舅', '沈立言'));
const guard = kinGuard(st(chars, [rel('沈立言', '沈知秋', '二叔')]), []);
console.log('kinGuard accepts 韩舟 表弟 of 沈知秋:', guard('韩舟', '沈知秋', '表弟') ?? 'accepted');

console.log('=== (b) authored: 周岚 母亲 of 沈若川 + 沈知远 堂哥 of 沈若川 ===');
info = buildFamily(st(chars), ['周岚是沈若川的母亲', '沈知远是沈若川的堂哥']);
console.log('沈知远 婶婶->周岚:', v(info, '沈知远', '婶婶', '周岚'));
console.log('沈知远 二婶->周岚:', v(info, '沈知远', '二婶', '周岚'));
info = buildFamily(st(chars), ['沈立言是沈若川的父亲', '周岚是沈若川的母亲', '沈知远是沈若川的堂哥']);
console.log('(b2 with father) 沈知远 婶婶->周岚:', v(info, '沈知远', '婶婶', '周岚'));
console.log('(b2 with father) 沈知远 二婶->周岚:', v(info, '沈知远', '二婶', '周岚'));
console.log('(b2 with father) 沈知远 叔叔->沈立言:', v(info, '沈知远', '叔叔', '沈立言'));
info = buildFamily(st(chars), ['沈立言是沈若川的父亲', '周岚是沈立言的妻子', '沈知远是沈若川的堂哥']);
console.log('(b3 couple recorded) 沈知远 婶婶->周岚:', v(info, '沈知远', '婶婶', '周岚'));

console.log('=== (c) extraction-only typical: 周岚 母亲 of 沈若溪, 沈立言 父亲 of 沈若溪, 沈若溪 堂妹 of 沈知秋 ===');
info = buildFamily(st(chars, [rel('周岚', '沈若溪', '母亲'), rel('沈立言', '沈若溪', '父亲'), rel('沈若溪', '沈知秋', '堂妹')]), []);
console.log('沈知秋 婶婶->周岚:', v(info, '沈知秋', '婶婶', '周岚'));
console.log('沈知秋 二婶->周岚:', v(info, '沈知秋', '二婶', '周岚'));
console.log('沈知秋 二叔->沈立言:', v(info, '沈知秋', '二叔', '沈立言'));

console.log('=== (d) full addressCheck with faux LLM for (a) ===');
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([fauxAssistantMessage(JSON.stringify({ lines: [{ n: 1, speaker: '韩舟', refers: [{ term: '二舅', who: '沈立言' }] }] }))]);
const llm = new Llm(models, faux.getModel(), true);
info = buildFamily(st(chars), ['沈立言是沈知秋的二叔', '沈立梅是沈知秋的小姑', '韩舟是沈知秋的表弟']);
const scene = '韩舟推门进来，看见沈立言坐在堂屋里。“二舅，我妈让我来看看外公的东西。”沈知秋站在一旁没说话。';
const r = await addressCheck(llm, '{{characters}}\n{{scene}}', st(chars), info, scene, ['韩舟', '沈立言', '沈知秋']);
console.log('candidates', r.candidates.length, 'issues', r.issues.map((i) => i.claim));
