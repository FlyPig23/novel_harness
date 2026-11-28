// Fuzz: a consistent ground-truth family; every statement fed in is TRUE.
// Expectation: buildFamily never drops a true statement, and a true form of address is never flagged.
import { buildFamily, kinGuard, verdict } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import type { Character, Relation, State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';

interface P { name: string; g: 'm' | 'f'; f?: string; m?: string; sp?: string; born: number; rank?: number }
const people: P[] = [
  { name: '沈老', g: 'm', sp: '赵氏', born: 1930 }, { name: '赵氏', g: 'f', sp: '沈老', born: 1932 },
  { name: '沈立山', g: 'm', f: '沈老', m: '赵氏', sp: '许曼', born: 1955, rank: 1 },
  { name: '沈立言', g: 'm', f: '沈老', m: '赵氏', sp: '周岚', born: 1958, rank: 2 },
  { name: '沈立梅', g: 'f', f: '沈老', m: '赵氏', sp: '韩建', born: 1962, rank: 3 },
  { name: '许曼', g: 'f', sp: '沈立山', born: 1957, f: '许父', m: '许母', rank: 1 }, { name: '周岚', g: 'f', sp: '沈立言', born: 1960 }, { name: '韩建', g: 'm', sp: '沈立梅', born: 1960 },
  { name: '许父', g: 'm', sp: '许母', born: 1931 }, { name: '许母', g: 'f', sp: '许父', born: 1933 },
  { name: '许强', g: 'm', f: '许父', m: '许母', born: 1960, rank: 2 },
  { name: '沈知秋', g: 'f', f: '沈立山', m: '许曼', born: 1985, rank: 1 }, { name: '沈知远', g: 'm', f: '沈立山', m: '许曼', born: 1988, rank: 2 },
  { name: '沈若溪', g: 'f', f: '沈立言', m: '周岚', born: 1987, rank: 1 }, { name: '沈若川', g: 'm', f: '沈立言', m: '周岚', born: 1990, rank: 2 },
  { name: '韩舟', g: 'm', f: '沈立梅'.length ? '韩建' : undefined, m: '沈立梅', born: 1992 },
];
const by = new Map(people.map((p) => [p.name, p]));
const older = (a: string, b: string) => by.get(a)!.born < by.get(b)!.born;
const RK = ['', '大', '二', '三', '四'];

// true graph
const adj = new Map<string, [string, string][]>();
const add = (a: string, l: string, b: string) => { if (!adj.has(a)) adj.set(a, []); adj.get(a)!.push([l, b]); };
for (const p of people) {
  if (p.f) { add(p.name, 'F', p.f); add(p.f, p.g === 'm' ? 'S' : 'D', p.name); }
  if (p.m) { add(p.name, 'M', p.m); add(p.m, p.g === 'm' ? 'S' : 'D', p.name); }
  if (p.sp) add(p.name, by.get(p.sp)!.g === 'm' ? 'H' : 'W', p.sp);
}
function path(e: string, x: string): { code: string; nodes: string[] } | undefined {
  const prev = new Map<string, [string, string] | null>([[e, null]]);
  const q = [e];
  while (q.length) { const n = q.shift()!; for (const [l, m] of adj.get(n) ?? []) if (!prev.has(m)) { prev.set(m, [l, n]); q.push(m); } }
  if (!prev.has(x) || e === x) return undefined;
  const steps: [string, string][] = [];
  for (let n = x; prev.get(n); n = prev.get(n)![1]) steps.unshift([prev.get(n)![0], n]);
  const out: [string, string][] = [];
  for (let i = 0; i < steps.length; i++) {
    const [l, n] = steps[i]!; const nx = steps[i + 1];
    if ('FM'.includes(l) && nx && 'SD'.includes(nx[0])) { out.push([nx[0] === 'S' ? 'B' : 'Z', nx[1]]); i++; } else out.push([l, n]);
  }
  return { code: out.map((s) => s[0]).join(''), nodes: out.map((s) => s[1]) };
}
/** every correct way for e to call x / to state "x 是 e 的 term" */
function terms(e: string, x: string): string[] {
  const p = path(e, x); if (!p) return [];
  const X = by.get(x)!; const n0 = p.nodes[0]!; const rk = (n: string) => RK[by.get(n)!.rank ?? 0] ?? '';
  const r = (n: string, t: string) => (rk(n) ? [t, rk(n) + t] : [t]);
  switch (p.code) {
    case 'F': return ['父亲', '爸爸', '爸']; case 'M': return ['母亲', '妈妈', '妈'];
    case 'S': return ['儿子']; case 'D': return ['女儿']; case 'H': return ['丈夫']; case 'W': return ['妻子'];
    case 'B': return older(x, e) ? ['哥哥', ...r(x, '哥')] : ['弟弟', '弟'];
    case 'Z': return older(x, e) ? ['姐姐', ...r(x, '姐')] : ['妹妹', '妹'];
    case 'FF': return ['爷爷']; case 'FM': return ['奶奶']; case 'MF': return ['外公']; case 'MM': return ['外婆'];
    case 'FB': return older(x, n0) ? ['伯伯', ...r(x, '伯')] : ['叔叔', ...r(x, '叔')];
    case 'FZ': return ['姑姑', ...r(x, '姑'), ...(older(n0, x) ? ['小姑'] : [])];
    case 'MB': return ['舅舅', ...r(x, '舅')]; case 'MZ': return ['姨妈', ...r(x, '姨')];
    case 'FBW': return older(p.nodes[1]!, n0) ? ['伯母'] : ['婶婶', ...r(p.nodes[1]!, '婶')];
    case 'FZH': return ['姑父']; case 'MBW': return ['舅妈']; case 'MZH': return ['姨父'];
    case 'FBS': return older(x, e) ? ['堂哥'] : ['堂弟']; case 'FBD': return older(x, e) ? ['堂姐'] : ['堂妹'];
    case 'FZS': case 'MBS': case 'MZS': return older(x, e) ? ['表哥'] : ['表弟'];
    case 'FZD': case 'MBD': case 'MZD': return older(x, e) ? ['表姐'] : ['表妹'];
    case 'BW': return older(n0, e) ? ['嫂子'] : ['弟媳']; case 'ZH': return older(n0, e) ? ['姐夫'] : ['妹夫'];
    case 'HF': return ['公公']; case 'HM': return ['婆婆']; case 'WF': return ['岳父']; case 'WM': return ['岳母'];
    case 'DH': return ['女婿']; case 'SW': return ['儿媳'];
    case 'BS': case 'HBS': case 'WBS': return ['侄子']; case 'BD': case 'HBD': case 'WBD': return ['侄女'];
    case 'ZS': case 'HZS': case 'WZS': return ['外甥']; case 'ZD': case 'HZD': case 'WZD': return ['外甥女'];
    case 'SS': return ['孙子']; case 'SD': return ['孙女']; case 'DS': return ['外孙']; case 'DD': return ['外孙女'];
    default: return [];
  }
}
const all: { x: string; e: string; term: string }[] = [];
for (const e of people) for (const x of people) for (const t of terms(e.name, x.name)) all.push({ x: x.name, e: e.name, term: t });
console.log('true statements:', all.length);

let seed = 12345;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const chars: Character[] = people.map((p) => ({ name: p.name, traits: '', status: '', firstScene: 1, lastScene: 1 }));
const stateWith = (relations: Relation[]): State => ({ version: 1, scenes: [], characters: chars, hooks: [], facts: [], relations, nextHookId: 1 });


// Complete information: every parent link, every marriage, every sibling pair (with elder/younger), plus every ranked term.
type S = { x: string; e: string; term: string };
const core: S[] = [];
for (const p of people) {
  if (p.f) core.push({ x: p.f, e: p.name, term: '父亲' });
  if (p.m) core.push({ x: p.m, e: p.name, term: '母亲' });
  if (p.sp && p.g === 'f') core.push({ x: p.name, e: p.sp, term: '妻子' });
}
for (const a of people) for (const b of people) {
  if (a === b || !a.f || a.f !== b.f) continue;
  if (older(a.name, b.name)) core.push({ x: a.name, e: b.name, term: a.g === 'm' ? '哥哥' : '姐姐' });
}
const build = (st: S[]) => buildFamily(stateWith(st.map((s, i) => ({ a: s.x, b: s.e, relation: s.term, since: i + 1 }))), []);
for (const [label, given] of [['core only', core], ['core + every ranked term', [...core, ...all.filter((s) => /^[大二三]/.test(s.term) || s.term === '小姑')]]] as const) {
  const seen = new Set<string>();
  const uniq = given.filter((s) => { const k = `${s.x}|${s.e}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const info = build(uniq);
  console.log(`\n[${label}] statements ${uniq.length}, dropped ${info.dropped.length}`, JSON.stringify(info.dropped.slice(0, 5)));
  let flagged = 0;
  for (const s of all) {
    const vd = verdict(s.e, { quote: '', at: 0, pos: 0, form: s.term, target: s.x }, info);
    if (vd) { flagged++; if (flagged <= 25) console.log('  TRUE address flagged:', vd.claim); }
  }
  console.log(`  true addresses flagged: ${flagged}/${all.length}`);
  // and a few FALSE addresses must be flagged
  for (const [sp, form, x] of [['沈若溪', '二叔', '沈立言'], ['韩舟', '二叔', '沈立言'], ['沈知秋', '二伯', '沈立言'], ['沈知秋', '大姑', '沈立梅'], ['沈若川', '堂哥', '沈知远'], ['沈知远', '表哥', '韩舟'], ['韩舟', '堂姐', '沈知秋'], ['许强', '姐夫', '沈立言']]) {
    console.log('  false address', sp, form, x, '→', verdict(sp!, { quote: '', at: 0, pos: 0, form: form!, target: x! }, info)?.claim ?? '(NOT flagged)');
  }
}
