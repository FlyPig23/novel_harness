/**
 * End-to-end loop on a 500-scene book: three consecutive scenes, each plan advances the oldest open hook
 * (it is in the plan prompt via oldest: 3), each draft answers it explicitly, and the fake extract behaves like an
 * ideal model: it marks resolved every hook *listed in its prompt* whose thing and place the scene answers.
 * Because extract() does not pin plan.advanceHooks, the answered hook is never listed, stays open, and comes back
 * in the next plan prompt.
 */
import { readFile } from 'node:fs/promises';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { buildLongBook, PLACES, StepLlm, THINGS } from './mkbook.ts';

const clean = await readFile('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/clean.txt', 'utf8');
const N = Number(process.argv[2] ?? 500);
const { book } = await buildLongBook(N, { seed: 11 });
for (let round = 1; round <= 3; round++) {
  const state = await book.state();
  const open = state.hooks.filter((h) => h.status === 'open').sort((a, b) => a.opened - b.opened);
  const target = open[0]!;
  const m = target.text.match(/^(.+?)为什么会出现在(.+?)，(.+?)隐瞒了什么$/)!;
  const answer = `${m[3]}终于承认，${m[1]}会出现在${m[2]}，是他自己放的，他隐瞒的就是这件事。`;
  const n = state.scenes.length;
  const cast = state.characters.filter((c) => c.lastScene >= n - 3).map((c) => c.name).slice(0, 4);
  const body = clean.trim().split('\n');
  body.splice(2, 0, ...cast.map((x, k) => `${x}提起了${THINGS[(k * 7 + n + round) % THINGS.length]}，说第${'一二三'[round - 1]}次在${PLACES[(k * 5 + n) % PLACES.length]}附近看见过一个陌生人。`));
  body.splice(5, 0, answer);
  const draft = body.join('\n');
  let planPrompt = '';
  let listed = false;
  const llm = new StepLlm((step, prompt) => {
    if (step === 'plan') {
      planPrompt = prompt;
      return JSON.stringify({ goal: `揭开${m[1]}的来历`, beats: [`${m[3]}说出${m[1]}的来历`], characters: ['林晚'], newCharacter: '', advanceHooks: [target.id], mustAvoid: [], ending: '她关了灯' });
    }
    if (step.startsWith('write')) return draft;
    if (step.startsWith('check')) return JSON.stringify({ checks: [] });
    // ideal extract: resolve listed hooks whose thing+place the scene answers
    const sec = prompt.split('【还没解决的悬念】')[1]!.split('【这段正文】')[0]!;
    const resolved = [...sec.matchAll(/- (H\d+)（第 \d+ 场埋下）：(.+?)为什么会出现在(.+?)，/g)]
      .filter(([, , t, p]) => draft.includes(`${t}会出现在${p}`)).map(([, id]) => id!);
    listed = sec.includes(`- ${target.id}（`);
    return JSON.stringify({ summary: `${m[3]}说出了${m[1]}的来历。`, characters: [], newHooks: [], resolvedHooks: resolved, facts: [] });
  });
  const r = await writeNextScene(book, llm as any, { sceneChars: 500 });
  const after = (await book.state()).hooks.find((h) => h.id === target.id)!;
  console.log(`scene ${r.index}: plan prompt lists ${target.id}=${planPrompt.includes(`- ${target.id}（`)}; plan advances ${target.id}; draft answers it; extract prompt lists it=${listed}; after save ${target.id} is ${after.status}`);
}
