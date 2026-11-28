/**
 * A2 skeptic reproduction: does writeNextScene save an empty / looping / copied draft over a real one?
 * Temp books only (os.tmpdir()), fake LLM (fauxProvider), no network.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider, fauxThinking } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type Config, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { writeNextScene, type Plan, type Extract } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';

const FIX = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures';
const opening = await readFile(join(FIX, 'opening.txt'), 'utf8');
const clean = await readFile(join(FIX, 'clean.txt'), 'utf8');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象。';

type Resp = string | ReturnType<typeof fauxAssistantMessage>;
function fake(responses: Resp[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => (typeof r === 'string' ? fauxAssistantMessage(r) : r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}

const plan: Plan = {
  goal: '林晚在雨夜翻看妹妹的东西', beats: ['林晚走到窗边', '她翻出林晓的旧日记'], characters: ['林晚'],
  newCharacter: '', advanceHooks: ['H1'], mustAvoid: [], ending: '她合上日记',
};
const extract: Extract = { summary: '林晚翻出林晓的旧日记。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
const noIssues = JSON.stringify({ checks: [] });

const dirs: string[] = [];
async function book(overrides: Partial<Config> = {}): Promise<Book> {
  const dir = await mkdtemp(join(tmpdir(), 'a2skeptic-'));
  dirs.push(dir);
  const b = await Book.create(dir, '雨夜来信', overrides);
  const state: State = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [
      { name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 },
      { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 },
    ],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [{ text: '约定的日期是十月十七日', scene: 1 }],
    relations: [], nextHookId: 2,
  };
  await b.commit(opening, state);
  await b.setControlDoc('genre', GENRE);
  return b;
}

async function run(label: string, responses: Resp[], overrides: Partial<Config> = {}) {
  const b = await book(overrides);
  const { llm, faux } = fake([JSON.stringify(plan), ...responses, JSON.stringify(extract)]);
  const scores: string[] = [];
  const steps: string[] = [];
  let err: unknown;
  let report;
  try {
    report = await writeNextScene(b, llm, {
      sceneChars: 500,
      onEvent: (e) => {
        if (e.type === 'attempt') {
          // same formula as pipeline.ts:555-556 (before deep-check penalty)
          const leak = e.problems.some((p) => p.startsWith('正文里出现了写作资料'));
          const trunc = e.problems.includes('写到长度上限被截断');
          const s = (e.problems.length ? 1 : 0) + e.rep.selfRepeat + e.rep.overlapPrev + (e.chars < 250 ? 1 : 0) + (trunc ? 0.5 : 0) + (leak ? 2 : 0);
          scores.push(`#${e.attempt}: ${e.chars}字 self=${(e.rep.selfRepeat * 100).toFixed(0)}% overlap=${(e.rep.overlapPrev * 100).toFixed(0)}% codeScore=${s.toFixed(2)} [${e.problems.join('；')}]`);
        }
        if (e.type === 'check') scores.push(`  check attempt ${e.attempt}: counted ${e.issues.length}, dropped ${e.dropped}`);
        if (e.type === 'step' && /补查|注意/.test(e.text)) steps.push(e.text);
      },
    });
  } catch (e) { err = e; }
  console.log(`\n=== ${label}`);
  console.log('calls:', llm.calls.map((c) => c.step).join(' '), '| pending fake responses:', faux.getPendingResponseCount());
  for (const s of scores) console.log('  ', s);
  for (const s of steps) console.log('   step:', s);
  if (err) { console.log('   THREW:', String(err)); return; }
  const st = await b.state();
  const saved = (await b.sceneText(2));
  const s1 = (await b.sceneText(1)).trim();
  console.log(`   chosenAttempt=${report!.chosenAttempt}; state.scenes=${st.scenes.length}; scene2 chars(state)=${st.scenes[1]?.chars}; file=${JSON.stringify(saved.slice(0, 40))}${saved.length > 40 ? '…' : ''} (len ${saved.trim().length})`);
  console.log(`   scene2 starts with whole scene1: ${saved.trim().startsWith(s1)}; summary=${JSON.stringify(st.scenes[1]?.summary)}`);
  console.log('   per-attempt final problems:', report!.attempts.map((a) => `#${a.attempt}${a.checkedBeforeSave ? '(rechecked)' : ''}: ${a.problems.length}`).join(', '));
}

// Drafts
const leaked = clean.replace('她转身回到客厅。', '她转身回到客厅。她想起前文那通电话。');
const looped = Array(9).fill('雨点砸在窗上，她攥着那张照片，指节一点点发白，屋里的钟一下一下地走。').join('\n');
// draft with 4 contradictions the judge can quote (facts are in the opening / state facts)
const four = clean
  .replace('思绪飘回了十二年前。', '思绪飘回了十年前。')
  .replace('失踪时身上穿的正是那件蓝色校服。', '失踪时身上穿的正是那件红色毛衣。')
  .replace('她转身回到客厅。', '她转身回到客厅。周叙上周还来家里吃过饭，碗还没洗。日历上圈着的今天是十月二十日。');
const fourIssues = JSON.stringify({ checks: [
  { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头说失踪了十二年', verdict: '矛盾' },
  { fact: '塔下站着一个穿蓝色校服的女孩', evidence: '失踪时身上穿的正是那件红色毛衣', reason: '照片里穿的是蓝色校服', verdict: '矛盾' },
  { fact: '也是她发誓这辈子不会再联系的人', evidence: '周叙上周还来家里吃过饭', reason: '发誓不再联系却上周来吃饭', verdict: '矛盾' },
  { fact: '今天是十月十五日', evidence: '日历上圈着的今天是十月二十日', reason: '开头说今天是十五日', verdict: '矛盾' },
] });
const copy = `${opening.trim()}\n林晚把电话贴紧耳边，等那头先开口。`;
// a judge that "finds" something in the empty draft: evidence can't be quoted from '' so it must be dropped
const judgeOnEmpty = JSON.stringify({ checks: [{ fact: '今天是十月十五日', evidence: '今天是十月二十日', reason: '日期不对', verdict: '矛盾' }] });

await run('control: leaked then clean (clean should win)', [leaked, clean, noIssues]);
await run('(a) three empty drafts', ['', '', '', judgeOnEmpty]);
await run('(a2) three thinking-only drafts cut at length (realistic Ollama thinking failure)', [
  fauxAssistantMessage([fauxThinking('让我想想这一场怎么写……')], { stopReason: 'length' }),
  fauxAssistantMessage([fauxThinking('还是再想想……')], { stopReason: 'length' }),
  fauxAssistantMessage([fauxThinking('嗯……')], { stopReason: 'length' }),
  noIssues,
]);
await run('(b1) full draft with one leak, then two empty drafts', [leaked, '', '', judgeOnEmpty]);
await run('(b2) full draft with one leak, then two looping drafts', [leaked, looped, looped, noIssues]);
await run('(c) default maxRetries=2: 4 contradictions, ~copy of scene 1, 4 contradictions again', [four, fourIssues, copy, four, fourIssues, noIssues]);
await run('(c1) maxRetries=1: 4 contradictions, then ~copy of scene 1', [four, fourIssues, copy, noIssues], { maxRetries: 1 });
await run('(c-boundary) 3 contradictions vs copy (copy should lose)', [four, JSON.stringify({ checks: JSON.parse(fourIssues).checks.slice(0, 3) }), copy, four, JSON.stringify({ checks: JSON.parse(fourIssues).checks.slice(0, 3) })]);

for (const d of dirs) await rm(d, { recursive: true, force: true });
