import { emptyState, type State } from '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf-verify/c2-impact/copy/src/book.ts';
import { applyExtract, type Extract } from '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf-verify/c2-impact/copy/src/pipeline.ts';

const ex = (characters: Extract['characters'], relations: Extract['relations'] = []): Extract => ({
  summary: '一场', characters, newHooks: [], resolvedHooks: [], facts: [], relations,
});
const ch = (name: string, aliases: string[] = [], traits = '') => ({ name, aliases, status: '在场', traits });
const show = (label: string, s: State, merged: unknown, rejected: unknown) => {
  console.log(`--- ${label}`);
  for (const c of s.characters) console.log('  人物', c.name, JSON.stringify(c.aliases ?? []), c.traits, `${c.firstScene}-${c.lastScene}`);
  for (const r of s.relations) console.log('  关系', `${r.a}是${r.b}的${r.relation}`, r.until ? `until ${r.until}` : '');
  console.log('  merged', JSON.stringify(merged));
  console.log('  rejected', JSON.stringify(rejected));
};

// ===== Scenario A: 韩舟 has two 表姐 (沈若溪 and 沈知秋), common family-novel setup =====
{
  let s = emptyState();
  // scene 1: 韩舟 + 沈若溪 (first appearance, 表姐 recorded because first appearance)
  const t1 = '韩舟推开门。“表姐，”韩舟说，“你回来了。”沈若溪放下行李。陆衡是沈若溪的未婚夫，跟在后面。';
  let r = applyExtract(s, ex([ch('韩舟', [], '大学生'), ch('沈若溪', ['表姐'], '韩舟的表姐'), ch('陆衡', [], '沈若溪的未婚夫')],
    [{ a: '陆衡', b: '沈若溪', relation: '未婚夫', evidence: '陆衡是沈若溪的未婚夫' }]), t1, 1, 'generated');
  s = r.next; show('A scene1', s, r.merged, r.rejected);
  // scene 2: 沈知秋 first appearance, also called 表姐 by 韩舟 (the other cousin)
  const t2 = '沈知秋从楼上下来。“大表姐！”韩舟喊。“表姐，你也在。”沈知秋笑了笑。';
  r = applyExtract(s, ex([ch('韩舟'), ch('沈知秋', ['表姐'], '韩舟的大表姐')]), t2, 2, 'generated');
  s = r.next; show('A scene2 (new 沈知秋 with alias 表姐)', s, r.merged, r.rejected);
}

// ===== Scenario A2: 沈知秋 already known, later called 表姐 =====
{
  let s = emptyState();
  const t1 = '韩舟推开门。“表姐，”韩舟说，“你回来了。”沈若溪放下行李。陆衡是沈若溪的未婚夫，跟在后面。沈知秋在厨房。';
  let r = applyExtract(s, ex([ch('韩舟', [], '大学生'), ch('沈若溪', ['表姐'], '韩舟的表姐'), ch('陆衡', [], '未婚夫'), ch('沈知秋', [], '厨师')],
    [{ a: '陆衡', b: '沈若溪', relation: '未婚夫', evidence: '陆衡是沈若溪的未婚夫' }]), t1, 1, 'generated');
  s = r.next;
  const t5 = '沈知秋端着汤出来。“表姐，我来。”韩舟接过碗。';
  r = applyExtract(s, ex([ch('韩舟'), ch('沈知秋', ['表姐'])]), t5, 5, 'generated');
  s = r.next; show('A2 scene5 (existing 沈知秋 alias 表姐)', s, r.merged, r.rejected);
}

// ===== Scenario B: 二叔 used by two families =====
{
  let s = emptyState();
  const t1 = '二叔沈立言站在门边。沈知秋叫了一声二叔。';
  let r = applyExtract(s, ex([ch('沈知秋', [], '侄女'), ch('沈立言', ['二叔'], '父亲的弟弟')]), t1, 1, 'generated');
  s = r.next;
  s.relations.push({ a: '沈立言', b: '沈知秋', relation: '叔叔', since: 1 });
  const t7 = '陆衡的二叔陆建国来了。“二叔。”陆衡站起来。';
  r = applyExtract(s, ex([ch('陆衡', [], '律师'), ch('陆建国', ['二叔'], '陆衡的二叔')]), t7, 7, 'generated');
  s = r.next; show('B scene7 (new 陆建国 alias 二叔)', s, r.merged, r.rejected);
}

// ===== Scenario C: 女儿 (neither GENERIC nor KINSHIP) =====
{
  let s = emptyState();
  const t1 = '周岚的女儿沈若溪今年十七。“女儿，过来。”周岚说。';
  let r = applyExtract(s, ex([ch('周岚', [], '母亲'), ch('沈若溪', ['女儿'], '周岚的女儿')]), t1, 1, 'generated');
  s = r.next;
  const t3 = '许医生的女儿林晓在病房外。“女儿啊，”许医生说。';
  r = applyExtract(s, ex([ch('许医生', [], '医生'), ch('林晓', ['女儿'], '许医生的女儿')]), t3, 3, 'generated');
  s = r.next; show('C scene3 (林晓 alias 女儿)', s, r.merged, r.rejected);
}

// ===== Control: same scene, model does NOT list the kin alias on 2nd char =====
{
  let s = emptyState();
  const t1 = '韩舟推开门。“表姐，”韩舟说。沈若溪放下行李。';
  let r = applyExtract(s, ex([ch('韩舟'), ch('沈若溪', ['表姐'])]), t1, 1, 'generated');
  s = r.next;
  const t2 = '沈知秋从楼上下来。“表姐。”韩舟喊。';
  r = applyExtract(s, ex([ch('韩舟'), ch('沈知秋', [])]), t2, 2, 'generated');
  s = r.next; show('Control (no alias listed)', s, r.merged, r.rejected);
}
