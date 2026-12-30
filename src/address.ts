/**
 * 称呼检查：对话里的亲属称呼，要对得上说话人和被叫的人是什么亲戚。
 *
 * 人物关系评测里最多的一种错：叙述一直从主角的角度叫“二叔”，模型就让二叔的女儿也管自己的父亲叫“二叔”，
 * 让外孙管外公叫“爷爷”、外甥管舅舅叫“二伯”。提示词里写明了也照样错，同一个模型做一致性检查、对照标准答案查，
 * 也几乎查不出来。所以拆成两步：
 * - 模型只做简单的事：标出含亲属称呼的那几句对话是谁说的；称呼不是记下的人物称呼时（“二伯”“二姐”），再说出指的是谁。
 * - 代码判断：按人物关系推出说话人和被叫的人是什么亲戚，再看这个称呼对不对。
 *
 * 什么算对：
 * - 说话人自己的叫法；
 * - 跟着配偶、自己的孩子叫（母亲对孩子说“外婆”、妻子跟着丈夫叫“大哥”）；
 * - 说到同辈或长辈时，跟着家里任何一个晚辈叫（小姑对侄女说“二叔”）；
 * - 外人用家里任何一个人的叫法都行；外人只查带排行的称呼（“二伯”“小姑”），“大哥”“叔叔”“姐”对外人是客气话。
 * 年纪、排行记下了才查（叔还是伯、姐还是妹、二叔还是大伯），不知道的算对。
 * “你二叔”“她爷爷”这种前面带了别人的，不查。
 */
import { z } from 'zod';
import type { Character, Relation, State } from './book.js';
import { LIMITS, fill } from './context.js';
import { KIN, KIN_PATHS, kinPaths, parseTerm, type Term } from './kin.js';
import { LlmError, type Llm } from './llm.js';
import type { Issue } from './metrics.js';
import { findCharacter, formsOf } from './relations.js';
import { clip } from './text.js';
import { english } from './english-evidence.js';
import { conflictingKin, englishAuthored, englishCandidates, englishGuide, englishVerdict } from './english-address.js';
import { taggedSpeech } from './narration.js';

// ---------- 亲属称呼 ----------

// 称呼表和拆称呼的函数在 kin.ts（relations.ts 也要用）；这里照旧导出，别处不用改引用
export { kinPaths, parseTerm } from './kin.js';
export type { Term } from './kin.js';

