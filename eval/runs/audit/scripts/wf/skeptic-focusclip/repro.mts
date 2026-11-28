// Fresh repro: does the done-suffix push a within-limit focus.md over LIMITS.focus,
// so the last still-open line is cut from the plan / ask prompt?
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { writeNextScene, focusForPrompt } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { askBook } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/session.ts';

const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const opening = await readFile(join(P, 'test/fixtures/opening.txt'), 'utf8');
const clean = await readFile(join(P, 'test/fixtures/clean.txt'), 'utf8');

function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}

// Hooks: three resolved late in the book (two-digit scene numbers), three still open.
const hookTexts = [
  '录音机在深夜自己转动并放出林晓十二年前的声音', // H1 resolved
  '镜子里的人影比林晚慢半拍才抬起手来', // H2 resolved
  '旧房子墙缝里渗出的黑水退去后留下一行字', // H3 resolved
  '灯塔顶层那盏早就拆掉的灯为什么每晚还亮着', // H4 open
  '周叙手腕上那道和林晓日记里画的一模一样的疤', // H5 open
];
const addLine = (t: string) => `给这件旧事一个符合题材约定的解释：${t}`; // same as web addToFocus

async function makeBook(focus: string, resolvedAt: number[]): Promise<Book> {
  const dir = await mkdtemp(join(tmpdir(), 'nh-skeptic-'));
  const book = await Book.create(dir, '测试书');
  const state: State = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: opening.length, summary: '林晚收到失踪妹妹的照片。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [{ name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
    hooks: hookTexts.map((text, i) => (i < resolvedAt.length
      ? { id: `H${i + 1}`, text, status: 'resolved' as const, opened: 1, resolved: resolvedAt[i] }
      : { id: `H${i + 1}`, text, status: 'open' as const, opened: 1 })),
    facts: [],
    relations: [],
    nextHookId: hookTexts.length + 1,
  };
  await book.commit(opening, state);
  // commit may rewrite state; force hooks as we want
  await writeFile(book.statePath, JSON.stringify(state), 'utf8');
  await book.setControlDoc('genre', '写实的悬疑故事。不出现超自然现象，怪事都要有现实解释。');
  await book.setControlDoc('focus', focus);
  return book;
}

// Author's own last line (an instruction, not a hook); natural text, sliced so the total is ~360.
const pool = '接下来两三场让林晚和当年办案的老警察在码头重新见面先别揭开林晓失踪的真相只让她慢慢发现老警察这些年一直在暗中照看她们家的老房子并且每年都会去灯塔下面站一会儿，林晚对他的态度要从怀疑慢慢变成依赖，但不要写成和解，两人说话时要留着当年的那股别扭劲，码头的场景里多写海风、渔船和铁锈的气味，少写人物心里的独白，让读者自己去猜她在想什么，结尾停在老警察递给她一把旧钥匙的那一刻，不要交代钥匙能开哪扇门，也不要让任何人解释这把钥匙从哪里来，更不要提前写出他和林晓失踪之间的关系';
const base = hookTexts.map(addLine).join('\n') + '\n';
const authorLine = pool.slice(0, 361 - base.length - 1) + '。';
const focus = base + authorLine;
const book = await makeBook(focus, [12, 15, 18]);
const stored = await book.controlDoc('focus');
console.log('web counter value (controlDoc.trim().length):', stored.trim().length, '/', LIMITS.focus, stored.trim().length > LIMITS.focus ? 'OVER' : 'not over');
const st = await book.state();
const fp = focusForPrompt(stored, st);
console.log('focusForPrompt text length:', fp.text.length);

const plan = { goal: '林晚去码头', beats: ['林晚出门', '她到了码头'], characters: ['林晚'], newCharacter: '', advanceHooks: ['H4'], mustAvoid: [], ending: '她看见灯' };
const extract = { summary: '林晚去码头。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
const llm = fakeLlm([JSON.stringify(plan), clean, JSON.stringify({ checks: [] }), JSON.stringify(extract), JSON.stringify(extract)]);
try { await writeNextScene(book, llm, { sceneChars: 500 }); } catch (e) { console.log('(writeNextScene threw after plan; fine for this test):', (e as Error).message.slice(0, 80)); }
const planPrompt = llm.calls.find((c) => c.step === 'plan')!.prompt;

const report = (label: string, prompt: string) => {
  console.log(`\n== ${label} ==`);
  [...hookTexts.map(addLine), authorLine].forEach((l, i) => {
    const done = i < 3;
    console.log(`line ${i + 1} (${done ? 'DONE' : 'OPEN'}): in prompt = ${prompt.includes(l)}${done ? `, has done-suffix = ${prompt.includes(l + '（第')}` : ''}`);
  });
  const idx = prompt.indexOf(addLine(hookTexts[0]!));
  const sec = prompt.slice(idx, idx + 520).split('\n\n')[0]!;
  console.log('focus section as sent:\n' + sec);
  console.log('focus section length in prompt:', sec.length, '| ends with ……:', sec.trimEnd().endsWith('……'));
  console.log('section tail:', JSON.stringify(sec.slice(-40)));
};
report('plan prompt (writeNextScene)', planPrompt);

// Control: same focus, none of the hooks resolved -> no suffix -> no cut?
const book2 = await makeBook(focus, []);
const llm2 = fakeLlm([JSON.stringify(plan), clean, JSON.stringify({ checks: [] }), JSON.stringify(extract), JSON.stringify(extract)]);
try { await writeNextScene(book2, llm2, { sceneChars: 500 }); } catch { /* ignore */ }
const p2 = llm2.calls.find((c) => c.step === 'plan')!.prompt;
console.log('\n== control (no resolved hooks) ==');
console.log('author last line in plan prompt:', p2.includes(authorLine), '| any ……:', p2.slice(p2.indexOf(addLine(hookTexts[0]!))).split('\n\n')[0]!.includes('……'));

// askBook (session.ts:153)
const book3 = await makeBook(focus, [12, 15, 18]);
const llm3 = fakeLlm(['回答']);
await askBook(book3, llm3, '林晚接下来要去哪里？');
report('ask prompt (askBook)', llm3.calls.find((c) => c.step === 'ask')!.prompt);

// How many done lines needed before cut, for a focus of exactly 400 / 380 / 340 raw chars
console.log('\n== suffix lengths ==');
for (const n of [3, 12, 105]) console.log(`scene ${n}: suffix length`, `（第 ${n} 场已经做到了，不要再重复）`.length);
