import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/';
const { Book } = await import(P + 'book.ts');
const { checkGenre, genreCheckText, readGenreCheck, genreCheckPath } = await import(P + 'genre-check.ts');
const { Llm } = await import(P + 'llm.ts');
const { runAction, statusText } = await import(P + 'session.ts');
const { serve } = await import(P + 'server.ts');
const { LIMITS } = await import(P + 'context.ts');

function fake(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}
const none = JSON.stringify({ items: [] });
const opening = await readFile('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/opening.txt', 'utf8');
const meta = (index: number) => ({ index, source: 'generated' as const, chars: 60, summary: `第 ${index} 场`, createdAt: '2026-11-25T00:00:00Z' });

// A realistic, author-written genre.md: several sentences listing what is allowed and forbidden.
const GENRE = [
  '写实的都市悬疑故事，基调冷峻压抑，节奏偏慢，以人物心理和日常细节推动情节。',
  '故事发生在当代南方一座沿海小城，时间跨度大约一个秋天，季节、天气和城市风貌都要前后一致。',
  '不出现鬼魂、附身、预知梦、超能力、外星人、时间穿越以及任何违背物理常识的现象。',
  '所有看起来诡异的事情，最后都必须有现实的解释，比如人为布置、误会、药物、精神状态或者巧合。',
  '警察办案的流程、医院的规矩、手机和网络的用法都按现实来写，不要出现电影里那种夸张的黑客和枪战。',
  '主角是普通人，没有特殊身份和背景，靠自己慢慢查清真相。',
].join('');
console.log('genre length', GENRE.length, 'limit', LIMITS.genre);

const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-b6-')), '测试书');
const state = {
  version: 1, scenes: [{ ...meta(1), source: 'imported' as const }], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1,
};
await book.commit(opening, state);
await book.commit('林晚把照片放回信封，坐在窗边等天亮。', { ...state, scenes: [...state.scenes, meta(2)] });
await book.setControlDoc('genre', GENRE);
console.log('controlDoc length', (await book.controlDoc('genre')).length);

// 1) CLI-equivalent path: checkGenre then genreCheckText(r, controlDoc)
const r1 = await checkGenre(book, fake([none, none]));
console.log('stored genre length', r1.genre.length, 'ends with', JSON.stringify(r1.genre.slice(-4)));
const t1 = genreCheckText(r1, await book.controlDoc('genre'));
console.log('run1 stale warning?', t1.includes('题材约定改过'));

// 2) Re-check: does the warning clear?
const r2 = await checkGenre(book, fake([none, none, none, none]));
const t2 = genreCheckText(r2, await book.controlDoc('genre'));
console.log('run2 stale warning?', t2.includes('题材约定改过'), 'run2 LLM reuse ok (scenes reused):', r2.scenes.length);

// 3) web chat path: runAction genreCheck
const events: any[] = [];
await runAction(book, async () => fake([none, none, none, none]), { type: 'genreCheck' }, (e: any) => events.push(e));
const info = events.find((e) => e.type === 'info');
console.log('runAction info stale warning?', info?.text.includes('题材约定改过'));

// 4) /status
console.log('status stale?', (await statusText(book)).includes('结果可能过时'));

// 5) web panel: /api/book payload compares genreCheck.genre with genre
const { server, url } = await serve(book, { port: 0, makeLlm: async () => fake([]) });
try {
  const b = await (await fetch(`${url}api/book`)).json();
  console.log('web panel stale? (genreCheck.genre !== genre)', b.genreCheck.genre !== b.genre);
} finally { server.close(); }

// 6) Saved novel/state unaffected? genre.md content unchanged
console.log('genre.md unchanged', (await book.controlDoc('genre')) === GENRE);

// Control: 200-char genre -> no warning
await book.setControlDoc('genre', GENRE.slice(0, 200));
const r3 = await checkGenre(book, fake([none, none, none, none]));
console.log('control 200-char stale?', genreCheckText(r3, await book.controlDoc('genre')).includes('题材约定改过'));
await rm(book.dir, { recursive: true, force: true });
