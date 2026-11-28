// Runtime-only patch (project files untouched) to test a candidate fix:
// when a node has an unsexed `up` parent p and a placeholder F/M v, and the plain reading gives problem(),
// try "p is v" (union) before rejecting.
import { Family, kinGuard, kinPaths } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import type { Character, Relation, State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';

const P: any = Family.prototype;
const origTryAdd = P.tryAdd;
P.resolveUp = function (this: any): any | undefined {
  // returns a clone with no problem, or undefined
  for (const k of [...this.nodes.keys()]) {
    if (this.find(k) !== k) continue;
    const n = this.nodes.get(k);
    for (const p of n.up) {
      for (const slot of ['F', 'M']) {
        const v = n[slot];
        if (v === undefined) continue;
        const V = this.find(v);
        if (!V.startsWith('#') || V === this.find(p)) continue;
        const g = this.clone();
        g.union(p, V);
        g.settle();
        if (!g.clash && !g.problem()) return g;
      }
    }
  }
  return undefined;
};
P.tryAdd = function (this: any, items: any[], withOrder = true) {
  const r = origTryAdd.call(this, items, withOrder);
  if (r === undefined || this.problem()) return r;
  // re-run the relate part on a clone and try resolving
  const f = this.clone();
  for (const s of items) { const p = kinPaths(s.term); if (p?.length === 1) f.relate(s.x, s.e, p[0]!); }
  f.settle();
  if (f.clash) return r;
  const g = f.problem() ? f.resolveUp() : undefined;
  if (!g) return r;
  if (withOrder) for (const s of items) if (!g.noteOrder(s.x, s.e, s.term)) return r;
  for (const key of ['uf', 'nodes', 'fresh', 'older', 'ranks', 'siblings']) this[key] = g[key];
  this.dirty();
  return undefined;
};

const ch = (name: string, aliases: string[] = []): Character => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const chars = ['沈知秋', '沈立山', '沈立言', '沈立梅', '韩舟', '沈若溪'].map((n) => ch(n));
const rel = (a: string, b: string, relation: string): Relation => ({ a, b, relation, since: 1 });
const st = (relations: Relation[]): State => ({ version: 1, scenes: [], characters: chars, hooks: [], facts: [], relations, nextHookId: 1 } as State);
const log = (l: string, v: unknown) => console.log(l.padEnd(60), JSON.stringify(v));

let g = kinGuard(st([rel('韩舟', '沈立梅', '儿子'), rel('沈立山', '沈立梅', '哥哥')]), []);
log('A 舅舅 (should accept)', g('沈立山', '韩舟', '舅舅') ?? 'ACCEPTED');
g = kinGuard(st([rel('沈知秋', '沈立山', '女儿'), rel('沈立言', '沈立山', '弟弟')]), []);
log('B 二叔 (should accept)', g('沈立言', '沈知秋', '二叔') ?? 'ACCEPTED');
g = kinGuard(st([rel('沈立梅', '韩舟', '母亲'), rel('沈立山', '沈立梅', '哥哥')]), []);
log('mother sexed, 二伯 (should reject)', g('沈立山', '韩舟', '二伯') ?? 'ACCEPTED');
// existing test expectations
g = kinGuard(st([rel('沈立梅', '沈知秋', '小姑'), rel('沈若溪', '沈知秋', '堂妹')]), []);
log('test: 韩舟是沈立梅的儿子 (accept)', g('韩舟', '沈立梅', '儿子') ?? 'ACCEPTED');
log('test: 韩舟是沈立言的儿子 (reject)', g('韩舟', '沈立言', '儿子') ?? 'ACCEPTED');
log('test: 沈立言是韩舟的二伯 (reject)', g('沈立言', '韩舟', '二伯') ?? 'ACCEPTED');
log('test: 沈立言是韩舟的舅舅 (accept)', g('沈立言', '韩舟', '舅舅') ?? 'ACCEPTED');

console.log('--- with test-file characters (aliases => viewpoint), patched ---');
const tchars = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪', ['堂妹']), ch('沈立梅', ['小姑']), ch('韩舟'), ch('陆衡')];
const tst = (relations: Relation[]): State => ({ version: 1, scenes: [], characters: tchars, hooks: [], facts: [], relations, nextHookId: 1 } as State);
const g2 = kinGuard(tst([rel('沈立梅', '沈知秋', '小姑'), rel('沈若溪', '沈知秋', '堂妹')]), []);
log('test: 韩舟是沈立梅的儿子 (accept)', g2('韩舟', '沈立梅', '儿子') ?? 'ACCEPTED');
log('test: 韩舟是沈立言的儿子 (reject)', g2('韩舟', '沈立言', '儿子') ?? 'ACCEPTED');
log('test: 沈立言是韩舟的二伯 (reject)', g2('沈立言', '韩舟', '二伯') ?? 'ACCEPTED');
log('test: 沈立言是韩舟的舅舅 (accept)', g2('沈立言', '韩舟', '舅舅') ?? 'ACCEPTED');
log('test: 陆衡是沈若溪的未婚夫 (accept)', g2('陆衡', '沈若溪', '未婚夫') ?? 'ACCEPTED');
