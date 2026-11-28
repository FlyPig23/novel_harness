import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(P + '/node_modules/@earendil-works/pi-ai/dist/index.js');
const { Book } = await import(P + '/src/book.ts');
const { genreCheckPath, genreCheckText, readGenreCheck } = await import(P + '/src/genre-check.ts');
const { Llm } = await import(P + '/src/llm.ts');
const { serve } = await import(P + '/src/server.ts');
const { parseInput, runAction, statusText } = await import(P + '/src/session.ts');

function fake(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r: string) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}
const none = JSON.stringify({ items: [] });
const meta = (index: number) => ({ index, source: 'generated' as const, chars: 40, summary: `第 ${index} 场`, createdAt: '2026-11-25T00:00:00Z' });

async function mkBook(genre: string) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-b6-'));
  const book = await Book.create(dir, '测试');
  const st: any = { version: 1, scenes: [{ ...meta(1), source: 'imported' }], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 };
  await book.commit('林晚坐在窗边等天亮。楼道里的声控灯亮了又灭。', st);
  await book.commit('天亮以后，林晚去了派出所，值班民警翻了半天档案。', { ...st, scenes: [...st.scenes, meta(2)] });
  await book.setControlDoc('genre', genre);
  return { dir, book };
}

// each check: 2 scene calls; no hooks/facts => maybe no threads call. Give plenty of responses.
const makeLlm = async () => fake([none, none, none, none, none, none]);

async function run(label: string, genre: string) {
  const { dir, book } = await mkBook(genre);
  const stored = await book.controlDoc('genre');
  console.log(`\n=== ${label}: genre.md length=${stored.length} (raw input ${genre.length})`);
  const action = parseInput('/genre-check');
  console.log('parsed action:', JSON.stringify(action));
  for (let round = 1; round <= 3; round++) {
    const infos: string[] = [];
    await runAction(book, makeLlm, action, (e: any) => { if (e.type === 'info') infos.push(e.text); });
    const r = await readGenreCheck(book);
    const last = infos.at(-1) ?? '';
    console.log(`round ${round}: stored r.genre length=${r!.genre.length}, equal to doc? ${r!.genre === stored}, endsWith……? ${r!.genre.endsWith('……')}`);
    console.log(`  session info has stale note? ${last.includes('注意：查完以后题材约定改过')}`);
    console.log(`  first line: ${last.split('\n').slice(0, 2).join(' | ')}`);
  }
  // CLI path uses the same function with the same args
  const r = await readGenreCheck(book);
  console.log('  CLI genreCheckText stale?', genreCheckText(r!, await book.controlDoc('genre')).includes('注意：查完以后题材约定改过'));
  console.log('  statusText stale?', (await statusText(book)).includes('查完以后题材约定改过'));
  // Web: server state exposes genre and genreCheck; web compares r.genre !== book.genre
  const { server, url } = await serve(book, { port: 0, makeLlm });
  try {
    const res = await fetch(url + 'api/book');
    const s: any = await res.json();
    console.log(`  web state: genre len=${s.genre?.length}, genreCheck.genre len=${s.genreCheck?.genre?.length}, web stale (r.genre !== book.genre)? ${s.genreCheck?.genre !== s.genre}`);
  } finally { await new Promise((r) => server.close(() => r(null))); }
  await rm(dir, { recursive: true, force: true });
}

// 246-char genre, Chinese with sentence breaks
const base = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
let long = '';
while (long.length < 246) long += base;
long = long.slice(0, 246);
await run('short (<=200)', base);
await run('exactly 200', (base.repeat(5)).slice(0, 200));
await run('long 246', long);
