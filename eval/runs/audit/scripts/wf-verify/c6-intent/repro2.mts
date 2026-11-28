import { buildFamily, verdict, addressCheck } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
const ch = (name: string, aliases: string[] = []) => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const st = (chars: any[], relations: any[] = []) => ({ version: 1, scenes: [], characters: chars, hooks: [], facts: [], relations, nextHookId: 1 }) as any;
const chars = [ch('沈知秋'), ch('沈立言', ['二叔']), ch('沈立梅', ['小姑']), ch('韩舟')];
const info = buildFamily(st(chars), ['沈立言是沈知秋的二叔', '沈立梅是沈知秋的小姑', '韩舟是沈知秋的表弟']);
console.log('viewpoint', info.viewpoint);
console.log(verdict('韩舟', { quote: '', at: 0, pos: 0, form: '二舅', target: '沈立言' }, info));
// end-to-end with faux LLM
const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
faux.setResponses([fauxAssistantMessage(JSON.stringify({ lines: [{ n: 1, speaker: '韩舟', refers: [{ term: '二舅', who: '沈立言' }] }] }))]);
const llm = new Llm(models, faux.getModel(), true);
const r = await addressCheck(llm, '【人物】\n{{characters}}\n【正文】\n{{scene}}', st(chars), info, '韩舟压低声音：“二舅昨晚又上山了。”', ['韩舟', '沈知秋']);
console.log('e2e issues', r.issues);
