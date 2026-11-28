/**
 * Skeptic re-check of the relationPins starvation claim.
 * 1) Re-run the finder's scenario (writeNextScene with a fake step LLM) and also look at the characters
 *    section: does "林国栋 ... 林晚的父亲" reach the write prompt some other way?
 * 2) Same, but the plan names 林国栋 ("她想起死去的父亲林国栋").
 * 3) Pure relationPins + pick: how many distinct one-sided relations of the protagonist (realistic line length,
 *    one current relation per pair) before the oldest drops out.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { relationItems, relationPins } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/relations.ts';
import { pick, buildQuery } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { buildLongBook, StepLlm } from '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf/longbook/mkbook.ts';

const clean = await readFile('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/clean.txt', 'utf8');

async function run(N: number, named: boolean) {
  const { book, state } = await buildLongBook(N, { seed: 11 });
  state.characters.push({ name: '林国栋', traits: '林晚的父亲，灯塔守塔人，十二年前去世', status: '已经去世', firstScene: 2, lastScene: 2 });
  state.relations.unshift({ a: '林国栋', b: '林晚', relation: '父亲', since: 2, evidence: '父亲林国栋守了一辈子灯塔' });
  // dedupe like mergeRelations would: one current relation per (a,b) direction, the newest wins
  const seen = new Map<string, number>();
  state.relations.forEach((r, i) => { const k = `${r.a}>${r.b}`; if (seen.has(k)) state.relations[seen.get(k)!]!.until = r.since; seen.set(k, i); });
  await book.commit((await book.sceneText(N)).trim(), state);
  const father = named ? '死去的父亲林国栋' : '死去的父亲';
  const plan = JSON.stringify({ goal: `林晚想起${father}`, beats: [`她在灯塔下想起${father}`, '她翻出父亲留下的怀表'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她合上怀表' });
  const extract = JSON.stringify({ summary: '林晚想起父亲。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
  const llm = new StepLlm((s) => s === 'plan' ? plan : s.startsWith('write') ? clean : s.startsWith('check') ? JSON.stringify({ checks: [] }) : extract);
  const r = await writeNextScene(book, llm as any, { sceneChars: 500 });
  const ctx = JSON.parse(await readFile(join(r.runDir, 'context.json'), 'utf8'));
  const rel = ctx.write.find((s: any) => s.name === 'relations');
  const w = llm.calls.find((c) => c.step === 'write-1')!.prompt;
  const cur = state.relations.filter((x) => x.until === undefined && (x.a === '林晚' || x.b === '林晚')).length;
  const charsSec = w.split('【人物】')[1]?.split('【')[0] ?? ''; const cp = ctx.write.find((s: any) => s.name === 'characters').picks; const lk = cp.find((p: any) => JSON.stringify(p).length && true); console.log(JSON.stringify(cp.filter((p: any) => p.terms?.includes('父亲') || p.why === 'relevant').slice(0,4)), cp.length);
  console.log(`N=${N} named=${named}: cur rels w/ 林晚=${cur}; rel ${rel.usedChars}/${rel.originalChars}, whys=${[...new Set(rel.picks.map((p: any) => p.why))].join('/')}; relation line present=${w.includes('林国栋是林晚的父亲')}; 林国栋 card in 【人物】=${charsSec.includes('林国栋：林晚的父亲')}`);
}

for (const N of [100, 300]) { await run(N, false); }


