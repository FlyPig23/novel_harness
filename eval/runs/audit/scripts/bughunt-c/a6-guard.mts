// kinGuard / buildFamily / verdict on small, fully consistent relation sets
import { emptyState, type Character, type Relation, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { buildFamily, kinGuard, verdict } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import { mergeRelations, type RelationReject } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/relations.ts';

const ch = (name: string, aliases: string[] = []): Character => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const rel = (a: string, b: string, relation: string, since = 1): Relation => ({ a, b, relation, since });
const names = ['沈知秋', '沈立山', '沈立言', '周岚', '沈若溪', '沈立梅', '韩舟', '韩建', '韩建国', '沈若川', '沈知远', '许曼'];
const stateWith = (relations: Relation[], chars = names.map((n) => ch(n))): State => ({ version: 1, scenes: [], characters: chars, hooks: [], facts: [], relations, nextHookId: 1 });
const v = (info: ReturnType<typeof buildFamily>, s: string, form: string, target: string) => verdict(s, { quote: '', at: 0, pos: 0, form, target }, info)?.claim ?? '(ok)';

console.log('=== A. a TRUE relation is refused when a parent\'s sex is not known yet ===');
{
  const st = stateWith([rel('韩舟', '沈立梅', '儿子', 2), rel('沈立山', '沈立梅', '哥哥', 3)]);
  const guard = kinGuard(st, []);
  console.log('guard(沈立山是韩舟的舅舅) =', guard('沈立山', '韩舟', '舅舅'));
  // same facts, but the mother is stated as 母亲 (sex known): accepted
  const guard2 = kinGuard(stateWith([rel('沈立梅', '韩舟', '母亲', 2), rel('沈立山', '沈立梅', '哥哥', 3)]), []);
  console.log('control (沈立梅是韩舟的母亲): guard(沈立山是韩舟的舅舅) =', guard2('沈立山', '韩舟', '舅舅'));
  // through the real merge path
  const s2 = stateWith([rel('韩舟', '沈立梅', '儿子', 2), rel('沈立山', '沈立梅', '哥哥', 3)]);
  const text = '韩舟进了门，沈立梅还在厨房。“舅舅。”韩舟叫了一声。沈立山是韩舟的舅舅，这些年一直照看着他。';
  const rejected: RelationReject[] = [];
  mergeRelations(s2, [{ a: '沈立山', b: '韩舟', relation: '舅舅', evidence: '沈立山是韩舟的舅舅' }], text, 6, [], rejected, kinGuard(s2, []));
  console.log('mergeRelations: recorded =', s2.relations.length === 3, 'rejected =', JSON.stringify(rejected));
  const g3 = kinGuard(stateWith([rel('沈若川', '沈立言', '儿子', 2), rel('沈立梅', '沈立言', '妹妹', 3)]), []);
  console.log('guard(沈立梅是沈若川的姑姑) =', g3('沈立梅', '沈若川', '姑姑'));
  const g4 = kinGuard(stateWith([rel('沈知秋', '沈立山', '女儿', 2), rel('沈立言', '沈立山', '弟弟', 3)]), []);
  console.log('guard(沈立言是沈知秋的叔叔) =', g4('沈立言', '沈知秋', '叔叔'), '| guard(沈立言是沈知秋的二叔) =', kinGuard(stateWith([rel('沈知秋', '沈立山', '女儿', 2), rel('沈立言', '沈立山', '弟弟', 3)]), [])('沈立言', '沈知秋', '二叔'));
}

console.log('\n=== B. a cousin known only as 表弟 is treated as an outsider ===');
{
  const info = buildFamily(stateWith([rel('沈立言', '沈知秋', '二叔'), rel('韩舟', '沈知秋', '表弟', 2)]), []);
  console.log('has(韩舟) =', info.family.has('韩舟'), '| 韩舟 says 二舅 to 沈立言:', v(info, '韩舟', '二舅', '沈立言'), '| 韩舟 says 二叔:', v(info, '韩舟', '二叔', '沈立言'));
  const info2 = buildFamily(stateWith([rel('沈立言', '沈知秋', '二叔'), rel('沈知秋', '周岚', '侄女', 2)]), []);
  console.log('has(周岚) =', info2.family.has('周岚'), '| 周岚 says 二哥 to 沈立言:', v(info2, '周岚', '二哥', '沈立言'));
}

console.log('\n=== C. the two parents of one child are not taken to be a couple; mother\'s husband is not the father ===');
{
  const a = buildFamily(stateWith([rel('周岚', '沈若川', '母亲'), rel('沈知远', '沈若川', '堂哥', 2)]), []);
  console.log('kin(沈知远→周岚) =', a.family.kin('沈知远', '周岚'), '| 沈知远 says 婶婶 to 周岚:', v(a, '沈知远', '婶婶', '周岚'));
  const b = buildFamily(stateWith([]), ['沈立梅是韩舟的母亲', '韩建是沈立梅的丈夫', '韩建国是韩建的哥哥']);
  console.log('kin(韩舟→韩建国) =', b.family.kin('韩舟', '韩建国'), '| 韩舟 says 大伯 to 韩建国:', v(b, '韩舟', '大伯', '韩建国'), '| says 伯伯:', v(b, '韩舟', '伯伯', '韩建国'));
  const c = buildFamily(stateWith([]), ['沈立言是沈若溪的父亲', '周岚是沈若溪的母亲', '沈立言是沈知秋的二叔']);
  console.log('kin(沈知秋→周岚) =', c.family.kin('沈知秋', '周岚'), '| 沈知秋 says 二婶 to 周岚:', v(c, '沈知秋', '二婶', '周岚'), '| says 婶婶:', v(c, '沈知秋', '婶婶', '周岚'));
  const d = buildFamily(stateWith([]), ['许曼是沈知秋的母亲', '许曼是沈立梅的嫂子']);
  console.log('kin(沈知秋→沈立梅) =', d.family.kin('沈知秋', '沈立梅'), '| 沈知秋 says 姑姑 to 沈立梅:', v(d, '沈知秋', '姑姑', '沈立梅'));
}
