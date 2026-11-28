import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(`${P}/node_modules/@earendil-works/pi-ai/dist/index.js`);
const { Book } = await import(`${P}/src/book.ts`);
const { Llm } = await import(`${P}/src/llm.ts`);
const { writeNextScene } = await import(`${P}/src/pipeline.ts`);
const opening = await readFile(`${P}/test/fixtures/opening.txt`, 'utf8');
const clean = await readFile(`${P}/test/fixtures/clean.txt`, 'utf8');
function fakeLlm(rs: string[]) { const f = fauxProvider(); const m = createModels(); m.setProvider(f.provider); f.setResponses(rs.map((r) => fauxAssistantMessage(r))); return new Llm(m, f.getModel(), true); }
const plan = { goal: 'g', beats: ['a'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: 'e' };
const extract = { summary: 's', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
async function run(label: string, focus: string, hooks: any[], marks: string[]) {
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-sk2-')), 't');
  await book.commit(opening, { version: 1, scenes: [{ index: 1, source: 'imported', chars: 387, summary: 'x', createdAt: '2026-11-23T00:00:00Z' }], characters: [{ name: '林晚', traits: '', status: '', firstScene: 1, lastScene: 1 }], hooks, facts: [], relations: [], nextHookId: hooks.length + 1 });
  await book.setControlDoc('focus', focus);
  const llm = fakeLlm([JSON.stringify(plan), clean, JSON.stringify({ checks: [] }), JSON.stringify(extract)]);
  try { await writeNextScene(book, llm, { sceneChars: 500 }); } catch (e) { console.log('  err', (e as Error).message.slice(0, 60)); }
  const pp: string = llm.calls.find((c: any) => c.step === 'plan')!.prompt;
  const sec = pp.match(/【当前重点】\n([\s\S]*?)\n\n/)![1];
  console.log(`\n=== ${label}\n  authored(web counter)=${focus.trim().length}/400  focus section len=${sec.length} clipped=${sec.endsWith('……')}`);
  for (const k of marks) console.log(`  pending "${k}" in plan focus: ${sec.includes(k)}`);
  console.log('  tail:', JSON.stringify(sec.slice(-45)));
}
// P: pending line last, has an early sentence end -> partially kept?
const A = '码头仓库里那盏自己亮起来的煤油灯', B = '沈姨为什么总在半夜给一个空号打电话';
const pad = (s: string, n: number) => { const f = '这一条慢慢铺开不必一场讲完让人物自己一点点查出来'; let i = 0; while (s.length < n - 1) s += f[i++ % f.length]; return s + '。'; };
const hk = (res: boolean, ...texts: string[]) => texts.map((t, i) => ({ id: `H${i + 1}`, text: t, status: res ? 'resolved' : 'open', opened: 1, ...(res ? { resolved: 3 } : {}) }));
const l3 = pad('让林晚去灯塔。第三级台阶下面有备用钥匙', 81);
await run('P pending last with early 。', [pad(`给这件旧事一个符合题材约定的解释：${A}`, 150), pad(`给这件旧事一个符合题材约定的解释：${B}`, 150), l3].join('\n'), hk(true, A, B), ['让林晚去灯塔', '第三级台阶']);
// D: accumulated addToFocus lines (eval-sized ~40 chars each), 6 resolved + author line + 1 pending addToFocus at end
const texts = ['码头仓库里那盏自己亮起来的煤油灯', '沈姨为什么总在半夜给一个空号打电话', '阿哲的摩托车为什么停在没人的渡口', '录音带最后十秒是被谁剪掉的', '周叙抽屉里那张没有日期的船票', '许医生诊所墙上那张被撕掉一半的合影', '旧仓库地上那串只有一只脚的湿脚印'];
const lines = ['这几场节奏放慢，林晚和周叙之间的旧账先别摊开，让她从邻居嘴里一点点拼出当年的事；每场结尾留一个小钩子，不要一场揭开两件事。周叙的态度要前后一致，不能忽冷忽热。', ...texts.map((t) => `给这件旧事一个符合题材约定的解释：${t}`)];
const f = lines.join('\n');
const resolvedHooks = texts.map((t, i) => ({ id: `H${i + 1}`, text: t, status: i < 6 ? 'resolved' : 'open', opened: 1, ...(i < 6 ? { resolved: 10 + i } : {}) }));
await run('D author line + 6 done addToFocus + 1 pending addToFocus at end', f, resolvedHooks, ['只有一只脚的湿脚印']);
