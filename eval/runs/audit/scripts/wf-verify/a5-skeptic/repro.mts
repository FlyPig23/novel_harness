import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { writeNextScene, type Plan, type Extract } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { countIssues } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/metrics.ts';

const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/';
const opening = await readFile(P + 'opening.txt', 'utf8');
const clean = await readFile(P + 'clean.txt', 'utf8');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
const wrongYears = clean.replace('思绪飘回了十二年前。', '思绪飘回了十年前。');
const wrongBoth = wrongYears.replace('她转身回到客厅。', '她转身回到客厅。周叙上周还来家里吃过饭，碗还没洗。');
if (wrongYears === clean || wrongBoth === wrongYears) throw new Error('fixture replace failed');
const yearsIssue = { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头说失踪了十二年', verdict: '矛盾' as const };
const dinnerIssue = { fact: '也是她发誓这辈子不会再联系的人', evidence: '周叙上周还来家里吃过饭', reason: '发誓不再联系却上周来吃饭', verdict: '矛盾' as const };

const plan: Plan = { goal: '林晚在雨夜重新翻看妹妹的东西', beats: ['林晚放下电话走到窗边', '她翻出林晓的旧日记'], characters: ['林晚'], newCharacter: '', advanceHooks: ['H1'], mustAvoid: [], ending: '她合上日记' };
const extract: Extract = { summary: '林晚在雨夜回想往事。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };

function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}
const dirs: string[] = [];
async function seededBook(over: Record<string, unknown> = {}): Promise<Book> {
  const dir = await mkdtemp(join(tmpdir(), 'nh-a5-')); dirs.push(dir);
  const book = await Book.create(dir, '雨夜来信', over as any);
  const state: State = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [
      { name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 },
      { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 },
    ],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [{ text: '约定的日期是十月十七日', scene: 1 }], relations: [], nextHookId: 2,
  };
  await book.commit(opening, state);
  await book.setControlDoc('genre', GENRE);
  return book;
}

// A. unit: countIssues with the identical check three times
const ref = opening;
const u = countIssues([yearsIssue, yearsIssue, yearsIssue], wrongYears, ref);
console.log('A. countIssues(3x identical) counted =', u.counted.length, 'dropped =', u.dropped.length);
// variant: same (fact,evidence), reworded reason (a more realistic duplicate)
const u2 = countIssues([yearsIssue, { ...yearsIssue, reason: '前文说是十二年前' }], wrongYears, ref);
console.log('A2. countIssues(2x same fact+evidence, different reason) counted =', u2.counted.length);

// B. end-to-end: draft 1 has ONE real contradiction listed 3x; draft 2 has TWO distinct contradictions.
{
  const book = await seededBook({ maxRetries: 1 });
  const { llm, faux } = fakeLlm([
    JSON.stringify(plan),
    wrongYears, JSON.stringify({ checks: [yearsIssue, yearsIssue, yearsIssue] }),
    wrongBoth, JSON.stringify({ checks: [yearsIssue, dinnerIssue] }),
    JSON.stringify(extract),
  ]);
  const scores: string[] = [];
  const r = await writeNextScene(book, llm, { sceneChars: 500, onEvent: (e: any) => { if (e.type === 'check') scores.push(`attempt ${e.attempt}: counted ${e.issues.length}, dropped ${e.dropped}`); } });
  console.log('B. pending responses', faux.getPendingResponseCount(), 'steps', llm.calls.map((c) => c.step).join(','));
  console.log('B. check events:', scores);
  console.log('B. attempts problems:', r.attempts.map((a: any) => `${a.attempt}: ${JSON.stringify(a.problems)} selfRepeat=${a.selfRepeat.toFixed(4)} overlapPrev=${a.overlapPrev.toFixed(4)}`));
  console.log('B. chosenAttempt =', r.chosenAttempt, '(1 = one real contradiction, 2 = two distinct contradictions)');
  console.log('B. saved text has 2 contradictions?', (await book.sceneText(2)).includes('周叙上周还来家里吃过饭') && (await book.sceneText(2)).includes('十年前'));
  console.log('B. metrics.issues =', (await book.state()).scenes[1]!.metrics?.issues, 'report.issues distinct evidences =', new Set(r.issues!.map((i: any) => i.evidence)).size);
  const retry = llm.calls[3]!.prompt;
  const occ = retry.split('思绪飘回了十年前').length - 1;
  const m = retry.match(/【上一版的问题】[^\n]*/);
  console.log('B. retry note:', m?.[0]);
  console.log('B. "思绪飘回了十年前" occurrences in write-2 prompt =', occ);
}

// C. single draft (maxRetries 0): one real contradiction listed 3x → metrics.issues
{
  const book = await seededBook({ maxRetries: 0 });
  const { llm } = fakeLlm([
    JSON.stringify(plan),
    wrongYears, JSON.stringify({ checks: [yearsIssue, yearsIssue, yearsIssue] }),
    JSON.stringify(extract),
  ]);
  const r = await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('C. problems', JSON.stringify(r.attempts[0]!.problems), 'metrics.issues =', (await book.state()).scenes[1]!.metrics?.issues);
}

// D. control: same as B but checker lists draft 1's contradiction once → draft 1 chosen
{
  const book = await seededBook({ maxRetries: 1 });
  const { llm } = fakeLlm([
    JSON.stringify(plan),
    wrongYears, JSON.stringify({ checks: [yearsIssue] }),
    wrongBoth, JSON.stringify({ checks: [yearsIssue, dinnerIssue] }),
    JSON.stringify(extract),
  ]);
  const r = await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('D. control chosenAttempt =', r.chosenAttempt, 'problems', r.attempts.map((a: any) => JSON.stringify(a.problems)).join(' | '));
}
for (const d of dirs) await rm(d, { recursive: true, force: true });
