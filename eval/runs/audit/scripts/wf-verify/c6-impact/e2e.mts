import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';

const dir = await mkdtemp(join(tmpdir(), 'nh-c6-'));
const book = await Book.create(dir, '茶庄', { addressCheck: true, consistencyCheck: true });
const c = (name: string, aliases: string[] = []) => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const opening = '爷爷去世的消息传到上海时，沈知秋正在加班。她连夜坐车回了青溪镇。镇口的老樟树还在，茶庄的门半掩着，院子里落满了叶子。她站在门口很久，才推门进去。灵堂已经搭好了，白布在风里轻轻晃。';
const state: State = {
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: opening.length, summary: '沈知秋回到青溪镇奔丧。', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [c('沈知秋'), c('沈立山'), c('沈立言', ['二叔']), c('沈立梅', ['小姑']), c('韩舟'), c('沈若溪')],
  hooks: [{ id: 'H1', text: '爷爷留下了什么', status: 'open', opened: 1 }],
  facts: [], relations: [], nextHookId: 2,
};
await book.commit(opening, state);
await book.setControlDoc('genre', '写实的家庭故事。');
await book.setControlDoc('relations', ['沈立山是沈知秋的父亲', '沈立言是沈知秋的二叔', '沈立梅是沈知秋的小姑', '韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公'].join('\n'));

const base = '傍晚的时候，雨停了。茶庄后院的青石板还湿着，檐角滴下的水一声一声落进石槽。沈知秋把账本搬到堂屋的八仙桌上，一页一页地翻，纸页发黄发脆，墨迹有些已经洇开。沈立言坐在对面抽烟，烟灰积了很长一截也没弹。院门响了一下，韩舟拎着一袋橘子走进来，鞋上沾着泥。';
const right = `${base}“二舅，外公那几罐老茶，我妈说先别动。”韩舟把橘子放在桌角。沈立言嗯了一声，把烟按灭在茶碟里，没有抬头。`;
const wrong = `${base}“二叔，外公那几罐老茶，我妈说先别动。”韩舟把橘子放在桌角。沈立言嗯了一声，把烟按灭在茶碟里，没有抬头。`;
const plan = { goal: '韩舟来茶庄传话', beats: ['沈知秋翻账本', '韩舟进门传话'], characters: ['沈知秋', '沈立言', '韩舟'], newCharacter: '', advanceHooks: ['H1'], mustAvoid: [], ending: '沈立言沉默' };
const speakers = JSON.stringify({ lines: [{ n: 1, speaker: '韩舟', refers: [{ term: '二舅', who: '沈立言' }] }] });
const noIssues = JSON.stringify({ checks: [] });
const extract = { summary: '韩舟来传话。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };

const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([JSON.stringify(plan), right, speakers, noIssues, wrong, noIssues, JSON.stringify(extract)].map((r) => fauxAssistantMessage(r)));
const llm = new Llm(models, faux.getModel(), true);
const events: string[] = [];
const report = await writeNextScene(book, llm, { sceneChars: 200, onEvent: (e) => { if (e.type === 'step') events.push(e.text); } });
console.log('steps:', llm.calls.map((x) => x.step).join(','));
console.log('pending responses:', faux.getPendingResponseCount());
console.log('attempt problems:', JSON.stringify(report.attempts.map((a) => [a.attempt, a.problems])));
const w2 = llm.calls.find((x) => x.step === 'write-2')?.prompt ?? '';
const i = w2.indexOf('【上一版的问题】');
console.log('retry note:', i >= 0 ? w2.slice(i, i + 220) : '(none)');
console.log('chosen attempt:', report.chosenAttempt);
const saved = await readFile(join(dir, 'scenes', '0002.txt'), 'utf8');
console.log('saved has 韩舟 says 二叔:', saved.includes('“二叔，外公'), '| has 二舅:', saved.includes('二舅'));
console.log(events.filter((e) => e.includes('称呼')).join('\n'));
await rm(dir, { recursive: true, force: true });
