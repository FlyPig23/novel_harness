/**
 * Write one scene with a recording fake LLM on synthetic books of 20/100/300/500 scenes,
 * then report what each prompt section actually contained (from runs/<x>/context.json) and timing.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { Memory, recentStart } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { askBook } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/session.ts';
import { buildLongBook, fakeLlm } from './mkbook.ts';

const clean = await readFile('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/clean.txt', 'utf8');
const sizes = (process.argv[2] ?? '20,100,300,500').split(',').map(Number);

for (const N of sizes) {
  const t0 = performance.now();
  const { book, state } = await buildLongBook(N);
  const tb = performance.now() - t0;
  const open = state.hooks.filter((h) => h.status === 'open');
  const oldest3 = [...open].sort((a, b) => a.opened - b.opened).slice(0, 3).map((h) => h.id);
  const mid = state.characters[Math.floor(state.characters.length / 2)]!.name;
  const plan = JSON.stringify({ goal: '林晚回到灯塔查看', beats: ['林晚去灯塔', `她遇到${mid}`], characters: ['林晚', mid], newCharacter: '', advanceHooks: [oldest3[0]], mustAvoid: [], ending: '她关了灯' });
  const extract = JSON.stringify({ summary: '林晚回到灯塔。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
  const llm = fakeLlm([plan, clean, JSON.stringify({ checks: [] }), extract]);
  const tm0 = performance.now();
  await Memory.load(book, state, { passages: true, passagesBefore: recentStart(state, 2400) });
  const tmem = performance.now() - tm0;
  const t1 = performance.now();
  const report = await writeNextScene(book, llm, { sceneChars: 500 });
  const tw = performance.now() - t1;
  const ctx = JSON.parse(await readFile(join(report.runDir, 'context.json'), 'utf8'));
  console.log(`\n=== N=${N}: chars=${state.characters.length} openHooks=${open.length}/${state.hooks.length} facts=${state.facts.length} rel=${state.relations.length} | build ${tb.toFixed(0)}ms, Memory.load ${tmem.toFixed(0)}ms, writeNextScene ${tw.toFixed(0)}ms`);
  console.log(`   oldest open hooks: ${oldest3.join(',')} (opened ${[...open].sort((a, b) => a.opened - b.opened).slice(0, 3).map((h) => h.opened).join(',')}); plan advances ${oldest3[0]}`);
  const hookById = new Map(state.hooks.map((h) => [h.id, h]));
  for (const step of ['plan', 'write', 'check', 'extract'] as const) {
    for (const sec of ctx[step] ?? []) {
      if (!sec.picks) continue;
      const why: Record<string, number> = {};
      for (const p of sec.picks) why[p.why] = (why[p.why] ?? 0) + 1;
      let extra = '';
      if (sec.name === 'summaries') extra = ' scenes=' + sec.picks.map((p: any) => p.key.slice(1)).join(',');
      if (sec.name === 'hooks') extra = ' opened=' + sec.picks.map((p: any) => `${p.key}@${hookById.get(p.key)?.opened}:${p.why[0]}`).join(',') + ` | has ${oldest3[0]}=${sec.picks.some((p: any) => p.key === oldest3[0])}`;
      if (sec.name === 'facts') extra = ' factScenes=' + sec.picks.map((p: any) => state.facts[Number(p.key.slice(1))]?.scene).join(',');
      if (sec.name === 'passages') extra = ' ' + sec.picks.map((p: any) => p.key).join(',');
      if (sec.name === 'characters') extra = ' ' + sec.picks.map((p: any) => `${p.key}:${p.why[0]}`).join(',');
      console.log(`   ${step}.${sec.name}: ${sec.usedChars}/${sec.originalChars} chars, n=${sec.picks.length} ${JSON.stringify(why)}${extra}`);
    }
  }
  const tq = performance.now();
  await askBook(book, fakeLlm(['答']), '林晚现在知道哪些事？');
  console.log(`   askBook ${(performance.now() - tq).toFixed(0)}ms`);
}
