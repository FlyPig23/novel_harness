/**
 * The write prompt feeds the model verbatim prose from the opening (scene 1, every scene) and from older
 * "相关原文" passages, but the copy/overlap check only compares against the last 8000 chars (recentText(state, 8000)).
 * Once the book is longer than that window, a draft that copies whole sentences from text the prompt just showed
 * passes the check. Compare a short book (opening inside the window) with a 200-scene book.
 */
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { longBook, NEEDLES } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/helpers/longbook.ts';
import { StepLlm } from './mkbook.ts';

const clean = await readFile('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/clean.txt', 'utf8');
const needle = NEEDLES[2]!;   // scene 8: 父亲说过，灯塔的备用钥匙藏在第三级台阶下面，用油布包着。

async function run(book: Book, label: string) {
  const opening = (await book.sceneText(1)).trim();
  // a long sentence from the opening, as shown in 【开头片段】
  const fromOpening = opening.split('\n').find((p) => p.length >= 40 && !p.includes('雨夜来信'))!.slice(0, 40);
  const plan = JSON.stringify({ goal: needle.lexical, beats: [needle.lexical], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她打开塔门' });
  const extract = JSON.stringify({ summary: '林晚去灯塔。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
  let draft = '';
  const llm = new StepLlm((step, prompt) => {
    if (step === 'plan') return plan;
    if (step.startsWith('write')) {
      // copies one sentence from 【开头片段】 and, when present, the passage line from 【较早场次里相关的原文】
      const shownPassage = prompt.includes(needle.passage) ? needle.passage : '';
      const body = clean.trim().split('\n');
      body.splice(1, 0, fromOpening + '。');
      if (shownPassage) body.splice(3, 0, shownPassage);
      draft = body.join('\n');
      return draft;
    }
    if (step.startsWith('check')) return JSON.stringify({ checks: [] });
    return extract;
  });
  const r = await writeNextScene(book, llm as any, { direction: needle.lexical, sceneChars: 500 });
  const w = llm.calls.find((c) => c.step === 'write-1')!.prompt;
  const a = r.attempts[0]!;
  console.log(`${label}: write prompt shows opening sentence=${w.includes(fromOpening)}, scene-8 passage=${w.includes(needle.passage)}; draft copies ${fromOpening.length} chars from opening${draft.includes(needle.passage) ? ` + ${needle.passage.length}-char passage` : ''}`);
  console.log(`   -> attempt 1: copyChars=${a.copyChars} overlapPrev=${(a.overlapPrev * 100).toFixed(1)}% problems=[${a.problems.join('; ')}] attempts=${r.attempts.length}`);
}

const openingTxt = (await readFile('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/opening.txt', 'utf8')).trim();
/** a real opening (test fixture) as scene 1, like any book */
async function withOpening(book: Book): Promise<Book> {
  await writeFile(book.scenePath(1), openingTxt + '\n', 'utf8');
  const st = await book.state();
  st.scenes[0]!.chars = openingTxt.replace(/\s/g, '').length;
  await book.commit((await book.sceneText(st.scenes.at(-1)!.index)).trim(), st);
  return book;
}
// short book: two scenes, the opening is inside the 8000-char window
const dir = await mkdtemp(join(tmpdir(), 'nh-cw-'));
const short = await withOpening(await longBook(dir, 3, [needle]));
await run(short, 'book with 3 scenes  ');
const long = await withOpening(await longBook(await mkdtemp(join(tmpdir(), 'nh-cw-')), 200, [needle]));
await run(long, 'book with 200 scenes');
