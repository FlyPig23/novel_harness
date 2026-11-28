// relations.ts probes: relation changes swallowed by the "one contains the other" rule; alias collisions merging people
import { emptyState, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { mergeCharacters, mergeRelations, relationItems, type MergeNote, type RelationReject } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/relations.ts';

const ch = (name: string, aliases: string[] = []) => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });

console.log('=== A. 男友 -> 前男友 / 同事 -> 前同事 / 朋友 -> 女朋友 ===');
for (const [before, after] of [['男友', '前男友'], ['前男友', '男友'], ['同事', '前同事'], ['朋友', '女朋友'], ['未婚夫', '前未婚夫'], ['妻子', '前妻'], ['表哥', '前男友']]) {
  const s: State = emptyState();
  s.characters.push(ch('周叙'), ch('林晚'));
  const text2 = `周叙是林晚的${before}，两个人住在一起。`;
  const text9 = `那天以后，周叙成了林晚的${after}，两个人再没见过面。`;
  const rej: RelationReject[] = [];
  mergeRelations(s, [{ a: '周叙', b: '林晚', relation: before, evidence: `周叙是林晚的${before}` }], text2, 2, [], rej);
  mergeRelations(s, [{ a: '周叙', b: '林晚', relation: after, evidence: `周叙成了林晚的${after}` }], text9, 9, [], rej);
  console.log(`${before} -> ${after}:`, JSON.stringify(s.relations.map((r) => [r.relation, r.since, r.until ?? null])), 'prompt:', relationItems(s, []).map((i) => i.line).join(' | '), 'rejected:', rej.length);
}

console.log('\n=== B. later kinship alias that already belongs to someone else merges two known characters ===');
{
  const s: State = emptyState();
  s.characters.push(ch('韩舟'), ch('沈知秋'), ch('沈若溪', ['表姐']));   // 沈若溪第一次出场时韩舟叫她“表姐”，照规则记下
  s.relations.push({ a: '沈若溪', b: '沈知秋', relation: '堂妹', since: 1 }, { a: '陆衡', b: '沈若溪', relation: '未婚夫', since: 2 });
  const rej: RelationReject[] = []; const merged: MergeNote[] = [];
  const text = '“表姐。”韩舟站在门口。沈知秋抬起头，没有说话。';
  mergeCharacters(s, [{ name: '沈知秋', aliases: ['表姐'], status: '在书房', traits: '' }], text, 5, rej, merged);
  console.log('characters:', JSON.stringify(s.characters.map((c) => [c.name, c.aliases ?? []])));
  console.log('merged:', JSON.stringify(merged), 'rejected:', JSON.stringify(rej));
  console.log('relations:', JSON.stringify(s.relations));
}

console.log('\n=== C. new character whose kinship alias equals a known person\'s alias renames the known person ===');
{
  const s: State = emptyState();
  s.characters.push(ch('沈知秋'), { ...ch('沈立言', ['二叔']), traits: '沈知秋的二叔，管茶庄' });
  s.relations.push({ a: '沈立言', b: '沈知秋', relation: '二叔', since: 1 });
  const rej: RelationReject[] = []; const merged: MergeNote[] = [];
  const text = '陆衡把车停在巷口。“二叔，”他冲屋里喊，“我回来了。”陆建国从里屋出来，手里还拿着报纸。';
  mergeCharacters(s, [{ name: '陆建国', aliases: ['二叔'], status: '在家', traits: '陆衡的二叔' }], text, 7, rej, merged);
  console.log('characters:', JSON.stringify(s.characters));
  console.log('merged:', JSON.stringify(merged), 'rejected:', JSON.stringify(rej));
  console.log('relations:', JSON.stringify(s.relations));
}

console.log('\n=== D. 儿子/女儿/丈夫/妻子 are not caught by KINSHIP nor GENERIC ===');
{
  const s: State = emptyState();
  s.characters.push(ch('沈知秋'), ch('沈若溪'), ch('周岚'), ch('沈立山'));
  const rej: RelationReject[] = []; const merged: MergeNote[] = [];
  mergeCharacters(s, [{ name: '沈若溪', aliases: ['女儿', '堂妹'], status: '', traits: '' }], '周岚拉住女儿。沈若溪没有回头。堂妹走了。', 5, rej, merged);
  console.log('after scene 5:', JSON.stringify(s.characters.map((c) => [c.name, c.aliases ?? []])), 'rejected:', JSON.stringify(rej.map((r) => r.text)));
  mergeCharacters(s, [{ name: '沈知秋', aliases: ['女儿'], status: '', traits: '' }], '沈立山的女儿沈知秋那年才十岁。', 6, rej, merged);
  console.log('after scene 6:', JSON.stringify(s.characters.map((c) => [c.name, c.aliases ?? []])), 'merged:', JSON.stringify(merged));
}