const RANK_NUM: Record<string, number> = { 大: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

/** 小姑、小叔、大伯……也可以是配偶那边的：丈夫的妹妹（小姑子）、丈夫的哥哥（大伯子） */
const INLAW: Record<string, Record<string, string>> = {
  小: { 姑: 'HZ', 叔: 'HB', 姨: 'WZ', 舅: 'WB' },
  大: { 伯: 'HB', 姑: 'HZ', 姨: 'WZ', 舅: 'WB' },
};

const set = (s: string) => new Set(s.split(' '));
const STEP_PARENT = set('继父 继母 后爸 后妈 后爹 后娘 继爸爸 继妈妈');
const STEP_CHILD = set('继子 继女');
const stepKin = (term: string) => STEP_PARENT.has(term) || STEP_CHILD.has(term);
const formerSpouse = (term: string) => term === '前夫' || term === '前妻';
/** 称呼说的是这个人的配偶（婶婶是叔叔的妻子）：年纪、排行看的是配偶 */
const SPOUSE_PIVOT = set('婶 婶婶 婶子 婶娘 伯母 舅妈 舅母 姑父 姑丈 姨父 姨丈 嫂 嫂子 弟媳 弟妹 姐夫 妹夫');
const OLDER_THAN_EGO = set('哥 哥哥 兄 兄长 姐 姐姐 堂哥 堂兄 堂姐 表哥 表兄 表姐 嫂 嫂子 姐夫');
const YOUNGER_THAN_EGO = set('弟 弟弟 妹 妹妹 堂弟 堂妹 表弟 表妹 弟媳 弟妹 妹夫');
const OLDER_THAN_PARENT = set('伯 伯伯 伯父 伯母');
const YOUNGER_THAN_PARENT = set('叔 叔叔 叔父 婶 婶婶 婶子 婶娘');

/** 称呼带的年纪：这个人（或他的配偶）比“我”（ego）、或比走法的第一步（父亲、母亲、配偶）大还是小 */
interface Order { anchor: 'ego' | 'first'; older: boolean }

function orderOf(t: Term, want: string): Order | undefined {
  if (/^(older|younger) /.test(t.base)) return { anchor: 'ego', older: t.base.startsWith('older ') };
  if (OLDER_THAN_EGO.has(t.base)) return { anchor: 'ego', older: true };
  if (YOUNGER_THAN_EGO.has(t.base)) return { anchor: 'ego', older: false };
  if (OLDER_THAN_PARENT.has(t.base)) return { anchor: 'first', older: true };
  if (YOUNGER_THAN_PARENT.has(t.base)) return { anchor: 'first', older: false };
  // 小姑、小舅、小姨：父母（或配偶）的弟弟妹妹；大姑、大舅是配偶的哥哥姐姐时也比配偶大
  if (t.rank === '小' && /^[姑舅姨叔]$/.test(t.base)) return { anchor: 'first', older: false };
  if (t.rank === '大' && want.length === 2 && 'HW'.includes(want[0]!)) return { anchor: 'first', older: true };
  return undefined;
}

// ---------- 走法：从一个人到另一个人 ----------

/**
 * 实际的关系：code 是一步一步的走法，nodes 是每一步走到的人。
 * 字母和 KIN 一样，不知道男女的用 P（父母）、C（孩子）、N（兄弟姐妹）、E（配偶）。
 */
export interface KinPath { code: string; nodes: string[] }

const WILD: Record<string, string> = { P: 'FM', C: 'SD', N: 'BZ', E: 'HW' };
const letterOk = (actual: string, want: string) => actual === want || (WILD[actual]?.includes(want) ?? false);
const codeIs = (code: string, want: string) => code.length === want.length && [...want].every((w, i) => letterOk(code[i]!, w));
const GEN: Record<string, number> = { F: 1, M: 1, P: 1, S: -1, D: -1, C: -1 };
const genOf = (code: string) => [...code].reduce((g, c) => g + (GEN[c] ?? 0), 0);
const sexOf = (l: string) => ('FBSH'.includes(l) ? 'm' : 'MZDW'.includes(l) ? 'f' : undefined);
const sexOk = (actual: string, want: string) => { const a = sexOf(actual); const b = sexOf(want); return !a || !b || a === b; };
const blood = (code: string) => !/[HWE]/.test(code);
const isUncle = (code: string, want: string) =>
  code.length >= 2 && blood(code) && genOf(code) === 1 && letterOk(code[0]!, want[0]!) && sexOk(code.at(-1)!, want[1]!);

/**
 * 走法的样子对不对得上称呼。称呼比 KIN 里写的宽一些：
 * 哥姐弟妹对得上所有同辈亲戚（堂表、配偶的兄弟姐妹）；叔伯姑舅姨对得上父母那边的同辈男女亲戚；爷爷奶奶对得上祖辈。
 */
function shapeFits(want: string, code: string): boolean {
  if (!code) return false;
  const last = code.at(-1)!;
  if (want === 'B' || want === 'Z') return genOf(code) === 0 && sexOk(last, want);
  if (['FB', 'FZ', 'MB', 'MZ'].includes(want)) return isUncle(code, want);
  if (['FBW', 'FZH', 'MBW', 'MZH'].includes(want)) return code.length >= 3 && letterOk(last, want[2]!) && isUncle(code.slice(0, -1), want.slice(0, 2));
  if (['FF', 'FM', 'MF', 'MM'].includes(want)) return blood(code) && genOf(code) === 2 && letterOk(code[0]!, want[0]!) && sexOk(last, want[1]!);
  return codeIs(code, want);
}

/** 上一步接下一步（父亲的儿子）合成兄弟姐妹 */
function compress(steps: [string, string][]): KinPath {
  const out: [string, string][] = [];
  for (let i = 0; i < steps.length; i++) {
    const [l, n] = steps[i]!;
    const next = steps[i + 1];
    if ('FMP'.includes(l) && next && 'SDC'.includes(next[0])) {
      out.push([next[0] === 'S' ? 'B' : next[0] === 'D' ? 'Z' : 'N', next[1]]);
      i++;
    } else out.push([l, n]);
  }
  return { code: out.map((s) => s[0]).join(''), nodes: out.map((s) => s[1]) };
}

const MAX_STEPS = 6;

// ---------- 家谱 ----------

interface Node { F?: string; M?: string; Sp?: string; g?: 'm' | 'f'; /** 父母，还不知道是父亲还是母亲 */ up: string[] }

/**
 * 从“a 是 b 的什么人”推出来的家谱。没提到的人用虚拟节点（#1、#2……）占位：
 * “沈立梅是沈知秋的小姑”就是沈立梅和沈知秋的父亲（#1）有同一对父母；后来知道沈立山是沈知秋的父亲，#1 就和沈立山合成一个。
 * 还记称呼带出来的年纪（“二叔”比父亲小，“堂妹”比自己小）和排行（二叔排第二）。
 * 只记血缘和婚姻，不记同父异母这类情况。
 */
export class Family {
  /** 继亲可以有多种叫法；不能从父母的婚姻把继亲推成血亲。键按孩子、继父母排列。 */
  private stepParents = new Set<string>();
  private exSpouses = new Set<string>();

  private uf = new Map<string, string>();
  private nodes = new Map<string, Node>();
  private fresh = 0;
  /** [a, b]：a 比 b 年纪大 */
  private older: [string, string][] = [];
  /** [人, 排行] */
  private ranks: [string, string][] = [];
  /** 说过是兄弟姐妹的两个人（二叔是父亲的弟弟）：不能是同一个人。只看同一对父母分不出来，表哥的母亲和小姑也是同一对父母 */
  private siblings: [string, string][] = [];
  private cache = new Map<string, KinPath[]>();
  private adj?: Map<string, [string, string][]>;
  private alts?: Family[];
  /** 记关系时碰到的第一处矛盾：两个有名字的人要合成一个（有两个父亲）、男女对不上 */
  private clash?: string;

  has(name: string): boolean { return this.uf.has(name); }

  find(x: string): string {
    let r = x;
    while (this.uf.get(r) !== r) r = this.uf.get(r)!;
    return r;
  }

  /** 家谱里有名字的人（不是占位的） */
  named(): string[] {
    return [...this.nodes.keys()].filter((k) => !k.startsWith('#') && this.find(k) === k);
  }

  private dirty(): void { this.cache.clear(); this.adj = undefined; this.alts = undefined; }

  private node(name: string): string {
    if (!this.uf.has(name)) { this.uf.set(name, name); this.nodes.set(name, { up: [] }); }
    return this.find(name);
  }

  private virtual(): string { return this.node(`#${++this.fresh}`); }
  private get(x: string): Node { return this.nodes.get(this.find(x))!; }
  /** 说给人看的名字：占位的人没有名字 */
  private who(x: string): string { const r = this.find(x); return r.startsWith('#') ? '没记名字的人' : r; }

  private gender(x: string, g: 'm' | 'f'): void {
    const n = this.get(x);
    if (n.g && n.g !== g) this.clash ??= `${this.who(x)}的男女对不上`;
    n.g ??= g;
  }

  /** 合成一个人。两个都是有名字的人物就不合：那是关系记错了，合了反而把两个人搅在一起。 */
  private union(a: string, b: string): void {
    a = this.find(a);
    b = this.find(b);
    if (a === b) return;
    if (a.startsWith('#') && !b.startsWith('#')) [a, b] = [b, a];
    if (!b.startsWith('#')) { this.clash ??= `${a}和${b}会被当成同一个人`; return; }
    const na = this.nodes.get(a)!;
    const nb = this.nodes.get(b)!;
    this.uf.set(b, a);
    if (na.g && nb.g && na.g !== nb.g) this.clash ??= `${this.who(a)}的男女对不上`;
    na.g ??= nb.g;
    na.up.push(...nb.up);
    for (const k of ['F', 'M', 'Sp'] as const) {
      const vb = nb[k];
      if (vb === undefined) continue;
      if (na[k] === undefined) na[k] = vb;
      else this.union(na[k]!, vb);
    }
  }

  private parent(x: string, k: 'F' | 'M', p?: string): string {
    const n = this.get(x);
    if (n[k] === undefined) n[k] = p !== undefined ? this.node(p) : this.virtual();
    else if (p !== undefined) this.union(n[k]!, this.node(p));
    const r = this.find(this.get(x)[k]!);
    this.gender(r, k === 'F' ? 'm' : 'f');
    return r;
  }

  /** 记下“x 是 e 的 path”（path 见 KIN）。 */
  relate(x: string, e: string, path: string): void {
    this.dirty();
    let cur = this.node(e);
    const steps = [...path];
    steps.forEach((s, i) => { cur = this.step(cur, s, i === steps.length - 1 ? this.node(x) : undefined); });
  }

  record({ x, e, term }: KinStatement): void {
    if (stepKin(term)) {
      const parent = STEP_PARENT.has(term);
      this.node(e);
      this.gender(this.node(x), /父|爸|爹|子/.test(term) ? 'm' : 'f');
      this.stepParents.add(parent ? `${e}|${x}` : `${x}|${e}`);
      this.dirty();
    } else if (formerSpouse(term)) {
      this.exSpouses.add(`${x}|${e}`);
      this.exSpouses.add(`${e}|${x}`);
      this.dirty();
    } else {
      const t = parseTerm(term);
      // “小姑”“大伯”也可以是配偶的妹妹、哥哥（见 INLAW）。x 已经是 e 配偶的兄弟姐妹时，这个称呼说的就是这一层，
      // 不再按父亲的兄弟姐妹记：不然 x 被接到 e 父亲那一辈，e 的配偶也跟着成了 e 父亲的兄弟姐妹
      const inlaw = t?.rank ? INLAW[t.rank]?.[t.base] : undefined;
      if (inlaw && this.has(x) && this.has(e) && this.paths(e, x).some((q) => codeIs(q.code, inlaw))) return;
      if (t?.paths.length === 1) this.relate(x, e, t.paths[0]!);
    }
  }

  private step(n: string, s: string, t?: string): string {
    if (s === 'F' || s === 'M') return this.parent(n, s, t);
    const r = t ?? this.virtual();
    // 走到了自己（父亲就是这个人，又说是父亲的兄弟）：自己不能是自己的兄弟、孩子、配偶
    if (this.find(r) === this.find(n)) { this.clash ??= `${this.who(n)}会是自己的亲戚`; return r; }
    if (s === 'B' || s === 'Z') {
      // 兄弟姐妹：父母相同
      this.siblings.push([n, r]);
      this.parent(r, 'F', this.parent(n, 'F'));
      this.parent(r, 'M', this.parent(n, 'M'));
      this.gender(r, s === 'B' ? 'm' : 'f');
    } else if (s === 'S' || s === 'D') {
      this.get(r).up.push(this.find(n));
      this.gender(r, s === 'S' ? 'm' : 'f');
    } else {
      const nn = this.get(n);
      if (nn.Sp === undefined) nn.Sp = this.find(r); else this.union(nn.Sp, r);
      const rr = this.get(r);
      if (rr.Sp === undefined) rr.Sp = this.find(n); else this.union(rr.Sp, n);
      this.gender(r, s === 'H' ? 'm' : 'f');
      this.gender(n, s === 'H' ? 'f' : 'm');
    }
    return this.find(r);
  }

  /** 全部记完以后：知道了男女的父母，归到父亲或母亲；夫妻一方知道男女，另一方也就知道了。 */
  settle(): void {
    this.dirty();
    for (let round = 0, changed = true; changed && round < 20; round++) {
      changed = false;
      for (const k of [...this.nodes.keys()]) {
        if (this.find(k) !== k) continue;
        const n = this.nodes.get(k)!;
        if (n.Sp !== undefined && !n.g) {
          const g = this.get(n.Sp).g;
          if (g) { n.g = g === 'm' ? 'f' : 'm'; changed = true; }
        }
        const up = [...new Set(n.up.map((p) => this.find(p)))];
        n.up = [];
        for (const p of up) {
          const g = this.get(p).g;
          if (g) { this.parent(k, g === 'm' ? 'F' : 'M', p); changed = true; } else this.get(k).up.push(p);
        }
      }
    }
  }

  /**
   * 记下称呼带出来的年纪和排行：“x 是 e 的 term”。relate、settle 之后再记（要用到 e 的父亲是谁）。
   * “沈立言是沈知秋的二叔”：沈立言比沈知秋的父亲小，排行第二；“沈若溪是沈知秋的堂妹”：沈若溪比沈知秋小。
   * 和已经记下的相反就不记，返回 false。
   */
  noteOrder(x: string, e: string, term: string): boolean {
    const t = parseTerm(term);
    if (!t || !this.has(x) || !this.has(e)) return true;
    this.dirty();
    const X = this.find(x);
    const E = this.find(e);
    const want = t.paths.length === 1 ? t.paths[0]! : '';
    const pivot = SPOUSE_PIVOT.has(t.base) ? this.get(X).Sp : X;
    if (pivot === undefined) return true;
    const o = orderOf(t, want);
    let pair: [string, string] | undefined;
    if (o) {
      const anchor = o.anchor === 'ego' ? E : want[0] === 'F' ? this.get(E).F : want[0] === 'M' ? this.get(E).M : undefined;
      if (anchor !== undefined && this.find(anchor) !== this.find(pivot)) pair = o.older ? [pivot, anchor] : [anchor, pivot];
    }
    const rank = t.rank && t.rank !== '老' ? t.rank : undefined;
    // 和记下的相反（已经记了比他大，这次说比他小；已经是二叔，这次是三叔）：不记，返回 false。“小”和数字不算相反
    if (pair && this.isOlder(pair[0], pair[1]) === false) return false;
    const had = RANK_NUM[this.rankOf(pivot)];
    const now = RANK_NUM[rank ?? ''];
    if (had !== undefined && now !== undefined && had !== now) return false;
    if (pair) this.older.push(pair);
    if (rank) this.ranks.push([pivot, rank]);
    return true;
  }

  /** a 比 b 大：true；小：false；不知道：undefined。年纪可以传递（若溪比知秋小、韩舟比若溪小，韩舟就比知秋小）。 */
  isOlder(a: string, b: string): boolean | undefined {
    const A = this.find(a);
    const B = this.find(b);
    if (A === B) return undefined;
    const edges = this.older.map(([x, y]) => [this.find(x), this.find(y)] as const);
    const reach = (s: string, t: string) => {
      const seen = new Set([s]);
      const stack = [s];
      while (stack.length) {
        const n = stack.pop()!;
        for (const [x, y] of edges) {
          if (x !== n || seen.has(y)) continue;
          if (y === t) return true;
          seen.add(y);
          stack.push(y);
        }
      }
      return false;
    };
    return reach(A, B) ? true : reach(B, A) ? false : undefined;
  }

  /** 记下的排行（“二”“大”“小”），没有就是空字符串 */
  rankOf(n: string): string {
    const r = this.find(n);
    return this.ranks.find(([x]) => this.find(x) === r)?.[1] ?? '';
  }

  private adjacency(): Map<string, [string, string][]> {
    if (this.adj) return this.adj;
    const adj = new Map<string, [string, string][]>();
    const add = (a: string, l: string, b: string) => { if (!adj.has(a)) adj.set(a, []); adj.get(a)!.push([l, b]); };
    const letter = (n: string, m: string, f: string, u: string) => { const g = this.get(n).g; return g === 'm' ? m : g === 'f' ? f : u; };
    for (const k of this.nodes.keys()) {
      if (this.find(k) !== k) continue;
      const n = this.nodes.get(k)!;
      const ups = [n.F, n.M, ...n.up].filter((p): p is string => p !== undefined).map((p) => this.find(p));
      for (const p of new Set(ups)) {
        add(k, letter(p, 'F', 'M', 'P'), p);
        add(p, letter(k, 'S', 'D', 'C'), k);
      }
      if (n.Sp !== undefined && this.find(n.Sp) !== k) add(k, letter(n.Sp, 'H', 'W', 'E'), this.find(n.Sp));
    }
    // 只在找亲属路径时这样推断，不写进家谱（写进去的话，后来记下父亲另有妻子，继母和生母会被当成一个人）：
    // - 同一个孩子的父亲和母亲，两人都没记配偶的，当成夫妻；
    // - 只记了父母中的一方、这一方有配偶的，配偶当成另一方。
    // 不然“堂哥管我母亲叫婶婶”“我管母亲丈夫的哥哥叫大伯”这种对的叫法，家谱里接不上，会被说成叫错
    const couples = new Set<string>();
    for (const k of this.nodes.keys()) {
      if (this.find(k) !== k) continue;
      const n = this.nodes.get(k)!;
      const f = n.F === undefined ? undefined : this.find(n.F);
      const m = n.M === undefined ? undefined : this.find(n.M);
      if (f !== undefined && m !== undefined && f !== m) {
        if (this.nodes.get(f)!.Sp === undefined && this.nodes.get(m)!.Sp === undefined && !couples.has(`${f}|${m}`) && !this.exSpouses.has(`${f}|${m}`)) {
          couples.add(`${f}|${m}`);
          add(f, letter(m, 'H', 'W', 'E'), m);
          add(m, letter(f, 'H', 'W', 'E'), f);
        }
        continue;
      }
      const one = f ?? m;
      const sp = one === undefined ? undefined : this.nodes.get(one)!.Sp;
      if (one === undefined || sp === undefined || this.find(sp) === k || n.up.some((p) => this.find(p) === this.find(sp))) continue;
      const other = this.find(sp);
      if (this.stepParents.has(`${k}|${other}`)) continue;
      add(k, f === undefined ? 'F' : 'M', other);
      add(other, letter(k, 'S', 'D', 'C'), k);
    }
    return (this.adj = adj);
  }

  /** 从 p 到 x 最短的几种走法；连不上（或者太远）是空数组，自己是 code 为空的一条。 */
  paths(p: string, x: string): KinPath[] {
    if (!this.has(p) || !this.has(x)) return [];
    const P = this.find(p);
    const X = this.find(x);
    const key = `${P}|${X}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const out: KinPath[] = [];
    if (P === X) out.push({ code: '', nodes: [] });
    else {
      const adj = this.adjacency();
      const bfs = (s: string) => {
        const d = new Map([[s, 0]]);
        const q = [s];
        while (q.length) {
          const n = q.shift()!;
          for (const [, m] of adj.get(n) ?? []) if (!d.has(m)) { d.set(m, d.get(n)! + 1); q.push(m); }
        }
        return d;
      };
      const dp = bfs(P);
      const dx = bfs(X);
      const total = dp.get(X);
      if (total !== undefined && total <= MAX_STEPS) {
        const seen = new Set<string>();
        const walk = (n: string, steps: [string, string][]) => {
          if (n === X) {
            const c = compress(steps);
            const k = `${c.code}:${c.nodes.join(',')}`;
            if (!seen.has(k)) { seen.add(k); out.push(c); }
            return;
          }
          for (const [l, m] of adj.get(n) ?? []) if (dp.get(n)! + 1 + (dx.get(m) ?? Infinity) === total) walk(m, [...steps, [l, m]]);
        };
        walk(P, []);
      }
    }
    this.cache.set(key, out);
    return out;
  }

  /** x 是 p 的什么亲戚（走法），测试和调试用 */
  kin(p: string, x: string): string[] {
    return this.paths(p, x).map((q) => q.code);
  }

  private gen(a: string, b: string): number | undefined {
    const q = this.paths(a, b)[0];
    return q ? genOf(q.code) : undefined;
  }

  private clone(): Family {
    const f = new Family();
    f.stepParents = new Set(this.stepParents);
    f.exSpouses = new Set(this.exSpouses);
    f.uf = new Map(this.uf);
    f.nodes = new Map([...this.nodes].map(([k, n]) => [k, { ...n, up: [...n.up] }]));
    f.fresh = this.fresh;
    f.older = [...this.older];
    f.ranks = [...this.ranks];
    f.siblings = [...this.siblings];
    return f;
  }

  /** 占位的人 v 可能就是 y：男女不冲突，也不是 y 的父母、孩子、配偶、祖先、后代，也没说过是 y 的兄弟姐妹。 */
  private couldBe(v: string, y: string): boolean {
    const gv = this.get(v).g;
    const gy = this.get(y).g;
    if (gv && gy && gv !== gy) return false;
    const near = (a: string, b: string) => (this.adjacency().get(a) ?? []).some(([, m]) => m === b);
    if (near(v, y)) return false;
    if (this.siblings.some(([a, b]) => { const A = this.find(a); const B = this.find(b); return (A === v && B === y) || (A === y && B === v); })) return false;
    const lineal = (a: string, b: string) => {
      let level = [a];
      for (let d = 0; d < 4 && level.length; d++) {
        level = level.flatMap((n) => (this.adjacency().get(n) ?? []).filter(([l]) => 'FMP'.includes(l)).map(([, m]) => m));
        if (level.includes(b)) return true;
      }
      return false;
    };
    return !lineal(v, y) && !lineal(y, v);
  }

  /**
   * 家谱哪里说不通，都说得通返回 undefined：有人是自己的祖先；父亲和母亲是同一个人；
   * 一个人的父母是兄弟姐妹、长辈和晚辈；夫妻对不上，或者又是兄弟姐妹、长辈和晚辈。
   */
  problem(): string | undefined {
    const roots = [...this.nodes.keys()].filter((k) => this.find(k) === k);
    const parents = (n: string) => {
      const x = this.nodes.get(this.find(n))!;
      return [...new Set([x.F, x.M, ...x.up].filter((p): p is string => p !== undefined).map((p) => this.find(p)))];
    };
    const anc = new Map<string, Set<string>>();
    const visiting = new Set<string>();
    let cycle = false;
    const ancestors = (n: string): Set<string> => {
      const hit = anc.get(n);
      if (hit) return hit;
      if (visiting.has(n)) { cycle = true; return new Set(); }
      visiting.add(n);
      const out = new Set<string>();
      for (const p of parents(n)) { out.add(p); for (const a of ancestors(p)) out.add(a); }
      visiting.delete(n);
      anc.set(n, out);
      return out;
    };
    for (const r of roots) if (ancestors(r).has(r)) return `${this.who(r)}会成为自己的长辈`;
    for (const [a, b] of this.siblings) if (this.find(a) === this.find(b)) return `${this.who(a)}会是自己的兄弟姐妹`;
    if (cycle) return '有人会成为自己的长辈';
    const related = (a: string, b: string) =>
      ancestors(a).has(b) || ancestors(b).has(a) ? '长辈和晚辈' : parents(a).some((q) => parents(b).includes(q)) ? '兄弟姐妹' : undefined;
    const two = (a: string, b: string) => (a.startsWith('#') || b.startsWith('#') ? '' : `${a}和${b}`);
    for (const r of roots) {
      const n = this.nodes.get(r)!;
      if (n.F !== undefined && n.M !== undefined && this.find(n.F) === this.find(n.M)) return `${this.who(r)}的父亲和母亲会是同一个人`;
      const ps = parents(r);
      for (const p of ps) if (this.stepParents.has(`${r}|${p}`)) return `${this.who(p)}已经记为${this.who(r)}的继父母`;
      // 只记了“是谁的儿子/女儿”、还不知道那位是父亲还是母亲时，“父亲”“母亲”位置上没名字的人可能就是他：
      // 这两个不能当成两个人去比，不然“舅舅是母亲的哥哥”这种对的关系会被说成“父母是兄妹”
      const unsexed = new Set(n.up.map((p) => this.find(p)).filter((p) => !this.nodes.get(p)!.g));
      const maybeSame = (a: string, b: string) => (a.startsWith('#') && unsexed.has(b)) || (b.startsWith('#') && unsexed.has(a));
      for (let i = 0; i < ps.length; i++) {
        for (let j = i + 1; j < ps.length; j++) {
          if (maybeSame(ps[i]!, ps[j]!)) continue;
          const k = related(ps[i]!, ps[j]!);
          if (k) return `${this.who(r)}的父母${two(ps[i]!, ps[j]!)}会是${k}`;
        }
      }
    }
    // 父母的问题先全部查完再查夫妻：同一个孩子的父母会被当成夫妻，“某某的父母会是兄妹”比“夫妻又是兄妹”好懂
    for (const r of roots) {
      const n = this.nodes.get(r)!;
      if (n.Sp === undefined) continue;
      const sp = this.find(n.Sp);
      const back = this.nodes.get(sp)!.Sp;
      if (sp === r || (back !== undefined && this.find(back) !== r)) return `${this.who(r)}的配偶对不上`;
      const k = related(r, sp);
      if (k) return `${this.who(r)}和${this.who(sp)}是夫妻，又会是${k}`;
    }
    return undefined;
  }

  /**
   * 试着记下几条“x 是 e 的 term”，一起记或者都不记：和已经记下的对得上就记下，返回 undefined；
   * 对不上（有两个父亲、父母会是兄妹、男女对不上，withOrder 时还有年纪、排行和记下的相反）就不记，返回原因。
   * 原来的家谱已经说不通（作者写的就矛盾）时，只看合人和男女。
   */
  tryAdd(items: KinStatement[], withOrder = true): string | undefined {
    const related = items.some(({ term }) => kinPaths(term)?.length === 1 || stepKin(term) || formerSpouse(term));
    if (!related && !withOrder) return undefined;
    const f = this.clone();
    for (const s of items) f.record(s);
    if (related) {
      f.settle();
      const why = f.clash ?? (this.problem() ? undefined : f.problem());
      if (why) return why;
    }
    if (withOrder) for (const s of items) if (!f.noteOrder(s.x, s.e, s.term)) return '年纪或排行和已经记下的相反';
    this.uf = f.uf;
    this.nodes = f.nodes;
    this.fresh = f.fresh;
    this.older = f.older;
    this.ranks = f.ranks;
    this.siblings = f.siblings;
    this.stepParents = f.stepParents;
    this.exSpouses = f.exSpouses;
    this.dirty();
    return undefined;
  }

  /**
   * 占位的人可能就是另一个人：只知道“沈若溪是沈知秋的堂妹”时，若溪的父亲（占位）是知秋父亲的某个兄弟，
   * 可能就是二叔沈立言。每一种可能各合一次，得到一份家谱；称呼在任何一份里说得通，就不算错。
   */
  private alternatives(): Family[] {
    if (this.alts) return this.alts;
    const roots = [...this.nodes.keys()].filter((k) => this.find(k) === k);
    const out: Family[] = [];
    for (const v of roots) {
      if (!v.startsWith('#')) continue;
      for (const y of roots) {
        if (y === v || !this.couldBe(v, y)) continue;
        const f = this.clone();
        f.union(y, v);
        f.settle();
        if (!f.clash && !f.problem()) out.push(f);
      }
    }
    return (this.alts = out);
  }

  /** 这份家谱里，从 p 的角度管 x 叫 t 说得通吗。连不上的算说不通。 */
  private fitsHere(t: Term, p: string, x: string): boolean {
    if (!t.rank && this.stepParents.has(`${p}|${x}`)) {
      const g = this.get(x).g;
      if (g !== 'f' && (t.paths.includes('F') || t.paths.includes('FB'))) return true;
      if (g !== 'm' && (t.paths.includes('M') || t.paths.includes('MZ'))) return true;
    }
    const wants = [...t.paths, ...(t.rank && INLAW[t.rank]?.[t.base] ? [INLAW[t.rank]![t.base]!] : [])];
    for (const path of this.paths(p, x)) {
      for (const want of wants) {
        if (!shapeFits(want, path.code)) continue;
        // 夫妻之间叫“哥”“姐”是亲昵，带排行的（“二哥”）才算错
        if ((want === 'B' || want === 'Z') && /^[HWE]$/.test(path.code) && t.rank) continue;
        if (this.orderOk(t, want, path, p)) return true;
      }
    }
    return false;
  }

  /** 家谱本身和占位的人换成别人的每一种可能 */
  private readings(): Family[] { return [this, ...this.alternatives()]; }

  /** 家里的人 s 管 x 叫 t 说得通吗：任何一种可能里，s 能跟着的任何一个人（views）这么叫，就算说得通。 */
  acceptable(t: Term, s: string, x: string): boolean {
    return this.readings().some((f) => f.views(s, x).some((j) => f.fitsHere(t, j, x)));
  }

  /** 外人管 x 叫 t：家里有任何一个人这么叫就算说得通。家里没有人和 x 连得上，返回 undefined（判断不了）。 */
  anyoneCalls(t: Term, x: string): boolean | undefined {
    let known = false;
    for (const f of this.readings()) {
      for (const j of f.named()) {
        if (j === f.find(x) || !f.paths(j, x).length) continue;
        known = true;
        if (f.fitsHere(t, j, x)) return true;
      }
    }
    return known ? false : undefined;
  }

  /** x 是 p 的什么人：每一种可能各说一遍，去掉重复（只知道若溪是堂妹时，沈立言是她的“叔叔或伯伯”或“父亲”） */
  describeAll(p: string, x: string, sex?: 'm' | 'f'): { rel: string; call?: string }[] {
    const out: { rel: string; call?: string }[] = [];
    for (const f of this.readings()) {
      if (!f.paths(p, x).length) continue;
      const d = f.describe(p, x, sex);
      if (!out.some((o) => o.rel === d.rel)) out.push(d);
    }
    return out;
  }

  /** p 该怎么叫 x：每一种可能都是同一个叫法才算（“叔叔或伯伯”这种拿不准的、晚辈叫名字的，没有） */
  callOf(p: string, x: string): string | undefined {
    const calls = new Set(this.readings().filter((f) => f.paths(p, x).length).map((f) => f.describe(p, x).call));
    const [c] = [...calls];
    return calls.size === 1 && c && !c.includes('或') ? c : undefined;
  }

  private orderOk(t: Term, want: string, path: KinPath, ego: string): boolean {
    const pivot = SPOUSE_PIVOT.has(t.base) ? path.nodes.at(-2) : path.nodes.at(-1);
    if (pivot === undefined) return true;
    const o = orderOf(t, want);
    if (o) {
      // 叔伯这类比的是父亲：只有正好是父亲的兄弟时才比（父亲的堂兄弟不比）
      const anchor = o.anchor === 'ego' ? ego : path.code.length === want.length ? path.nodes[0] : undefined;
      if (anchor !== undefined) {
        const r = this.isOlder(pivot, anchor);
        if (r !== undefined && r !== o.older) return false;
      }
    }
    const n = RANK_NUM[t.rank ?? ''];
    const r = RANK_NUM[this.rankOf(pivot)];
    return n === undefined || r === undefined || n === r;
  }

  /**
   * 说话人可以跟着谁的角度叫 x：自己、自己的孩子；x 是配偶家的人时，还有配偶（妻子跟着丈夫叫“大哥”）；
   * x 是同辈或长辈时，还有家里所有的晚辈（小姑对侄女说“二叔”）。
   * x 是晚辈时只跟着自己的孩子和孙辈叫（母亲管大儿子叫“哥哥”、奶奶对孙女说“快叫二叔”可以，姑姑管侄女叫“姐”不行）。
   * 配偶除了记下的，还有 adjacency() 从“同一个孩子的父亲和母亲”推出来的：正文常常只交代“父亲沈立山”“母亲许静”，
   * 不单独说两人是夫妻。找走法时用的就是这个推断，这里不用的话，走法经过丈夫（丈夫的妹夫），却不许跟着丈夫叫“妹夫”。
   */
  views(s: string, x: string): string[] {
    const S = this.find(s);
    // 记下的配偶只有一个；推出来的可能不止一个（两个孩子各有各的母亲，哪一个都没记成妻子），找走法时都算，这里也都算
    const sps = (this.adjacency().get(S) ?? []).filter(([l]) => 'HWE'.includes(l)).map(([, m]) => m);
    const out = new Set<string>([S]);
    const own = this.paths(S, x)[0];
    if (own && !blood(own.code)) for (const sp of sps) if (!sp.startsWith('#')) out.add(sp);
    const named = this.named();
    for (const j of named) {
      const n = this.get(j);
      const ps = [n.F, n.M, ...n.up].filter((p): p is string => p !== undefined).map((p) => this.find(p));
      if (ps.includes(S) || sps.some((sp) => ps.includes(sp))) out.add(j);
    }
    const g = this.gen(S, x);
    if (g !== undefined && g >= 0) {
      for (const j of named) {
        if ((this.gen(j, S) ?? 0) > 0 || sps.some((sp) => (this.gen(j, sp) ?? 0) > 0)) out.add(j);
      }
    } else if (g !== undefined) {
      // x 是晚辈：除了自己的孩子，还有自己（和配偶）的孙辈
      const grand = (j: string, a: string) => this.paths(j, a).some((q) => q.code.length >= 2 && /^[FMP]+$/.test(q.code));
      for (const j of named) if (grand(j, S) || sps.some((sp) => grand(j, sp))) out.add(j);
    }
    return [...out];
  }

  /**
   * x 是 p 的什么人（rel），p 该怎么叫 x（call，晚辈一般叫名字，没有）。
   * 不知道男女的地方两种都试；sex 是用错的称呼透露的男女（“妹妹”是女的），对得上就用它。
   */
  describe(p: string, x: string, sex?: 'm' | 'f'): { rel: string; call?: string } {
    if (this.stepParents.has(`${p}|${x}`)) {
      const gender = this.get(x).g;
      return { rel: gender === 'f' ? '继母' : gender === 'm' ? '继父' : '继父母' };
    }
    const path = this.paths(p, x)[0];
    if (!path) return { rel: '亲戚' };
    let codes = [''];
    for (const l of path.code) codes = codes.flatMap((c) => [...(WILD[l] ?? l)].map((k) => c + k));
    if (codes.length > 4) codes = [path.code];
    const hinted = sex ? codes.filter((c) => sexOf(c.at(-1)!) === sex) : [];
    const vs = (hinted.length ? hinted : codes).map((code) => this.describeExact(p, { code, nodes: path.nodes }));
    const rels = [...new Set(vs.map((v) => v.rel))];
    const calls = [...new Set(vs.map((v) => v.call))];
    return { rel: rels.join('或'), ...(calls.length === 1 && calls[0] ? { call: calls[0] } : {}) };
  }

  private describeExact(p: string, path: KinPath): { rel: string; call?: string } {
    const { code, nodes } = path;
    const X = nodes.at(-1)!;
    const o = (a?: string, b?: string) => (a !== undefined && b !== undefined ? this.isOlder(a, b) : undefined);
    const pick = (b: boolean | undefined, older: string, younger: string, either: string) => (b === true ? older : b === false ? younger : either);
    const rk = (n?: string) => { const r = n !== undefined ? this.rankOf(n) : ''; return r === '老' ? '' : r; };
    const ranked = (n: string | undefined, short: string, plain: string) => (rk(n) ? rk(n) + short : plain);
    switch (code) {
      case '': return { rel: '自己' };
      case 'F': return { rel: '父亲', call: '爸' };
      case 'M': return { rel: '母亲', call: '妈' };
      case 'FF': return { rel: '爷爷', call: '爷爷' };
      case 'FM': return { rel: '奶奶', call: '奶奶' };
      case 'MF': return { rel: '外公', call: '外公' };
      case 'MM': return { rel: '外婆', call: '外婆' };
      case 'FB': {
        const b = o(X, nodes[0]);
        const rel = pick(b, '伯伯', '叔叔', '叔叔或伯伯');
        return { rel, call: b === undefined ? rel : ranked(X, b ? '伯' : '叔', rel) };
      }
      case 'FZ': return { rel: '姑姑', call: ranked(X, '姑', '姑姑') };
      case 'MB': return { rel: '舅舅', call: ranked(X, '舅', '舅舅') };
      case 'MZ': return { rel: '姨', call: ranked(X, '姨', '姨') };
      case 'FBW': {
        const b = o(nodes[1], nodes[0]);
        const rel = pick(b, '伯母', '婶婶', '婶婶或伯母');
        return { rel, call: b === false ? ranked(nodes[1], '婶', rel) : rel };
      }
      case 'FZH': return { rel: '姑父', call: '姑父' };
      case 'MBW': return { rel: '舅妈', call: ranked(nodes[1], '舅妈', '舅妈') };
      case 'MZH': return { rel: '姨父', call: '姨父' };
      case 'B': { const b = o(X, p); return { rel: pick(b, '哥哥', '弟弟', '兄弟'), ...(b ? { call: ranked(X, '哥', '哥') } : {}) }; }
      case 'Z': { const b = o(X, p); return { rel: pick(b, '姐姐', '妹妹', '姐妹'), ...(b ? { call: ranked(X, '姐', '姐') } : {}) }; }
      case 'H': return { rel: '丈夫' };
      case 'W': return { rel: '妻子' };
      case 'S': return { rel: '儿子' };
      case 'D': return { rel: '女儿' };
      case 'FBS': { const b = o(X, p); return { rel: pick(b, '堂哥', '堂弟', '堂兄弟'), ...(b ? { call: '哥' } : {}) }; }
      case 'FBD': { const b = o(X, p); return { rel: pick(b, '堂姐', '堂妹', '堂姐妹'), ...(b ? { call: '姐' } : {}) }; }
      case 'FZS': case 'MBS': case 'MZS': { const b = o(X, p); return { rel: pick(b, '表哥', '表弟', '表兄弟'), ...(b ? { call: '表哥' } : {}) }; }
      case 'FZD': case 'MBD': case 'MZD': { const b = o(X, p); return { rel: pick(b, '表姐', '表妹', '表姐妹'), ...(b ? { call: '表姐' } : {}) }; }
      case 'BS': case 'HBS': case 'WBS': return { rel: '侄子' };
      case 'BD': case 'HBD': case 'WBD': return { rel: '侄女' };
      case 'ZS': case 'HZS': case 'WZS': return { rel: '外甥' };
      case 'ZD': case 'HZD': case 'WZD': return { rel: '外甥女' };
      case 'BW': { const b = o(nodes[0], p); return { rel: pick(b, '嫂子', '弟媳', '兄弟的妻子'), ...(b ? { call: ranked(nodes[0], '嫂', '嫂子') } : {}) }; }
      case 'ZH': { const b = o(nodes[0], p); return { rel: pick(b, '姐夫', '妹夫', '姐妹的丈夫'), ...(b ? { call: '姐夫' } : {}) }; }
      case 'HF': return { rel: '公公', call: '爸' };
      case 'HM': return { rel: '婆婆', call: '妈' };
      case 'WF': return { rel: '岳父', call: '爸' };
      case 'WM': return { rel: '岳母', call: '妈' };
      case 'HB': case 'WB': return { rel: `${code[0] === 'H' ? '丈夫' : '妻子'}的${pick(o(X, nodes[0]), '哥哥', '弟弟', '兄弟')}` };
      case 'HZ': case 'WZ': return { rel: `${code[0] === 'H' ? '丈夫' : '妻子'}的${pick(o(X, nodes[0]), '姐姐', '妹妹', '姐妹')}` };
      case 'SS': return { rel: '孙子' };
      case 'SD': return { rel: '孙女' };
      case 'DS': return { rel: '外孙' };
      case 'DD': return { rel: '外孙女' };
      default: {
        const g = genOf(code);
        return { rel: g > 0 ? '长辈' : g < 0 ? '晚辈' : '同辈亲戚' };
      }
    }
  }
}

// ---------- 从人物关系建家谱 ----------

/** 作者写的“韩舟管爷爷叫外公”：韩舟说到爷爷，要叫外公 */
export interface AddressRule { speaker: string; other: string; term: string }
export interface KinStatement { x: string; e: string; term: string }

/**
 * 作者明说这个人不是亲戚：“不是沈家的亲戚”“不是亲属”“不是沈家人”“不是一家人”。这几个词要在小句收尾的位置，“不是”后面也不是又一个“不”：
 * “不是不关心家人”“不是那种不顾家人的人”说的不是这回事。
 */
const NOT_RELATIVE = /不是(?!不)[^，,。；;]*?(?:亲戚|亲属|亲人|家人|一家人?|一家的)(?:关系)?$/;
/** 工作、身份上的关系，以这些词收尾才算 */
const ROLE = /(?:老板|老板娘|上司|领导|下属|同事|员工|雇主|东家|掌柜|监护人|老师|学生|师父|师傅|徒弟|担保人|合伙人|搭档|房东|房客|当家人|继承人)$/;

/**
 * 小句开头只有这些字的，是接着说上一个人：“现在是沈若溪的未婚夫”“他也是沈若溪的父亲”“更是沈若溪的父亲”“但不是亲戚”。
 * 只收不改变意思的副词和时间词；“可能”“据说”“自称”这类猜测、转述的说法不收，那样的小句不当成作者写定的事实。
 * 几个字的写在前面：“本来”要先于“本”试，“实际上”要先于“实际”试。
 * “对外”“名义上”“至少”这类改变意思或者打折扣的不收。
 */
const CARRY_ON = /^(?:他们|她们|两人|二人|他|她|现在|如今|目前|后来|以前|从前|当年|曾经|原来|原本|本来|其实|同时|而且|并且|另外|但是|可是|不过|只是|已经|一直|仍然|依然|实际上|事实上|确实|的确|根本|从来|压根|当然|完全|绝对|至今|之后|此后|婚后|最初|起初|最后|最终|这个人|此人|更重要的|按辈分|论辈分|说起来|算起来|不仅|不但|不只|不光|不单|实际|此外|之前|过去|早年|早先|生前|同样|其次|首先|平时|一向|向来|始终|恰好|正好|恰恰|居然|竟然|果然|毕竟|到底|终究|总归|好歹|私下|但|可|却|而|并|也|又|还|就|则|才|都|已|曾|仍|算|更|既|亦|乃|正|便|原|本|绝|另|竟)+/;

/**
 * 作者写定的一行拆成“x 是 e 的什么人”和称呼规则。认得的写法：
 * “沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲”“韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公”
 * “沈立言是沈知秋的二叔，他女儿沈若溪是沈知秋的堂妹”“韩舟是沈立梅（沈知秋的小姑）的儿子”。
 * 名字要能对上已知人物（名字或称呼）；认不出来的部分跳过，不猜：这里拆出来的关系不经核对直接进家谱，
 * 比正文里记下的都优先，拆错了没有任何提示。
 */
export function parseAuthored(line: string, characters: Character[]): { statements: KinStatement[]; rules: AddressRule[]; subjects: string[]; denied: string[] } {
  if (english(line)) return englishAuthored(line, characters);
  const statements: KinStatement[] = [];
  const rules: AddressRule[] = [];
  /** 这一行写到的人（“谁是……”“谁不是……”的“谁”） */
  const subjects = new Set<string>();
  /** 作者明说不是亲戚的人 */
  const denied = new Set<string>();
  // 名字两边的星号是 Markdown 的加粗、斜体（“**韩舟**是……”），不是名字的一部分
  const text = line.replace(/\*/g, '');
  const who = (s: string) => findCharacter(characters, s.trim())?.name;
  /** 以哪个人物的名字结尾；取最长的，免得“沈立”配上“沈立言” */
  const endsWith = (s: string) => characters.filter((c) => s.endsWith(c.name)).sort((a, b) => b.name.length - a.name.length)[0]?.name;
  /** “他女儿沈若溪”“妻子周岚”“沈立山的弟弟沈立言”：亲属称呼后面跟着名字，说的是这个名字的人 */
  const named = (head: string) => {
    const name = endsWith(head);
    if (!name) return undefined;
    const term = head.slice(0, -name.length).trim().replace(/^(?:.*的|[他她])/, '');
    return kinPaths(term) || stepKin(term) ? name : undefined;
  };
  /**
   * 小句开头（“是”“不是”前面）说的是谁。空的、只有“他”“也”“但”“现在”这些字的（见 CARRY_ON）：接着说上一个人。
   * 有字却认不出是谁的（转述“林青以为沈立言是……”、还没出场的人“苏婉是……”、别的东西“茶庄是……”）返回 null：
   * 这一小句不是在说上一个人，后面省掉主语的小句也不知道在说谁了。
   * 以前都记到上一个人头上，“沈立言是沈知秋的二叔，他女儿沈若溪是沈知秋的堂妹”多出一条“沈立言是沈知秋的堂妹”。
   */
  const topic = (raw: string): string | null | undefined => {
    const head = raw.trim();
    if (!head) return undefined;
    const rest = head.replace(CARRY_ON, '');
    const s = who(head) ?? named(head) ?? (rest && rest !== head ? who(rest) ?? named(rest) : undefined);
    return s ?? (rest ? null : undefined);
  };
  // 括号里的补充：紧跟在一个人的名字后面的（“韩舟是沈立梅（沈知秋的小姑）的儿子”）说的是那个人，其余的说的是这一行的主语
  const extra = [...text.matchAll(/[（(]([^）)]*)[）)]/g)].map((m) => ({ text: m[1]!, owner: endsWith(text.slice(0, m.index)) }));
  const main = text.replace(/[（(][^）)]*[）)]/g, '');
  let subject: string | undefined;
  const clauses = main.split(/[，,；;。]/).map((c) => c.trim()).filter(Boolean);
  const read = (c: string) => {
    const neg = c.match(/^(.*?)不是/);
    if (neg) {
      const s = topic(neg[1]!);
      if (s !== undefined) subject = s ?? undefined;
      if (s) subjects.add(s);
      // “林青不是沈家的亲戚”“……，不是亲戚”：明说是外人。别的否定（“不是陆衡的女朋友”“不是亲生的”）不算
      if (subject && NOT_RELATIVE.test(c)) denied.add(subject);
      return;
    }
    const addr = c.match(/^(.*?)管(.+?)叫(.+)$/);
    if (addr) {
      const sp = addr[1]!.trim() ? who(addr[1]!) : subject;
      if (sp) rules.push({ speaker: sp, other: addr[2]!.trim(), term: addr[3]!.trim() });
      return;
    }
    let rest = c;
    const is = c.match(/^(.*?)是(.+)$/);
    if (is) {
      const s = topic(is[1]!);
      if (s === null) { subject = undefined; return; }
      if (s) { subject = s; subjects.add(s); }
      rest = is[2]!;
    }
    rest = rest.replace(/^(?:现在|也|又|还|就|则)?是?/, '');
    const of = rest.match(/^(.+?)的([^的]+)$/);
    if (!subject || !of) return;
    for (const o of of[1]!.split(/[和与跟、及]/)) {
      const e = who(o);
      if (e && e !== subject) statements.push({ x: subject, e, term: of[2]!.trim() });
    }
  };
  clauses.forEach((c, i) => {
    read(c);
    if (i !== 0) return;
    const lead = subject;
    for (const x of extra) {
      subject = x.owner ?? lead;
      read(x.text);
    }
    subject = lead;
  });
  return { statements, rules, subjects: [...subjects], denied: [...denied] };
}

export interface FamilyInfo {
  family: Family;
  rules: AddressRule[];
  /** English terms such as "uncle" name a relative without specifying a branch. */
  links?: KinStatement[];
  /** 亲属称呼是从谁的角度叫的（通常是主角）；推不出来就没有 */
  viewpoint?: string;
  /** 和先记下的对不上、没进家谱的（人物称呼带出来的、提取记下的） */
  dropped: (KinStatement & { reason: string })[];
  /**
   * 记下过是亲戚、却放不进家谱的人：只用“表弟”“侄女”这种有几种走法的称呼记过，或者那条关系没收。
   * 他们不是外人，只是不知道具体是哪一支：他们怎么叫别人，判断不了，不能按外人去查
   */
  unplaced?: Set<string>;
}

/**
 * 用作者写定的行和提取记下的现在的关系建家谱。
 * 人物的亲属称呼（沈立言也叫“二叔”）通常是主角的叫法：记下的关系里，称呼和关系对得上的（“沈立梅是沈知秋的小姑”，
 * 沈立梅也叫“小姑”）大多指向同一个人，就把他当成视角人物，其余的亲属称呼也按他的角度记进家谱。
 *
 * 先记作者写定的，再记人物称呼带出来的，最后按场次先后记提取的关系。后记的和先记的对不上（有两个父亲、父母会是兄妹、
 * 男女对不上、年纪排行相反）就不记：测试书第 8 场的叙述把韩舟写成了二叔的儿子，提取照记，
 * 可第 2 场已经记了韩舟是小姑的儿子，二叔和小姑是兄妹；记进去以后，第 15 场的检查就要韩舟管二舅叫“爸”。
 */
export function buildFamily(state: State, authored: string[]): FamilyInfo {
  return build(state, authored).info;
}

/** 带着亲属的字、说的却不是亲属的说法：师父、师兄、徒弟、学姐、老板娘、大夫 */
const NOT_KINISH = /师[父兄弟姐妹]|徒弟|学[姐妹弟]|老板娘|姑娘|大夫|哥们|姐们/g;
/** 恋爱关系的说法，以这些词收尾才算（“前女友的上司”不是） */
const ROMANCE = /(?:男友|女友|男朋友|女朋友|恋人|情侣|情人|对象|爱人)$/;
/** 说法里带着这些字，就还是在说亲属（养父、干爹、义兄、表舅、名义上的父亲、干女儿），哪怕称呼表里没有这个词 */
const KINISH = /[父母爸妈爹娘爷奶姥叔伯姑舅姨婶嫂哥姐弟妹兄夫妻孙侄甥媳婿亲养义]|儿子|女儿/;

/**
 * 称呼表里有、却不是拿来叫人的词：说的是“谁的女儿”“谁的丈夫”，换一个人说指的就是另一个人（和 relations.ts 的 RELATIONAL 对应）；
 * “太太”多半是旧式人家下人嘴里的“老爷、太太”。人物带着这种称呼，不等于他是视角人物的女儿、妻子。
 */
const NOT_ADDRESS = new Set('女儿 儿子 丈夫 妻子 老公 老婆 太太 孙子 孙女 外孙 外孙女 侄子 侄儿 侄女 外甥 外甥女 女婿 儿媳 儿媳妇'.split(' '));
/**
 * “x 是 e 的 term”这句话里，c 是 viewpoint 的哪种亲戚（走法）。说的不是这两个人、不是亲属称呼、推不出来的，是 undefined。
 * 反过来说的也算（“沈知秋是沈立山的女儿”，沈立山就是沈知秋的父亲或母亲）：存档里父母子女多半是这么记的。
 */
function statedAs(s: KinStatement, c: string, viewpoint: string): string[] | undefined {
  if (s.x === c && s.e === viewpoint) return kinPaths(s.term);
  if (s.x !== viewpoint || s.e !== c) return undefined;
  const f = new Family();
  f.record(s);
  f.settle();
  const codes = f.kin(viewpoint, c);
  return codes.length ? codes : undefined;
}
/** 写明的和称呼说的是不同的亲戚（“父亲”和“大哥”）：走法没有对得上的。有一边不知道就不算 */
const otherKin = (stated: string[] | undefined, alias: string[] | undefined) => !!stated && !!alias && !stated.some((q) => alias.some((p) => codeIs(q, p)));

/** noAliasFor：这些人物的称呼不拿来推“他是视角人物的谁”（见 kinGuard） */
function build(state: State, authored: string[], noAliasFor?: Set<string>): { info: FamilyInfo; notKin: Set<string>; fromAliases: KinStatement[] } {
  const fromAuthor: KinStatement[] = [];
  const rules: AddressRule[] = [];
  const subjects = new Set<string>();
  const denied = new Set<string>();
  for (const l of authored) {
    const p = parseAuthored(l, state.characters);
    fromAuthor.push(...p.statements);
    rules.push(...p.rules);
    p.subjects.forEach((s) => subjects.add(s));
    p.denied.forEach((s) => denied.add(s));
  }
  // 血亲不会结束。正文新交代了另一层关系（到二叔的茶庄上班，二叔成了“老板”），旧的“二叔”会被记上到这一场为止（见 mergeRelations）：
  // 只用现在的关系建家谱的话，这一对人物的亲属连线就没了，视角人物可能推不出来，“陈建是沈知秋的父亲”也拦不住。
  // 所以被关掉的血亲称呼照样用。后来同一个方向又说到亲属的是改口（妹妹→表妹、父亲→养父），旧的不用；配偶、姻亲会变，也不用
  const termsOf = (r: Relation) => r.relation.split(/[，,、；;]/).map((t) => t.trim()).filter(Boolean);
  const bloodTerm = (t: string) => kinPaths(t)?.every((p) => blood(p)) ?? false;
  // 后来说成恋人的也算改口：先记下“哥哥”的多半是口头的“哥”，不是血亲。不这样的话男朋友的父亲成了自己的父亲，
  // 两人结婚时“丈夫”还会被 kinGuard 拒收（夫妻又是兄妹）
  const kinAgain = (t: string) => kinPaths(t) !== undefined || stepKin(t) || formerSpouse(t) || KINISH.test(t.replace(NOT_KINISH, '')) || ROMANCE.test(t);
  const stillKin = (r: Relation) => termsOf(r).some(bloodTerm)
    && !state.relations.some((x) => x !== r && x.a === r.a && x.b === r.b && x.since >= r.until! && termsOf(x).some(kinAgain));
  /** 建家谱用的关系，和每一条里用得上的称呼（被关掉的只用血亲称呼） */
  const used = state.relations.filter((x) => x.until === undefined || stillKin(x)).sort((p, q) => p.since - q.since)
    .map((r) => ({ r, terms: termsOf(r).filter((t) => r.until === undefined || bloodTerm(t)) }));
  // 作者写成外人的人：提取记下的他的亲属关系不用，那多半是从叫错的正文里记下来的（陆衡说“二伯”，就记了“沈立言是陆衡的二伯”）。
  // 以前只要在作者行里当过主语、又没被作者写成亲戚就算。可主语只是写法：“沈知秋是陆衡的前女友”的主语是家里人，
  // “沈立言是茶庄现在的当家人”和亲属无关；亲属关系全靠从正文里记的书，主角就这么被移出了家谱。所以要有依据才算：
  // 作者明说不是亲戚；或者作者把他写成家里某个人（作者写成亲戚的人）的非亲属（“陆衡是沈知秋的前男友”）；
  // 或者正文里记下的、和他有亲属关系的人不到两个（一个可能是叫错带出来的，两个以上多半真是家里人）
  const kinByAuthor = new Set(fromAuthor.filter((s) => kinPaths(s.term) || stepKin(s.term)).flatMap((s) => [s.x, s.e]));
  // 工作、身份上的关系（老板、同事、监护人）说明不了是不是亲戚：家里的茶庄，二叔也是老板。这类不算依据，照旧看正文里带出的亲属关系够不够两个人
  const outsiderOf = (n: string) => fromAuthor.some((s) => s.x === n && !kinPaths(s.term) && !stepKin(s.term) && !ROLE.test(s.term) && kinByAuthor.has(s.e));
  const kinLinks = (n: string) => new Set(used.filter(({ r, terms }) => (r.a === n || r.b === n) && terms.some((t) => kinPaths(t) || stepKin(t)))
    .map(({ r }) => (r.a === n ? r.b : r.a))).size;
  const notKin = new Set([...subjects].filter((n) => !kinByAuthor.has(n) && (denied.has(n) || outsiderOf(n) || kinLinks(n) < 2)));
  const extracted: KinStatement[] = [];
  for (const { r, terms } of used) {
    for (const term of terms) {
      if ((kinPaths(term) || stepKin(term)) && (notKin.has(r.a) || notKin.has(r.b))) continue;
      extracted.push({ x: r.a, e: r.b, term });
    }
  }
  const family = new Family();
  // 视角人物：称呼和关系对得上的，至少两条，而且占三分之二以上
  const votes = new Map<string, number>();
  for (const s of [...fromAuthor, ...extracted]) {
    const c = findCharacter(state.characters, s.x);
    if (c && formsOf(c).includes(s.term) && kinPaths(s.term)) votes.set(s.e, (votes.get(s.e) ?? 0) + 1);
  }
  const total = [...votes.values()].reduce((a, b) => a + b, 0);
  const top = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
  const viewpoint = top && top[1] >= 2 && top[1] >= (total * 2) / 3 ? top[0] : undefined;
  // 人物的称呼是他第一次出场时正文里别人对他的叫法，多半是视角人物的，所以当成“他是视角人物的<称呼>”。
  // 可也可能是别人的叫法（父亲出场时弟弟妹妹叫他“大哥”），或者根本不是叫法（“女儿”“太太”）。这两种不拿来推：
  // 作者或正文已经写明他是视角人物的另一种亲戚（父亲）的，以写明的为准；NOT_ADDRESS 里的词不算叫法
  const fromAliases: KinStatement[] = [];
  if (viewpoint) {
    for (const c of state.characters) {
      if (c.name === viewpoint || noAliasFor?.has(c.name)) continue;
      const stated = [...fromAuthor, ...extracted].map((s) => statedAs(s, c.name, viewpoint));
      for (const f of formsOf(c)) {
        if (!kinPaths(f) || NOT_ADDRESS.has(f) || stated.some((p) => otherKin(p, kinPaths(f)))) continue;
        if (![...fromAuthor, ...extracted].some((s) => s.x === c.name && s.term === f)) fromAliases.push({ x: c.name, e: viewpoint, term: f });
      }
    }
  }
  // 表哥这种有几种走法的，推不出是哪边，不记关系（年纪照样记）
  for (const s of fromAuthor) family.record(s);
  family.settle();
  const dropped: FamilyInfo['dropped'] = [];
  const kept: KinStatement[] = [];
  for (const s of [...fromAliases, ...extracted]) {
    const reason = family.tryAdd([s], false);
    if (reason) dropped.push({ ...s, reason }); else kept.push(s);
  }
  // 年纪和排行等全部关系记完再记（要用到 e 的父亲是谁）；作者写的相反了也不报
  for (const s of fromAuthor) family.noteOrder(s.x, s.e, s.term);
  for (const s of kept) if (!family.noteOrder(s.x, s.e, s.term)) dropped.push({ ...s, reason: '年纪或排行和已经记下的相反' });
  const unplaced = new Set([...fromAuthor, ...fromAliases, ...extracted]
    .filter((s) => kinPaths(s.term) || stepKin(s.term)).flatMap((s) => [s.x, s.e]).filter((n) => !family.has(n)));
  const links = [...fromAuthor, ...kept].filter((s) => english(s.term) && kinPaths(s.term));
  return { info: { family, rules, ...(links.length ? { links } : {}), ...(viewpoint ? { viewpoint } : {}), dropped, unplaced }, notKin, fromAliases };
}

/**
 * 提取时用：新记的亲属关系和已经记下的（作者写定的、人物称呼带出来的、之前提取的）对不上，返回原因，不收。
 * 收下的记进这份家谱，同一场后面的关系接着和它比。作者写成外人的人，不比（建家谱时本来就不用）。
 */
export function kinGuard(state: State, authored: string[]): (a: string, b: string, relation: string) => string | undefined {
  let { info, notKin, fromAliases } = build(state, authored);
  const accepted: KinStatement[][] = [];
  const skipped = new Set<string>();
  return (a, b, relation) => {
    if (notKin.has(a) || notKin.has(b)) return undefined;
    const items = relation.split(/[，,、；;]/).map((t) => t.trim()).filter((t) => kinPaths(t) || stepKin(t) || formerSpouse(t)).map((term) => ({ x: a, e: b, term }));
    if (!items.length) return undefined;
    for (const { term } of items) {
      if (!english(term)) continue;
      const prior = conflictingKin(info, b, a, term);
      if (prior) return 'Conflicting relationship. ' + a + ' is ' + b + '’s ' + prior + '.';
    }
    let why = info.family.tryAdd(items);
    // 正文写明某个人是视角人物的另一种亲戚（父亲），拦住它的只是这个人的称呼带出来的猜测（称呼“大哥”→ 哥哥）：
    // 那个称呼不是视角人物的叫法。去掉他的称呼重建家谱，把这一场已经收下的重放一遍再试，放得进去就收。
    // 只管他和视角人物之间的这一句（正着说、反着说都算）：别人和他的关系对不上他的称呼（“韩舟是沈立言的儿子”对上称呼“二叔”），照旧以称呼为准
    const vp = info.viewpoint;
    const c = b === vp ? a : a === vp ? b : undefined;
    if (why && vp && c && fromAliases.some((s) => s.x === c && items.some((it) => otherKin(statedAs(it, c, vp), kinPaths(s.term))))) {
      const alt = build(state, authored, new Set([...skipped, c]));
      for (const prev of accepted) alt.info.family.tryAdd(prev);
      if (!alt.info.family.tryAdd(items)) {
        ({ info, notKin, fromAliases } = alt);
        skipped.add(c);
        why = undefined;
      }
    }
    if (!why) {
      accepted.push(items);
      for (const item of items) if (english(item.term)) (info.links ??= []).push(item);
    } else if (english(relation)) return 'This would conflict with a recorded family relationship involving ' + a + ' and ' + b + '.';
    return why ? `和已经记下的亲属关系对不上：${why}` : undefined;
  };
}

// ---------- 在对话里找 ----------

export interface AddressCandidate {
  /** 第几句对话（给模型标说话人用） */
  n: number;
  quote: string;
  /** 这句话在正文里的位置（开头的引号） */
  at: number;
  /** 称呼在这句话里的位置 */
  pos: number;
  /** 用的称呼 */
  form: string;
  /** 指的是谁：人物名字；作者规则里的叫法（“爷爷”）不一定是记下的人物；没有的要问模型 */
  target?: string;
  rule?: AddressRule;
}

/** “你二叔”“她爷爷”“他们外婆”“你那个二叔”“人家二叔”“别人家的小姑”“谁家二叔”：说的是别人的亲戚 */
const OTHERS = /(?:(?:你|您|他|她)们?(?:[那这][个位]?)?|人家|别人家?|谁家?)(?:的|家的?)?$/;
/** “同学的二叔”“朋友家的小姑”：“的”前面是说人的词，说的是那个人的亲戚 */
const PERSON_NOUN = /(?:同学|朋友|同事|邻居|老师|老板|领导|师傅|师父|徒弟|上司|客人|房东|男友|女友|男朋友|女朋友|对象|媳妇|孩子)$/;
/** 记下的称呼后面跟着这些字，是另一个词：小姑娘、小姑子、二叔公、堂妹夫、姑妈的“姑”后面的“妈” */
const LONGER_AFTER = '们子兄弟姐妹侄甥嫂俩娘母父叔伯姑舅姨婶公婆夫爷奶妈爸';
/** 名字后面跟的称呼：“周岚婶”“知秋姐”“立言叔” */
const SUFFIX = ['哥哥', '姐姐', '弟弟', '妹妹', '叔叔', '伯伯', '婶婶', '婶子', '嫂子', '哥', '姐', '弟', '妹', '叔', '伯', '婶', '姨', '嫂'];
/** 单独出现时要问指的是谁的称呼：兄弟姐妹、叔伯姑舅姨和他们的配偶、堂表、侄甥、嫂子姐夫。父母祖辈默认是说话人自己的，不问 */
const BARE = KIN.filter(([p]) => /^(?:B|Z|FB|FZ|MB|MZ|FBW|FZH|MBW|MZH|FBS|FBD|FZS|FZD|BS|BD|ZS|ZD|BW|ZH)(?: |$)/.test(p))
  .flatMap(([, t]) => t.split(' '))
  .filter((t) => t !== '兄' && t !== '弟妹')
  .sort((a, b) => b.length - a.length);
const BARE_RE = new RegExp(`([大二三四五六七八九十小老幺]?)(${BARE.join('|')})`, 'g');
/** 后面跟着这些字的是合称或别的词：姐妹们、兄弟、叔侄、姑娘、伯父母 */
const STOP_AFTER = '们子兄弟姐妹侄甥嫂俩娘母父叔伯姑舅姨婶';
const stopAfter = (c: string | undefined) => c !== undefined && STOP_AFTER.includes(c);
/** 前面是这些字的不是亲属：师兄、徒弟、阿姨、学姐 */
const STOP_BEFORE = '兄弟姐妹师徒阿学表堂侄';

/** 省略号或破折号后面紧跟着的亲属称呼：“二叔——爸在打电话”里的“爸” */
const NEXT_TERM = new RegExp(`^(?:…|\\.{2,}|—|－|-)+[，,\\s]*([大二三四五六七八九十小老幺]?(?:${[...KIN_PATHS.keys()].sort((a, b) => b.length - a.length).join('|')}))`);

/**
 * 说完马上改口的不算：“看见二哥……不，是外公”“关于二叔……”他顿了顿，“我是说，舅舅”“二叔——爸在打电话”。
 * end 是称呼后面一个字在正文里的位置，form 是这个称呼；中间隔着一小段叙述也认。
 */
function corrected(scene: string, end: number, form: string): boolean {
  const after = scene.slice(end, end + 40).replace(/^([^“”]*)”[^“”]{0,20}“/, '$1');
  // “不”前面要有省略号或破折号：“二叔，不是我说你”“二叔不是坏人”不是改口
  if (/^(?:…|\.{2,}|—|－|-)+[，,\s]*(?:不[，,。、！!]|不是|不对)/.test(after) || /^[…\.。—\-－，,\s]*(?:我是说|我的意思是)/.test(after)) return true;
  // 直接换成另一种亲戚的叫法也是改口；“二叔……二叔！”“爸……爸爸”是同一种，不算
  const next = NEXT_TERM.exec(after)?.[1];
  const a = parseTerm(form)?.paths.join(' ');
  const b = next ? parseTerm(next)?.paths.join(' ') : undefined;
  return b !== undefined && b !== a;
}

/** 客气话：小姐、小哥、老弟、老兄 */
function social(rank: string, base: string): boolean {
  return (rank === '小' && /^(?:姐|姐姐|哥|哥哥|弟|弟弟)$/.test(base)) || (rank === '老' && /^(?:哥|哥哥|姐|姐姐|弟|弟弟|妹|妹妹)$/.test(base));
}

/**
 * 对话里出现的亲属称呼：
 * - 人物的名字或称呼是亲属称呼的（沈立言也叫“二叔”），加上作者规则里的叫法：指的是谁已知；
 * - 名字后面跟称呼的（“周岚婶”）：指的就是这个人；
 * - 其余单独出现的称呼（“二伯”“二姐”）：要问模型指的是谁。
 */
export function findCandidates(scene: string, state: State, info: FamilyInfo): Omit<AddressCandidate, 'n'>[] {
  if (english(scene)) return englishCandidates(scene, state);
  const known: { form: string; target: string; rule?: AddressRule }[] = [];
  // “女儿”“丈夫”“太太”不是叫法（见 NOT_ADDRESS）：“我女儿从小就倔”说的是说话人自己的女儿，不是在叫带着这个称呼的人物
  for (const c of state.characters) for (const f of formsOf(c)) if (kinPaths(f) && !NOT_ADDRESS.has(f)) known.push({ form: f, target: c.name });
  for (const r of info.rules) {
    const c = findCharacter(state.characters, r.other);
    for (const f of c ? formsOf(c) : [r.other]) if (f !== r.term && kinPaths(f)) known.push({ form: f, target: c?.name ?? r.other, rule: r });
  }
  // 名字的写法：全名、三个字的名字去掉姓、不是亲属称呼的称呼
  const nameForms: { form: string; target: string }[] = [];
  for (const c of state.characters) {
    if (!info.family.has(c.name)) continue;
    const fs = new Set([c.name, ...(c.name.length === 3 ? [c.name.slice(1)] : []), ...(c.aliases ?? []).filter((a) => a.length >= 2 && !kinPaths(a))]);
    for (const f of fs) nameForms.push({ form: f, target: c.name });
  }
  nameForms.sort((a, b) => b.form.length - a.form.length);
  const allForms = state.characters.flatMap((c) => formsOf(c)).filter((f) => f.length >= 2);
  const suffixRe = new RegExp(`^([二三四五六七八九十大小]?)(${SUFFIX.join('|')})`);
  // 前面是“某人的”：说的是那个人的亲戚（“知秋姐的二叔”“表姐的二叔”“你二叔”“我同学的二叔”），不是说话人自己这么叫。
  // “我的二叔”“咱家的二叔”是自己的；“昨天来的二叔”里的“的”不是这个意思，照查。
  // 前面是“某某家”“某某家的”（“陆家二叔”“老王家的小姑”）：别人家的，不查。这一条宁可少查：
  // “回家二叔已经走了”“在家二叔说了算”“老家二叔来信了”里的“家”不是这个意思，这几句里真叫错了也查不出来
  const owners = [...new Set(state.characters.flatMap((c) => [c.name, ...(c.name.length === 3 ? [c.name.slice(1)] : []), ...(c.aliases ?? [])]))].filter((f) => f.length >= 2);
  const others = (quote: string, i: number): boolean => {
    const before = quote.slice(Math.max(0, i - 12), i);
    if (OTHERS.test(before.slice(-6))) return true;
    const m = /(?:的|家的?)$/.exec(before);
    if (!m) return false;
    const owner = before.slice(0, m.index);
    if (!owner || /(?:我|我们|咱|咱们|俺|自己|自)$/.test(owner)) return false;
    if (m[0] !== '的' && /[\u4e00-\u9fff]$/.test(owner)) return true;
    if (PERSON_NOUN.test(owner)) return true;
    return owners.some((f) => owner.endsWith(f)) || [3, 2, 1].some((n) => owner.length >= n && kinPaths(owner.slice(-n)) !== undefined);
  };

  const out: Omit<AddressCandidate, 'n'>[] = [];
  for (const m of scene.matchAll(/“([^“”]{1,600})”/g)) {
    const quote = m[1]!;
    const at = m.index!;
    const covered = new Array<boolean>(quote.length).fill(false);
    const cover = (i: number, len: number) => { for (let k = i; k < i + len && k < quote.length; k++) covered[k] = true; };
    const seen = new Set<string>();
    const push = (c: Omit<AddressCandidate, 'n' | 'quote' | 'at'>) => {
      const key = `${c.form}|${c.target ?? ''}|${c.rule ? 'rule' : ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ quote, at, ...c });
    };
    for (const f of allForms) for (let i = quote.indexOf(f); i >= 0; i = quote.indexOf(f, i + 1)) cover(i, f.length);
    for (const f of known) {
      for (let i = quote.indexOf(f.form); i >= 0; i = quote.indexOf(f.form, i + 1)) {
        const next = quote[i + f.form.length];
        if (next !== undefined && LONGER_AFTER.includes(next)) continue;
        if (others(quote, i) || corrected(scene, at + 1 + i + f.form.length, f.form)) continue;
        push({ pos: i, form: f.form, target: f.target, ...(f.rule ? { rule: f.rule } : {}) });
        break;
      }
    }
    for (const nf of nameForms) {
      for (let i = quote.indexOf(nf.form); i >= 0; i = quote.indexOf(nf.form, i + 1)) {
        const j = i + nf.form.length;
        const s = quote.slice(j).match(suffixRe);
        if (!s) continue;
        // “你若溪姐”说的是听话人的姐姐：不查，也不再当成单独的称呼问
        cover(j, s[0].length);
        // “知秋小姐”“韩舟小哥”是客气话，和单独出现的“小姐”一样不查（上面已经 cover，后面不会再把“姐”捡出来）
        if (social(s[1]!, s[2]!)) continue;
        if (stopAfter(quote[j + s[0].length]) || others(quote, i) || corrected(scene, at + 1 + j + s[0].length, s[0])) continue;
        push({ pos: j, form: s[0], target: nf.target });
      }
    }
    for (const b of quote.matchAll(BARE_RE)) {
      const i = b.index!;
      const form = b[0];
      const rank = b[1]!;
      const base = b[2]!;
      if (covered.slice(i, i + form.length).some(Boolean)) continue;
      if (stopAfter(quote[i + form.length]) || (i > 0 && STOP_BEFORE.includes(quote[i - 1]!))) continue;
      if (social(rank, base) || others(quote, i) || corrected(scene, at + 1 + i + form.length, form)) continue;
      push({ pos: i, form });
    }
  }
  return out;
}

