// genre-check.ts: result.genre is the clipped text, genreCheckText compares it with the unclipped genre.md
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { checkGenre, genreCheckText } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/genre-check.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';

function fake(responses: string[]): Llm {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);   // in-process fake provider, no network (same helper as test/genre-check.test.ts)
}
const none = JSON.stringify({ items: [] });
const book = await Book.create(await mkdtemp(join('/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/bughunt-c/tmp', 'bh-genre-')), '雨夜来信');
const state: State = {
  version: 1, scenes: [{ index: 1, source: 'imported', chars: 60, summary: '第 1 场', createdAt: '2026-11-25T00:00:00Z' }],
  characters: [], hooks: [], facts: [], relations: [], nextHookId: 1,
};
await book.commit('林晚把照片放回信封，坐在窗边等天亮。楼道里的声控灯亮了又灭。门外有人敲了三下，她没有动。', state);
const GENRE = '写实的悬疑故事，基调冷峻压抑。' + '不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释；'.repeat(8) + '人物的行动要有现实的动机。';
await book.setControlDoc('genre', GENRE);
console.log('genre.md length:', GENRE.length);
for (let run = 1; run <= 2; run++) {
  const r = await checkGenre(book, fake([none, none]));
  const text = genreCheckText(r, await book.controlDoc('genre'));
  console.log(`run ${run}: stored genre length ${r.genre.length}; report says stale: ${text.includes('题材约定改过')}`);
  console.log(text);
}
