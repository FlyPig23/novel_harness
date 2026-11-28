// address.ts family-tree probes
import { buildFamily, kinGuard, parseAuthored, verdict } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import type { Character, Relation, State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';

const ch = (name: string, aliases: string[] = []): Character => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const base = [
  ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪', ['堂妹']),
  ch('沈立梅', ['小姑']), ch('韩舟'), ch('陆衡'),
];
const rel = (a: string, b: string, relation: string, since = 1): Relation => ({ a, b, relation, since });
const stateWith = (relations: Relation[], chars = base): State => ({ version: 1, scenes: [], characters: chars, hooks: [], facts: [], relations, nextHookId: 1 });
const AUTHORED = [
  '沈立山是沈知秋的父亲，十二年前出车祸去世',
  '沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲',
  '周岚是沈立言的妻子，沈若溪的母亲，沈知秋的二婶',
  '沈立梅是沈知秋的小姑，韩舟的母亲',
  '韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公',
  '陆衡是沈知秋的前男友，现在是沈若溪的未婚夫',
];
const v = (info: ReturnType<typeof buildFamily>, s: string, form: string, target: string) => verdict(s, { quote: '', at: 0, pos: 0, form, target }, info)?.claim ?? '(ok)';

console.log('=== 4. author wrote 陆衡 as an outsider; a kinship alias still puts him in the tree ===');
{
  const plain = buildFamily(stateWith([]), AUTHORED);
  console.log('no alias:   has(陆衡)=', plain.family.has('陆衡'), ' 陆衡 says 二叔:', v(plain, '陆衡', '二叔', '沈立言'), '| 陆衡 says 叔叔:', v(plain, '陆衡', '叔叔', '沈立言'));
  const chars = base.map((c) => (c.name === '陆衡' ? ch('陆衡', ['姐夫']) : c));
  const info = buildFamily(stateWith([], chars), AUTHORED);
  console.log('alias 姐夫: viewpoint=', info.viewpoint, 'has(陆衡)=', info.family.has('陆衡'), 'kin(陆衡→沈立言)=', info.family.kin('陆衡', '沈立言'), 'kin(沈知秋→陆衡)=', info.family.kin('沈知秋', '陆衡'));
  console.log('   陆衡 says 二叔:', v(info, '陆衡', '二叔', '沈立言'), '| 陆衡 says 叔叔:', v(info, '陆衡', '叔叔', '沈立言'), '| dropped:', JSON.stringify(info.dropped));
  // extracted relation for the same outsider IS ignored (as the comment says)
  const ex = buildFamily(stateWith([rel('陆衡', '沈知秋', '姐夫')]), AUTHORED);
  console.log('extracted 陆衡是沈知秋的姐夫: has(陆衡)=', ex.family.has('陆衡'));
}

console.log('\n=== 5. 小姑 recorded in the in-law sense (丈夫的妹妹) is built as 父亲的妹妹 ===');
{
  const guard = kinGuard(stateWith([]), AUTHORED);
  console.log('guard(沈立梅是周岚的小姑):', guard('沈立梅', '周岚', '小姑'));
  const info = buildFamily(stateWith([rel('沈立梅', '周岚', '小姑', 3)]), AUTHORED);
  console.log('dropped:', JSON.stringify(info.dropped), 'kin(周岚→沈立梅)=', info.family.kin('周岚', '沈立梅'), 'kin(周岚→沈立言)=', info.family.kin('周岚', '沈立言'), 'kin(沈知秋→周岚)=', info.family.kin('沈知秋', '周岚'), 'kin(沈若溪→沈知秋)', info.family.kin('沈若溪', '沈知秋'));
  console.log('describe(沈知秋→周岚)=', JSON.stringify(info.family.describeAll('沈知秋', '周岚')), 'describe(周岚→沈立言)=', JSON.stringify(info.family.describeAll('周岚', '沈立言')));
  console.log('沈知秋 says 姐 to 周岚:', v(info, '沈知秋', '姐', '周岚'), '| 韩舟 says 表姐 to 周岚:', v(info, '韩舟', '表姐', '周岚'));
  const ok = buildFamily(stateWith([]), AUTHORED);
  console.log('without it: 沈知秋 says 姐 to 周岚:', v(ok, '沈知秋', '姐', '周岚'), '| 韩舟 says 表姐 to 周岚:', v(ok, '韩舟', '表姐', '周岚'));
}

console.log('\n=== 6. parenthesis after the object is read as a statement about the subject ===');
{
  for (const l of ['周岚是沈立言（沈知秋的二叔）的妻子', '韩舟是沈立梅的儿子，沈知秋（沈立山的女儿）的表弟', '沈立梅是沈知秋的小姑，韩舟（沈若溪的表弟）的母亲']) {
    console.log(l, '=>', JSON.stringify(parseAuthored(l, base).statements));
  }
  const info = buildFamily(stateWith([]), ['沈立山是沈知秋的父亲', '沈立言是沈立山的弟弟', '周岚是沈立言（沈知秋的二叔）的妻子']);
  console.log('kin(沈知秋→周岚)=', info.family.kin('沈知秋', '周岚'), 'problem=', info.family.problem(), 'describe=', JSON.stringify(info.family.describeAll('沈知秋', '周岚')));
  console.log('沈知秋 says 二婶 to 周岚:', v(info, '沈知秋', '二婶', '周岚'));
}

console.log('\n=== 9. rank: 小 first, then a number ===');
{
  const info = buildFamily(stateWith([rel('沈立梅', '沈知秋', '三姑', 4), rel('沈立梅', '沈若溪', '二姑', 6)]), AUTHORED);
  console.log('rankOf(沈立梅)=', info.family.rankOf('沈立梅'), 'dropped=', JSON.stringify(info.dropped));
  console.log('沈知秋 says 二姑:', v(info, '沈知秋', '二姑', '沈立梅'), '| says 五姑:', v(info, '沈知秋', '五姑', '沈立梅'));
}
