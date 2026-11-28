import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(P + '/node_modules/@earendil-works/pi-ai/dist/index.js');
const { Book } = await import(P + '/src/book.ts');
const { Llm } = await import(P + '/src/llm.ts');
const { writeNextScene } = await import(P + '/src/pipeline.ts');
const { countIssues } = await import(P + '/src/metrics.ts');

const opening = await readFile(P + '/test/fixtures/opening.txt', 'utf8');
const clean = await readFile(P + '/test/fixtures/clean.txt', 'utf8');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
const wrongYears = clean.replace('思绪飘回了十二年前。', '思绪飘回了十年前。');
const wrongBoth = wrongYears.replace('她转身回到客厅。', '她转身回到客厅。周叙上周还来家里吃过饭，碗还没洗。');
const yearsIssue = { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头说失踪了十二年', verdict: '矛盾' };
const yearsIssueB = { ...yearsIssue, reason: '年数对不上，开头是十二年' };
const dinnerIssue = { fact: '也是她发誓这辈子不会再联系的人', evidence: '周叙上周还来家里吃过饭', reason: '发誓不再联系却上周来吃饭', verdict: '矛盾' };

// Section A: pure countIssues
const facts = opening;
const A = countIssues([yearsIssue, yearsIssue, yearsIssueB] as any, wrongYears, facts);
console.log('A countIssues same (fact,evidence) x3 -> counted', A.counted.length, 'dropped', A.dropped.length);

const plan = { goal: '林晚在雨夜重新翻看妹妹的东西', beats: ['林晚放下电话走到窗边', '她翻出林晓的旧日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她合上日记' };
const extract = { summary: '林晚翻出旧日记。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };

function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}
async function seeded() {
  const dir = await mkdtemp(join(tmpdir(), 'nh-a5-'));
  const book = await Book.create(dir, '雨夜来信', { maxRetries: 1 });
  await book.commit(opening, {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [
      { name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 },
      { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 },
    ],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [{ text: '约定的日期是十月十七日', scene: 1 }],
    relations: [], nextHookId: 2,
  });
  await book.setControlDoc('genre', GENRE);
  return { book, dir };
}

// Section B: pipeline: draft1 = one contradiction listed 3x, draft2 = two distinct contradictions
{
  const { book, dir } = await seeded();
  const { llm, faux } = fakeLlm([
    JSON.stringify(plan),
    wrongYears, JSON.stringify({ checks: [yearsIssue, yearsIssue, yearsIssueB] }),
    wrongBoth, JSON.stringify({ checks: [yearsIssue, dinnerIssue] }),
    JSON.stringify(extract),
  ]);
  const report = await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('B pending', faux.getPendingResponseCount());
  console.log('B attempts', report.attempts.map((a: any) => ({ attempt: a.attempt, issues: a.issues?.length, problems: a.problems, sr: a.selfRepeat, op: a.overlapPrev })));
  console.log('B chosen', report.chosenAttempt, 'saved issues', report.issues?.length, 'metrics.issues', (await book.state()).scenes[1].metrics?.issues);
  const w2 = llm.calls.find((c: any) => c.step === 'write-2');
  const m = /【上一版的问题】[^\n]*/.exec(w2.prompt);
  console.log('B retry note:', m?.[0]);
  await rm(dir, { recursive: true, force: true });
}
// Section C: control: same, but draft1 checker lists it once
{
  const { book, dir } = await seeded();
  const { llm } = fakeLlm([
    JSON.stringify(plan),
    wrongYears, JSON.stringify({ checks: [yearsIssue] }),
    wrongBoth, JSON.stringify({ checks: [yearsIssue, dinnerIssue] }),
    JSON.stringify(extract),
  ]);
  const report = await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('C chosen', report.chosenAttempt, 'saved issues', report.issues?.length);
  await rm(dir, { recursive: true, force: true });
}
