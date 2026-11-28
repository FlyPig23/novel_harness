import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(P + '/node_modules/@earendil-works/pi-ai/dist/index.js');
const { Book } = await import(P + '/src/book.ts');
const { Llm } = await import(P + '/src/llm.ts');
const { writeNextScene, focusForPrompt } = await import(P + '/src/pipeline.ts');
const { askBook } = await import(P + '/src/session.ts');
const { LIMITS } = await import(P + '/src/context.ts');
const { clip } = await import(P + '/src/text.ts');

const opening = await readFile(P + '/test/fixtures/opening.txt', 'utf8');
const clean = await readFile(P + '/test/fixtures/clean.txt', 'utf8');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';

function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}
const plan = { goal: '林晚在雨夜重新翻看妹妹的东西', beats: ['林晚放下电话走到窗边'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她合上日记' };
const extract = { summary: '林晚翻出旧日记。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };

// Realistic: author's own line + hook lines added via the web "加到当前重点" button (prefix + hook text <= 40 chars)
const PREFIX = '给这件旧事一个符合题材约定的解释：';
const hookTexts = [
  '林晓房间的窗户每到午夜就自己打开，窗台上留下湿脚印',  // resolved
  '灯塔上的灯在停用十二年后又亮了三个晚上，没人上去过',    // resolved
  '电话里传来林晓十五岁时的声音，说她还在码头等姐姐',      // resolved
  '照片背面的字迹和林晓的笔迹一模一样，墨水却是新的',      // resolved
  '周叙家地下室里传出敲墙声，敲的是林晓小时候的暗号',      // OPEN
];
async function run(authorLine: string, resolvedCount: number, sceneOfResolve: number) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-a7i-'));
  const book = await Book.create(dir, '雨夜来信');
  const hooks = hookTexts.map((t, i) => i < resolvedCount
    ? { id: `H${i + 1}`, text: t, status: 'resolved' as const, opened: 1, resolved: sceneOfResolve }
    : { id: `H${i + 1}`, text: t, status: 'open' as const, opened: 1 });
  const state = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到照片。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [{ name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
    hooks, facts: [], relations: [], nextHookId: hooks.length + 1,
  };
  await book.commit(opening, state);
  await book.setControlDoc('genre', GENRE);
  const focus = [authorLine, ...hookTexts.map((t) => PREFIX + t)].filter(Boolean).join('\n');
  await book.setControlDoc('focus', focus);
  const doc = await book.controlDoc('focus');
  const st = await book.state();
  const annotated = focusForPrompt(doc, st).text;
  const llm = fakeLlm([JSON.stringify(plan), clean, JSON.stringify({ checks: [] }), JSON.stringify(extract), JSON.stringify(extract), JSON.stringify(extract)]);
  let err = '';
  try { await writeNextScene(book, llm, { sceneChars: 500 }); } catch (e) { err = String(e); }
  const planPrompt = llm.calls.find((c: any) => c.step === 'plan')?.prompt ?? '';
  const sect = planPrompt.split('【当前重点】')[1]?.split('【人物】')[0]?.trim() ?? '';
  const pendingKey = '敲墙声';
  const llm2 = fakeLlm(['答：不知道']);
  await askBook(book, llm2, '敲墙声是怎么回事？');
  const askPrompt = llm2.calls[0]?.prompt ?? '';
  const askSect = askPrompt.split('【当前重点】')[1]?.split('【')[0]?.trim() ?? '(no focus section label in ask prompt)';
  console.log(JSON.stringify({
    authorLineLen: authorLine.length, resolvedCount, sceneOfResolve,
    docLen: doc.trim().length, uiCounter: `${doc.trim().length} / ${LIMITS.focus}`, annotatedLen: annotated.length,
    planSeesPending: sect.includes(pendingKey), askSeesPending: askPrompt.includes(pendingKey + '，敲的是') && askSect.includes(pendingKey),
    focusFileUnchanged: (await book.controlDoc('focus')) === doc, err,
  }));
  if (process.env.SHOW) console.log('--- plan focus section ---\n' + sect + '\n--- clip(raw doc) would be ---\n' + clip(doc, LIMITS.focus));
  await rm(dir, { recursive: true, force: true });
}
console.log('hook text lens', hookTexts.map((t) => t.length), 'line lens', hookTexts.map((t) => (PREFIX + t).length));





const A1 = '接下来两三场让林晚和周叙重新接触，先别揭开林晓去了哪里。周叙要表现得有所隐瞒，但不能让读者觉得他是凶手；林晚开始怀疑母亲当年报警时说了谎，去翻母亲留下的病历和信件，从里面找到第一条现实的线索。节奏放慢一点，多写雨夜和老房子的细节，少用对话推进，每场结尾留一个小钩子。';
console.log('A1 len', A1.length);
for (const n of [100, 115, 120, 125, 130, A1.length]) await run(A1.slice(0, n), 4, 12);
await run(A1.slice(0, 125), 4, 3);
await run(A1.slice(0, 125), 3, 12);
