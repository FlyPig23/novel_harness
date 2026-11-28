/** scripts/recall-check.ts logic (lexical directions only) at 200 / 500 / 1000 scenes. */
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { namesIn } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { NEEDLES, longBook } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/helpers/longbook.ts';
import { StepLlm } from './mkbook.ts';

const clean = await readFile('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/clean.txt', 'utf8');
for (const N of (process.argv[2] ?? '200,500,1000').split(',').map(Number)) {
  const book = await longBook(await mkdtemp(join(tmpdir(), 'nh-rs-')), N);
  const state = await book.state();
  let plan = 0, wf = 0, wp = 0;
  const missP: number[] = [];
  for (const needle of NEEDLES) {
    const direction = needle.lexical;
    const p = JSON.stringify({ goal: direction, beats: [direction, '她把东西收好'], characters: namesIn(state, direction), newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她关了灯' });
    const ex = JSON.stringify({ summary: '林晚回想往事。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
    const llm = new StepLlm((s) => s === 'plan' ? p : s.startsWith('write') ? clean : s.startsWith('check') ? JSON.stringify({ checks: [] }) : ex);
    await writeNextScene(book, llm as any, { direction, sceneChars: 500 });
    const pr = (s: string) => llm.calls.find((c) => c.step === s)!.prompt;
    if (pr('plan').includes(needle.fact)) plan++;
    if (pr('write-1').includes(needle.fact)) wf++;
    if (pr('write-1').includes(needle.passage)) wp++; else missP.push(needle.scene);
    await book.undo();
  }
  console.log(`N=${N}: plan fact ${plan}/10, write fact ${wf}/10, write passage ${wp}/10 (missing passages from scenes ${missP.join(',')})`);
}
