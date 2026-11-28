// All ten needles of test/helpers/longbook.ts against a 200- and a 600-scene book (the test only checks the first one).
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
import { Memory, pick, recentStart } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { NEEDLES, longBook } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/helpers/longbook.ts';

for (const n of [200, 600]) {
  const book = await longBook(await mkdtemp(join('/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/bughunt-c/tmp', 'bh-long-')), n);
  const state = await book.state();
  const t0 = performance.now();
  const mem = await Memory.load(book, state, { passages: true, passagesBefore: recentStart(state, LIMITS.recent) });
  console.log(`\n${n} scenes: facts ${mem.facts.items.length}, passages ${mem.passages.items.length}, load ${Math.round(performance.now() - t0)} ms`);
  for (const nd of NEEDLES) {
    const q = mem.query([{ text: nd.lexical, weight: 3 }]);
    const f = pick(mem.facts, { max: LIMITS.facts, query: q, newestShare: 0.35 });
    const p = pick(mem.passages, { max: LIMITS.passages, query: mem.plotQuery(q), fill: false, minRelative: 0.35, display: 'oldest' });
    const factOk = f.lines.some((l) => l.includes(nd.fact));
    const passOk = p.lines.some((l) => l.includes(nd.passage));
    console.log(`${factOk ? 'ok  ' : 'MISS'} fact / ${passOk ? 'ok  ' : 'MISS'} passage | ${nd.lexical} | fact picks relevant=${f.picks.filter((x) => x.why === 'relevant').length} passages=${p.picks.length}`);
  }
}
