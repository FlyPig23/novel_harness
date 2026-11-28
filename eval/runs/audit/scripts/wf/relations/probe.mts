// 不调用模型：看现在的代码怎么处理非亲属关系（盟友/敌人、关系变化、谁知道什么）
import { mergeRelations, relationItems, relationPins } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/relations.ts';
import { kinGuard, buildFamily, parseAuthored } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import { emptyState, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';

const st: State = emptyState();
const ch = (name: string) => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 });
st.characters.push(ch('林晚'), ch('周叙'), ch('陈默'), ch('沈若溪'), ch('陆衡'));
const rej: any[] = [];
const scene = (s: string) => s;

const show = (label: string) => {
  const items = relationItems(st, []);
  console.log(`-- ${label}`);
  for (const it of items) console.log('   ', it.line);
};

// 1) 盟友 → 敌人（同方向）
let text = scene('周叙和林晚结成了盟友。陈默也在。');
mergeRelations(st, [{ a: '周叙', b: '林晚', relation: '盟友', evidence: '周叙和林晚结成了盟友' }], text, 3, [], rej, kinGuard(st, []));
text = scene('林晚终于明白，周叙已经成了她的敌人。');
mergeRelations(st, [{ a: '周叙', b: '林晚', relation: '敌人', evidence: '周叙已经成了她的敌人' }], text, 7, [], rej, kinGuard(st, []));
show('同方向：盟友→敌人');

// 2) 反方向写变化：旧的那条不关
text = scene('陈默和林晚是盟友。');
mergeRelations(st, [{ a: '陈默', b: '林晚', relation: '盟友', evidence: '陈默和林晚是盟友' }], text, 4, [], rej);
text = scene('林晚把陈默当成了仇人。');
mergeRelations(st, [{ a: '林晚', b: '陈默', relation: '仇人', evidence: '林晚把陈默当成了仇人' }], text, 9, [], rej);
show('反方向写变化：陈默-林晚');

// 3) 不对称关系两个方向都记下以后，分手只关一边
text = scene('陆衡是沈若溪的未婚夫，沈若溪是陆衡的未婚妻。');
mergeRelations(st, [{ a: '陆衡', b: '沈若溪', relation: '未婚夫', evidence: '陆衡是沈若溪的未婚夫' }], text, 1, [], rej);
mergeRelations(st, [{ a: '沈若溪', b: '陆衡', relation: '未婚妻', evidence: '沈若溪是陆衡的未婚妻' }], text, 5, [], rej);
text = scene('陆衡成了沈若溪的前未婚夫。');
mergeRelations(st, [{ a: '陆衡', b: '沈若溪', relation: '前任', evidence: '陆衡成了沈若溪的前未婚夫' }], text, 12, [], rej);
show('分手后：陆衡-沈若溪');

// 4) kinGuard 对非亲属词：
const g = kinGuard(st, []);
console.log('-- kinGuard(盟友/敌人/仇人/知道秘密的人):', ['盟友', '敌人', '仇人', '知道秘密的人'].map((r) => g('周叙', '林晚', r) ?? 'undefined'));

// 5) "谁知道什么"写成关系：16 字截断、只能挂在两个人之间
text = scene('周叙是唯一知道林晚身世秘密的人。');
mergeRelations(st, [{ a: '周叙', b: '林晚', relation: '唯一知道她身世秘密并一直隐瞒不说的人', evidence: '周叙是唯一知道林晚身世秘密的人' }], text, 10, [], rej);
show('知识写成关系（截断）');

// 6) 作者写的“林晚还不知道”只是原样文本，家谱解析时直接跳过
const p = parseAuthored('周叙是林晚的表哥，林晚还不知道', st.characters);
console.log('-- parseAuthored("周叙是林晚的表哥，林晚还不知道"):', JSON.stringify(p));
const st2 = structuredClone(st);
const items2 = relationItems(st2, ['周叙是林晚的表哥，林晚还不知道']);
console.log('-- authored item line:', items2.find((i) => i.authored)?.line);
console.log('-- buildFamily viewpoint/dropped:', buildFamily(st2, ['周叙是林晚的表哥，林晚还不知道']).viewpoint, buildFamily(st2, ['周叙是林晚的表哥，林晚还不知道']).dropped.length);
console.log('-- rejected:', rej.map((r) => `${r.text}｜${r.reason}`));
console.log('-- pins for [林晚]:', relationPins(relationItems(st, []), ['林晚']).length, 'items');
