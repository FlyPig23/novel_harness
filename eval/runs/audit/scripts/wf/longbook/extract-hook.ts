/**
 * The plan advances the oldest open hook (pinned into the write prompt), the draft answers it explicitly,
 * but extract() does not pin plan.advanceHooks: whether the extract prompt shows that hook (so it can be
 * marked resolved) depends on BM25 among all open hooks. Measure at 20/100/300/500 scenes.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { buildLongBook, PLACES, StepLlm, THINGS } from './mkbook.ts';
const clean = await readFile('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/clean.txt', 'utf8');

const sizes = (process.argv[2] ?? '20,100,300,500').split(',').map(Number);
for (const N of sizes) {
  let shown = 0, resolved = 0, trials = 0;
  const misses: string[] = [];
  for (const seed of [11, 23, 37, 41, 53]) {
    const { book, state } = await buildLongBook(N, { seed });
    const open = state.hooks.filter((h) => h.status === 'open').sort((a, b) => a.opened - b.opened);
    const target = open[0]!;                       // the oldest open hook: shown to the planner via oldest: 3
    // "钥匙为什么会出现在灯塔，某某隐瞒了什么" -> an answer that repeats the hook's own words
    const m = target.text.match(/^(.+?)为什么会出现在(.+?)，(.+?)隐瞒了什么$/)!;
    const answer = `${m[3]}终于承认，${m[1]}会出现在${m[2]}，是他自己放的，他隐瞒的就是这件事。`;
    // body: the clean fixture (passes code checks) plus a few lines about recently active cast, places and things,
    // like any real scene; the answer to the hook is one explicit paragraph
    const recentCast = state.characters.filter((c) => c.lastScene >= N - 3).map((c) => c.name).slice(0, 4);
    const body = clean.trim().split('\n');
    const extra = recentCast.map((n, k) => `${n}提起了${THINGS[(k * 7 + N) % THINGS.length]}，说前几天傍晚在${PLACES[(k * 5 + N) % PLACES.length]}附近看见过一个陌生人。`);
    body.splice(2, 0, ...extra);
    body.splice(5, 0, answer);
    const draft = body.join('\n');
    const plan = JSON.stringify({ goal: `揭开${m[1]}的来历`, beats: [`${m[3]}说出${m[1]}的来历`], characters: ['林晚'], newCharacter: '', advanceHooks: [target.id], mustAvoid: [], ending: '她关了灯' });
    // a well-behaved model marks the hook resolved — but applyExtract only accepts ids it can see? (it accepts any open id)
    const extract = JSON.stringify({ summary: `${m[3]}说出了${m[1]}的来历。`, characters: [], newHooks: [], resolvedHooks: [], facts: [] });
    const llm = new StepLlm((step) => step === 'plan' ? plan : step.startsWith('write') ? draft : step.startsWith('check') ? JSON.stringify({ checks: [] }) : extract);
    const report = await writeNextScene(book, llm as any, { sceneChars: 500 });
    const ctx = JSON.parse(await readFile(join(report.runDir, 'context.json'), 'utf8'));
    const w = ctx.write.find((s: any) => s.name === 'hooks').picks.some((p: any) => p.key === target.id);
    const ex = ctx.extract.find((s: any) => s.name === 'hooks');
    const inEx = ex.picks.some((p: any) => p.key === target.id);
    trials++; if (inEx) shown++;
    if (seed === 11) console.log(`   (seed 11) extract hooks shown: ${ex.picks.map((p: any) => p.key + ':' + p.why[0]).join(',')} ; target ${target.id}; attempts=${report.attempts.length} problems=${report.attempts.map((a: any) => a.problems.join('|')).join(' / ') || 'none'}`);
    if (!inEx) misses.push(`${target.id}(opened ${target.opened}) inWrite=${w} extractHooks=${ex.picks.length}/${open.length} attempts=${report.attempts.length} problems=${report.attempts[0]!.problems.join('|')}`);
  }
  console.log(`N=${N}: plan-advanced oldest hook visible in extract prompt in ${shown}/${trials} books`);
  for (const x of misses) console.log('   miss: ' + x);
}
