// C9 skeptic reproduction: do FUNCTION_CHARS drop names/places from retrieval?
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src';
const { bigrams, buildQuery, Index, Memory, pick, namesIn } = await import(`${P}/retrieve.ts`);
const { Book } = await import(`${P}/book.ts`);
const { LIMITS } = await import(`${P}/context.ts`);

// ---- A. tokenizer output ----
console.log('== A. bigrams() of single words ==');
for (const w of ['陈有才', '成都', '目的地', '十一月', '林一', '张一鸣', '和尚', '王也', '都江堰', '天一阁', '被子', '存在', '林晚', '杭州', '陈海生', '许医生']) {
  console.log(`${w.padEnd(5, '　')} -> ${JSON.stringify(bigrams(w))}`);
}

// ---- B. end-to-end through Memory.load on a temp book (planner-style query/options) ----
const PEOPLE = ['林晚', '周叙', '老金', '许医生', '阿哲', '沈姨'];
const PLACES = ['灯塔', '码头', '旧仓库', '医院', '车站', '菜市场'];
const THINGS = ['信封', '照片', '钥匙', '车票', '日记', '怀表'];
let s = 7; const r = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
const one = <T,>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
const sentence = () => `${one(PEOPLE)}在${one(PLACES)}找到了${one(THINGS)}`;

const dir = await mkdtemp(join(tmpdir(), 'nh-c9-'));
try {
  const book = await Book.create(dir, 'C9 检索测试', { sceneChars: 800 });
  const state: any = { version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 };
  for (const name of [...PEOPLE, '陈有才', '陈海生']) state.characters.push({ name, traits: '配角', status: '处境不明', firstScene: 1, lastScene: 1 });
  const N = 60;
  // needle A (function-char name/place) and control needle B (same structure, no function chars)
  const NEEDLE_A = { scene: 10, fact: '陈有才在成都开过一家修表铺', passage: '陈有才在成都开过一家修表铺，柜台后面挂着一排旧钟，每天下午他都坐在门口抽烟。' };
  const NEEDLE_B = { scene: 12, fact: '陈海生在杭州开过一家修表铺', passage: '陈海生在杭州开过一家修表铺，柜台后面挂着一排旧钟，每天下午他都坐在门口抽烟。' };
  let last = '';
  for (let i = 1; i <= N; i++) {
    const paras = Array.from({ length: 8 }, () => `${sentence()}。${sentence()}。雨下得很大，街上没有人。`);
    const facts = [sentence(), sentence(), sentence()];
    for (const nd of [NEEDLE_A, NEEDLE_B]) if (nd.scene === i) { paras.splice(3, 0, nd.passage); facts.splice(1, 0, nd.fact); }
    const text = paras.join('\n');
    await writeFile(book.scenePath(i), text + '\n', 'utf8');
    last = text;
    for (const f of facts) state.facts.push({ text: f, scene: i });
    state.scenes.push({ index: i, source: 'generated', chars: text.length, summary: `${sentence()}。${sentence()}。`, createdAt: '2026-11-24T00:00:00Z' });
  }
  await book.commit(last, state);
  const st = await book.state();
  const mem = await Memory.load(book, st, { passages: true, passagesBefore: N - 2 });
  console.log('\nplotTerms has 陈有/有才/成都:', ['陈有', '有才', '成都'].map((g) => mem.plotTerms.has(g)), ' plotTerms has 陈海/海生/杭州:', ['陈海', '海生', '杭州'].map((g) => mem.plotTerms.has(g)));

  const factKey = (txt: string) => `F${st.facts.findIndex((f: any) => f.text === txt)}`;
  for (const [label, direction, needle] of [
    ['A (陈有才/成都)', '陈有才回到成都', NEEDLE_A],
    ['B control (陈海生/杭州)', '陈海生回到杭州', NEEDLE_B],
    ['A, place only', '林晚去了成都', NEEDLE_A],
    ['B, place only', '林晚去了杭州', NEEDLE_B],
  ] as const) {
    const q = mem.query([{ text: direction, weight: 3 }]);
    const key = factKey(needle.fact);
    const facts = pick(mem.facts, { max: LIMITS.facts, query: q, newestShare: 0.35 });
    const factPick = facts.picks.find((p: any) => p.key === key);
    const factScore = mem.facts.score(q)[Number(key.slice(1))];
    const pq = mem.plotQuery(q);
    const pas = pick(mem.passages, { max: LIMITS.passages, query: pq, fill: false, minRelative: 0.35, display: 'oldest' });
    const pasHit = pas.picks.find((p: any) => p.key.startsWith(`P${needle.scene}-`) && mem.passages.items.find((c: any) => c.key === p.key)!.text.includes(needle.passage.slice(0, 8)));
    console.log(`\n[${label}] direction="${direction}" query bigrams=${JSON.stringify([...q.keys()])}`);
    console.log(`  fact needle ${key}: score=${factScore.score.toFixed(2)} terms=${JSON.stringify(factScore.terms)} picked=${factPick ? factPick.why : 'NO'}`);
    console.log(`  plotQuery=${JSON.stringify([...pq.keys()])} passage needle picked=${pasHit ? 'yes' : 'NO'}`);
    console.log(`  namesIn pins characters: ${JSON.stringify(namesIn(st, direction))}`);
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
