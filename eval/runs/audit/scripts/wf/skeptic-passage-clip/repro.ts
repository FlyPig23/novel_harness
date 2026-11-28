/**
 * A passage chunk is scored on its full text but shown as clip(chunk, 200): when the matching detail sits
 * after char ~200 of a long paragraph, the chunk is picked as "relevant" yet the detail never reaches the prompt.
 */
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { longBook, NEEDLES } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/helpers/longbook.ts';
import { fakeLlm } from '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf/longbook/mkbook.ts';

const clean = await readFile('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/clean.txt', 'utf8');
const lead = '那天傍晚她一个人沿着海堤走了很久，风从海上吹过来，带着咸味，天色一点点暗下去，堤下的礁石被潮水一遍遍冲刷，'
  + '远处的渡轮拉响汽笛，灯塔的光一圈一圈扫过水面，她想起小时候父亲牵着她的手走在同一条路上，说过的那些话她大多已经忘了，'
  + '只记得他停在第三根路灯下，指着海面说了很久，说那片海底下埋着很多沉船，说渡轮上的人都认识他，说等她长大了就带她去对岸看看，'
  + '可后来他再也没有带她去过任何地方。';
const detail = '父亲说过，灯塔的备用钥匙藏在第三级台阶下面，用油布包着。';
const needle = { ...NEEDLES[2]!, passage: lead + detail };   // scene 8, one long paragraph, detail at the end
console.log(`needle paragraph: ${needle.passage.length} chars, detail starts at char ${needle.passage.indexOf(detail)}`);
const book = await longBook(await mkdtemp(join(tmpdir(), 'nh-pc-')), 200, [needle]);

const plan = JSON.stringify({ goal: needle.lexical, beats: [needle.lexical, '她找到了油布包'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她打开塔门' });
const extract = JSON.stringify({ summary: '林晚去灯塔。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
const llm = fakeLlm([plan, clean, JSON.stringify({ checks: [] }), extract]);
const report = await writeNextScene(book, llm, { direction: needle.lexical, sceneChars: 500 });
const ctx = JSON.parse(await readFile(join(report.runDir, 'context.json'), 'utf8'));
const pas = ctx.write.find((s: any) => s.name === 'passages');
const p8 = pas.picks.filter((p: any) => p.key.startsWith('P8-'));
console.log('write.passages picks from scene 8:', JSON.stringify(p8));
const w = llm.calls.find((c) => c.step === 'write-1')!.prompt;
const sec = w.split('【较早场次里相关的原文（细节以这里为准）】')[1]!.split('【最近的原文】')[0]!;
const line8 = sec.split('\n').find((l) => l.startsWith('第 8 场'))!;
console.log(`scene-8 line shown: ${line8.length} chars, ends with "…${line8.slice(-14)}"`);
console.log(`detail "${detail.slice(0, 16)}…" in write prompt: ${w.includes(detail)}`);
const facts = w.split('【已经确立的事实】')[1]!.split('【前情摘要】')[0]!;
console.log(`fact in facts section: ${facts.includes(needle.fact)}`);
