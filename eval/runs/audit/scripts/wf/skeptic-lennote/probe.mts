import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(P + '/node_modules/@earendil-works/pi-ai/dist/index.js');
const { Book } = await import(P + '/src/book.ts');
const { Llm } = await import(P + '/src/llm.ts');
const { writeNextScene } = await import(P + '/src/pipeline.ts');
const opening = await readFile(P + '/test/fixtures/opening.txt', 'utf8');
const clean = await readFile(P + '/test/fixtures/clean.txt', 'utf8');
const plan = { goal: '林晚在雨夜重新翻看妹妹的东西', beats: ['林晚放下电话走到窗边', '她翻出林晓的旧日记'], characters: ['林晚'], newCharacter: '', advanceHooks: ['H1'], mustAvoid: ['不要重复电话里的对话'], ending: '她合上日记' };
const extract = { summary: '林晚翻出日记。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
const dir = await mkdtemp(join(tmpdir(), 'nh-probe-'));
const book = await Book.create(dir, '雨夜来信', {});
await book.commit(opening, { version: 1, scenes: [{ index: 1, source: 'imported', chars: 387, summary: 'x', createdAt: '2026-11-23T00:00:00Z' }], characters: [{ name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 }], hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }], facts: [], relations: [], nextHookId: 2 });
await book.setControlDoc('genre', '写实的悬疑故事。');
const short = '她走到窗边，雨还在下。她翻出林晓的旧日记，第一页只有一行字。她合上日记。';
const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
faux.setResponses([JSON.stringify(plan), short, short + '窗外很静。', clean, JSON.stringify({ checks: [] }), JSON.stringify(extract)].map((r) => fauxAssistantMessage(r)));
const llm = new Llm(models, faux.getModel(), true);
const r = await writeNextScene(book, llm, { sceneChars: 500 });
console.log('attempt problems', r.attempts.map((a: any) => a.problems));
for (const c of llm.calls.filter((c: any) => c.step.startsWith('write-'))) {
  const m = c.prompt.match(/【上一版的问题】[^\n]*/);
  console.log(c.step, m ? m[0] : '(no note)');
}
