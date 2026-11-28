import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { importText } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { singleSpaced } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const GENRE = '写实的都市故事，不出现超自然现象。';
const EX = JSON.stringify({ summary: '林晚在雨夜翻看旧物。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] });

function chunkCount(text: string, importChunk: number) {
  const paragraphs = singleSpaced(text).split('\n');
  const chunks: string[] = []; let cur: string[] = []; let n = 0;
  for (const p of paragraphs) { cur.push(p); n += p.length + 1; if (n >= importChunk) { chunks.push(cur.join('\n')); cur = []; n = 0; } }
  if (cur.length) { if (chunks.length && n < importChunk * 0.3) chunks[chunks.length - 1] += '\n' + cur.join('\n'); else chunks.push(cur.join('\n')); }
  return chunks.length;
}

// paragraphs with unique markers, lengths ~ 60..300 chars
function para(i: number, len: number) {
  const tag = `【P${String(i).padStart(4, '0')}】`;
  const body = '林晚站在窗边看着外面的雨，想起了很多年前的事情。'.repeat(200);
  return tag + body.slice(0, Math.max(0, len - tag.length - 1)) + '。';
}
function novel(nParas: number, lens: (i: number) => number) {
  return Array.from({ length: nParas }, (_, i) => para(i, lens(i)));
}

async function run(label: string, text: string, importChunk = 3000) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-a8-'));
  const book = await Book.create(dir, 'a8', { importChunk });
  const k = chunkCount(text, importChunk);
  const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
  faux.setResponses([...Array(k).fill(EX), GENRE].map((r) => fauxAssistantMessage(r)));
  const llm = new Llm(models, faux.getModel(), true);
  const r = await importText(book, llm, text);
  const allTags = [...text.matchAll(/【P(\d{4})】/g)].map((m) => m[1]);
  const seen = new Set<string>();
  for (const c of llm.calls.filter((c) => c.step === 'extract')) for (const m of c.prompt.matchAll(/【P(\d{4})】/g)) seen.add(m[1]!);
  const missed = allTags.filter((t) => !seen.has(t!));
  const state = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'));
  const chunkLens = state.scenes.map((s: any) => s.chars);
  const maxScene = Math.max(...(await Promise.all(state.scenes.map((s: any) => readFile(join(dir, 'scenes', String(s.index).padStart(4, '0') + '.txt'), 'utf8').then((t) => t.length)))));
  console.log(`[${label}] input ${text.length} chars, chunks=${r.scenes}, chunk chars=${JSON.stringify(chunkLens)}, maxSceneLen=${maxScene}, paragraphs never shown to extract: ${missed.length}/${allTags.length}`);
}

// 1. Realistic novel: 120 paragraphs, 60..320 chars, one per line (LF)
const lens = (i: number) => 60 + ((i * 97) % 260);
await run('normal LF', novel(120, lens).join('\n'));
// 2. Same with CRLF + blank lines between paras (typical Windows .txt)
await run('CRLF+blank', novel(120, lens).join('\r\n\r\n'));
// 3. Web-scraped style: paragraphs indented by full-width spaces, no newlines
await run('fullwidth-indent, no newline', novel(120, lens).map((p) => '　　' + p).join(''));
// 4. Old Mac CR-only
await run('CR only', novel(120, lens).join('\r'));
// 5. Unicode paragraph separator
await run('U+2029', novel(120, lens).join(' '));
// 6. Long paragraphs: some 2500-char paragraphs (dense literary style)
await run('some 2500-char paras', novel(30, (i) => (i % 5 === 0 ? 2500 : 200)).join('\n'));
// 7. importChunk raised by author to 8000
await run('importChunk=8000', novel(120, lens).join('\n'), 8000);
// 8. importChunk 6000 (largest "safe"?)
await run('importChunk=6000', novel(120, lens).join('\n'), 6000);
