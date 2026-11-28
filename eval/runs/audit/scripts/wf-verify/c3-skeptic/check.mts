import { Family, buildFamily, kinGuard } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import { mergeRelations } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/relations.ts';
import type { Character, Relation, State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';

const ch = (name: string, aliases: string[] = []): Character => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const chars = ['沈知秋', '沈立山', '沈立言', '沈立梅', '韩舟', '周岚'].map((n) => ch(n));
const rel = (a: string, b: string, relation: string, since = 1): Relation => ({ a, b, relation, since });
const st = (relations: Relation[]): State => ({ version: 1, scenes: [], characters: chars, hooks: [], facts: [], relations, nextHookId: 1 } as State);

const log = (label: string, v: unknown) => console.log(label.padEnd(70), JSON.stringify(v));

console.log('=== 1. kinGuard, scenario A (mother unsexed) ===');
{
  const g = kinGuard(st([rel('韩舟', '沈立梅', '儿子'), rel('沈立山', '沈立梅', '哥哥')]), []);
  log('儿子+哥哥 then 沈立山是韩舟的舅舅', g('沈立山', '韩舟', '舅舅') ?? 'ACCEPTED');
}
{
  const g = kinGuard(st([rel('沈立梅', '韩舟', '母亲'), rel('沈立山', '沈立梅', '哥哥')]), []);
  log('control: 母亲+哥哥 then 沈立山是韩舟的舅舅', g('沈立山', '韩舟', '舅舅') ?? 'ACCEPTED');
}
{
  // control: 沈立梅 sexed by another statement (妹妹) -> should resolve via settle
  const g = kinGuard(st([rel('韩舟', '沈立梅', '儿子'), rel('沈立梅', '沈立山', '妹妹')]), []);
  log('control: 儿子 + 沈立梅是沈立山的妹妹 then 舅舅', g('沈立山', '韩舟', '舅舅') ?? 'ACCEPTED');
}
{
  // contradictory control: 二伯 should be rejected regardless (father's brother when mother's brother)
  const g = kinGuard(st([rel('沈立梅', '韩舟', '母亲'), rel('沈立山', '沈立梅', '哥哥')]), []);
  log('control (truly wrong): 母亲+哥哥 then 沈立山是韩舟的二伯', g('沈立山', '韩舟', '二伯') ?? 'ACCEPTED');
}

console.log('=== 2. kinGuard, scenario B (father unsexed) ===');
{
  const g = kinGuard(st([rel('沈知秋', '沈立山', '女儿'), rel('沈立言', '沈立山', '弟弟')]), []);
  log('女儿+弟弟 then 沈立言是沈知秋的二叔', g('沈立言', '沈知秋', '二叔') ?? 'ACCEPTED');
  const g2 = kinGuard(st([rel('沈知秋', '沈立山', '女儿'), rel('沈立言', '沈立山', '弟弟')]), []);
  log('女儿+弟弟 then 沈立言是沈知秋的叔叔', g2('沈立言', '沈知秋', '叔叔') ?? 'ACCEPTED');
}
{
  const g = kinGuard(st([rel('沈立山', '沈知秋', '父亲'), rel('沈立言', '沈立山', '弟弟')]), []);
  log('control: 父亲+弟弟 then 二叔', g('沈立言', '沈知秋', '二叔') ?? 'ACCEPTED');
}

console.log('=== 3. Via author lines (authored relations.md) ===');
{
  const g = kinGuard(st([]), ['韩舟是沈立梅的儿子', '沈立山是沈立梅的哥哥']);
  log('authored 儿子/哥哥, then guard 舅舅', g('沈立山', '韩舟', '舅舅') ?? 'ACCEPTED');
}

console.log('=== 4. buildFamily drops a true extracted relation ===');
{
  const info = buildFamily(st([rel('韩舟', '沈立梅', '儿子', 1), rel('沈立山', '沈立梅', '哥哥', 2), rel('沈立山', '韩舟', '舅舅', 3)]), []);
  log('dropped', info.dropped);
  log('kin(韩舟 -> 沈立山)', info.family.kin('韩舟', '沈立山'));
}

console.log('=== 5. Family direct, order variants ===');
const tryOrder = (stmts: [string, string, string][]) => {
  const f = new Family();
  const out: string[] = [];
  for (const [x, e, t] of stmts) out.push(`${x}是${e}的${t}:${f.tryAdd([{ x, e, term: t }]) ?? 'ok'}`);
  return out;
};
const S1: [string, string, string] = ['韩舟', '沈立梅', '儿子'];
const S2: [string, string, string] = ['沈立山', '沈立梅', '哥哥'];
const S3: [string, string, string] = ['沈立山', '韩舟', '舅舅'];
for (const order of [[S1, S2, S3], [S1, S3, S2], [S2, S1, S3], [S2, S3, S1], [S3, S1, S2], [S3, S2, S1]]) log('order', tryOrder(order));

console.log('=== 6. Through mergeRelations (extraction path) ===');
{
  const state = st([rel('韩舟', '沈立梅', '儿子', 1), rel('沈立山', '沈立梅', '哥哥', 1)]);
  const scene = '沈立山看着韩舟说：“舅舅来了。”韩舟是沈立梅的儿子，沈立山是他的舅舅。';
  const rejected: any[] = [];
  const guard = kinGuard(state, []);
  mergeRelations(state, [{ a: '沈立山', b: '韩舟', relation: '舅舅', evidence: '沈立山是他的舅舅' } as any], scene, 2, [], rejected, guard);
  log('rejected', rejected);
  log('relations after', state.relations.map((r) => `${r.a}是${r.b}的${r.relation}`));
}
