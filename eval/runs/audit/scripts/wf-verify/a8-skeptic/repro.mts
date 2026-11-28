import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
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
const GENRE = '写实的都市故事。';
const emptyEx = (summary: string) => JSON.stringify({ summary, characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] });

// filler sentence: 20 chars, ends with 。
const S = '她走过那条长长的街道，雨一直没有停下来。'; // 20 chars
console.log('S.length', S.length);

async function run(label: string, text: string, nExtract: number, cfg: Record<string, unknown> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-a8-'));
  try {
    const book = await Book.create(dir, '测试书', cfg);
    const resp = [...Array.from({ length: nExtract }, (_, i) => emptyEx('她在雨里走着。')), GENRE];
    const { llm, faux } = fakeLlm(resp);
    const events: any[] = [];
    const r = await importText(book, llm, text, (e: any) => events.push(e));
    const extracts = llm.calls.filter((c: any) => c.step === 'extract');
    const files = (await readdir(join(dir, 'scenes'))).sort();
    console.log(`\n== ${label} ==`);
    console.log('input chars', text.length, 'chunks', r.scenes, 'pending responses', faux.getPendingResponseCount());
    for (const [i, f] of files.entries()) {
      const saved = await readFile(join(dir, 'scenes', f), 'utf8');
      const p = extracts[i]?.prompt ?? '';
      const m = p.match(/【这段正文】\n([\s\S]*?)\n\n要求：/);
      const inPrompt = m ? m[1]! : '';
      const head = saved.slice(0, 30);
      const tailMarker = saved.includes('赵铁柱') ? '赵铁柱' : null;
      console.log(` scene ${f}: saved ${saved.length} chars; extract prompt scene section ${inPrompt.length} chars (ends with ……: ${inPrompt.endsWith('……')}); saved tail marker present: ${!!tailMarker}; marker in prompt: ${tailMarker ? p.includes(tailMarker) : 'n/a'}; prompt starts with saved head: ${inPrompt.startsWith(head)}`);
    }
    const st = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'));
    console.log(' state.scenes', st.scenes.map((s: any) => ({ i: s.index, chars: s.chars, summary: s.summary })));
    console.log(' events', events.map((e) => e.type + ':' + (e.text ?? JSON.stringify(e.item ?? ''))).join(' | '));
    const warn = events.filter((e) => /截断|太长|只.*前面|truncat|超出/.test(JSON.stringify(e)));
    console.log(' warning-like events:', warn.length);
    // runs/import: what is recorded
    const runs = await readdir(join(dir, 'runs'));
    for (const rd of runs) console.log(' run dir', rd, await readdir(join(dir, 'runs', rd)));
  } finally { await rm(dir, { recursive: true, force: true }); }
}

// A: finder's scenario: ~20,116 chars, no newlines, marker only at the tail
const bodyA = S.repeat(1000) + '赵铁柱推开了门，手里攥着那封信。' ; // 20000 + 16
const textA = bodyA + '他就是当年的凶手。'.repeat(11) + '完'; // pad
await run('A: one paragraph, ' + textA.length + ' chars, defaults', textA, 1);

// B: realistic paragraphs (~200 chars each), defaults; how big can chunks get?
const para = S.repeat(10); // 200
const textB = Array.from({ length: 100 }, () => para).join('\n') + '\n赵铁柱推开了门。';
await run('B: 100 paragraphs x 200 chars, defaults', textB, 7);

// C: normal paragraphs but one long 7000-char paragraph in the middle
const textC = [para, para, S.repeat(350) + '赵铁柱推开了门。', para].join('\n');
await run('C: one 7008-char paragraph among short ones, defaults', textC, 1);

// D: importChunk configured to 10000 with short paragraphs
const textD = Array.from({ length: 60 }, () => para).join('\n') + '\n赵铁柱推开了门。';
await run('D: importChunk=10000, 60 x 200-char paragraphs', textD, 1, { importChunk: 10000 });
