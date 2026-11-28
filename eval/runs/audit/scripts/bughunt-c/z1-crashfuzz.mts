// crash fuzz: random text / claims through the pure entry points; only exceptions and invariant breaks are reported
import { buildFamily, findCandidates, kinGuard, parseAuthored, verdict, callGuide } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import { emptyState, StateSchema, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { mergeCharacters, mergeRelations, relationItems, relationPins } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/relations.ts';
import { Index, buildQuery, chunkParagraphs, pick, namesIn } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';

let seed = 99;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const one = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const NAMES = ['沈知秋', '沈立山', '沈立言', '周岚', '沈若溪', '沈立梅', '韩舟', '陆衡', '二叔', '小姑', '若溪', '沈立', '老许', '堂妹', '表姐', '知秋', '女儿', '爷爷', '大哥', '', ' ', '周', '沈', '#1', '（', '的'];
const TERMS = ['二叔', '小姑', '父亲', '母亲', '儿子', '女儿', '妻子', '丈夫', '哥哥', '弟弟', '姐姐', '妹妹', '堂妹', '表弟', '表哥', '舅舅', '二舅', '婶婶', '嫂子', '姐夫', '侄女', '外甥', '爷爷', '外公', '公公', '岳父', '女婿', '儿媳', '前男友', '同事', '大伯', '三叔', '小姨', '', '是', '的', '关系', '表哥，房东', '父亲/叔叔', '大哥，二哥'];
const PIECES = ['“', '”', '‘', '’', '「', '」', '"', '……', '——', '，', '。', '不', '不是', '我是说', '你', '她', '的', '家', '\n', ...NAMES, ...TERMS, '姑且', '帅哥', '们', '子', '娘', '说', '来了', '大', '小', '老', '二'];
const text = (n: number) => Array.from({ length: n }, () => one(PIECES)).join('');
let errors = 0; let runs = 0;
const guard = (label: string, f: () => void) => { runs++; try { f(); } catch (e) { errors++; if (errors <= 10) console.log('EXCEPTION in', label, '→', (e as Error).stack?.split('\n').slice(0, 4).join(' | ')); } };

for (let round = 0; round < 3000; round++) {
  const s: State = emptyState();
  let scene = '';
  for (let i = 1; i <= 6; i++) {
    scene = text(40);
    guard('mergeCharacters', () => mergeCharacters(s, Array.from({ length: 3 }, () => ({ name: one(NAMES), aliases: [one(NAMES), one(NAMES), one(TERMS)], status: text(2), traits: text(2) })), scene + NAMES.join('，'), i, [], []));
    guard('mergeRelations', () => mergeRelations(s, Array.from({ length: 4 }, () => ({ a: one(NAMES), b: one(NAMES), relation: one(TERMS), evidence: scene.slice(0, 12) })), scene + NAMES.join('，'), i, [], [], kinGuard(s, [])));
  }
  guard('StateSchema', () => { StateSchema.parse({ ...s, scenes: [] }); });
  guard('dup names', () => { const n = s.characters.map((c) => c.name); if (new Set(n).size !== n.length) throw new Error('duplicate character names: ' + n.join(',')); });
  guard('dangling relation', () => { for (const r of s.relations) if (!s.characters.some((c) => c.name === r.a) || !s.characters.some((c) => c.name === r.b)) throw new Error(`relation points at a missing character: ${r.a}/${r.b} chars=${s.characters.map((c) => c.name)}`); });
  const authored = Array.from({ length: 3 }, () => `${one(NAMES)}是${one(NAMES)}的${one(TERMS)}，${one(NAMES)}的${one(TERMS)}（${one(NAMES)}的${one(TERMS)}），管${one(TERMS)}叫${one(TERMS)}`);
  guard('parseAuthored', () => authored.forEach((l) => parseAuthored(l, s.characters)));
  guard('family', () => {
    const info = buildFamily(s, authored);
    const cs = findCandidates(text(80), s, info);
    for (const c of cs) for (const sp of s.characters) for (const x of s.characters) verdict(sp.name, { ...c, target: c.target ?? x.name }, info);
    callGuide(info, cs.filter((c) => c.target).map((c) => ({ speaker: one(s.characters)?.name ?? 'x', target: c.target! })), s.characters.map((c) => c.name));
  });
  guard('retrieve', () => {
    const items = relationItems(s, authored);
    const names = namesIn(s, scene);
    const idx = new Index(items);
    const r = pick(idx, { max: 200, query: buildQuery([{ text: text(10), weight: 1 }]), pinned: relationPins(items, names), newestShare: rnd(), oldest: Math.floor(rnd() * 3) });
    if (r.lines.join('\n').length > 200) throw new Error('pick exceeded max');
    chunkParagraphs(text(100));
  });
}
console.log(`runs ${runs}, exceptions ${errors}`);
