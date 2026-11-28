import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(`${P}/node_modules/@earendil-works/pi-ai/dist/index.js`);
const { Book } = await import(`${P}/src/book.ts`);
const { LIMITS } = await import(`${P}/src/context.ts`);
const { Llm } = await import(`${P}/src/llm.ts`);
const { focusForPrompt, writeNextScene } = await import(`${P}/src/pipeline.ts`);
const { askBook } = await import(`${P}/src/session.ts`);

const opening = await readFile(`${P}/test/fixtures/opening.txt`, 'utf8');
const clean = await readFile(`${P}/test/fixtures/clean.txt`, 'utf8');

function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}

const plan = { goal: '林晚去码头', beats: ['林晚走到码头'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她看着海' };
const extract = { summary: '林晚去码头。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };

// Four hooks that will be resolved, written to focus via the UI's addToFocus pattern
const hookTexts = [
  '照片背面那串数字到底对应哪一个保险柜的编号和密码',
  '十二年前那天晚上灯塔里亮起的那盏灯究竟是谁点起来的',
  '周叙当年为什么突然从刑警队调去了档案室而且从来不提',
  '林晓日记里反复出现的那个穿灰色雨衣的男人到底是谁',
];
const pending = '接下来两三场让林晚独自去旧码头找当年的船老大问清楚那天夜里有没有船出海，先别揭开谜底，也别让周叙知道她去了，她要先一个人把船老大的话和日记对一遍，看看雨衣男人那天是不是坐船离开的，再决定要不要把灯塔的事告诉周叙，这几场的节奏要慢，多写码头的雨和旧船，少写对话，船老大说话要含糊，不能一下子把真相都说出来，留下一两个新的疑点给后面，林晚回家路上要再次觉得有人跟着她，但不要写出是谁';
const focusLines = [...hookTexts.map((t) => `给这件旧事一个符合题材约定的解释：${t}`), pending];

async function makeBook(resolveHooks: boolean) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-a7-'));
  const book = await Book.create(dir, '雨夜来信');
  const state: any = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [{ name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
    hooks: hookTexts.map((t, i) => resolveHooks
      ? { id: `H${i + 1}`, text: t, status: 'resolved', opened: 1, resolved: 1 }
      : { id: `H${i + 1}`, text: t, status: 'open', opened: 1 }),
    facts: [],
    relations: [],
    nextHookId: 5,
  };
  await book.commit(opening, state);
  await book.setControlDoc('genre', '写实的悬疑故事。');
  await book.setControlDoc('focus', focusLines.join('\n'));
  return { book, dir };
}

const section = (prompt: string, name: string) => {
  const i = prompt.indexOf(`【${name}】`);
  const j = prompt.indexOf('【', i + 1);
  return prompt.slice(i, j).trim();
};

for (const resolve of [false, true]) {
  const { book, dir } = await makeBook(resolve);
  const doc = await book.controlDoc('focus');
  const state = await book.state();
  const ann = focusForPrompt(doc, state);
  console.log(`\n===== hooks resolved: ${resolve} =====`);
  console.log(`raw focus doc: ${doc.split('\n').length} lines, ${doc.length} chars (trim length ${doc.trim().length}); LIMITS.focus=${LIMITS.focus}; under limit: ${doc.length <= LIMITS.focus}`);
  console.log(`annotated text: ${ann.text.length} chars; query contains pending line: ${ann.query.includes(pending)}`);

  const llm = fakeLlm([JSON.stringify(plan), clean, JSON.stringify({ checks: [] }), JSON.stringify(extract)]);
  await writeNextScene(book, llm, { sceneChars: 500 });
  const planPrompt = llm.calls.find((c: any) => c.step === 'plan')!.prompt as string;
  const fsec = section(planPrompt, '当前重点');
  console.log('--- plan prompt 【当前重点】 section ---');
  console.log(fsec);
  console.log(`pending line present in plan prompt: ${planPrompt.includes(pending)}; any fragment of pending ('旧码头') present: ${planPrompt.includes('旧码头')}`);
  console.log(`done-annotation count in plan focus section: ${(fsec.match(/已经做到了/g) ?? []).length}; ends with ……: ${fsec.endsWith('……')}`);

  // session.ts askBook path
  const llm2 = fakeLlm(['答：不知道。']);
  await askBook(book, llm2, '林晚现在知道哪些事？');
  const askPrompt = llm2.calls[0]!.prompt as string;
  console.log(`askBook prompt: pending line present: ${askPrompt.includes(pending)}; '旧码头' present: ${askPrompt.includes('旧码头')}`);
  await rm(dir, { recursive: true, force: true });
}
