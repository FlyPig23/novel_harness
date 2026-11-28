/** Model calls made by "/genre-check 500-500" (one scene) as the book grows: thread batches are neither cached nor range-limited. */
import { checkGenre } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/genre-check.ts';
import { buildLongBook, StepLlm } from './mkbook.ts';
for (const N of [20, 100, 500]) {
  const { book, state } = await buildLongBook(N, { seed: 11 });
  const llm = new StepLlm(() => JSON.stringify({ items: [] }));
  await checkGenre(book, llm as any, { from: N, to: N });
  const llm2 = new StepLlm(() => JSON.stringify({ items: [] }));
  await checkGenre(book, llm2 as any, { from: N, to: N });   // nothing changed
  const count = (l: StepLlm) => `${l.calls.filter((c) => c.step === 'genre-check').length} scene + ${l.calls.filter((c) => c.step === 'genre-threads').length} thread-batch calls`;
  console.log(`N=${N} (${state.hooks.filter((h) => h.status === 'open').length} open hooks, ${state.facts.length} facts): /genre-check ${N}-${N}: ${count(llm)}; repeated with nothing changed: ${count(llm2)}`);
}
