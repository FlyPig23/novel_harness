// Render real prompts for: fresh book, imported text, retry after failed check, ask path, genre check.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { importText, writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { askBook } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/session.ts';
import { checkGenre } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/genre-check.ts';
import { ROOT, dump, fakeLlm, fixture, tmpBook } from './lib.mts';

const opening = await fixture('opening.txt');
const clean = await fixture('clean.txt');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
const plan = {
  goal: '林晚在雨夜重新翻看妹妹的东西', beats: ['林晚放下电话走到窗边', '她翻出林晓的旧日记'],
  characters: ['林晚'], newCharacter: '', advanceHooks: ['H1'], mustAvoid: ['不要重复电话里的对话'], ending: '她合上日记',
};
const extract = JSON.stringify({
  summary: '林晚在雨夜翻出林晓的旧日记，第一页写着去灯塔找我。',
  characters: [{ name: '林晚', aliases: [], status: '决定今晚不睡', traits: '' }],
  newHooks: [{ text: '日记第一页那行字是谁写的', evidence: '这行字究竟是何时写下的？又是谁写上去的？' }],
  resolvedHooks: [], facts: [{ text: '林晓失踪那年十五岁', evidence: '那年林晓十五岁' }], relations: [],
});
const noIssues = JSON.stringify({ checks: [] });

// 1. Fresh book, nothing written, no intent
{
  const dir = await tmpBook();
  const book = await Book.create(dir, '新书');
  const llm = fakeLlm({ plan: [JSON.stringify({ ...plan, characters: [], advanceHooks: [] })], write: [clean], check: [noIssues], extract: [extract] });
  await writeNextScene(book, llm, { direction: '林晚收到一封没有寄件人的信' });
  console.log('fresh ->', await dump('1-fresh', llm), llm.calls.map((c) => c.step));
}
// 1b. Fresh book with intent only
{
  const dir = await tmpBook();
  const book = await Book.create(dir, '新书');
  await book.setControlDoc('intent', '写实悬疑。林晚追查妹妹林晓十二年前的失踪，最后发现是周叙当年隐瞒了线索。');
  const llm = fakeLlm({ genre: [GENRE], plan: [JSON.stringify({ ...plan, characters: [], advanceHooks: [] })], write: [clean], check: [noIssues], extract: [extract] });
  await writeNextScene(book, llm, {});
  console.log('fresh+intent ->', await dump('1b-fresh-intent', llm), llm.calls.map((c) => c.step));
}
// 2. Imported text then next scene
{
  const dir = await tmpBook();
  const book = await Book.create(dir, '导入');
  const seed = await readFile(join(ROOT, 'eval/linwan/seed.txt'), 'utf8');
  const exImport = JSON.stringify({
    summary: '林晚收到失踪妹妹的照片，给周叙打电话。',
    characters: [{ name: '林晚', aliases: [], status: '刚收到照片', traits: '姐姐' }, { name: '周叙', aliases: [], status: '接起了电话', traits: '当年的警察' }],
    newHooks: [{ text: '照片是谁寄来的', evidence: '没有邮票，没有寄件人' }],
    resolvedHooks: [], facts: [{ text: '约定的日期是十月十七日', evidence: '十月十七日，老地方' }],
    relations: [],
  });
  const llm = fakeLlm({ extract: [exImport, extract], genre: [GENRE], plan: [JSON.stringify(plan)], write: [clean], check: [noIssues] });
  await importText(book, llm, seed);
  await book.setControlDoc('focus', '让周叙出场，但不要马上解释照片的来历');
  await writeNextScene(book, llm, { direction: '周叙第二天一早来敲门' });
  console.log('imported ->', await dump('2-imported', llm), llm.calls.map((c) => c.step));

  // 4. ask path on the same book
  const llm2 = fakeLlm({ ask: ['（假回答）'] });
  await askBook(book, llm2, '林晚现在知道哪些事？');
  console.log('ask ->', await dump('4-ask', llm2), llm2.calls.map((c) => c.step));

  // 5. genre check on the same book
  const llm3 = fakeLlm({ 'genre-check': [JSON.stringify({ items: [] })], 'genre-threads': [JSON.stringify({ items: [] })] });
  await checkGenre(book, llm3, {});
  console.log('genre-check ->', await dump('5-genre-check', llm3), llm3.calls.map((c) => c.step));
}
// 3. Retry after a failed consistency check
{
  const dir = await tmpBook();
  const book = await Book.create(dir, '重写');
  const state: State = {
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
  const wrongYears = clean.replace('思绪飘回了十二年前。', '思绪飘回了十年前。');
  const yearsIssue = { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头说失踪了十二年', verdict: '矛盾' };
  const looped = Array(8).fill('她推开门，冷风灌进来，走廊尽头的灯一闪一闪，像是有人在远处眨眼。').join('\n');
  const llm = fakeLlm({
    plan: [JSON.stringify(plan)],
    write: [wrongYears, looped, clean],
    check: [JSON.stringify({ checks: [yearsIssue] }), noIssues],
    extract: [extract],
  });
  const r = await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('retry ->', await dump('3-retry', llm), llm.calls.map((c) => c.step), r.attempts.map((a) => a.problems));
}
