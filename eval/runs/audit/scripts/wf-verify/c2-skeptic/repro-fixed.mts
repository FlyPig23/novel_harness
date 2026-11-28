import { applyExtract, type Extract } from '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf-verify/c2-skeptic/proj/src/pipeline.ts';
import { emptyState, type State, type Character } from '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf-verify/c2-skeptic/proj/src/book.ts';

const P = '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf-verify/c2-skeptic/proj/src/pipeline.ts';
void P;
const ch = (name: string, aliases?: string[], firstScene = 1, traits = ''): Character =>
  ({ name, ...(aliases ? { aliases } : {}), traits, status: '', firstScene, lastScene: firstScene });
const ex = (characters: { name: string; aliases?: string[] }[], relations: Extract['relations'] = []): Extract => ({
  summary: '一场戏', characters: characters.map((c) => ({ aliases: [], status: '', traits: '', ...c })),
  newHooks: [], resolvedHooks: [], facts: [], relations,
});
const show = (label: string, s: State, r: { next: State; rejected: any[]; merged: any[] }) => {
  console.log(`\n=== ${label} ===`);
  console.log('before chars:', s.characters.map((c) => `${c.name}[${(c.aliases ?? []).join(',')}]`).join(' '));
  console.log('before rels :', s.relations.map((x) => `${x.a}是${x.b}的${x.relation}`).join(' | '));
  console.log('after chars :', r.next.characters.map((c) => `${c.name}[${(c.aliases ?? []).join(',')}]`).join(' '));
  console.log('after rels  :', r.next.relations.map((x) => `${x.a}是${x.b}的${x.relation}${x.until ? `(until ${x.until})` : ''}`).join(' | '));
  console.log('merged      :', JSON.stringify(r.merged));
  console.log('rejected    :', JSON.stringify(r.rejected.filter((x) => x.kind !== '摘要')));
};

// A: both known; 沈若溪 recorded at first appearance with 表姐 (韩舟 calls her that). Scene 5: 韩舟 calls 沈知秋 表姐.
{
  const s = emptyState();
  s.characters.push(ch('沈知秋', undefined, 1), ch('沈若溪', ['表姐'], 2, '沈知秋的堂妹'), ch('韩舟', undefined, 2), ch('陆衡', undefined, 3));
  s.relations.push({ a: '陆衡', b: '沈若溪', relation: '未婚夫', since: 3 }, { a: '沈若溪', b: '沈知秋', relation: '堂妹', since: 2 });
  const text = '韩舟推门进来，冲沈知秋喊了一声：“表姐，你也在？”沈知秋点点头。';
  const r = applyExtract(s, ex([{ name: '沈知秋', aliases: ['表姐'] }, { name: '韩舟' }]), text, 5, 'generated');
  show('A: known 沈知秋 claims 表姐 (alias of known 沈若溪)', s, r);
}

// A-control: same scene but 沈若溪 has no 表姐 alias: KINSHIP filter rejects 表姐 for known 沈知秋.
{
  const s = emptyState();
  s.characters.push(ch('沈知秋', undefined, 1), ch('沈若溪', undefined, 2), ch('韩舟', undefined, 2), ch('陆衡', undefined, 3));
  s.relations.push({ a: '陆衡', b: '沈若溪', relation: '未婚夫', since: 3 });
  const text = '韩舟推门进来，冲沈知秋喊了一声：“表姐，你也在？”沈知秋点点头。';
  const r = applyExtract(s, ex([{ name: '沈知秋', aliases: ['表姐'] }]), text, 5, 'generated');
  show('A-control: no other holder of 表姐', s, r);
}

// B: 沈知秋 is new (first appearance), 沈若溪 known with 表姐.
{
  const s = emptyState();
  s.characters.push(ch('沈若溪', ['表姐'], 2), ch('韩舟', undefined, 2), ch('陆衡', undefined, 3));
  s.relations.push({ a: '陆衡', b: '沈若溪', relation: '未婚夫', since: 3 });
  const text = '韩舟推门进来，冲沈知秋喊了一声：“表姐，你也在？”沈知秋点点头。';
  const r = applyExtract(s, ex([{ name: '沈知秋', aliases: ['表姐'] }]), text, 5, 'generated');
  show('B: new 沈知秋 claims 表姐', s, r);
}

// C: new 陆建国 with alias 二叔 (陆衡's uncle); existing 沈立言 aliased 二叔.
{
  const s = emptyState();
  s.characters.push(ch('沈知秋', undefined, 1), ch('沈立言', ['二叔'], 1, '父亲的弟弟'), ch('陆衡', undefined, 3));
  s.relations.push({ a: '沈立言', b: '沈知秋', relation: '二叔', since: 1 });
  const text = '陆衡把车停在巷口。“二叔，”他朝门里的陆建国喊，“我带知秋来了。”';
  const r = applyExtract(s, ex([{ name: '陆建国', aliases: ['二叔'] }, { name: '陆衡' }]), text, 6, 'generated');
  show('C: new 陆建国 claims 二叔', s, r);
}

// D: 女儿 (not GENERIC, not KINSHIP): recorded as a later alias for a known char, then merges two daughters.
{
  const s = emptyState();
  s.characters.push(ch('林晚', undefined, 1), ch('周叙', undefined, 1), ch('苏晴', undefined, 2), ch('苏小雨', undefined, 2));
  const t1 = '周叙看着林晚：“女儿，回家吧。”';
  const r1 = applyExtract(s, ex([{ name: '林晚', aliases: ['女儿'] }]), t1, 3, 'generated');
  show('D1: known 林晚 later gets 女儿 (no KINSHIP filter)', s, r1);
  const t2 = '苏晴拉住苏小雨：“女儿，别怕。”';
  const r2 = applyExtract(r1.next, ex([{ name: '苏小雨', aliases: ['女儿'] }]), t2, 4, 'generated');
  show('D2: known 苏小雨 claims 女儿', r1.next, r2);
}