/**
 * speaker 说这句话的话，用这个称呼对不对。对，或者判断不了，返回 undefined；不对返回原因。
 * 指的是谁（c.target）要已知，而且在家谱里。
 */
export function verdict(speaker: string, c: Omit<AddressCandidate, 'n'>, info: FamilyInfo): { fact: string; claim: string } | undefined {
  if (english(c.form)) return englishVerdict(speaker, c, info);
  if (c.rule) {
    if (c.rule.speaker !== speaker) return undefined;
    return { fact: `${speaker}管${c.rule.other}叫${c.rule.term}`, claim: `${speaker}说到${c.rule.other}叫成了“${c.form}”，该叫“${c.rule.term}”（只是${speaker}这么叫）` };
  }
  const x = c.target;
  const t = parseTerm(c.form);
  const fam = info.family;
  if (!x || !t || !fam.has(x)) return undefined;
  if (!fam.has(speaker)) {
    // 是亲戚、只是放不进家谱：判断不了
    if (info.unplaced?.has(speaker)) return undefined;
    // 外人：只查带排行的；家里有人这么叫就算对
    if (!t.rank || t.rank === '大' || t.rank === '老') return undefined;
    if (fam.anyoneCalls(t, x) !== false) return undefined;
    const vp = info.viewpoint && info.viewpoint !== x && fam.paths(info.viewpoint, x).length ? info.viewpoint : undefined;
    const vc = vp ? fam.describe(vp, x).call : undefined;
    return { fact: `家里没有人管${x}叫“${c.form}”`, claim: `${speaker}管${x}叫“${c.form}”，家里没有人这么叫${vp && vc ? `，${vp}叫“${vc}”` : ''}` };
  }
  if (!fam.paths(speaker, x).length) return undefined;
  if (fam.acceptable(t, speaker, x)) return undefined;
  const all = fam.describeAll(speaker, x, sexOf(t.paths[0]!.at(-1)!));
  if (all.length > 1) {
    // 几种可能拆开去重；有具体说法时不要“晚辈”“长辈”这种笼统的
    const parts = [...new Set(all.flatMap((d) => d.rel.split('或')))];
    const specific = parts.filter((r) => !['长辈', '晚辈', '同辈亲戚', '亲戚'].includes(r));
    const rels = (specific.length ? specific : parts).join('或');
    return { fact: `${x}是${speaker}的${rels}`, claim: `${speaker}管${x}叫“${c.form}”，说不通：${x}是${speaker}的${rels}` };
  }
  const { rel, call } = all[0]!;
  if (rel === '自己') return { fact: `家里没有人管${x}叫“${c.form}”`, claim: `${speaker}自称“${c.form}”，家里没有人这么叫${speaker}` };
  return { fact: `${x}是${speaker}的${rel}`, claim: `${speaker}管${rel}${x}叫“${c.form}”${call ? `，该叫“${call}”` : ''}` };
}

