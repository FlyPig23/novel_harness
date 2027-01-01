/**
 * npm run workshop-check [-- --scenes 3000]
 * Only --compare-model NAME sends the eight fictional examples to loopback.
 * No user projects, model downloads, or persistent book directories.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Book, type Language } from '../src/book.js';
import { Llm } from '../src/llm.js';
import { Memory } from '../src/retrieve.js';
import { editSelection } from '../src/selection.js';
import { serve } from '../src/server.js';
import { longBook } from '../test/helpers/longbook.js';

const { values } = parseArgs({ options: {
  scenes: { type: 'string', default: '200' }, 'compare-model': { type: 'string' },
  port: { type: 'string', default: '11434' },
} });
const size = Number(values.scenes);
const port = Number(values.port);
assert(Number.isInteger(size) && size >= 32 && size <= 10000, 'Choose 32–10000 scenes.');
assert(Number.isInteger(port) && port > 0 && port < 65536, 'Invalid loopback port.');
const model = values['compare-model']?.trim();
const examples: [Language, string, string, string, string, string][] = [
  ["zh","楼道里没灯。","她把汽水塞进怀里，小跑起来。","二楼有人喊她。","把“汽水”改成“盐汽水”。","她把盐汽水塞进怀里，小跑起来。"],
  ["en","The butcher folded the paper.","I paid four pence for the bones.","We took the long way home.","Replace “four pence” with “sixpence”.","I paid sixpence for the bones."],
  ["zh","午饭吃的凉面。","小满在城南下了车。","她的影子先到了门口。","把「城南」换成「城北」","小满在城北下了车。"],
  ["en","It rained all day.","The room smelled of ink.","She did too.","Replace with “Even the towels smelled of ink.”","Even the towels smelled of ink."],
  ["zh","我才走了两步。","“回来。”","我没回头。","把“回来”换成“你给我回来”","“你给我回来。”"],
  ["en","The basket was empty.","“You kept it,” she said.","He went out.","Change \"kept\" to \"sold\".","“You sold it,” she said."],
  ["zh","鞋盒里就一张纸。","我不敢打开。","我把盖子合上。","改成“折痕上有血。”","折痕上有血。"],
  ["en","There were two columns.","The fee was USD 8.20.","One figure was crossed out.","Replace \"USD 8.20\" with \"$10.00\".","The fee was $10.00."]
];

function median(times: number[]) {
  const sorted = [...times].sort((a, b) => a - b);
  const k = sorted.length >> 1;
  return Number(((sorted[k]! + sorted[(sorted.length - 1) >> 1]!) / 2).toFixed(2));
}

const dir = await mkdtemp(join(tmpdir(), 'nh-workshop-'));
try {
  const timings: number[] = [], generated: number[] = [];
  let calls = 0, matched = 0;
  for (const language of ['en', 'zh'] as const) {
    const book = await Book.create(join(dir, language), 'Proof', { language });
    const before = await book.state();
    const cfg = await book.config();
    const llm = model ? Llm.fromConfig({ ...cfg, model, baseUrl: `http://127.0.0.1:${port}/v1` }) : undefined;
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => {
      throw new Error('Exact replacements must never request a model.');
    } });
    try {
      for (const [lang, prefix, selected, suffix, note, expected] of examples) {
        if (lang !== language) continue;
        const joinText = (s: string) => [prefix, s, suffix].join('\n');
        const draft = joinText(selected), from = prefix.length + 1, to = from + selected.length;
        const start = performance.now();
        const response = await fetch(url + 'api/draft/preview', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ draft, from, to, note }) });
        const result = await response.json();
        timings.push(performance.now() - start);
        assert(response.ok && result.direct);
        assert.equal(draft.slice(0, result.start) + result.replacement + draft.slice(result.end), joinText(expected));
        if (llm) {
          // Send exactly the same instruction to the normal free-form editor.
          // This reference is today's model path, not a historical checkout.
          const t = performance.now();
          const text = await editSelection(book, llm, draft, { start: from, end: to }, note, language, 'free-form-reference');
          generated.push(performance.now() - t);
          if (text === joinText(expected)) matched++;
        }
      }
      calls += llm?.calls.length ?? 0;
      assert.deepEqual(await book.state(), before);
    } finally { server.close(); }
  }
  console.log('Verbatim HTTP previews', { exact: timings.length, medianMs: median(timings), modelCalls: 0 });
  if (generated.length) console.log('Optional free-form reference (no HTTP editor overhead)',
    { model, exact: matched, medianMs: median(generated), modelCalls: calls });

  const book = await longBook(join(dir, 'memory'), size);
  const state = await book.state();
  const loads: number[] = [];
  let first: Memory | undefined;
  for (let i = 0; i < 8; i++) {
    const t = performance.now();
    const index = await Memory.load(book, state, { passages: true });
    loads.push(performance.now() - t);
    first ??= index;
    assert.equal(index, first);
  }
  console.log('Memory.load on one unchanged book (no model or query generation)',
    { scenes: size, chunks: first!.passages.items.length, coldMs: Math.round(loads[0]!), warmMedianMs: median(loads.slice(1)) });
} finally {
  await rm(dir, { recursive: true, force: true });
}
