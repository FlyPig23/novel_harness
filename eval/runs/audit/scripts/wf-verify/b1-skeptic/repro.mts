import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { runAction, type ChatEvent } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/session.ts';

const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/';
const opening = await readFile(P + 'opening.txt', 'utf8');
const clean = await readFile(P + 'clean.txt', 'utf8');
const j = (x: unknown) => JSON.stringify(x);
function fake(responses: string[]): Llm {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}
const plan = j({ goal: 'g', beats: ['a', 'b'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: 'e' });
const extract = j({ summary: '林晚找到日记。', characters: [{ name: '林晚', status: 's', traits: '' }], newHooks: [], resolvedHooks: [], facts: [] });
const oneScene = [plan, clean, j({ checks: [] }), extract];

const dir = await mkdtemp(join(tmpdir(), 'nh-b1skeptic-'));
const book = await Book.create(dir, '测试书', { sceneChars: 500 });
const state: State = {
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: 387, summary: '开头', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
  hooks: [], facts: [], relations: [], nextHookId: 1,
};
await book.commit(opening, state);
await book.setControlDoc('genre', '写实的悬疑故事，基调冷峻压抑。不出现鬼魂和超能力。');

const events: ChatEvent[] = [];
const emit = (e: ChatEvent) => events.push(e);
await runAction(book, async () => fake(oneScene), { type: 'next', direction: '方向二' }, emit);
{ // scene 3: committed the same way the pipeline commits (history snapshot + generated source)
  const s2 = await book.state();
  const s3: State = JSON.parse(JSON.stringify(s2));
  s3.scenes.push({ index: 3, source: 'generated', chars: 300, summary: '第三场', createdAt: '2026-11-24T00:00:00Z', direction: '方向三' } as any);
  await book.commit('第三场正文。'.repeat(30), s3);
}
const show = async (label: string) => {
  const s = await book.state();
  console.log(label, 'state.scenes=', j(s.scenes.map((x) => x.index)), 'scenes/=', j(await readdir(join(dir, 'scenes'))), 'trash/=', j(await readdir(join(dir, 'trash')).catch(() => [])));
};
await show('BEFORE');

// Attempt 1: makeLlm throws (e.g., API key env var unset / provider unavailable)
events.length = 0;
try {
  await runAction(book, async () => { throw new Error('simulated: model unavailable'); }, { type: 'rewrite', direction: '' }, emit);
  console.log('rewrite#1 resolved?!');
} catch (e) { console.log('rewrite#1 threw:', (e as Error).message); }
console.log('  events emitted:', j(events.map((e: any) => e.type + (e.text ? ':' + e.text.slice(0, 40) : ''))));
await show('AFTER rewrite#1');

// Attempt 2: model returns invalid plan JSON every time (writeNextScene throws mid-pipeline)
events.length = 0;
try {
  await runAction(book, async () => fake(Array(10).fill('not json at all')), { type: 'rewrite', direction: '' }, emit);
  console.log('rewrite#2 resolved?!');
} catch (e) { console.log('rewrite#2 threw:', (e as Error).message.slice(0, 120)); }
await show('AFTER rewrite#2');

// Attempt 3: scene 1 is imported -> refused before undo
try {
  await runAction(book, async () => fake(oneScene), { type: 'rewrite', direction: '' }, emit);
} catch (e) { console.log('rewrite#3 threw:', (e as Error).message.slice(0, 80)); }
await show('AFTER rewrite#3');
console.log('dir', dir);
