// C7 skeptic repro: is the matched detail cut off from the passage line shown in the prompt?
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(`${P}/node_modules/@earendil-works/pi-ai/dist/index.js`);
const { Book } = await import(`${P}/src/book.ts`);
const { LIMITS } = await import(`${P}/src/context.ts`);
const { Llm } = await import(`${P}/src/llm.ts`);
const { writeNextScene } = await import(`${P}/src/pipeline.ts`);
const { Memory, chunkParagraphs, pick, recentStart } = await import(`${P}/src/retrieve.ts`);
const { clip } = await import(`${P}/src/text.ts`);

// ---------- build text ----------
let seedv = 7;
const rnd = () => (seedv = (seedv * 1103515245 + 12345) % 2147483648) / 2147483648;
const one = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const PEOPLE = ['周叙', '陈默', '老金', '许医生', '阿哲', '沈姨'];
const PLACES = ['灯塔', '码头', '医院', '派出所', '渡轮', '车站', '学校', '菜市场', '旧街', '海堤'];
const THINGS = ['信封', '照片', '钥匙', '录音机', '日记', '怀表', '雨伞', '手机', '围巾', '收音机'];
const MOODS = ['雨下得很大，街上没有人', '天色很暗，路灯一盏接一盏亮起来', '风从海上吹过来，带着咸味', '屋里很安静，只有钟在走', '远处传来轮船的汽笛声'];
const sent = () => one([
  () => `${one(PEOPLE)}在${one(PLACES)}看见${one(PEOPLE)}拿着${one(THINGS)}，${one(MOODS)}。`,
  () => `${one(PEOPLE)}把${one(THINGS)}交给了${one(PEOPLE)}，转身走向${one(PLACES)}。`,
  () => `${one(MOODS)}，${one(PEOPLE)}一个人坐在${one(PLACES)}旁边发呆。`,
  () => `${one(PEOPLE)}和${one(PEOPLE)}在${one(PLACES)}门口说了很久，${one(MOODS)}。`,
])();
function para(len: number, _seed: number, tail = ''): string {
  let s = '';
  while (s.length + tail.length < len) s += sent();
  s = s.slice(0, len - tail.length - 1) + '。';
  return s + tail;
}
const filler = (n: number, seed: number) => Array.from({ length: n }, (_, k) => para(80 + ((k * 13 + seed * 7) % 40), seed + k)).join('\n');

const SHORT = '她把那枚铜纽扣缝进了妹妹的红色雨靴。';
const P195 = para(195, 2);
const TICKET = '她终于在抽屉最里面摸到了那张写着4027的旧车票。';
const P320 = para(320, 4, TICKET);
console.log('P195 len', P195.length, 'SHORT len', SHORT.length, 'P320 len', P320.length);
console.log('P195 has 铜纽扣?', P195.includes('铜纽扣'), ' P320 head200 has 车票?', P320.slice(0, 200).includes('车票'));

const scenes: string[] = [];
scenes[1] = filler(10, 0);
scenes[2] = filler(10, 1);
scenes[3] = [filler(4, 2), P195, SHORT].join('\n');         // case (a)
scenes[4] = [filler(4, 3), P320, filler(3, 5)].join('\n');   // case (b)
for (let i = 5; i <= 12; i++) scenes[i] = filler(9, i);

// ---------- (0) chunker + clip directly ----------
const chA = chunkParagraphs(scenes[3]!);
const lastA = chA.at(-1)!;
console.log('\n[case a] chunks:', chA.map((c) => c.length));
console.log('[case a] last chunk len', lastA.length, 'contains SHORT', lastA.includes(SHORT), '| clip(…,200) contains SHORT:', clip(lastA, 200).includes(SHORT));
const chB = chunkParagraphs(scenes[4]!);
const bigB = chB.find((c) => c.includes(TICKET))!;
console.log('[case b] chunks:', chB.map((c) => c.length));
console.log('[case b] chunk len', bigB.length, '| clip(…,200) contains TICKET:', clip(bigB, 200).includes(TICKET), '| contains 车票:', clip(bigB, 200).includes('车票'));

