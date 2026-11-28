// No model. For scene 12 of the 9 shen books: if the plan step also got {{passages}} using the plan's
// own query (direction x3 + focus + recent tail, plotQuery filter, max 800), would the scene-3 sentence
// "县中学教语文" come back? Copies books to os.tmpdir(); project files untouched.
import { cp, mkdtemp, readdir, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Book, StateSchema } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Memory, pick, recentStart } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
import { tailParagraphs, clip } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
import { focusForPrompt } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const BOOKS = ['address/with-check', 'address/authored-check', 'address-ext/with-check', 'address-ext/authored-check',
  'address-rerun/with-check', 'address-rerun/authored-check', 'relations/with', 'relations/without', 'relations/authored'];
const TRUTH = /县中学|语文|政法/;
let hits = 0;
for (const b of BOOKS) {
  const src = join(ROOT, b);
  const dir = await mkdtemp(join(tmpdir(), 'planpass-'));
  await cp(join(src, 'book.json'), join(dir, 'book.json'));
  for (const f of ['relations.md', 'intent.md', 'focus.md', 'genre.md']) await cp(join(src, f), join(dir, f)).catch(() => {});
  await mkdir(join(dir, 'scenes'));
  for (let i = 1; i < 12; i++) { const n = String(i).padStart(4, '0'); await cp(join(src, 'scenes', `${n}.txt`), join(dir, 'scenes', `${n}.txt`)); }
  const state = StateSchema.parse(JSON.parse(await readFile(join(src, 'history', '0012.json'), 'utf8')));
  const runs = (await readdir(join(src, 'runs'))).filter((r) => r.endsWith('scene-0012')).sort();
  const calls = JSON.parse(await readFile(join(src, 'runs', runs.at(-1)!, 'calls.json'), 'utf8'));
  const planCall = (Array.isArray(calls) ? calls : calls.calls).find((c: any) => c.step === 'plan');
  const direction = planCall.prompt.match(/【本次方向】\n([^\n]*)/)?.[1] ?? '';
  const writeCall = (Array.isArray(calls) ? calls : calls.calls).find((c: any) => c.step.startsWith('write'));
  const writeHas = TRUTH.test((writeCall.prompt.split('【较早场次里相关的原文')[1] ?? '').split('【最近的原文】')[0]);
  const book = new Book(dir);
  const cfg = await book.config();
  const recentUsed = Math.min(cfg.recentChars, LIMITS.recent);
  const opening = (await book.sceneText(state.scenes[0]!.index)).trim();
  const mem = await Memory.load(book, state, { passages: true, passagesBefore: recentStart(state, recentUsed), skipText: clip(opening, LIMITS.opening) });
  const recent = await book.recentText(state, LIMITS.recent * 2);
  const focusDoc = focusForPrompt(await book.controlDoc('focus'), state).query;
  const query = mem.query([{ text: direction, weight: 3 }, { text: focusDoc, weight: 1 }, { text: tailParagraphs(recent, 600), weight: 1 }]);
  const r = pick(mem.passages, { max: LIMITS.passages, query: mem.plotQuery(query), fill: false, minRelative: 0.35 });
  const idx = r.lines.findIndex((l) => TRUTH.test(l));
  if (idx >= 0) hits++;
  console.log(b.padEnd(28), `planPassages=${idx >= 0 ? `hit ${idx + 1}/${r.lines.length}` : `miss (${r.lines.length} lines)`}`, `writePromptHadIt=${writeHas}`, `chars=${r.lines.join("\n").length}`, idx >= 0 ? (r.lines[idx]!.match(/.{0,12}(县中学|语文|政法).{0,12}/)?.[0] ?? "") : "");
}
console.log(`plan-step hits: ${hits}/${BOOKS.length}`);
