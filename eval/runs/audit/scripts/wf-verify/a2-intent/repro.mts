import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(P + '/node_modules/@earendil-works/pi-ai/dist/index.js');
const { Book } = await import(P + '/src/book.ts');
const { Llm } = await import(P + '/src/llm.ts');
const { writeNextScene } = await import(P + '/src/pipeline.ts');

const opening = await readFile(P + '/test/fixtures/opening.txt', 'utf8');
const clean = await readFile(P + '/test/fixtures/clean.txt', 'utf8');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
const noIssues = JSON.stringify({ checks: [] });
const plan = { goal: '林晚在雨夜重新翻看妹妹的东西', beats: ['林晚放下电话走到窗边', '她翻出林晓的旧日记'], characters: ['林晚'], newCharacter: '', advanceHooks: ['H1'], mustAvoid: [], ending: '她合上日记' };
const extract = { summary: '林晚在雨夜。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };

function fakeLlm(responses: string[]) {
  const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}
const dirs: string[] = [];
async function seededBook(overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-a2-')); dirs.push(dir);
  const book = await Book.create(dir, '雨夜来信', overrides);
  const state = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [
      { name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 },
      { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 },
    ],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [{ text: '约定的日期是十月十七日', scene: 1 }],
    relations: [], nextHookId: 2,
  };
  await book.commit(opening, state);
  await book.setControlDoc('genre', GENRE);
  return book;
}
const summarize = async (name: string, book: any, report: any) => {
  const txt = await book.sceneText(2);
  console.log(`\n== ${name}`);
  console.log('calls:', report && (report as any).__calls);
  console.log('chosen', report.chosenAttempt, 'savedChars', report.chars, 'fileLen', txt.trim().length);
  for (const a of report.attempts) console.log('  attempt', a.attempt, 'chars', a.chars, 'selfRep', a.selfRepeat.toFixed(3), 'overlap', a.overlapPrev.toFixed(3), 'copy', a.copyChars, 'issues', a.issues?.length, 'cbs', a.checkedBeforeSave, 'problems', a.problems.map((p: string) => p.slice(0, 30)));
  console.log('  saved head:', JSON.stringify(txt.slice(0, 60)));
};

// (a) three empty drafts
{
  const book = await seededBook();
  const { llm, faux } = fakeLlm([JSON.stringify(plan), '', '', '', noIssues, JSON.stringify(extract)]);
  const report = await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('pending', faux.getPendingResponseCount(), llm.calls.map((c: any) => c.step).join(','));
  await summarize('(a) three empty', book, report);
  console.log('  state scene2 chars', (await book.state()).scenes[1]?.chars);
}
// (b) leak draft, empty, looped
{
  const book = await seededBook();
  const leaked = clean.replace('她转身回到客厅。', '她转身回到客厅。H1的谜团在此刻有了着落。');
  const looped = Array(14).fill('她推开门，冷风灌进来，走廊尽头的灯一闪一闪，像是有人在远处眨眼。').join('\n');
  const { llm, faux } = fakeLlm([JSON.stringify(plan), leaked, '', looped, noIssues, JSON.stringify(extract)]);
  const report = await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('pending', faux.getPendingResponseCount(), llm.calls.map((c: any) => c.step).join(','));
  await summarize('(b) leak, empty, loop', book, report);
}
// (b2) leak draft then two empties
{
  const book = await seededBook();
  const leaked = clean.replace('她转身回到客厅。', '她转身回到客厅。H1的谜团在此刻有了着落。');
  const { llm, faux } = fakeLlm([JSON.stringify(plan), leaked, '', '', noIssues, JSON.stringify(extract)]);
  const report = await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('pending', faux.getPendingResponseCount(), llm.calls.map((c: any) => c.step).join(','));
  await summarize('(b2) leak, empty, empty', book, report);
}
// (c) 4 contradictions vs near-wholesale copy of scene 1
{
  const book = await seededBook({ maxRetries: 1 });
  const wrong4 = clean
    .replace('思绪飘回了十二年前。', '思绪飘回了十年前。')
    .replace('她转身回到客厅。', '她转身回到客厅。周叙上周还来家里吃过饭，碗还没洗。照片背面写着十月十八日，老地方。');
  const iss = (e: string) => ({ fact: '约定的日期是十月十七日', evidence: e, reason: 'x', verdict: '矛盾' });
  // need quotes grounded: use actual evidence substrings
  const checks4 = { checks: [
    { fact: '约定的日期是十月十七日', evidence: '思绪飘回了十年前', reason: 'a', verdict: '矛盾' },
    { fact: '约定的日期是十月十七日', evidence: '周叙上周还来家里吃过饭', reason: 'b', verdict: '矛盾' },
    { fact: '约定的日期是十月十七日', evidence: '照片背面写着十月十八日', reason: 'c', verdict: '矛盾' },
    { fact: '约定的日期是十月十七日', evidence: '碗还没洗', reason: 'd', verdict: '矛盾' },
  ] };
  const copy = opening.trim() + '\n她叹了口气，关上了灯。';
  const { llm, faux } = fakeLlm([JSON.stringify(plan), wrong4, JSON.stringify(checks4), copy, noIssues, JSON.stringify(extract)]);
  const report = await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('pending', faux.getPendingResponseCount(), llm.calls.map((c: any) => c.step).join(','));
  await summarize('(c) 4 contradictions vs copy', book, report);
  const s2 = (await book.sceneText(2)).trim(); const s1 = (await book.sceneText(1)).trim();
  console.log('  saved == scene1 prefix?', s2.startsWith(s1.slice(0, 200)));
}
for (const d of dirs) await rm(d, { recursive: true, force: true });
