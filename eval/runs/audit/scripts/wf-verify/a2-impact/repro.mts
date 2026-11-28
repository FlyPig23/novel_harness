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
const extract = { summary: '林晚翻看日记。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
const emptyEx = { summary: '', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };

function fakeLlm(responses: string[]) {
  const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}
const dirs: string[] = [];
async function seededBook(over = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-a2-')); dirs.push(dir);
  const book = await Book.create(dir, '雨夜来信', over);
  await book.commit(opening, {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [{ name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 }, { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 }],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [{ text: '约定的日期是十月十七日', scene: 1 }], relations: [], nextHookId: 2,
  });
  await book.setControlDoc('genre', GENRE);
  return book;
}
const issue = (i: number) => ({ fact: '约定的日期是十月十七日', evidence: clean.slice(i * 10, i * 10 + 8), reason: `矛盾${i}`, verdict: '矛盾' });
async function run(name: string, over: any, responses: string[]) {
  const book = await seededBook(over);
  const { llm, faux } = fakeLlm(responses);
  try {
    const r = await writeNextScene(book, llm, { sceneChars: 500 });
    const saved = await readFile(book.scenePath(2), 'utf8');
    console.log(`\n== ${name}: chosen ${r.chosenAttempt}, saved chars=${saved.trim().length}, pending=${faux.getPendingResponseCount()}`);
    console.log('   steps', llm.calls.map((c: any) => c.step).join(','));
    for (const a of r.attempts) console.log('   att', a.attempt, a.chars, a.problems.join('；'), a.checkedBeforeSave ? '(rechecked)' : '');
    console.log('   saved starts with opening?', saved.trim().slice(0, 40) === opening.trim().slice(0, 40));
  } catch (e) { console.log(`\n== ${name}: threw`, (e as Error).message); }
}
// (a) three empty drafts
await run('a: three empty', {}, [JSON.stringify(plan), '', '', '', noIssues, JSON.stringify(emptyEx)]);
// (b) clean draft + one 前文 leak, then two empty drafts
const leak = clean.replace('她转身回到客厅。', '她转身回到客厅。她想起前文那张照片。');
await run('b: leak then two empty', {}, [JSON.stringify(plan), leak, '', '', noIssues, JSON.stringify(emptyEx)]);
// (c) 4 contradictions, then copy of scene 1, then 4 contradictions again (all fail); maxRetries default 2
await run('c: 4 issues, copy, 4 issues', {}, [JSON.stringify(plan), clean, JSON.stringify({ checks: [0,1,2,3].map(issue) }), opening, clean, JSON.stringify({ checks: [0,1,2,3].map(issue) }), noIssues, JSON.stringify(extract)]);
// (c') 3 contradictions vs copy: should keep the checked one
await run("c': 3 issues, copy, 3 issues", {}, [JSON.stringify(plan), clean, JSON.stringify({ checks: [0,1,2].map(issue) }), opening, clean, JSON.stringify({ checks: [0,1,2].map(issue) }), JSON.stringify(extract)]);
for (const d of dirs) await rm(d, { recursive: true, force: true });
