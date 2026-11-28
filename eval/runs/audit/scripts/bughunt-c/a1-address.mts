// address.ts probes with the fixtures from test/address.test.ts
import { buildFamily, findCandidates, kinGuard, parseAuthored, parseTerm, verdict } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import type { Character, Relation, State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';

const ch = (name: string, aliases: string[] = []): Character => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const characters = [
  ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪', ['堂妹']),
  ch('沈立梅', ['小姑']), ch('韩舟'), ch('陆衡'),
];
const rel = (a: string, b: string, relation: string, since = 1): Relation => ({ a, b, relation, since });
const stateWith = (relations: Relation[], chars = characters): State => ({ version: 1, scenes: [], characters: chars, hooks: [], facts: [], relations, nextHookId: 1 });
const AUTHORED = [
  '沈立山是沈知秋的父亲，十二年前出车祸去世',
  '沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲',
  '周岚是沈立言的妻子，沈若溪的母亲，沈知秋的二婶',
  '沈立梅是沈知秋的小姑，韩舟的母亲',
  '韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公',
  '陆衡是沈知秋的前男友，现在是沈若溪的未婚夫',
  '林青（青姨）不是沈家的亲戚，把沈知秋带大',
];
const info = buildFamily(stateWith([rel('沈立梅', '沈立言', '妹妹')]), AUTHORED);
const state = stateWith([]);
const cand = (scene: string) => findCandidates(scene, state, info);
const show = (scene: string, speakers: string[] = []) => {
  const cs = cand(scene);
  console.log(scene, '=>', JSON.stringify(cs.map((c) => ({ form: c.form, target: c.target, pos: c.pos }))));
  for (const s of speakers) for (const c of cs) if (c.target) console.log('    ', s, '->', verdict(s, c, info)?.claim ?? '(ok)');
};

console.log('=== 1. known alias matched inside a longer ordinary word (no STOP_AFTER on known forms) ===');
show('“那个小姑娘是谁？”', ['韩舟', '沈知秋']);
show('“二叔公昨天来过。”', ['沈若溪']);
show('“堂妹夫也来了。”', ['韩舟']);
show('“那姑娘是谁？”');

console.log('\n=== 2. somebody else\'s relative introduced by a name, not a pronoun ===');
show('“知秋的二叔昨天来过。”', ['韩舟', '沈若溪']);
show('“知秋姐的二叔不就是我二舅吗？”', ['韩舟']);
show('“你二叔昨天来过。”', ['韩舟']);
show('“她二叔昨天来过。”', ['韩舟']);

console.log('\n=== 3. single-character bare terms inside ordinary words ===');
for (const s of ['“姑且信你一次。”', '“那个帅哥是谁？”', '“伯爵府的人来了。”', '“笼子里养了一只八哥。”', '“他是富家子弟。”', '“表姐夫也来了。”', '“这是在姑息他。”', '“她以前是空姐。”', '“从小哥哥就疼我。”', '“从小姐姐就让着我。”', '“七大姑八大姨都来了。”', '“哥儿几个喝一杯。”', '“去墨西哥的船票。”', '“请了个月嫂。”', '“舅公来过。”', '“叔公来过。”', '“姨太太不让进门。”']) show(s);

console.log('\n=== 8. corrections ===');
show('“二叔，我是说，这件事不能再拖了。”', ['沈若溪']);
show('“二叔我是说过他的。”', ['沈若溪']);
show('“二叔……老爷子叫你过去。”', ['沈若溪']);
show('“二叔……三叔他们呢？”', ['沈若溪']);
show('“二叔——”\n“不是这样的！”沈知秋打断她。', ['沈若溪']);
show('“叔叔……伯伯好。”');
console.log(parseTerm('大丈夫'), parseTerm('老爷'), parseTerm('大爷'), parseTerm('大妈'), parseTerm('小妈'));