/**
 * 重写提示里的“各人该怎么叫”。只点名一个人该怎么改时，模型常常让别人也跟着改，或者换一个人叫错：
 * 测试书第 8 场，提示说韩舟该叫“二舅”，下一版知秋也跟着叫“二舅”，韩舟又管母亲叫“小姑”。所以写全：
 * - 被叫错的人：names 里（这一场出场的）家里人各该怎么叫他；
 * - 叫错的人：说到 names 里其他家里人该怎么叫。
 * findings 可以是前几版的合在一起，免得改对了的下一版又改回去。叫法拿不准的（几种可能不一样）不写。
 * 格式：“说到沈立言，韩舟叫“二舅”，沈知秋叫“二叔”；说到沈立梅，韩舟叫“妈””。没有可写的返回空字符串。
 */
export function callGuide(info: FamilyInfo, findings: Pick<AddressFinding, 'speaker' | 'target' | 'rule'>[], names: string[]): string {
  if (info.links || info.rules.some((r) => english(r.term))) return englishGuide(info, findings, names);
  const fam = info.family;
  const speakers = [...new Set(findings.map((f) => f.speaker))];
  const present = [...new Set([...speakers, ...names])].filter((n) => fam.has(n));
  const guide = new Map<string, Map<string, string>>();
  const add = (p: string, x: string) => {
    if (p === x || !fam.has(p) || !fam.has(x)) return;
    const call = fam.callOf(p, x);
    if (!call) return;
    if (!guide.has(x)) guide.set(x, new Map());
    guide.get(x)!.set(p, call);
  };
  // 叫错的人排在前面
  const callers = [...speakers, ...present.filter((n) => !speakers.includes(n))];
  for (const f of findings) if (!f.rule) for (const p of callers) add(p, f.target);
  for (const s of speakers) for (const x of present) add(s, x);
  return [...guide].map(([x, m]) => `说到${x}，${[...m].map(([p, c]) => `${p}叫“${c}”`).join('，')}`).join('；');
}

