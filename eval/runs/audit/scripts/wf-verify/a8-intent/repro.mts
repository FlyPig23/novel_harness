import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(P + '/node_modules/@earendil-works/pi-ai/dist/index.js');
const { Book } = await import(P + '/src/book.ts');
const { Llm } = await import(P + '/src/llm.ts');
const { importText } = await import(P + '/src/pipeline.ts');

function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r: string) => fauxAssistantMessage(r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}
const ex = { summary: '林晚收到照片。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
const GENRE = '写实悬疑故事。不出现鬼魂。';

async function run(label: string, text: string) {
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-a8-')), 'A8');
  const { llm } = fakeLlm([...Array(20).fill(JSON.stringify(ex)), GENRE]);
  const events: any[] = [];
  // need enough responses: count extracts then genre
  const r = await importText(book, llm, text, (e: any) => events.push(e));
  const scenesDir = join(book.dir, 'scenes');
  const files = (await readdir(scenesDir)).sort();
  const saved = await Promise.all(files.map((f) => readFile(join(scenesDir, f), 'utf8')));
  const extractCalls = llm.calls.filter((c: any) => c.step === 'extract');
  console.log(`== ${label}: input ${text.length} chars, chunks=${r.scenes}`);
  saved.forEach((s, i) => {
    const prompt: string = extractCalls[i]?.prompt ?? '';
    const tail = s.slice(-40);
    let lo = 0; while (lo < s.length && prompt.includes(s.slice(0, lo + 1))) lo++;
    console.log(`  chunk ${i + 1}: saved ${s.length} chars; tail in extract prompt? ${prompt.includes(tail)}; longest prefix in prompt ${lo}; dropped ${s.length - lo}`);
  });
  console.log('  events:', events.filter((e) => e.type !== 'step' || /截|超|警告|warn/.test(e.text)).map((e) => JSON.stringify(e)).join(' | ') || '(no warnings)');
  console.log('  step events:', events.filter((e) => e.type === 'step').map((e) => e.text).join(' / '));
}

let ctr = 0;
const uniq = () => `林晚推开第${String(ctr++).padStart(5,'0')}扇门，雨声从走廊尽头传来，她看了照片。`;
const sentN = (k: number) => Array.from({length: k}, uniq).join('');
// A: 20,116 chars no newlines
let a = ''; while (a.length < 20116) a += uniq(); a = a.slice(0, 20116 - 1) + '。';
await run('A no-newline 20116', a);
// B: default chunking, normal paragraphs of ~300 chars
await run('B normal paragraphs 30x300', Array.from({length:30}, () => sentN(10)).join('\n'));
// C: one long paragraph ~2500 chars after 2900 chars of normal paragraphs (worst default case)
await run('C 2900 normal + one 3500-char paragraph', Array.from({length:10}, () => sentN(10).slice(0,290)).join('\n') + '\n' + sentN(117));
