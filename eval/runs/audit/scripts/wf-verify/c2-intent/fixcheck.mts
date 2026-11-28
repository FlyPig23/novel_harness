import assert from 'node:assert/strict';
import { emptyState, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { findCharacter, mergeCharacters, type MergeNote, type RelationReject } from '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf-verify/c2-intent/patched/src/relations.ts';
const TEXT = '二叔沈立言站在门边。二婶周岚端着茶盘出来。“二叔，”沈知秋说，“我回来了。”老许在院子里抽烟。小姑没来。';
const base = (): State => { const s = emptyState(); s.characters.push({ name: '沈知秋', traits: '侄女', status: '', firstScene: 1, lastScene: 1 }); return s; };
const run = (s: State, claims: { name: string; aliases?: string[] }[], text = TEXT, index = 2) => {
  const rejected: RelationReject[] = []; const merged: MergeNote[] = [];
  mergeCharacters(s, claims.map((c) => ({ status: '', traits: '', ...c })), text, index, rejected, merged);
  return { rejected, merged };
};
// existing test: rename 二叔 -> 沈立言
{ const s = base(); s.characters.push({ name: '二叔', traits: '父亲的弟弟', status: '在灵堂', firstScene: 1, lastScene: 1 });
  s.relations.push({ a: '二叔', b: '沈知秋', relation: '叔叔', since: 1 });
  const { merged } = run(s, [{ name: '沈立言', aliases: ['二叔'] }]);
  assert.deepEqual(merged, [{ from: '二叔', into: '沈立言' }]); assert.deepEqual(s.characters.map((c) => c.name), ['沈知秋', '沈立言']); assert.equal(s.relations[0]!.a, '沈立言'); }
// existing test: both recorded merge
{ const s = base(); s.characters.push({ name: '沈立言', traits: '管茶庄', status: '', firstScene: 3, lastScene: 3 }, { name: '二叔', traits: '父亲的弟弟', status: '生气', firstScene: 1, lastScene: 4 });
  run(s, [{ name: '沈立言', aliases: ['二叔'] }], TEXT, 5);
  const c = s.characters[1]!; assert.deepEqual([s.characters.map((c) => c.name), c.aliases, c.traits, c.firstScene, c.lastScene], [['沈知秋', '沈立言'], ['二叔'], '管茶庄；父亲的弟弟', 1, 5]); }
// existing tests: alias recording
{ const s = base(); const { rejected } = run(s, [{ name: '沈立言', aliases: ['二叔', '叔叔', '立言', '老沈', '知秋'] }]);
  assert.equal(findCharacter(s.characters, '二叔')?.name, '沈立言'); assert.deepEqual(s.characters.find((c) => c.name === '沈立言')!.aliases, ['二叔', '立言']);
  assert.deepEqual(rejected, [{ kind: '称呼', text: '沈立言：知秋', reason: '和沈知秋的名字太像，分不清是谁' }]); }
// claim scenario 1
{ const s = emptyState();
  s.characters.push({ name: '沈知秋', traits: '', status: '', firstScene: 1, lastScene: 1 }, { name: '沈若溪', aliases: ['表姐'], traits: '', status: '', firstScene: 1, lastScene: 1 }, { name: '陆衡', traits: '', status: '', firstScene: 1, lastScene: 1 });
  s.relations.push({ a: '陆衡', b: '沈若溪', relation: '未婚夫', since: 1 });
  const { merged, rejected } = run(s, [{ name: '沈知秋', aliases: ['表姐'] }], '“表姐。”沈若溪站在门口。沈知秋抬起头。', 5);
  assert.deepEqual(merged, []); assert.deepEqual(s.characters.map((c) => c.name), ['沈知秋', '沈若溪', '陆衡']); assert.equal(s.relations[0]!.b, '沈若溪');
  console.log('scenario1 rejected', JSON.stringify(rejected)); }
// claim scenario 2
{ const s = base(); s.characters.push({ name: '沈立言', aliases: ['二叔'], traits: '', status: '', firstScene: 1, lastScene: 1 });
  const { merged } = run(s, [{ name: '陆建国', aliases: ['二叔'] }], '陆衡说：“二叔陆建国今天也来了。”', 6);
  assert.deepEqual(merged, []); console.log('scenario2 chars', JSON.stringify(s.characters.map((c) => [c.name, c.aliases]))); }
console.log('all fix checks pass');
