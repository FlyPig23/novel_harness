/** fake LLM only: draft 1 has one contradiction listed 3x by the checker, draft 2 has two distinct ones, draft 3 also two. */
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { writeNextScene, type Plan, type Extract } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
const R = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/';
const opening = await readFile(R + 'opening.txt', 'utf8');
const clean = await readFile(R + 'clean.txt', 'utf8');
const wrongYears = clean.replace('思绪飘回了十二年前。', '思绪飘回了十年前。');
const wrongBoth = wrongYears.replace('她转身回到客厅。', '她转身回到客厅。周叙上周还来家里吃过饭，碗还没洗。');
const yearsIssue = { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头说失踪了十二年', verdict: '矛盾' };
const dinnerIssue = { fact: '也是她发誓这辈子不会再联系的人', evidence: '周叙上周还来家里吃过饭', reason: '发誓不再联系却上周来吃饭', verdict: '矛盾' };
const plan: Plan = { goal: '林晚在雨夜重新翻看妹妹的东西', beats: ['林晚放下电话走到窗边', '她翻出林晓的旧日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她合上日记' };
const extract: Extract = { summary: '林晚在雨夜翻出林晓的旧日记。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-a5-')), '雨夜来信');
const state: State = { version: 1, scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 }, { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 }],
  hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }], facts: [], relations: [], nextHookId: 2 };
await book.commit(opening, state);
await book.setControlDoc('genre', '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。');
const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
faux.setResponses([JSON.stringify(plan),
  wrongYears, JSON.stringify({ checks: [yearsIssue, yearsIssue, { ...yearsIssue, reason: '年数对不上' }] }),
  wrongBoth, JSON.stringify({ checks: [yearsIssue, dinnerIssue] }),
  wrongBoth, JSON.stringify({ checks: [yearsIssue, dinnerIssue] }),
  JSON.stringify(extract)].map((r) => fauxAssistantMessage(r)));
const llm = new Llm(models, faux.getModel(), true);
const report = await writeNextScene(book, llm, { sceneChars: 500 });
console.log('issues per attempt:', report.attempts.map((a) => a.issues?.length), 'problems:', report.attempts.map((a) => a.problems));
console.log('chosen:', report.chosenAttempt, 'saved metrics.issues:', (await book.state()).scenes[1]!.metrics?.issues);
const saved = (await book.sceneText(2)).trim();
console.log('saved has 1 contradiction (wrongYears)?', saved === wrongYears.trim(), '; saved has 2 (wrongBoth)?', saved === wrongBoth.trim());
const retry2 = llm.calls.find((c: any) => c.step === 'write-2')!.prompt;
console.log('retry note for draft 2:', retry2.slice(retry2.indexOf('【上一版的问题】'), retry2.indexOf('【上一版的问题】') + 260));
