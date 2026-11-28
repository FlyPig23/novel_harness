import { kinGuard, buildFamily, Family } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
const P: any = (Family as any).prototype;
const PATCH = process.argv[2] === 'patch';
if (PATCH) {
  // prototype fix: when the clone fails problem(), try merging a child's unsexed `up` parent into its placeholder F/M
  const resolve = (f: any) => {
    for (const k of [...f.nodes.keys()]) {
      if (f.find(k) !== k) continue;
      const n = f.nodes.get(k);
      for (const p of new Set<string>(n.up.map((x: string) => f.find(x)))) {
        if (f.get(p).g) continue;
        for (const slot of ['F', 'M']) {
          if (n[slot] === undefined) continue;
          const V = f.find(n[slot]);
          if (!V.startsWith('#') || V === p || !f.couldBe(V, p)) continue;
          const g = f.clone(); g.union(p, V); g.settle();
          if (!g.clash && !g.problem()) return g;
        }
      }
    }
    return undefined;
  };
  P.tryAdd = function (items: any[], withOrder = true) {
    const { kinPaths } = (globalThis as any).__k;
    const related = items.some((s) => kinPaths(s.term)?.length === 1);
    if (!related && !withOrder) return undefined;
    let f = this.clone();
    for (const s of items) { const p = kinPaths(s.term); if (p?.length === 1) f.relate(s.x, s.e, p[0]); }
    if (related) {
      f.settle();
      let why = f.clash ?? (this.problem() ? undefined : f.problem());
      if (why && !f.clash) { const g = resolve(f); if (g) { f = g; why = undefined; } }
      if (why) return why;
    }
    if (withOrder) for (const s of items) if (!f.noteOrder(s.x, s.e, s.term)) return '年纪或排行和已经记下的相反';
    this.uf = f.uf; this.nodes = f.nodes; this.fresh = f.fresh; this.older = f.older; this.ranks = f.ranks; this.siblings = f.siblings; this.dirty();
    return undefined;
  };
}
const { kinPaths } = await import('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts');
(globalThis as any).__k = { kinPaths };
const ch = (name: string, aliases: string[] = []) => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const characters = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪', ['堂妹']), ch('沈立梅', ['小姑']), ch('韩舟'), ch('陆衡')];
const rel = (a: string, b: string, relation: string, since = 1) => ({ a, b, relation, since });
const st = (relations: any[]) => ({ version: 1, scenes: [], characters, hooks: [], facts: [], relations, nextHookId: 1 }) as any;
const AUTHORED = ['沈立山是沈知秋的父亲，十二年前出车祸去世','沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲','周岚是沈立言的妻子，沈若溪的母亲，沈知秋的二婶','沈立梅是沈知秋的小姑，韩舟的母亲','韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公','陆衡是沈知秋的前男友，现在是沈若溪的未婚夫'];
console.log(PATCH ? '--- patched' : '--- original');
let g = kinGuard(st([rel('韩舟','沈立梅','儿子'), rel('沈立山','沈立梅','哥哥')]), []);
console.log('C3a 舅舅 (true):', g('沈立山','韩舟','舅舅'), '| then 沈立梅是韩舟的父亲 (now false):', g('沈立梅','韩舟','父亲'));
g = kinGuard(st([rel('沈知秋','沈立山','女儿'), rel('沈立言','沈立山','弟弟')]), []);
console.log('C3b 二叔 (true):', g('沈立言','沈知秋','二叔'));
// existing test expectations
g = kinGuard(st([rel('沈立梅','沈知秋','小姑'), rel('沈若溪','沈知秋','堂妹')]), []);
console.log('T1 儿子 undef:', g('韩舟','沈立梅','儿子'), '| 沈立言儿子 reject:', g('韩舟','沈立言','儿子'), '| 二伯 reject:', g('沈立言','韩舟','二伯'), '| 舅舅 undef:', g('沈立言','韩舟','舅舅'));
g = kinGuard(st([]), AUTHORED);
console.log('T2 侄女，女儿 reject:', g('沈若溪','沈立梅','侄女，女儿'), '| 侄女 undef:', g('沈若溪','沈立梅','侄女'));
let info = buildFamily(st([rel('沈立梅','沈知秋','小姑'), rel('沈若溪','沈知秋','堂妹'), rel('韩舟','沈立梅','儿子'), rel('韩舟','沈立言','儿子', 8)]), []);
console.log('T3 dropped:', JSON.stringify(info.dropped), info.family.kin('韩舟','沈立言'));
info = buildFamily(st([rel('沈立梅','沈知秋','小姑'), rel('沈若溪','沈知秋','堂妹'), rel('韩舟','沈立言','儿子', 1), rel('韩舟','沈立梅','儿子', 2)]), []);
console.log('T4 dropped:', info.dropped.map((d: any) => `${d.x}是${d.e}的${d.term}`));
// unsexed: true contradiction must still be rejected: 韩舟是沈立梅的儿子, 沈立山是沈立梅的哥哥, 韩舟是沈立山的儿子 (parents would be siblings regardless)
g = kinGuard(st([rel('韩舟','沈立梅','儿子'), rel('沈立山','沈立梅','哥哥')]), []);
console.log('N1 韩舟是沈立山的儿子 (should reject):', g('韩舟','沈立山','儿子'));
