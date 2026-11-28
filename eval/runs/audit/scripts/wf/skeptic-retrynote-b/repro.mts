// Fresh reproduction: end-to-end writeNextScene with a fake LLM, addressCheck on, consistency on.
// Draft 1 has N address errors (林晚 calls her father 周叙 "二叔") + 2 contradictions (十年前 vs 十二年; 十月十九日 vs 十七日).
// We inspect the write-2 prompt and its 【上一版的问题】 note.
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(`${P}/node_modules/@earendil-works/pi-ai/dist/index.js`);
const { Book } = await import(`${P}/src/book.ts`);
const { Llm } = await import(`${P}/src/llm.ts`);
const { writeNextScene } = await import(`${P}/src/pipeline.ts`);
const { LIMITS } = await import(`${P}/src/context.ts`);

const opening = await readFile(`${P}/test/fixtures/opening.txt`, 'utf8');
const clean = await readFile(`${P}/test/fixtures/clean.txt`, 'utf8');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';

// address form at the start of the quote -> evidence ~12-14 chars
const START = [
  '“二叔，你到底瞒了我什么？”林晚问。',
  '“二叔，那年你为什么不报警？”林晚追问。',
  '“二叔，照片是你寄来的吗？”林晚盯着他。',
  '“二叔，灯塔那边你去过几次？”林晚又问。',
  '“二叔，林晓走那天你在哪儿？”林晚的声音发抖。',
  '“二叔，日记第一页是谁写的？”林晚把本子推过去。',
  '“二叔，你别再骗我了行不行？”林晚哭了出来。',
];
// address form mid-quote -> evidence = 12 + 2 + 12 = 26 chars (what addressCheck slices)
const MID = [
  '“这件事我憋了十几年，二叔，你到底瞒了我什么东西？”林晚问。',
  '“妈走的那年冬天，二叔，你为什么一直不肯报警呢？”林晚追问。',
  '“我只问这一句，二叔，这张照片到底是不是你寄的？”林晚盯着他。',
  '“我听人说过了，二叔，灯塔那边你前后去过几次了？”林晚又问。',
  '“你老实告诉我，二叔，林晓走的那天晚上你在哪儿？”林晚的声音发抖。',
  '“你自己看清楚，二叔，日记第一页这行字是谁写的？”林晚把本子推过去。',
  '“我求求你了啊，二叔，你别再拿那套话来骗我了行吗？”林晚哭了出来。',
];

function makeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r: string) => fauxAssistantMessage(r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}
const plan = {
  goal: '林晚在雨夜重新翻看妹妹的东西', beats: ['林晚放下电话走到窗边', '她翻出林晓的旧日记'], characters: ['林晚', '周叙'],
  newCharacter: '', advanceHooks: ['H1'], mustAvoid: [], ending: '她合上日记',
};
const extract = { summary: '林晚翻出旧日记。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };

async function run(nAddr: number, lines: string[]) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-skeptic-b-'));
  const book = await Book.create(dir, '雨夜来信', { addressCheck: true });
  await book.commit(opening, {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [
      { name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 },
      { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1, aliases: ['二叔'] },
    ],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [{ text: '约定的日期是十月十七日', scene: 1 }],
    relations: [],
    nextHookId: 2,
  });
  await book.setControlDoc('genre', GENRE);
  await book.setControlDoc('relations', '周叙是林晚的父亲');
  const draft1 = clean
    .replace('思绪飘回了十二年前。', '思绪飘回了十年前。')
    .replace('她转身回到客厅。', '她转身回到客厅。周叙定下的日子是十月十九日，就在后天。')
    + '\n' + lines.slice(0, nAddr).join('\n');
  const speakers = JSON.stringify({ lines: [
    { n: 1, speaker: '不确定', refers: [{ term: '姐姐', who: '林晚' }] },
    ...Array.from({ length: nAddr }, (_, i) => ({ n: i + 2, speaker: '林晚' })),
  ] });
  const checks = JSON.stringify({ checks: [
    { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头说失踪了十二年', verdict: '矛盾' },
    { fact: '约定的日期是十月十七日', evidence: '周叙定下的日子是十月十九日', reason: '约定的是十月十七日', verdict: '矛盾' },
  ] });
  const again = JSON.stringify({ lines: [{ n: 1, speaker: '不确定', refers: [] }] });
  const { llm, faux } = makeLlm([
    JSON.stringify(plan), draft1, speakers, checks,
    clean, again, JSON.stringify({ checks: [] }), JSON.stringify(extract),
  ]);
  const report = await writeNextScene(book, llm, { sceneChars: 500 });
  const w2: string = llm.calls.find((c: { step: string }) => c.step === 'write-2')?.prompt ?? '';
  const note = w2.match(/【上一版的问题】[\s\S]*?(?=\n写作要求：)/)?.[0] ?? '';
  return { steps: llm.calls.map((c: { step: string }) => c.step).join(','), pending: faux.getPendingResponseCount(), problems: report.attempts[0]?.problems, w2, note };
}

console.log('LIMITS.retryNote =', LIMITS.retryNote);
for (const [style, lines] of [['start', START], ['mid', MID]] as const) {
  for (const n of [4, 5, 6, 7]) {
    const r = await run(n, [...lines]);
    console.log(`\n== style=${style} nAddr=${n} | ${r.steps} | pending=${r.pending}`);
    console.log('  problems:', JSON.stringify(r.problems), '| note len', r.note.length, '| clipped', r.note.trimEnd().endsWith('……'));
    console.log('  note has: 和前文有矛盾', r.note.includes('和前文有矛盾'), '| 矛盾的地方', r.note.includes('矛盾的地方'),
      '| 十年前', r.note.includes('十年前'), '| 十月十九日', r.note.includes('十月十九日'), '| guide', r.note.includes('称呼各叫各的'));
    console.log('  whole write-2 prompt has: 十年前', r.w2.includes('十年前'), '| 十月十九日', r.w2.includes('十月十九日'));
    console.log('  tail:', JSON.stringify(r.note.trimEnd().slice(-40)));
  }
}
