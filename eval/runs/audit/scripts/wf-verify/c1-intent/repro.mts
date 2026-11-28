import { emptyState, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { applyExtract, type Extract } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { relationItems } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/relations.ts';

const ex = (a: string, b: string, relation: string, evidence: string): Extract => ({
  summary: 's', characters: [{ name: a, aliases: [], status: '', traits: '' }, { name: b, aliases: [], status: '', traits: '' }],
  newHooks: [], resolvedHooks: [], facts: [], relations: [{ a, b, relation, evidence }],
});

function run(oldRel: string, newRel: string) {
  let s: State = emptyState();
  const t2 = `周叙是林晚的${oldRel}，两个人一起去吃饭。`;
  let r = applyExtract(s, ex('周叙', '林晚', oldRel, `周叙是林晚的${oldRel}`), t2, 2, 'generated');
  s = r.next;
  const t9 = `三个月后，周叙已经是林晚的${newRel}了，林晚在街上看见他也没打招呼。`;
  r = applyExtract(s, ex('周叙', '林晚', newRel, `周叙已经是林晚的${newRel}了`), t9, 9, 'generated');
  s = r.next;
  console.log(`${oldRel} -> ${newRel}:`, JSON.stringify(s.relations.map((x) => [x.relation, x.since, x.until])),
    'rejected:', JSON.stringify(r.rejected), 'prompt:', JSON.stringify(relationItems(s, []).map((i) => i.line)));
}
for (const [o, n] of [['男友', '前男友'], ['同事', '前同事'], ['未婚夫', '前未婚夫'], ['朋友', '女朋友'], ['前男友', '男友'], ['妻子', '前妻'], ['表哥', '亲表哥'], ['男友', '未婚夫']]) run(o, n);
