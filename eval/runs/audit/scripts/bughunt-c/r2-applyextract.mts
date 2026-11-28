// The same relations.ts defects through the real entry point pipeline.applyExtract (pure function, no model).
import { emptyState, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { applyExtract, type Extract } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { relationItems } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/relations.ts';

const ex = (p: Partial<Extract>): Extract => ({ summary: '一场戏。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [], ...p });
const who = (name: string, aliases: string[] = []) => ({ name, aliases, status: '', traits: '' });

console.log('=== 1. 男友 → 前男友 ===');
{
  let s: State = emptyState();
  const t2 = '周叙把伞递给林晚。周叙是林晚的男友，两个人在青石湾住了三年。';
  s = applyExtract(s, ex({ characters: [who('周叙'), who('林晚')], relations: [{ a: '周叙', b: '林晚', relation: '男友', evidence: '周叙是林晚的男友' }] }), t2, 2, 'generated').next;
  const t9 = '林晚把钥匙放在桌上。从这天起，周叙成了林晚的前男友，她搬回了母亲家。';
  const r = applyExtract(s, ex({ characters: [who('周叙'), who('林晚')], relations: [{ a: '周叙', b: '林晚', relation: '前男友', evidence: '周叙成了林晚的前男友' }] }), t9, 9, 'generated');
  console.log('relations after scene 9:', JSON.stringify(r.next.relations));
  console.log('rejected:', JSON.stringify(r.rejected));
  console.log('prompt line:', relationItems(r.next, []).map((i) => i.line).join(' | '));
}

console.log('\n=== 2. 表姐 is recorded for 沈若溪 when she first appears; later 韩舟 calls 沈知秋 表姐 too ===');
{
  let s: State = emptyState();
  s = applyExtract(s, ex({ characters: [who('沈知秋'), who('韩舟')] }), '沈知秋推开门，韩舟跟在后面。', 1, 'generated').next;
  const t2 = '“表姐！”韩舟朝楼上喊。沈若溪探出头来。陆衡是沈若溪的未婚夫，这时也在楼上。';
  s = applyExtract(s, ex({ characters: [who('沈若溪', ['表姐']), who('韩舟'), who('陆衡')], relations: [{ a: '陆衡', b: '沈若溪', relation: '未婚夫', evidence: '陆衡是沈若溪的未婚夫' }] }), t2, 2, 'generated').next;
  console.log('after scene 2:', JSON.stringify(s.characters.map((c) => [c.name, c.aliases ?? []])), JSON.stringify(s.relations.map((r) => `${r.a}是${r.b}的${r.relation}`)));
  const t5 = '“表姐。”韩舟站在书房门口。沈知秋抬起头，没有说话。';
  const r = applyExtract(s, ex({ characters: [who('沈知秋', ['表姐']), who('韩舟')] }), t5, 5, 'generated');
  console.log('after scene 5:', JSON.stringify(r.next.characters.map((c) => [c.name, c.aliases ?? []])), JSON.stringify(r.next.relations.map((x) => `${x.a}是${x.b}的${x.relation}`)));
  console.log('merged:', JSON.stringify(r.merged), 'rejected:', JSON.stringify(r.rejected));
}
