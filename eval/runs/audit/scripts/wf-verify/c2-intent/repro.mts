import { emptyState, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { mergeCharacters, type MergeNote, type RelationReject } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/relations.ts';
import { applyExtract } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';

const show = (s: State) => ({
  chars: s.characters.map((c) => `${c.name}[${(c.aliases ?? []).join(',')}] ${c.firstScene}-${c.lastScene} ${c.traits}`),
  rels: s.relations.map((r) => `${r.a}是${r.b}的${r.relation}`),
});

// ---- Section 1: realistic pipeline: scene 1 imports 表姐沈若溪 (韩舟's POV), scene 5 沈若溪 calls 沈知秋 表姐
{
  let s = emptyState();
  const scene1 = '韩舟推门进来，表姐沈若溪坐在窗边。沈知秋在厨房。陆衡是沈若溪的未婚夫，他站在门口。';
  const ex1 = {
    summary: '韩舟回家', characters: [
      { name: '韩舟', aliases: [], status: '回家', traits: '表弟' },
      { name: '沈若溪', aliases: ['表姐'], status: '坐窗边', traits: '堂妹' },
      { name: '沈知秋', aliases: [], status: '在厨房', traits: '主角' },
      { name: '陆衡', aliases: [], status: '门口', traits: '未婚夫' },
    ], newHooks: [], resolvedHooks: [], facts: [],
    relations: [{ a: '陆衡', b: '沈若溪', relation: '未婚夫', evidence: '陆衡是沈若溪的未婚夫' }],
  };
  const r1 = applyExtract(s, ex1 as any, scene1, 1, 'imported');
  s = r1.next;
  console.log('S1 after scene1', JSON.stringify(show(s)), 'rejected', JSON.stringify(r1.rejected));
  const scene5 = '“表姐。”沈若溪站在门口。沈知秋抬起头。“知秋姐，”沈若溪说，“老沈让我来的。”';
  const ex5 = {
    summary: '若溪来找知秋', characters: [
      { name: '沈知秋', aliases: ['表姐'], status: '抬头', traits: '' },
      { name: '沈若溪', aliases: [], status: '站门口', traits: '' },
    ], newHooks: [], resolvedHooks: [], facts: [], relations: [],
  };
  const r5 = applyExtract(s, ex5 as any, scene5, 5, 'generated');
  console.log('S1 after scene5', JSON.stringify(show(r5.next)), 'merged', JSON.stringify(r5.merged), 'rejected', JSON.stringify(r5.rejected));

  // control: same scene5 when 沈若溪 has NO 表姐 alias -> KINSHIP filter rejects
  const s2 = structuredClone(s);
  s2.characters.find((c) => c.name === '沈若溪')!.aliases = undefined;
  const r5b = applyExtract(s2, ex5 as any, scene5, 5, 'generated');
  console.log('S1 control', JSON.stringify(show(r5b.next)), 'merged', JSON.stringify(r5b.merged), 'rejected', JSON.stringify(r5b.rejected));
}

// ---- Section 2: 二叔 variant: existing 沈立言[二叔], new character 陆建国 alias 二叔
{
  const s = emptyState();
  s.characters.push(
    { name: '沈知秋', traits: '', status: '', firstScene: 1, lastScene: 1 },
    { name: '沈立言', aliases: ['二叔'], traits: '父亲的弟弟', status: '', firstScene: 1, lastScene: 1 },
    { name: '陆衡', traits: '', status: '', firstScene: 1, lastScene: 1 },
  );
  s.relations.push({ a: '沈立言', b: '沈知秋', relation: '二叔', since: 1 });
  const rejected: RelationReject[] = []; const merged: MergeNote[] = [];
  mergeCharacters(s, [{ name: '陆建国', aliases: ['二叔'], status: '来了', traits: '陆衡的二叔' }], '陆衡说：“二叔陆建国今天也来了。”', 6, rejected, merged);
  console.log('S2', JSON.stringify(show(s)), 'merged', JSON.stringify(merged), 'rejected', JSON.stringify(rejected));
}

// ---- Section 3: 女儿/丈夫 not in KINSHIP or GENERIC
{
  const s = emptyState();
  s.characters.push(
    { name: '周岚', aliases: ['妻子'], traits: '', status: '', firstScene: 1, lastScene: 1 },
    { name: '沈立言', traits: '', status: '', firstScene: 1, lastScene: 1 },
  );
  const rejected: RelationReject[] = []; const merged: MergeNote[] = [];
  // later scene, another man's wife referred to as 妻子
  mergeCharacters(s, [{ name: '林芳', aliases: ['妻子'], status: '', traits: '' }], '陆建国的妻子林芳端菜进来。', 7, rejected, merged);
  console.log('S3', JSON.stringify(show(s)), 'merged', JSON.stringify(merged), 'rejected', JSON.stringify(rejected));
  const KINSHIP = /(?:[叔伯婶姑姨舅爷奶公婆哥姐弟妹嫂兄爸妈父母]|婶子|嫂子|姑父|姨父)$|^[表堂]/;
  console.log('KINSHIP tests', ['女儿', '儿子', '丈夫', '妻子', '表姐', '二叔'].map((x) => `${x}:${KINSHIP.test(x)}`).join(' '));
}
