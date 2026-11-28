import { buildFamily, verdict } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import type { Character, Relation, State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
const ch = (name: string): Character => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 });
const chars = ['沈立山', '沈立梅', '韩舟'].map(ch);
const rel = (a: string, b: string, relation: string, since: number): Relation => ({ a, b, relation, since });
const st = (relations: Relation[]): State => ({ version: 1, scenes: [], characters: chars, hooks: [], facts: [], relations, nextHookId: 1 } as State);
const cand = (form: string) => ({ quote: '', at: 0, pos: 0, form, target: '沈立山' });
const dropped = buildFamily(st([rel('韩舟', '沈立梅', '儿子', 1), rel('沈立山', '沈立梅', '哥哥', 2), rel('沈立山', '韩舟', '舅舅', 3)]), []);
const kept = buildFamily(st([rel('沈立梅', '韩舟', '母亲', 1), rel('沈立山', '沈立梅', '哥哥', 2), rel('沈立山', '韩舟', '舅舅', 3)]), []);
for (const [label, info] of [['舅舅 dropped (儿子 phrasing)', dropped], ['舅舅 kept (母亲 phrasing)', kept]] as const) {
  console.log(label, 'dropped=', JSON.stringify(info.dropped.map((d) => d.term)));
  for (const f of ['二伯', '叔叔', '舅舅']) console.log('  韩舟 calls 沈立山', f, '=>', JSON.stringify(verdict('韩舟', cand(f), info) ?? 'OK'));
}
