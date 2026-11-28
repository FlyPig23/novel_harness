import { kinGuard, buildFamily } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
const ch = (name: string, aliases: string[] = []) => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const characters = ['沈知秋','沈立山','沈立言','沈立梅','韩舟','沈若溪','周岚'].map((n) => ch(n));
const rel = (a: string, b: string, relation: string, since = 1) => ({ a, b, relation, since });
const st = (relations: any[]) => ({ version: 1, scenes: [], characters, hooks: [], facts: [], relations, nextHookId: 1 }) as any;

// A1: 韩舟是沈立梅的儿子 + 沈立山是沈立梅的哥哥 → 沈立山是韩舟的舅舅
let g = kinGuard(st([rel('韩舟','沈立梅','儿子'), rel('沈立山','沈立梅','哥哥')]), []);
console.log('A1 舅舅:', g('沈立山','韩舟','舅舅'));
g = kinGuard(st([rel('韩舟','沈立梅','儿子'), rel('沈立山','沈立梅','哥哥')]), []);
console.log('A1 伯伯 (should be rejected? 沈立梅 could be father):', g('沈立山','韩舟','伯伯'));
// A1 phrased as 母亲
g = kinGuard(st([rel('沈立梅','韩舟','母亲'), rel('沈立山','沈立梅','哥哥')]), []);
console.log('A1 母亲 form, 舅舅:', g('沈立山','韩舟','舅舅'));
// A2: 沈知秋是沈立山的女儿 + 沈立言是沈立山的弟弟 → 沈立言是沈知秋的二叔
g = kinGuard(st([rel('沈知秋','沈立山','女儿'), rel('沈立言','沈立山','弟弟')]), []);
console.log('A2 二叔:', g('沈立言','沈知秋','二叔'));
g = kinGuard(st([rel('沈立山','沈知秋','父亲'), rel('沈立言','沈立山','弟弟')]), []);
console.log('A2 父亲 form 二叔:', g('沈立言','沈知秋','二叔'));
// Authored path
g = kinGuard(st([]), ['韩舟是沈立梅的儿子', '沈立山是沈立梅的哥哥']);
console.log('A3 authored, 舅舅:', g('沈立山','韩舟','舅舅'));
// buildFamily drop path
const info = buildFamily(st([rel('韩舟','沈立梅','儿子'), rel('沈立山','沈立梅','哥哥'), rel('沈立山','韩舟','舅舅', 2)]), []);
console.log('A4 buildFamily dropped:', JSON.stringify(info.dropped));
// Is guard saying the same if 沈立梅 is sexed by another statement?
g = kinGuard(st([rel('韩舟','沈立梅','儿子'), rel('沈立山','沈立梅','哥哥'), rel('沈立梅','沈知秋','小姑')]), []);
console.log('A5 sexed via 小姑, 舅舅:', g('沈立山','韩舟','舅舅'));
// 外公 path also
g = kinGuard(st([rel('韩舟','沈立梅','儿子')]), []);
console.log('A6 外婆 then?:', g('周岚','韩舟','外婆'));
g = kinGuard(st([rel('韩舟','沈立梅','儿子'), rel('沈立山','沈立梅','哥哥')]), []);
console.log('A7 两句一起 母亲+舅舅? :', g('沈立梅','韩舟','母亲'), '| then 舅舅:', g('沈立山','韩舟','舅舅'));
