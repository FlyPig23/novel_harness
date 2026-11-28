/**
 * Cost of kinGuard (run on every extract that returns relations) and buildFamily (every scene with addressCheck)
 * as a family saga accumulates kinship relations. Pure code, no model.
 */
import { buildFamily, kinGuard } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import type { State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { rng } from './mkbook.ts';

function saga(people: number, seed = 5): State {
  const r = rng(seed);
  const st: State = { version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 };
  const sex: ('m' | 'f')[] = [];
  const add = (s: 'm' | 'f') => { const name = `族人${st.characters.length + 1}`; st.characters.push({ name, traits: '', status: '', firstScene: 1, lastScene: 1 }); sex.push(s); return st.characters.length - 1; };
  let since = 1;
  const rel = (a: number, b: number, relation: string) => st.relations.push({ a: st.characters[a]!.name, b: st.characters[b]!.name, relation, since: since++ });
  // founding couple, then each couple has 2-3 children; children marry outsiders
  const couples: [number, number][] = [];
  const h = add('m'); const w = add('f'); rel(h, w, '丈夫'); couples.push([h, w]);
  while (st.characters.length < people) {
    const [f, m] = couples.shift()!;
    const kids: number[] = [];
    const n = 2 + Math.floor(r() * 2);
    for (let k = 0; k < n && st.characters.length < people; k++) {
      const s = r() < 0.5 ? 'm' : 'f';
      const c = add(s); kids.push(c);
      rel(c, f, s === 'm' ? '儿子' : '女儿');
      if (r() < 0.5) rel(c, m, s === 'm' ? '儿子' : '女儿');
      if (st.characters.length < people) {
        const sp = add(s === 'm' ? 'f' : 'm');
        rel(sp, c, s === 'm' ? '妻子' : '丈夫');
        couples.push(s === 'm' ? [c, sp] : [sp, c]);
      }
    }
    for (let k = 1; k < kids.length; k++) rel(kids[k]!, kids[0]!, sex[kids[k]!] === 'm' ? '弟弟' : '妹妹');
  }
  // a few cousin relations stated directly (these create placeholder parents)
  for (let k = 0; k < people / 10; k++) {
    const a = Math.floor(r() * people); const b = Math.floor(r() * people);
    if (a !== b) rel(a, b, sex[a] === 'm' ? '表哥' : '堂妹');
  }
  return st;
}

for (const n of [40, 80, 160, 320]) {
  const st = saga(n);
  let t = performance.now();
  const guard = kinGuard(st, []);
  const tg = performance.now() - t;
  t = performance.now();
  guard(st.characters[n - 1]!.name, st.characters[0]!.name, '孙子');
  const tc = performance.now() - t;
  t = performance.now();
  buildFamily(st, []);
  const tb = performance.now() - t;
  console.log(`${n} people, ${st.relations.length} relations: kinGuard build ${tg.toFixed(0)}ms, one check ${tc.toFixed(0)}ms, buildFamily ${tb.toFixed(0)}ms`);
}

// address check path: readings() = this + alternatives() (every placeholder merged with every compatible root)
import { parseTerm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
for (const n of [40, 80, 160, 320]) {
  const st = saga(n);
  const info = buildFamily(st, []);
  const t = performance.now();
  const ok = info.family.acceptable(parseTerm('二叔')!, st.characters[n - 1]!.name, st.characters[2]!.name);
  const ta = performance.now() - t;
  console.log(`${n} people: first acceptable() (builds alternatives) ${ta.toFixed(0)}ms -> ${ok}; placeholders ${[...(info.family as any).nodes.keys()].filter((k: string) => k.startsWith('#')).length}`);
}
