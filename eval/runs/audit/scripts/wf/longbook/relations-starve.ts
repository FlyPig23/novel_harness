/**
 * relationPins: "只有一个人在场的也要：不在场的那个人常常会被提起（“她死去的父亲”“你堂妹”）", sorted newest first.
 * In a long book the protagonist accumulates many one-sided relations; the pinned list alone overflows the
 * 500-char section, so the oldest ones (family, set up in the first scenes) are cut, and BM25 relevance never
 * runs for them because pinned items are taken first. Does "林国栋是林晚的父亲" (scene 2) reach the write prompt
 * when the plan says "她想起死去的父亲"?
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { buildLongBook, StepLlm } from './mkbook.ts';

const clean = await readFile('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/clean.txt', 'utf8');
for (const N of [12, 30, 60, 100, 300]) {
  const { book, state } = await buildLongBook(N, { seed: 11 });
  state.characters.push({ name: '林国栋', traits: '林晚的父亲，灯塔守塔人，十二年前去世', status: '已经去世', firstScene: 2, lastScene: 2 });
  state.relations.unshift({ a: '林国栋', b: '林晚', relation: '父亲', since: 2, evidence: '父亲林国栋守了一辈子灯塔' });
  await book.commit((await book.sceneText(N)).trim(), state);
  const plan = JSON.stringify({ goal: '林晚想起死去的父亲', beats: ['她在灯塔下想起死去的父亲', '她翻出父亲留下的怀表'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她合上怀表' });
  const extract = JSON.stringify({ summary: '林晚想起父亲。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
  const llm = new StepLlm((s) => s === 'plan' ? plan : s.startsWith('write') ? clean : s.startsWith('check') ? JSON.stringify({ checks: [] }) : extract);
  const r = await writeNextScene(book, llm as any, { sceneChars: 500 });
  const ctx = JSON.parse(await readFile(join(r.runDir, 'context.json'), 'utf8'));
  const rel = ctx.write.find((s: any) => s.name === 'relations');
  const w = llm.calls.find((c) => c.step === 'write-1')!.prompt;
  const withLin = state.relations.filter((x) => x.until === undefined && (x.a === '林晚' || x.b === '林晚')).length;
  console.log(`N=${N}: ${withLin} current relations involve 林晚; write 【人物关系】 ${rel.usedChars}/${rel.originalChars} chars, ${rel.picks.length} lines (${[...new Set(rel.picks.map((p: any) => p.why))].join('/')}); "林国栋是林晚的父亲" present: ${w.includes('林国栋是林晚的父亲')}`);
}
