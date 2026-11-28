import { readFile } from 'node:fs/promises';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { buildLongBook, fakeLlm } from '../longbook/mkbook.ts';
const clean = await readFile('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/clean.txt', 'utf8');
const texts = ['录音机震动为何能与林晚心跳完全重合？','蓝色纽扣表面水珠逆向蒸发化作白雾的现象成因不明。','林晚的脸为何会不受控制地靠近录音机？','漩涡中心的深黑色瞳孔在配合心跳时向一侧滑动的含义','门缝下灰绿荧光呈现病态晶莹且像愈合又撕裂伤口的性质','林晓倒影中面部皮肤裂开露出底下涌动的漆黑虚无','蓝色纽扣内部包裹着类似沉睡心脏的生命律动来源不明。','周叙声称时间倒流十秒且闭眼可躲避“她”的逻辑机制未知。','蓝色纽扣停止搏动后凝固成死寂石子的原因及后续变化未知。'];
const { book, state } = await buildLongBook(40);
const ids: string[] = [];
for (const t of texts) { const id = `H${state.nextHookId++}`; ids.push(id); state.hooks.push({ id, text: t, status: 'open', opened: 20 }); }
for (const [i, sc] of [[0, 36], [1, 38]] as const) { const h = state.hooks.find((x) => x.id === ids[i])!; h.status = 'resolved'; h.resolved = sc; }
await book.commit((await book.sceneText(40)).trim(), state);
await book.setControlDoc('focus', texts.map((t) => `给这件旧事一个符合题材约定的解释：${t}`).join('\n'));
const doc = await book.controlDoc('focus');
console.log('counter', doc.trim().length);
const plan = JSON.stringify({ goal: '林晚去灯塔', beats: ['林晚去灯塔'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她关了灯' });
const extract = JSON.stringify({ summary: '林晚去灯塔。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
const llm = fakeLlm([plan, clean, JSON.stringify({ checks: [] }), extract]);
await writeNextScene(book, llm, { sceneChars: 500 });
const pp = llm.calls.find((c: any) => c.step === 'plan')!.prompt;
const sec = pp.split('【当前重点】')[1]!.split('【')[0]!.trim();
console.log('focus section chars', sec.length, 'ends with', sec.slice(-14));
console.log('last hook line in focus section:', sec.includes(texts[8]));
const hooksSec = pp.split('【悬念】')[1]?.split('【')[0] ?? '';
console.log('last hook still in 【悬念】 section:', hooksSec.includes(texts[8]), '| writer prompt has focus:', llm.calls.map((c: any) => c.step + ':' + c.prompt.includes('给这件旧事')).join(','));
console.log('sections:', [...pp.matchAll(/【([^】]+)】/g)].map((m) => m[1]).join(' '));
console.log('H-last hook text anywhere in plan prompt:', pp.split(texts[8]).length - 1, 'times');
