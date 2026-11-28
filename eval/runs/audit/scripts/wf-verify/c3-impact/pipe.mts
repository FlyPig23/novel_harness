import { applyExtract } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { buildFamily, verdict } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
const ch = (name: string) => ({ name, traits: '', status: '' });
let state: any = { version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 };
const ex = (chars: string[], relations: any[]) => ({ summary: 's', characters: chars.map(ch), newHooks: [], resolvedHooks: [], facts: [], relations });
const s1 = '沈立梅牵着儿子韩舟进了门。她的哥哥沈立山迎出来。沈立山是沈立梅的哥哥。';
let r = applyExtract(state, ex(['沈立梅','韩舟','沈立山'], [
  { a: '韩舟', b: '沈立梅', relation: '儿子', evidence: '沈立梅牵着儿子韩舟进了门' },
  { a: '沈立山', b: '沈立梅', relation: '哥哥', evidence: '她的哥哥沈立山迎出来' },
]) as any, s1, 1, 'generated', undefined, { authored: [] });
console.log('scene1 rejected', JSON.stringify(r.rejected));
state = r.next;
const s2 = '韩舟的舅舅沈立山给他倒了杯茶。';
r = applyExtract(state, ex(['韩舟','沈立山'], [{ a: '沈立山', b: '韩舟', relation: '舅舅', evidence: '韩舟的舅舅沈立山给他倒了杯茶' }]) as any, s2, 2, 'generated', undefined, { authored: [] });
console.log('scene2 rejected', JSON.stringify(r.rejected));
state = r.next;
console.log('relations saved', state.relations.map((x: any) => `${x.a}是${x.b}的${x.relation}`));

// Chain for authored-all-three case: wrong extraction slips past guard, then check gives wrong correction
const auth = ['韩舟是沈立梅的儿子', '沈立山是沈立梅的哥哥', '沈立山是韩舟的舅舅'];
let st2: any = { version: 1, scenes: [], characters: ['沈立梅','韩舟','沈立山'].map((n) => ({ ...ch(n), firstScene: 1, lastScene: 1 })), hooks: [], facts: [], relations: [], nextHookId: 1 };
const s3 = '韩舟是沈立山的儿子，他从小跟着沈立山长大。';
const r3 = applyExtract(st2, ex(['韩舟','沈立山'], [{ a: '韩舟', b: '沈立山', relation: '儿子', evidence: '韩舟是沈立山的儿子' }]) as any, s3, 3, 'generated', undefined, { authored: auth });
console.log('authored case wrong claim rejected?', JSON.stringify(r3.rejected), 'saved', r3.next.relations.map((x: any) => `${x.a}是${x.b}的${x.relation}`));
const info = buildFamily(r3.next, auth);
console.log('then 韩舟 says 舅舅 to 沈立山:', verdict('韩舟', { quote: '', at: 0, pos: 0, form: '舅舅', target: '沈立山' }, info)?.claim ?? 'ok');
const auth2 = ['沈立梅是韩舟的母亲', '沈立山是沈立梅的哥哥', '沈立山是韩舟的舅舅'];
const r4 = applyExtract(st2, ex(['韩舟','沈立山'], [{ a: '韩舟', b: '沈立山', relation: '儿子', evidence: '韩舟是沈立山的儿子' }]) as any, s3, 3, 'generated', undefined, { authored: auth2 });
console.log('mother-form authored: wrong claim rejected?', JSON.stringify(r4.rejected));
