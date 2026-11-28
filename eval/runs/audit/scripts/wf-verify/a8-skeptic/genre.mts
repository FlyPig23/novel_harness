import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(P + '/node_modules/@earendil-works/pi-ai/dist/index.js');
const { Book } = await import(P + '/src/book.ts');
const { Llm } = await import(P + '/src/llm.ts');
const { importText } = await import(P + '/src/pipeline.ts');
const { checkGenre, describeScene } = await import(P + '/src/genre-check.ts');
const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
const S = '她走过那条长长的街道，雨一直没有停下来。';
const text = S.repeat(1000) + '赵铁柱推开了门。';
faux.setResponses([
  JSON.stringify({ summary: '她在雨里走着。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] }),
  '写实的都市故事。',
  JSON.stringify({ items: [] }),
  JSON.stringify({ items: [] }), JSON.stringify({ items: [] }),
].map((r) => fauxAssistantMessage(r)));
const llm = new Llm(models, faux.getModel(), true);
const dir = await mkdtemp(join(tmpdir(), 'nh-a8g-'));
try {
  const book = await Book.create(dir, '测试书');
  await importText(book, llm, text);
  const events: any[] = [];
  const r = await checkGenre(book, llm, { emit: (e: any) => events.push(e) });
  console.log('genre-check scene', r.scenes.map((s: any) => ({ i: s.index, truncated: s.truncated, desc: describeScene(s) })));
  const gp = llm.calls.find((c: any) => c.step === 'genre-check')?.prompt ?? '';
  console.log('genre-check prompt contains tail marker:', gp.includes('赵铁柱'));
  console.log('events', events.map((e) => e.text));
} finally { await rm(dir, { recursive: true, force: true }); }
