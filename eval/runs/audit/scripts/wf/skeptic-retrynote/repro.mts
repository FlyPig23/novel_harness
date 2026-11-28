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
const wrongYears = clean.replace('思绪飘回了十二年前。', '思绪飘回了十年前。');
const yearsIssue = { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头说失踪了十二年', verdict: '矛盾' };
const looped = Array(8).fill('她推开门，冷风灌进来，走廊尽头的灯一闪一闪，像是有人在远处眨眼。').join('\n');
const plan = { goal: '林晚在雨夜重新翻看妹妹的东西', beats: ['林晚回想十年前妹妹失踪的那天', '她翻出林晓的旧日记'], characters: ['林晚'], newCharacter: '', advanceHooks: ['H1'], mustAvoid: ['不要重复电话里的对话'], ending: '她合上日记' };
const extract = { summary: '林晚翻出日记。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
const dir = await mkdtemp(join(tmpdir(), 'nh-skeptic-'));
const book = await Book.create(dir, '雨夜来信', {});
await book.commit(opening, { version: 1, scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 }, { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 }],
  hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }], facts: [{ text: '约定的日期是十月十七日', scene: 1 }], relations: [], nextHookId: 2 });
await book.setControlDoc('genre', '写实的悬疑故事。');
const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
const responses = [JSON.stringify(plan), wrongYears, JSON.stringify({ checks: [yearsIssue] }), looped, clean, JSON.stringify({ checks: [] }), JSON.stringify(extract)];
faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
const llm = new Llm(models, faux.getModel(), true);
const report = await writeNextScene(book, llm, { sceneChars: 500 });
console.log('steps', llm.calls.map((c: any) => c.step));
console.log('problems', JSON.stringify(report.attempts.map((a: any) => a.problems)));
for (const n of [2, 3]) {
  const p = llm.calls.find((c: any) => c.step === `write-${n}`).prompt;
  const i = p.indexOf('【上一版的问题】');
  console.log(`write-${n} beat十年前=${p.includes('林晚回想十年前妹妹失踪的那天')} note-mentions-十年前=${p.slice(i).includes('十年前') } 以前文为准=${p.includes('以前文和题材约定为准')}`);
  console.log('  note:', p.slice(i, p.indexOf('\n', i + 1)).slice(0, 200));
}
