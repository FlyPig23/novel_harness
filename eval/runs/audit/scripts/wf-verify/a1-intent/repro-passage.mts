import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';

const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const opening = await readFile(`${P}/test/fixtures/opening.txt`, 'utf8');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象。';
let seed = 777;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
function filler(n: number): string { let s = ''; for (let i = 0; i < n; i++) { s += String.fromCharCode(0x4e00 + Math.floor(rnd() * 20000)); if (i % 14 === 13) s += '。'; } return s; }
function fakeLlm(responses: string[]) {
  const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}
const plan = { goal: '林晚去北岸灯塔下的礁石平台', beats: ['林晚走到北岸灯塔下的礁石平台'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她望着礁石平台' };
const extract = { summary: '林晚去了灯塔。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
const scene2 = '周叙压低声音说，老地方指的是北岸灯塔下的礁石平台，那里每到退潮就会露出一条窄窄的石路，林晓失踪前一晚就站在礁石平台的尽头，手里攥着一封没有寄出去的信。' + filler(500);

async function makeBook(seedVal: number) {
  seed = seedVal;
  const dir = await mkdtemp(join(tmpdir(), 'nh-a1p-'));
  const book = await Book.create(dir, '测试', {});
  await book.setControlDoc('genre', GENRE);
  const state: any = { version: 1, scenes: [], characters: [{ name: '林晚', traits: '冷静', status: '在家', firstScene: 1, lastScene: 1 }], hooks: [{ id: 'H1', text: '老地方北岸灯塔下的礁石平台有什么', status: 'open', opened: 2 }], facts: [{ text: '老地方是北岸灯塔下的礁石平台', scene: 2 }], relations: [], nextHookId: 2 };
  const texts = [opening.trim(), scene2];
  for (let i = 3; i <= 14; i++) texts.push(filler(800));
  for (let i = 0; i < texts.length; i++) {
    state.scenes.push({ index: i + 1, source: 'imported', chars: texts[i]!.length, summary: `第${i + 1}场`, createdAt: '2026-11-23T00:00:00Z' });
    await book.commit(texts[i]!, structuredClone(state));
  }
  return { book, dir };
}
const nc = JSON.stringify({ checks: [] });
// pass 1: find passage in write prompt
let { book, dir } = await makeBook(1);
let f = fakeLlm([JSON.stringify(plan), filler(600), nc, JSON.stringify(extract)]);
await writeNextScene(book, f.llm, { sceneChars: 500 });
const w1 = f.llm.calls.find((c: any) => c.step === 'write-1')!.prompt as string;
const has = w1.includes('林晓失踪前一晚就站在礁石平台的尽头');
console.log('write prompt includes scene-2 passage:', has);
await rm(dir, { recursive: true, force: true });
// pass 2: draft copies the passage sentence (~70 chars) + fresh filler
({ book, dir } = await makeBook(1));
const draft = scene2.slice(0, 77) + filler(400);
f = fakeLlm([JSON.stringify(plan), draft, draft, draft, nc, nc, nc, JSON.stringify(extract)]);
const rep = await writeNextScene(book, f.llm, { sceneChars: 500 });
console.log('attempts:', rep.attempts.map((a: any) => ({ a: a.attempt, overlapPrev: +a.overlapPrev.toFixed(3), copyChars: a.copyChars, problems: a.problems })));
await rm(dir, { recursive: true, force: true });
