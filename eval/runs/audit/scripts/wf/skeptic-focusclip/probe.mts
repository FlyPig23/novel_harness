import { writeFile } from 'node:fs/promises';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
import { writeNextScene, focusForPrompt } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { clip } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
import { fakeLlm, fixture, section, tmpBook } from '../prompt-audit/lib.mts';

const H = [
  '灰绿液体受压后涌出无数触须状结构并缠绕脚踝的原因',
  '周叙右眼瞳孔深处亮着冷白色的光，像旋转的灯塔透镜。',
  '周叙声称时间倒流十秒且闭眼可躲避“她”的逻辑机制未知。',
];
const addLine = (t: string) => `给这件旧事一个符合题材约定的解释：${t}`;
console.log('note length (scene 34) =', '（第 34 场已经做到了，不要再重复）'.length);
const mkState = (resolved: number[]): State => ({
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: 387, summary: 's', createdAt: 'x' }],
  characters: [], facts: [], relations: [], nextHookId: 4,
  hooks: H.map((t, i) => resolved.includes(i) ? { id: `H${i + 1}`, text: t, status: 'resolved', opened: 1, resolved: 34 + i } as any : { id: `H${i + 1}`, text: t, status: 'open', opened: 1 } as any),
});
// Author's own focus of varying length (realistic sentences), then the three button lines appended.
const sentence = '接下来几场让林晚和周叙一起回到灯塔，先别揭开林晓失踪的真相，只让线索一点点浮出来。';
let firstFail: number | undefined; let lastOk: number | undefined;
for (let k = 1; k <= 12; k++) {
  const author = sentence.repeat(k).replace(/。(?=.)/g, '。\n').split('\n').slice(0, k).join('\n');
  const focus = [author, ...H.map(addLine)].join('\n');
  if (focus.length > 400) break;
  for (const resolved of [[0], [0, 1]]) {
    const f = focusForPrompt(focus, mkState(resolved));
    const used = clip(f.text, LIMITS.focus);
    const pendingKept = used.includes(H[2]!);
    console.log(`authored=${focus.length} resolved=${resolved.length} augmented=${f.text.length} pending H3 kept=${pendingKept} queryHasH3=${f.query.includes(H[2]!)}`);
  }
}
// Window: minimal authored length at which the last pending line drops, as function of done count (two-digit scene numbers)
for (const d of [1, 2, 3, 4, 5]) console.log(`done lines=${d}: added chars = ${d * 18} -> trigger window authored in (${400 - d * 18}, 400]`);

// End-to-end via writeNextScene with a faux LLM, one realistic case
{
  const opening = await fixture('opening.txt');
  const book = await Book.create(await tmpBook(), '探针', {});
  const st0 = mkState([]);
  await book.commit(opening, { ...st0, scenes: [{ index: 1, source: 'imported', chars: opening.length, summary: 's', createdAt: 'x' }] });
  await book.setControlDoc('genre', '写实的悬疑故事，不出现超自然。');
  const author = sentence.repeat(6).replace(/。(?=.)/g, '。\n').split('\n').slice(0, 6).join('\n');
  const focus = [author, ...H.map(addLine)].join('\n');
  await book.setControlDoc('focus', focus);
  const st = await book.state();
  st.hooks = mkState([0, 1]).hooks;
  await writeFile(book.statePath, JSON.stringify(st));
  console.log('\nE2E authored focus length =', (await book.controlDoc('focus')).length);
  const plan = JSON.stringify({ goal: 'g', beats: ['a', 'b'], characters: [], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: 'e' });
  const llm = fakeLlm({ plan: [plan], write: [await fixture('clean.txt')], check: [JSON.stringify({ checks: [] })], extract: [JSON.stringify({ summary: 'x', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] })] });
  await writeNextScene(book, llm, { sceneChars: 500 });
  const p = llm.calls.find((c) => c.step === 'plan')!.prompt;
  const fs = section(p, '当前重点')!;
  console.log('plan focus section length', fs.length, 'has pending H3 =', fs.includes(H[2]!), 'tail=', JSON.stringify(fs.slice(-30)));
  const w = llm.calls.find((c) => c.step.startsWith('write'))!.prompt;
  console.log('write prompt mentions H3 =', w.includes('时间倒流'), '| plan prompt hooks section mentions H3 =', (section(p, '悬念') ?? section(p, '未解决的悬念') ?? '').includes('时间倒流'));
  console.log('plan prompt anywhere mentions 时间倒流 =', p.includes('时间倒流'));
}
