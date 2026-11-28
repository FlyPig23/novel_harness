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

// deterministic pseudo-random filler with unique CJK chars, avoiding overlap with opening
let seed = 12345;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
function filler(n: number): string {
  let s = '';
  for (let i = 0; i < n; i++) {
    s += String.fromCharCode(0x4e00 + Math.floor(rnd() * 20000));
    if (i % 14 === 13) s += '。';
  }
  return s;
}

function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}
const plan = { goal: '林晚翻看旧物', beats: ['林晚走到窗边'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她合上日记' };
const extract = { summary: '林晚又想起往事。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };

async function makeBook(nScenes: number, sceneLen = 800) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-a1-'));
  const book = await Book.create(dir, '测试', {});
  await book.setControlDoc('genre', GENRE);
  const state: State = { version: 1, scenes: [], characters: [{ name: '林晚', traits: '冷静', status: '在家', firstScene: 1, lastScene: 1 }], hooks: [], facts: [], relations: [], nextHookId: 1 } as any;
  const texts = [opening.trim()];
  for (let i = 2; i <= nScenes; i++) texts.push(filler(sceneLen));
  for (let i = 0; i < texts.length; i++) {
    state.scenes.push({ index: i + 1, source: 'imported', chars: texts[i]!.length, summary: `第${i + 1}场`, createdAt: '2026-11-23T00:00:00Z' } as any);
    await book.commit(texts[i]!, structuredClone(state));
  }
  return { book, dir, texts };
}

for (const n of [1, 12]) {
  const { book, dir } = await makeBook(n);
  // plan, write-1 (=opening verbatim), [retries if flagged], check, extract
  const draft = opening.trim();
  const responses = [JSON.stringify(plan), draft, draft, draft, JSON.stringify({ checks: [] }), JSON.stringify({ checks: [] }), JSON.stringify({ checks: [] }), JSON.stringify(extract)];
  const { llm } = fakeLlm(responses);
  try {
    const rep = await writeNextScene(book, llm, { sceneChars: 500 });
    const w1 = llm.calls.find((c: any) => c.step === 'write-1')!.prompt as string;
    const st = await book.state();
    const total = st.scenes.slice(0, -1).reduce((a: number, s: any) => a + s.chars, 0);
    console.log(`--- ${n} scenes, book chars before=${total}`);
    console.log(' write prompt contains opening sentence:', w1.includes(opening.trim().slice(0, 20)));
    console.log(' attempts:', rep.attempts.map((a: any) => ({ a: a.attempt, overlapPrev: +a.overlapPrev.toFixed(3), copyChars: a.copyChars, problems: a.problems })));
    const saved = (await book.sceneText(n + 1)).trim();
    console.log(' saved scene == opening:', saved === draft);
  } catch (e) { console.log(n, 'ERR', (e as Error).message); }
  await rm(dir, { recursive: true, force: true });
}
