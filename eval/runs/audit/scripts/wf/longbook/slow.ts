/** Find which step of writeNextScene becomes slow on the N=300 extract-hook case. */
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { repetition, longestCopy } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
import { buildLongBook, StepLlm } from './mkbook.ts';

const N = Number(process.argv[2] ?? 300);
const { book, state } = await buildLongBook(N, { seed: Number(process.argv[3] ?? 11) });
const open = state.hooks.filter((h) => h.status === 'open').sort((a, b) => a.opened - b.opened);
const target = open[0]!;
const m = target.text.match(/^(.+?)为什么会出现在(.+?)，(.+?)隐瞒了什么$/)!;
const answer = `${m[3]}终于承认，${m[1]}会出现在${m[2]}，是他自己放的，他隐瞒的就是这件事。`;
const body = (await book.sceneText(Math.floor(N / 2))).trim().split('\n');
body.splice(6, 0, answer);
const draft = body.join('\n');
const prev = await book.recentText(state, 8000);
let t = performance.now();
const rep = repetition(draft, prev);
console.log(`repetition: ${(performance.now() - t).toFixed(0)}ms overlap=${rep.overlapPrev.toFixed(3)} longestCopy=${rep.longestCopy.length}`);
const plan = JSON.stringify({ goal: `揭开${m[1]}的来历`, beats: [`${m[3]}说出${m[1]}的来历`], characters: ['林晚'], newCharacter: '', advanceHooks: [target.id], mustAvoid: [], ending: '她关了灯' });
const extract = JSON.stringify({ summary: `${m[3]}说出了${m[1]}的来历。`, characters: [], newHooks: [], resolvedHooks: [], facts: [] });
const llm = new StepLlm((step) => { console.log(`  [${(performance.now() - t).toFixed(0)}ms] model call ${step}`); return step === 'plan' ? plan : step.startsWith('write') ? draft : step.startsWith('check') ? JSON.stringify({ checks: [] }) : extract; });
t = performance.now();
await writeNextScene(book, llm as any, { sceneChars: 500, onEvent: (e) => { if (e.type === 'step') console.log(`  [${(performance.now() - t).toFixed(0)}ms] step ${e.text.slice(0, 40)}`); } });
console.log(`total ${(performance.now() - t).toFixed(0)}ms`);
