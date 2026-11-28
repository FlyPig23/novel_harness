/**
 * Independent check of claim A3: leakedNotes false positives on ordinary prose, and the pipeline consequence.
 */
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { leakedNotes } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
import { Book, type Config, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { writeNextScene, type Extract, type Plan } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';

const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const opening = await readFile(`${P}/test/fixtures/opening.txt`, 'utf8');
const clean = await readFile(`${P}/test/fixtures/clean.txt`, 'utf8');

console.log('=== Part 1: detector on ordinary prose ===');
const samples = [
  '信纸上文字已经洇开。', '墙上文字被雨水冲淡了。', '石碑上文字模糊不清。', '他把手上文件递过去。', '桌上文件堆成了山。',
  '她身上文着一只蝴蝶。', '之前文件里没提这件事。', '目前文物局还没答复。', '他晚上文思泉涌。', '眼前文字一行行跳动。',
  '实验课上量了一杯H2O。', '那年H7N9闹得很凶。', '他开着一辆H6去了郊外。',
  // controls: true leaks from the project's own tests
  '前文已确立周叙即“蓝衣”。', 'H81的谜团在此刻有了着落。', '前面的人停了下来。',
];
for (const t of samples) console.log(JSON.stringify(leakedNotes(t).map((l) => l.kind)), '<-', t);

console.log('\n=== Part 2: pipeline consequence ===');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
const plan: Plan = { goal: '林晚在雨夜重新翻看妹妹的东西', beats: ['林晚放下电话走到窗边', '她翻出林晓的旧日记'], characters: ['林晚'], newCharacter: '', advanceHooks: ['H1'], mustAvoid: [], ending: '她合上日记' };
const extract: Extract = { summary: '林晚在雨夜翻出林晓的旧日记。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };

async function seeded(overrides: Partial<Config>): Promise<Book> {
  const dir = await mkdtemp(join(tmpdir(), 'a3-skeptic-'));
  const book = await Book.create(dir, '雨夜来信', overrides);
  const state: State = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [
      { name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 },
      { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 },
    ],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [{ text: '约定的日期是十月十七日', scene: 1 }],
    relations: [],
    nextHookId: 2,
  };
  await book.commit(opening, state);
  await book.setControlDoc('genre', GENRE);
  return book;
}
function fake(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}

// Draft 1: the clean fixture plus one ordinary sentence with 墙上文字 (no contradictions, no real leak).
const innocent = clean.replace('她转身回到客厅。', '她转身回到客厅。墙上文字早已褪色，只剩一个模糊的“灯”字。');
// Draft 2: two genuine contradictions (12 years -> 10 years; Zhou Xu came to dinner last week).
const twoWrong = clean.replace('思绪飘回了十二年前。', '思绪飘回了十年前。').replace('她转身回到客厅。', '她转身回到客厅。周叙上周还来家里吃过饭，碗还没洗。');
const yearsIssue = { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头说失踪了十二年', verdict: '矛盾' };
const dinnerIssue = { fact: '也是她发誓这辈子不会再联系的人', evidence: '周叙上周还来家里吃过饭', reason: '发誓不再联系却上周来吃饭', verdict: '矛盾' };
console.log('innocent draft leak hits:', JSON.stringify(leakedNotes(innocent)));
console.log('twoWrong draft leak hits:', JSON.stringify(leakedNotes(twoWrong)));

// Control: same innocent draft without the 墙上文字 sentence would be accepted on first try with zero issues.
{
  const book = await seeded({ maxRetries: 1 });
  const { llm, faux } = fake([JSON.stringify(plan), clean, JSON.stringify({ checks: [] }), JSON.stringify(extract)]);
  const r = await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('[control clean] calls:', llm.calls.map((c) => c.step).join(' '), '| attempts:', r.attempts.length, '| chosen:', r.chosenAttempt, '| pending:', faux.getPendingResponseCount());
}

// Scenario: maxRetries 1
{
  const book = await seeded({ maxRetries: 1 });
  const { llm, faux } = fake([JSON.stringify(plan), innocent, twoWrong, JSON.stringify({ checks: [yearsIssue, dinnerIssue] }), JSON.stringify(extract)]);
  const steps: string[] = [];
  const r = await writeNextScene(book, llm, { sceneChars: 500, onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });
  const saved = await book.sceneText(2);
  console.log('[maxRetries=1] calls:', llm.calls.map((c) => c.step).join(' '), '| pending:', faux.getPendingResponseCount());
  for (const a of r.attempts) console.log('  attempt', a.attempt, 'problems=', JSON.stringify(a.problems), 'issues=', a.issues?.length);
  console.log('  chosen:', r.chosenAttempt, '| saved has 十年前:', saved.includes('十年前'), '| saved has 上周还来家里吃过饭:', saved.includes('上周还来家里吃过饭'), '| saved has 墙上文字:', saved.includes('墙上文字'));
  console.log('  report.issues:', r.issues?.length, '| metrics.issues:', (await book.state()).scenes[1]!.metrics?.issues);
  const retry = llm.calls.find((c) => c.step === 'write-2')!.prompt;
  const i = retry.indexOf('【上一版的问题】');
  console.log('  retry note excerpt:', retry.slice(i, i + 260).replace(/\n/g, ' / '));
}

// Scenario: default config (maxRetries 2), every retry has the same 2 contradictions
{
  const book = await seeded({});
  const { llm } = fake([JSON.stringify(plan), innocent,
    twoWrong, JSON.stringify({ checks: [yearsIssue, dinnerIssue] }),
    twoWrong, JSON.stringify({ checks: [yearsIssue, dinnerIssue] }),
    JSON.stringify(extract)]);
  const r = await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('[default maxRetries=2] calls:', llm.calls.map((c) => c.step).join(' '), '| chosen:', r.chosenAttempt, '| saved has 十年前:', (await book.sceneText(2)).includes('十年前'));
}

// Scenario: default config, the first retry is clean -> false positive costs only an extra write+check
{
  const book = await seeded({});
  const { llm } = fake([JSON.stringify(plan), innocent, clean, JSON.stringify({ checks: [] }), JSON.stringify(extract)]);
  const r = await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('[default, retry clean] calls:', llm.calls.map((c) => c.step).join(' '), '| chosen:', r.chosenAttempt, '| saved has 墙上文字:', (await book.sceneText(2)).includes('墙上文字'));
}

// Threshold: how many contradictions must a retry have before the innocent-but-flagged draft wins?
for (const n of [4, 5, 6]) {
  const book = await seeded({ maxRetries: 1 });
  const iss = Array.from({ length: n }, () => yearsIssue);
  const { llm } = fake([JSON.stringify(plan), innocent, twoWrong, JSON.stringify({ checks: iss }), JSON.stringify({ checks: [] }), JSON.stringify(extract)]);
  try {
    const r = await writeNextScene(book, llm, { sceneChars: 500 });
    console.log(`[threshold n=${n}] calls:`, llm.calls.map((c) => c.step).join(' '), '| issues per attempt:', r.attempts.map((a) => a.issues?.length).join(','), '| chosen:', r.chosenAttempt);
  } catch (e) { console.log(`[threshold n=${n}] error`, (e as Error).message); }
}
