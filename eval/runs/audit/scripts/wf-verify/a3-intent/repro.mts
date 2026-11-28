import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { leakedNotes } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { writeNextScene, type Plan, type Extract } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';

const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/';
for (const t of ['信纸上文字已经模糊。', '桌上文件散了一地。', '她从之前文件袋里抽出照片。', '目前文物局还没回话。', '屏幕上文字一行行滚过。', '墙上文字是用红漆写的。', '门前文竹长得正好。', 'H2O', '这次是H7N9。', '前面的人停了下来。', '前文已确立周叙即蓝衣。'])
  console.log(JSON.stringify(t), '=>', JSON.stringify(leakedNotes(t).map((l) => l.kind)));

const opening = await readFile(P + 'opening.txt', 'utf8');
const clean = await readFile(P + 'clean.txt', 'utf8');
console.log('clean has 转身回到客厅:', clean.includes('她转身回到客厅。'), 'clean leaks:', leakedNotes(clean).length);
const wrongBoth = clean.replace('思绪飘回了十二年前。', '思绪飘回了十年前。').replace('她转身回到客厅。', '她转身回到客厅。周叙上周还来家里吃过饭，碗还没洗。');
const yearsIssue = { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头说失踪了十二年', verdict: '矛盾' };
const dinnerIssue = { fact: '也是她发誓这辈子不会再联系的人', evidence: '周叙上周还来家里吃过饭', reason: '发誓不再联系却上周来吃饭', verdict: '矛盾' };
const plan: Plan = { goal: '林晚在雨夜重新翻看妹妹的东西', beats: ['林晚放下电话走到窗边', '她翻出林晓的旧日记'], characters: ['林晚'], newCharacter: '', advanceHooks: ['H1'], mustAvoid: [], ending: '她合上日记' };
const extract: Extract = { summary: '林晚翻出旧日记。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };

const dir = await mkdtemp(join(tmpdir(), 'nh-a3-'));
const book = await Book.create(dir, '雨夜来信', { maxRetries: 1 });
const state: State = { version: 1, scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 }, { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 }],
  hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }], facts: [{ text: '约定的日期是十月十七日', scene: 1 }], relations: [], nextHookId: 2 };
await book.commit(opening, state); await book.setControlDoc('genre', '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。');
const cleanFP = clean.replace('她转身回到客厅。', '她转身回到客厅。信纸上文字已经洇开了。');
console.log('cleanFP leaks:', JSON.stringify(leakedNotes(cleanFP)));
const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
const responses = [JSON.stringify(plan), cleanFP, wrongBoth, JSON.stringify({ checks: [yearsIssue, dinnerIssue] }), JSON.stringify(extract)];
faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
const llm = new Llm(models, faux.getModel(), true);
let report: any; try { report = await writeNextScene(book, llm, { sceneChars: 500 }); } catch (e) { console.log("ERR", e, llm.calls.map((c: any) => [c.step, c.output.slice(0, 200)])); process.exit(1); }
console.log('steps:', llm.calls.map((c: any) => c.step));
console.log('attempts:', JSON.stringify(report.attempts.map((a: any) => ({ attempt: a.attempt, problems: a.problems, score: a.score, checked: a.checked }))));
console.log('chosen:', report.chosenAttempt);
const saved = await book.sceneText(2);
console.log('saved contains 信纸上文字:', saved.includes('信纸上文字'), 'contains 十年前:', saved.includes('十年前'), 'contains 上周还来家里:', saved.includes('上周还来家里'));
await rm(dir, { recursive: true, force: true });
