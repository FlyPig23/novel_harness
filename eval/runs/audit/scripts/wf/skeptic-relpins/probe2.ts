import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { buildLongBook, StepLlm } from './mkbook.ts';

const clean = await readFile('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/clean.txt', 'utf8');
const dedupe = process.argv[2] === 'dedupe';
for (const N of (process.argv[4] ?? '100,150,200,300').split(',').map(Number)) {
  const { book, state } = await buildLongBook(N, { seed: 11 });
  if (dedupe) {
    // realistic merge semantics: one current relation per directed pair (mergeRelations closes or skips)
    const seen = new Set<string>();
    for (let i = state.relations.length - 1; i >= 0; i--) {
      const r = state.relations[i]!; const k = r.a + '>' + r.b;
      if (seen.has(k)) state.relations.splice(i, 1); else seen.add(k);
    }
  }
  state.characters.push({ name: '林国栋', traits: process.argv[3] === 'bare' ? '灯塔守塔人，十二年前去世' : '林晚的父亲，灯塔守塔人，十二年前去世', status: '已经去世', firstScene: 2, lastScene: 2 });
  state.relations.unshift({ a: '林国栋', b: '林晚', relation: '父亲', since: 2, evidence: '父亲林国栋守了一辈子灯塔' });
  await book.commit((await book.sceneText(N)).trim(), state);
  const plan = JSON.stringify({ goal: '林晚想起死去的父亲', beats: ['她在灯塔下想起死去的父亲', '她翻出父亲留下的怀表'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她合上怀表' });
  const extract = JSON.stringify({ summary: '林晚想起父亲。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
  const llm = new StepLlm((s) => s === 'plan' ? plan : s.startsWith('write') ? clean : s.startsWith('check') ? JSON.stringify({ checks: [] }) : extract);
  const r = await writeNextScene(book, llm as any, { sceneChars: 500 });
  const ctx = JSON.parse(await readFile(join(r.runDir, 'context.json'), 'utf8'));
  const rel = ctx.write.find((s: any) => s.name === 'relations');
  const w = llm.calls.find((c) => c.step === 'write-1')!.prompt;
  const ck = llm.calls.find((c) => c.step.startsWith('check'))?.prompt ?? '';
  const withLin = state.relations.filter((x) => x.until === undefined && (x.a === '林晚' || x.b === '林晚')).length;
  const partners = new Set(state.relations.filter((x) => x.until === undefined && (x.a === '林晚' || x.b === '林晚')).map((x) => x.a === '林晚' ? x.b : x.a)).size;
  console.log(`N=${N} dedupe=${dedupe}: cast ${state.characters.length}, ${withLin} cur rels w/ 林晚 (${partners} partners); rel ${rel.usedChars}/${rel.originalChars}; relLine in write: ${w.includes('林国栋是林晚的父亲')}; charLine in write: ${w.includes('- 林国栋：')}; tie anywhere in write: ${w.includes('林晚的父亲')}; in check: ${ck.includes('林晚的父亲')}`);
}