// ---------- temp book ----------
const dir = await mkdtemp(join(tmpdir(), 'nh-c7-'));
const book = await Book.create(dir, 'C7 测试', { sceneChars: 800 });
const state: any = {
  version: 1, scenes: [], characters: [
    { name: '林晚', traits: '主角，在找失踪的妹妹', status: '在青石湾', firstScene: 1, lastScene: 12 },
    { name: '林晓', aliases: ['妹妹'], traits: '林晚的妹妹，多年前失踪', status: '下落不明', firstScene: 1, lastScene: 3 },
  ], hooks: [], facts: [
    { text: '林晚把一枚铜纽扣缝进了妹妹的红色雨靴', scene: 3 },
    { text: '抽屉里有一张写着4027的旧车票', scene: 4 },
  ], relations: [], nextHookId: 1,
};
for (let i = 1; i <= 12; i++) {
  await writeFile(book.scenePath(i), scenes[i]! + '\n', 'utf8');
  state.scenes.push({
    index: i, source: 'generated', chars: scenes[i]!.length,
    summary: i === 3 ? '林晚翻出一枚铜纽扣。' : i === 4 ? '林晚在抽屉里翻找旧车票。' : `林晚在青石湾走了一圈（第${i}场）。`,
    createdAt: '2026-11-24T00:00:00Z',
  });
}
await book.commit(scenes[12]!, state);
await book.setControlDoc('genre', '写实的悬疑故事。不出现超自然现象。');

// ---------- (1) Memory + pick exactly as passageSection ----------
const st = await book.state();
const from = recentStart(st, LIMITS.recent);
const mem = await Memory.load(book, st, { passages: true, passagesBefore: from, skipText: clip(scenes[1]!, LIMITS.opening) });
console.log('\nrecentStart =', from, ' passage candidates:', mem.passages.items.length);
for (const [label, q, needle] of [['a', '林晚找到了那枚铜纽扣', SHORT], ['b', '林晚找到那张旧车票', TICKET]] as const) {
  const query = mem.plotQuery(mem.query([{ text: q, weight: 3 }]));
  const r = pick(mem.passages, { max: LIMITS.passages, query, fill: false, minRelative: 0.35, display: 'oldest' });
  console.log(`\n[pick ${label}] plotQuery terms:`, [...query.keys()]);
  r.picks.forEach((p: any, i: number) => {
    const c = mem.passages.items.find((x: any) => x.key === p.key)!;
    console.log(`  ${p.key} why=${p.why} score=${p.score} terms=${p.terms} | text has needle: ${c.text.includes(needle)} | LINE has needle: ${r.lines[i]!.includes(needle)} | line len ${r.lines[i]!.length}, text len ${c.text.length}`);
    console.log('    line tail:', JSON.stringify(r.lines[i]!.slice(-40)));
  });
}

// ---------- (2) full writeNextScene with fake LLM, inspect write-1 prompt ----------
const clean = await readFile(`${P}/test/fixtures/clean.txt`, 'utf8');
const J = (x: unknown) => JSON.stringify(x);
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
const plan = J({ goal: '林晚找到了那枚铜纽扣', beats: ['林晚找到了那枚铜纽扣', '她想起妹妹的红色雨靴'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她关了灯' });
const extract = J({ summary: '林晚找到铜纽扣。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
faux.setResponses([plan, clean, J({ checks: [] }), extract, J({ checks: [] }), extract].map((r) => fauxAssistantMessage(r)));
const llm = new Llm(models, faux.getModel(), true);
try {
  await writeNextScene(book, llm, { direction: '林晚找到了那枚铜纽扣', sceneChars: 500 });
} catch (e) { console.log('\nwriteNextScene threw (ok, only need prompts):', String(e).slice(0, 200)); }
for (const step of ['write-1', 'check']) {
  const call = llm.calls.find((c: any) => c.step === step);
  if (!call) { console.log(`no ${step} call`); continue; }
  const pr: string = call.prompt;
  const passageLines = pr.split('\n').filter((l) => /^第 \d+ 场：/.test(l) && l.length > 60);
  console.log(`\n[${step}] passage-like lines with 第3场: `, passageLines.filter((l) => l.startsWith('第 3 场')).map((l) => l.slice(0, 20) + '…' + l.slice(-30)));
  console.log(`[${step}] prompt contains SHORT sentence:`, pr.includes(SHORT), '| contains P195 head:', pr.includes(P195.slice(0, 30)));
  console.log(`[${step}] prompt contains fact 铜纽扣 line:`, pr.includes('林晚把一枚铜纽扣缝进了妹妹的红色雨靴'));
}
console.log('\ntemp book:', dir);
