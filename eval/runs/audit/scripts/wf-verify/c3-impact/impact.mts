import { kinGuard, buildFamily, verdict } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';

const ch = (name: string, aliases: string[] = []) => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const rel = (a: string, b: string, relation: string, since = 1) => ({ a, b, relation, since });
const st = (relations: any[], chars: any[]) => ({ version: 1 as const, scenes: [], characters: chars, hooks: [], facts: [], relations, nextHookId: 1 });
const plain = [ch('韩舟'), ch('沈立梅'), ch('沈立山'), ch('沈知秋'), ch('沈立言'), ch('韩某')];
const v = (info: any, s: string, form: string, target: string) => verdict(s, { quote: '', at: 0, pos: 0, form, target }, info)?.claim ?? 'ok';

// A: extracted only (sex unknown), 舅舅 rejected -> family as-is
const a = buildFamily(st([rel('韩舟','沈立梅','儿子'), rel('沈立山','沈立梅','哥哥')], plain), []);
console.log('A family problem:', (a.family as any).problem());
console.log('A 韩舟->沈立山 二伯:', v(a,'韩舟','二伯','沈立山'), '| 舅舅:', v(a,'韩舟','舅舅','沈立山'), '| 爸:', v(a,'韩舟','爸','沈立山'));
console.log('A describeAll', JSON.stringify(a.family.describeAll('韩舟','沈立山')));

// B: hypothetical correct family (mother form) -> what the check would do if 舅舅 had been accepted properly
const b = buildFamily(st([rel('沈立梅','韩舟','母亲'), rel('沈立山','沈立梅','哥哥')], plain), []);
console.log('B 韩舟->沈立山 二伯:', v(b,'韩舟','二伯','沈立山'), '| 舅舅:', v(b,'韩舟','舅舅','沈立山'));

// C: author writes all three true lines in relations.md
const auth = ['韩舟是沈立梅的儿子', '沈立山是沈立梅的哥哥', '沈立山是韩舟的舅舅'];
const c = buildFamily(st([], plain), auth);
console.log('C family problem:', (c.family as any).problem());
console.log('C 韩舟->沈立山 二伯:', v(c,'韩舟','二伯','沈立山'), '| 舅舅:', v(c,'韩舟','舅舅','沈立山'), '| 妈->沈立梅:', v(c,'韩舟','妈','沈立梅'));
const gc = kinGuard(st([], plain), auth);
console.log('C guard wrong claim 韩舟是沈立山的儿子:', gc('韩舟','沈立山','儿子') ?? 'ACCEPTED');
// control: same wrong claim with mother-form authored
const gd = kinGuard(st([], plain), ['沈立梅是韩舟的母亲', '沈立山是沈立梅的哥哥', '沈立山是韩舟的舅舅']);
console.log('D guard wrong claim 韩舟是沈立山的儿子:', gd('韩舟','沈立山','儿子') ?? 'ACCEPTED');
