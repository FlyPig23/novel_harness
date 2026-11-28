// Chain two REAL recorded model extractions (read-only) to see if they trigger a wrong merge.
import { readFileSync } from 'node:fs';
import { applyExtract } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { ExtractSchema } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';

const R = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const j = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const t = (p: string) => readFileSync(p, 'utf8');

// Step 1: address-ext/with-check scene 8, but pretend 韩舟 had not been recorded yet (first appearance).
let s = j(`${R}/address-ext/with-check/history/0008.json`);
const hz = s.characters.find((c: any) => c.name === '韩舟');
s.characters = s.characters.filter((c: any) => c.name !== '韩舟');
s.relations = s.relations.filter((r: any) => r.a !== '韩舟' && r.b !== '韩舟');
const ex1 = ExtractSchema.parse(j(`${R}/address-ext/with-check/runs/20261127T111821-scene-0008/extract.json`));
const r1 = applyExtract(s, ex1, t(`${R}/address-ext/with-check/scenes/0008.txt`), 8, 'generated');
console.log('after step1 韩舟:', JSON.stringify(r1.next.characters.find((c: any) => c.name === '韩舟')));
console.log('relations w/ 韩舟:', r1.next.relations.filter((r: any) => r.a === '韩舟' || r.b === '韩舟').map((r: any) => `${r.a}是${r.b}的${r.relation}`));

// Step 2: a later scene where the model lists 沈知秋 with alias 表姐 (relations/with scene 8, real output)
for (const [label, run, scene] of [
  ['relations/with s8', `${R}/relations/with/runs/20261126T062516-scene-0008/extract.json`, `${R}/relations/with/scenes/0008.txt`],
  ['relations/with-v1 s5', `${R}/relations/with-v1/runs/20261126T025501-scene-0005/extract.json`, `${R}/relations/with-v1/scenes/0005.txt`],
] as const) {
  const ex2 = ExtractSchema.parse(j(run));
  const text = t(scene);
  console.log(`\n[${label}] scene contains 表姐:`, text.includes('表姐'));
  const r2 = applyExtract(r1.next, ex2, text, 9, 'generated');
  console.log('merged:', JSON.stringify(r2.merged));
  const k = r2.next.characters.find((c: any) => c.name === '沈知秋');
  console.log('沈知秋 aliases:', JSON.stringify(k?.aliases), '| 韩舟 still present:', !!r2.next.characters.find((c: any) => c.name === '韩舟'));
  console.log('relations mentioning 沈知秋 (first 8):', r2.next.relations.filter((r: any) => r.a === '沈知秋' || r.b === '沈知秋').slice(0, 8).map((r: any) => `${r.a}是${r.b}的${r.relation}`));
}
void hz;
