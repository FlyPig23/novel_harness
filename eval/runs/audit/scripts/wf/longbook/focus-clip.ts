/**
 * Focus within the 400-char limit loses its still-active last line once earlier lines get the
 * "（第 N 场已经做到了，不要再重复）" suffix: the suffix is added before clip(…, LIMITS.focus).
 */
import { readFile } from 'node:fs/promises';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
import { focusForPrompt, writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { buildLongBook, fakeLlm } from './mkbook.ts';

const clean = await readFile('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/clean.txt', 'utf8');
const { book, state } = await buildLongBook(150);
// Five focus lines written by the web UI's "加到当前重点" button (one per out-of-genre hook)
const texts = [
  '老码头的铜纽扣为什么会在夜里自己发出微弱的蓝光，而且只在涨潮之前的那半个小时里亮，退潮以后就彻底熄灭',
  '钟楼顶层那扇窗为什么每到午夜都会自动打开，窗台上还留着一串湿漉漉的赤脚脚印，一直延伸到楼梯口',
  '照相馆冲洗出来的底片上为什么会多出一个不存在的人影，总是站在林晚身后半步远的地方，看不清脸',
  '盐田里的水为什么会倒着流回海里，老人们都说那是海在呼吸，可是潮汐表上那几天根本没有退潮',
  '林晓失踪那晚，灯塔的灯为什么一直亮到天明，守塔的老金却坚持说那天晚上根本没有人上去过塔顶',
];
const ids: string[] = [];
for (const t of texts) {
  const id = `H${state.nextHookId++}`;
  ids.push(id);
  state.hooks.push({ id, text: t, status: 'open', opened: 120 });
}
// the first three got explained in scenes 140, 145, 149; the last two are still to do
state.hooks.find((h) => h.id === ids[0])!.status = 'resolved'; state.hooks.find((h) => h.id === ids[0])!.resolved = 140;
state.hooks.find((h) => h.id === ids[1])!.status = 'resolved'; state.hooks.find((h) => h.id === ids[1])!.resolved = 145;
state.hooks.find((h) => h.id === ids[2])!.status = 'resolved'; state.hooks.find((h) => h.id === ids[2])!.resolved = 149;
await book.commit((await book.sceneText(150)).trim(), state);
const own = '接下来两三场让林晚和当年负责案子的周叙重新接触，两人在码头见面，先别揭开林晓失踪的真相';
const focus = [...texts.map((t) => `给这件旧事一个符合题材约定的解释：${t}`), own].join('\n');
await book.setControlDoc('focus', focus);
const doc = await book.controlDoc('focus');
console.log(`focus.md content: ${doc.length} chars (web counter shows ${doc.trim().length} / ${LIMITS.focus}, not over)`);
const p = focusForPrompt(doc, await book.state());
console.log(`after done-suffixes: ${p.text.length} chars -> clipped to ${LIMITS.focus}`);

const plan = JSON.stringify({ goal: '林晚去灯塔', beats: ['林晚去灯塔'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她关了灯' });
const extract = JSON.stringify({ summary: '林晚去灯塔。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
const llm = fakeLlm([plan, clean, JSON.stringify({ checks: [] }), extract]);
await writeNextScene(book, llm, { sceneChars: 500 });
const planPrompt = llm.calls.find((c) => c.step === 'plan')!.prompt;
const sec = planPrompt.split('【当前重点】')[1]!.split('【人物】')[0]!.trim();
console.log('plan prompt 【当前重点】 section:\n' + sec.split('\n').map((l) => '   | ' + l.slice(0, 30) + (l.length > 30 ? '…' : '') + `  (${l.length} chars)`).join('\n'));
for (const [i, t] of [...texts, own].entries()) console.log(`  line ${i + 1} (${i < 3 ? 'done' : 'ACTIVE'}): in plan prompt = ${planPrompt.includes(t)}`);
const cutLine = sec.split('\n').at(-1)!;
console.log(`  last line in prompt ends with: …${cutLine.slice(-12)}`);
