// C6 scope checks + try the proposed fixes by patching a built family at runtime (no project edits)
import { buildFamily, verdict } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import type { Character, Relation, State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';

const ch = (name: string, aliases: string[] = []): Character => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const st = (relations: [string, string, string][], chars: Character[]): State => ({
  version: 1, scenes: [], characters: chars, hooks: [], facts: [],
  relations: relations.map(([a, b, relation], i) => ({ a, b, relation, since: i + 1 } as Relation)), nextHookId: 1,
});
const V = (info: ReturnType<typeof buildFamily>, s: string, form: string, target: string) =>
  verdict(s, { quote: '', at: 0, pos: 0, form, target }, info)?.claim ?? 'OK(no flag)';
const plain = ['沈知秋', '沈立山', '沈立言', '周岚', '沈若溪', '沈立梅', '韩舟', '沈若川', '沈知远'].map((n) => ch(n));

console.log('--- b2 with aliases (沈立言[二叔], 周岚[二婶], 沈立梅[小姑]) and viewpoint votes ---');
{
  const chars = [ch('沈知秋'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈立梅', ['小姑']), ch('沈若溪')];
  const au = ['沈立言是沈若溪的父亲', '周岚是沈若溪的母亲', '沈立言是沈知秋的二叔', '沈立梅是沈知秋的小姑'];
  const info = buildFamily(st([], chars), au);
  console.log('  viewpoint=', info.viewpoint, '沈知秋 二婶->周岚:', V(info, '沈知秋', '二婶', '周岚'), '| 婶婶:', V(info, '沈知秋', '婶婶', '周岚'));
}
console.log('--- 侄女 only: 沈知秋是沈立梅的侄女; 沈立言是沈知秋的二叔; 沈立梅 says 二哥 to 沈立言 ---');
{
  const info = buildFamily(st([['沈立言', '沈知秋', '二叔'], ['沈知秋', '沈立梅', '侄女']], plain), []);
  console.log('  has(沈立梅)=', info.family.has('沈立梅'), V(info, '沈立梅', '二哥', '沈立言'));
}

console.log('--- fix check (b): couple a child\'s F and M when neither has a spouse ---');
function coupleParents(info: ReturnType<typeof buildFamily>) {
  const f: any = info.family;
  for (const k of [...f.nodes.keys()]) {
    if (f.find(k) !== k) continue;
    const n = f.nodes.get(k);
    if (n.F === undefined || n.M === undefined) continue;
    const F = f.find(n.F), M = f.find(n.M);
    const nf = f.nodes.get(F), nm = f.nodes.get(M);
    if (nf.Sp === undefined && nm.Sp === undefined) { nf.Sp = M; nm.Sp = F; }
  }
  f.dirty();
}
for (const [label, rels, au, s, t, x] of [
  ['b', [['周岚', '沈若川', '母亲'], ['沈知远', '沈若川', '堂哥']], [], '沈知远', '婶婶', '周岚'],
  ['b2', [], ['沈立言是沈若溪的父亲', '周岚是沈若溪的母亲', '沈立言是沈知秋的二叔'], '沈知秋', '二婶', '周岚'],
] as const) {
  const info = buildFamily(st(rels as any, plain), au as any);
  const before = V(info, s, t, x);
  coupleParents(info);
  console.log(`  ${label}: before=${before} | after=${V(info, s, t, x)} | wrong term 姑妈 after=${V(info, s, '姑妈', x)}`);
}
