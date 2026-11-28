import { kinGuard, buildFamily } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import { mergeRelations } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/relations.ts';

const ch = (name: string, aliases: string[] = []) => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const rel = (a: string, b: string, relation: string, since = 1) => ({ a, b, relation, since });
const st = (relations: any[], chars: any[]) => ({ version: 1 as const, scenes: [], characters: chars, hooks: [], facts: [], relations, nextHookId: 1 });

const plain = [ch('韩舟'), ch('沈立梅'), ch('沈立山'), ch('沈知秋'), ch('沈立言')];

function show(label: string, s: any, authored: string[], a: string, b: string, r: string) {
  const g = kinGuard(s, authored);
  console.log(label, '=>', g(a, b, r) ?? 'ACCEPTED');
}

// Scenario 1
show('S1 son-form, no aliases', st([rel('韩舟','沈立梅','儿子'), rel('沈立山','沈立梅','哥哥')], plain), [], '沈立山','韩舟','舅舅');
show('S1 mother-form', st([rel('沈立梅','韩舟','母亲'), rel('沈立山','沈立梅','哥哥')], plain), [], '沈立山','韩舟','舅舅');
// S2
show('S2 daughter-form', st([rel('沈知秋','沈立山','女儿'), rel('沈立言','沈立山','弟弟')], plain), [], '沈立言','沈知秋','二叔');
show('S2 father-form', st([rel('沈立山','沈知秋','父亲'), rel('沈立言','沈立山','弟弟')], plain), [], '沈立言','沈知秋','二叔');
// With aliases giving sex via viewpoint
const withAlias = [ch('韩舟'), ch('沈立梅', ['小姑']), ch('沈立山'), ch('沈知秋'), ch('沈立言', ['二叔']), ch('沈若溪', ['堂妹'])];
show('S1 with viewpoint aliases', st([rel('沈立梅','沈知秋','小姑'), rel('沈若溪','沈知秋','堂妹'), rel('韩舟','沈立梅','儿子'), rel('沈立山','沈立梅','哥哥')], withAlias), [], '沈立山','韩舟','舅舅');
// Sex from another relation: 沈立梅是某人的妻子
show('S1 + 沈立梅 wife', st([rel('韩舟','沈立梅','儿子'), rel('沈立山','沈立梅','哥哥'), rel('沈立梅','韩某','妻子')], [...plain, ch('韩某')]), [], '沈立山','韩舟','舅舅');
// Sex known by 沈立梅是沈立山的妹妹 instead of 沈立山是沈立梅的哥哥
show('S1 妹妹 form', st([rel('韩舟','沈立梅','儿子'), rel('沈立梅','沈立山','妹妹')], plain), [], '沈立山','韩舟','舅舅');
// authored relations.md case
show('S1 authored', st([], plain), ['韩舟是沈立梅的儿子', '沈立山是沈立梅的哥哥'], '沈立山','韩舟','舅舅');
// buildFamily: does it also drop at load time?
const info = buildFamily(st([rel('韩舟','沈立梅','儿子'), rel('沈立山','沈立梅','哥哥'), rel('沈立山','韩舟','舅舅', 3)], plain), []);
console.log('buildFamily dropped:', JSON.stringify(info.dropped));
console.log('kin 韩舟->沈立山', info.family.kin('韩舟','沈立山'));
// After later sex info arrives: does it self-heal? Add 沈立梅是韩舟的母亲 later
const info2 = buildFamily(st([rel('韩舟','沈立梅','儿子'), rel('沈立山','沈立梅','哥哥'), rel('沈立山','韩舟','舅舅', 3), rel('沈立梅','韩舟','母亲', 4)], plain), []);
console.log('buildFamily2 dropped:', JSON.stringify(info2.dropped));
// mergeRelations path
const s3: any = st([rel('韩舟','沈立梅','儿子'), rel('沈立山','沈立梅','哥哥')], plain);
const rejected: any[] = [];
const scene = '沈立山看着韩舟。“舅舅。”韩舟喊了一声。';
mergeRelations(s3, [{ a: '沈立山', b: '韩舟', relation: '舅舅', evidence: '“舅舅。”韩舟喊了一声' } as any], scene, 3, [], rejected, kinGuard(s3, []));
console.log('merge rejected:', JSON.stringify(rejected), 'relations now', s3.relations.length);