// ---------- 标说话人，查称呼 ----------

const SpeakerSchema = z.object({
  lines: z.array(z.object({
    n: z.number().int(),
    speaker: z.string(),
    refers: z.array(z.object({ term: z.string(), who: z.string() })).optional(),
  })),
});

export interface AddressFinding extends AddressCandidate { speaker: string; target: string; fact: string; claim: string }
export interface AddressResult {
  issues: Issue[];
  /** 可能叫错的对话（说话人对得上才算错） */
  candidates: AddressCandidate[];
  /** 模型标的说话人：编号 → 名字 */
  speakers: Record<number, string>;
  /** 模型说的称呼指的是谁：“编号:称呼” → 名字 */
  referents: Record<string, string>;
  findings: AddressFinding[];
  /** 标说话人没有拿到合法的结果 */
  error?: string;
}

/**
 * 查一场的称呼，template 是 prompts/speakers.md。没有可能叫错的对话就不调用模型。
 * names：这一场出场的人物，说话人只可能是他们。
 */
export async function addressCheck(
  llm: Llm, template: string, state: State, info: FamilyInfo, scene: string, names: string[], step = 'speakers',
): Promise<AddressResult> {
  const en = english(scene);
  const members = [...new Set([...info.family.named(), ...(info.links ?? []).flatMap((s) => [s.x, s.e]),
    ...(en ? info.rules.map((r) => r.other) : [])])].filter((n) => findCharacter(state.characters, n)?.name === n);
  // 这一场出场的人里，至少有一个人说这句话会算错，才值得问；指的是谁不知道的，家里每个人都试一遍
  const could = (c: Omit<AddressCandidate, 'n'>) => c.target !== undefined
    ? names.some((s) => verdict(s, c, info))
    : names.some((s) => members.some((x) => verdict(s, { ...c, target: x }, info)));
  const raw = findCandidates(scene, state, info).filter(could);
  const quotes = [...new Set(raw.map((c) => c.at))].sort((a, b) => a - b);
  const candidates = raw.map((c) => ({ ...c, n: quotes.indexOf(c.at) + 1 }));
  const empty = { issues: [], candidates, speakers: {}, referents: {}, findings: [] };
  if (!candidates.length) return empty;
  // 从后往前插标记，前面的位置不受影响：要问指的是谁的称呼加〖〗，句子前面加编号
  const marks: [number, string][] = [];
  for (const c of candidates) if (c.target === undefined) marks.push([c.at + 1 + c.pos + c.form.length, '〗'], [c.at + 1 + c.pos, '〖']);
  for (const at of quotes) marks.push([at, `〔${quotes.indexOf(at) + 1}〕`]);
  // 同一个位置先插〖再插〗，插完是“〗〖”（两个称呼挨着的时候）
  marks.sort((a, b) => b[0] - a[0] || (a[1] === '〖' ? -1 : 1));
  let marked = scene;
  for (const [i, s] of marks) marked = `${marked.slice(0, i)}${s}${marked.slice(i)}`;
  const listed = [...names, ...(candidates.some((c) => c.target === undefined) ? members.filter((m) => !names.includes(m)) : [])];
  const chars = listed.map((n) => {
    const c = findCharacter(state.characters, n);
    if (!c?.aliases?.length) return n;
    return en ? n + ' (also called ' + c.aliases.join(', ') + ')' : n + '（也叫' + c.aliases.join('、') + '）';
  }).join('\n');
  const speakers: Record<number, string> = {};
  const referents: Record<string, string> = {};
  try {
    const out = await llm.json({ step, prompt: fill(template, { characters: clip(chars, LIMITS.characters), scene: clip(marked, LIMITS.scene) }), temperature: 0.1, maxTokens: 900 }, SpeakerSchema);
    for (const l of out.lines) {
      if (l.n < 1 || l.n > quotes.length) continue;
      const c = findCharacter(state.characters, l.speaker.trim());
      // 说话人只可能是这一场出场的人。模型标成了不在场的人（问指的是谁时，不在场的家里人也列在【人物】里），
      // 当作没标出来：不然就按那个人的亲属关系判，报出一条和这一场无关的错
      // names（namesIn）只认全名和记下的称呼；正文只写名（“若溪”之于“沈若溪”）的也是在场，和 findCandidates 认名字的写法一样
      if (c && (names.includes(c.name) || (!en && c.name.length === 3 && scene.includes(c.name.slice(1))))) speakers[l.n] = c.name;
      for (const r of l.refers ?? []) {
        const term = r.term.replace(/[〖〗]/g, '').trim();
        const who = findCharacter(state.characters, r.who.trim());
        if (term && who) referents[`${l.n}:${term}`] ??= who.name;
      }
    }
  } catch (e) {
    // 只是把关，拿不到合法结果就当这一版没查
    if (!(e instanceof LlmError)) throw e;
    return { ...empty, speakers, referents, error: e.message };
  }
  // 模型写的称呼和原文差一点（少了排行、多了字）：这一句里只有一个对得上的就用它
  const referentOf = (c: AddressCandidate) => {
    const exact = referents[`${c.n}:${c.form}`];
    if (exact) return exact;
    const near = Object.entries(referents).filter(([k]) => {
      const [n, term] = [k.slice(0, k.indexOf(':')), k.slice(k.indexOf(':') + 1)];
      return Number(n) === c.n && (term.includes(c.form) || c.form.includes(term));
    });
    return near.length === 1 ? near[0]![1] : undefined;
  };
  const findings: AddressFinding[] = [];
  for (const c of candidates) {
    if (en) {
      const tag = taggedSpeech(scene, c.at, c.at + c.quote.length + 2, state.characters.flatMap(formsOf));
      const speaker = tag && findCharacter(state.characters, tag.name);
      if (speaker && names.includes(speaker.name)) speakers[c.n] = speaker.name;
    }
    const sp = speakers[c.n];
    const target = c.target ?? referentOf(c);
    if (!sp || !target) continue;
    const v = verdict(sp, { ...c, target }, info);
    if (v && !findings.some((f) => f.n === c.n && f.target === target && f.form === c.form)) findings.push({ ...c, target, speaker: sp, ...v });
  }
  const issues: Issue[] = findings.map((f) => ({
    type: '称呼', fact: f.fact, claim: f.claim, evidence: en ? f.quote : f.quote.slice(Math.max(0, f.pos - 12), f.pos + f.form.length + 12),
  }));
  return { issues, candidates, speakers, referents, findings };
}
