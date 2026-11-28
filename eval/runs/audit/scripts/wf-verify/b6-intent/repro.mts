import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { readGenreCheck } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/genre-check.ts';
import { runAction, statusText, type ChatEvent } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/session.ts';
import { serve } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/server.ts';

const none = JSON.stringify({ items: [] });
function fake(n: number): Llm {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(Array.from({ length: n }, () => fauxAssistantMessage(none)));
  return new Llm(models, faux.getModel(), true);
}

const opening = await readFile('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/opening.txt', 'utf8');
const dir = await mkdtemp(join(tmpdir(), 'nh-b6-'));
const book = await Book.create(dir, '雨夜来信');
const state: State = {
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: 60, summary: '第 1 场', createdAt: '2026-11-25T00:00:00Z' }],
  characters: [], hooks: [], facts: [], relations: [], nextHookId: 1,
};
await book.commit(opening, state);

async function trial(label: string, genre: string) {
  await book.setControlDoc('genre', genre);
  const doc = await book.controlDoc('genre');
  console.log(`\n== ${label}: genre.md length ${doc.length}`);
  for (let round = 1; round <= 2; round++) {
    const events: ChatEvent[] = [];
    await runAction(book, async () => fake(10), { type: 'genreCheck' }, (e) => events.push(e));
    const info = events.filter((e) => e.type === 'info').map((e: any) => e.text).join('\n');
    const gc = await readGenreCheck(book);
    console.log(`round ${round}: stored genre length ${gc!.genre.length}; stale note in /genre-check output: ${info.includes('题材约定改过')}`);
  }
  const st = await statusText(book);
  console.log(`status shows stale: ${st.includes('查完以后题材约定改过')}`);
}

await trial('short (<200)', '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。');
const long = ('写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。'.repeat(5)).slice(0, 246);
await trial('long (246)', long);
const exact200 = long.slice(0, 200);
await trial('exactly 200', exact200);
await trial('201', long.slice(0, 201));

// web: does the page get the stale flag? r.genre !== book.genre
const srv: any = await serve(book, { port: 0, makeLlm: async () => fake(10) } as any).catch((e: any) => ({ err: String(e) }));
if (srv && !srv.err) {
  const url = srv.url ?? `http://127.0.0.1:${srv.address?.().port}/`;
  try {
    const b = await (await fetch(`${url}api/book`)).json();
    console.log(`\nweb: book.genre length ${b.genre.length}, genreCheck.genre length ${b.genreCheck.genre.length}, page stale condition (r.genre !== book.genre): ${b.genreCheck.genre !== b.genre}`);
  } finally { await new Promise((r) => srv.server.close(r)); }
} else {
  console.log('web serve skipped:', srv?.err);
}
await rm(dir, { recursive: true, force: true });
