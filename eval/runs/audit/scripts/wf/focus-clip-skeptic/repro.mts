// Fresh, independent reproduction of the "done notes push focus over LIMITS.focus and clip pending lines" claim.
// Uses the real writeNextScene path with a faux LLM; never calls a real model.
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(`${P}/node_modules/@earendil-works/pi-ai/dist/index.js`);
const { Book } = await import(`${P}/src/book.ts`);
const { Llm } = await import(`${P}/src/llm.ts`);
const { focusForPrompt, writeNextScene } = await import(`${P}/src/pipeline.ts`);
const { LIMITS } = await import(`${P}/src/context.ts`);
const { clip } = await import(`${P}/src/text.ts`);

const opening = await readFile(`${P}/test/fixtures/opening.txt`, 'utf8');
const clean = await readFile(`${P}/test/fixtures/clean.txt`, 'utf8');

const H_A = '码头仓库里那盏自己亮起来的煤油灯';
const H_B = '沈姨为什么总在半夜给一个空号打电话';
const PENDING_MARK = '灯塔';

function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}

const plan = { goal: '林晚去灯塔', beats: ['林晚出门', '她走到灯塔下'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她摸到钥匙' };
const extract = { summary: '林晚去了灯塔。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };

/** pad a line with filler author prose until it reaches n chars (no sentence-ending punctuation inside filler except at end) */
function line(prefix: string, n: number): string {
  const filler = '这一条慢慢铺开不必一场讲完让人物自己一点点查出来不要靠旁人一口气说清楚';
  let s = prefix;
  let i = 0;
  while (s.length < n - 1) s += filler[i++ % filler.length];
  return s + '。';
}

async function run(label: string, focus: string, resolvedScenes: [number, number] | null) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-skeptic-'));
  const book = await Book.create(dir, '测试书');
  const state = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到照片。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [{ name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
    hooks: [
      { id: 'H1', text: H_A, status: resolvedScenes ? 'resolved' : 'open', opened: 1, ...(resolvedScenes ? { resolved: resolvedScenes[0] } : {}) },
      { id: 'H2', text: H_B, status: resolvedScenes ? 'resolved' : 'open', opened: 1, ...(resolvedScenes ? { resolved: resolvedScenes[1] } : {}) },
    ],
    facts: [], relations: [], nextHookId: 3,
  };
  await book.commit(opening, state);
  await book.setControlDoc('genre', '写实悬疑，不出现超自然。');
  await book.setControlDoc('focus', focus);
  const asRead = await book.controlDoc('focus');
  const webCount = focus.trim().length; // web counter: ta.value.trim().length
  const llm = fakeLlm([JSON.stringify(plan), clean, JSON.stringify({ checks: [] }), JSON.stringify(extract)]);
  try { await writeNextScene(book, llm, { sceneChars: 500 }); } catch (e) { console.log('  (pipeline error after plan, ignored):', (e as Error).message.slice(0, 80)); }
  const planPrompt: string = llm.calls.find((c: any) => c.step === 'plan')!.prompt;
  const writePrompt: string = llm.calls.find((c: any) => String(c.step).startsWith('write'))?.prompt ?? '';
  const m = planPrompt.match(/【当前重点】\n([\s\S]*?)\n\n/);
  const sec = m ? m[1] : '(not found)';
  const annotated = focusForPrompt(asRead, await book.state()).text;
  console.log(`\n=== ${label}`);
  console.log(`  web counter: ${webCount} / ${LIMITS.focus}  over=${webCount > LIMITS.focus}`);
  console.log(`  controlDoc length=${asRead.length}  annotated length=${annotated.length}`);
  console.log(`  plan 【当前重点】 length=${sec.length}, endsWith "……"=${sec.endsWith('……')}`);
  console.log(`  plan contains pending marker "${PENDING_MARK}" in focus section: ${sec.includes(PENDING_MARK)}`);
  console.log(`  plan prompt anywhere contains pending line start: ${planPrompt.includes('去灯塔第三级台阶')}`);
  console.log(`  write prompt contains pending line start: ${writePrompt.includes('去灯塔第三级台阶')}`);
  console.log('  focus section tail:', JSON.stringify(sec.slice(-50)));
}

// Scenario A: pending line last, two done lines first, authored total ~383
const l1 = line(`给这件旧事一个符合题材约定的解释：${H_A}`, 150);
const l2 = line(`给这件旧事一个符合题材约定的解释：${H_B}`, 150);
const l3a = line('接下来让林晚独自去灯塔第三级台阶下面找那把备用钥匙', 81);
const focusA = [l1, l2, l3a].join('\n');
console.log('focusA trimmed length =', focusA.trim().length);
await run('A1 nothing resolved (control)', focusA, null);
await run('A2 both resolved (scenes 2,3) — claimed bug', focusA, [2, 3]);
await run('A3 both resolved at two-digit scenes (12,13)', focusA, [12, 13]);

// Scenario B: same lines, pending line first
await run('B pending line first, both resolved', [l3a, l1, l2].join('\n'), [2, 3]);

// Scenario C: realistic addToFocus-sized lines (like eval/runs/pullback-focus-v2/book/focus.md, ~40 chars each)
const c1 = `给这件旧事一个符合题材约定的解释：${H_A}`;
const c2 = `给这件旧事一个符合题材约定的解释：${H_B}`;
const c3 = '接下来让林晚独自去灯塔第三级台阶下面找那把备用钥匙。';
await run('C short lines (eval-sized), both resolved', [c1, c2, c3].join('\n'), [2, 3]);

// Threshold: for k=2 done lines with single-digit scene, what authored total still fits?
const note = (n: number) => `（第 ${n} 场已经做到了，不要再重复）`;
console.log('\nnote length single-digit =', note(3).length, ' two-digit =', note(12).length, ' three-digit =', note(123).length);
console.log('max authored total with 2 done lines (single-digit) that is not clipped =', LIMITS.focus - 2 * note(3).length);

// Partial survival: pending line with a sentence end early in it
const l3p = '接下来让林晚独自去灯塔第三级台阶下面。找那把备用钥匙，' + '用油布包着别让她一下子就找到慢慢来写出紧张感留到最后才摸到';
const fp = [line(`给这件旧事一个符合题材约定的解释：${H_A}`, 150), line(`给这件旧事一个符合题材约定的解释：${H_B}`, 150), l3p.slice(0, 81)].join('\n');
console.log('\nfocusP trimmed length =', fp.trim().length);
await run('P pending line with early 。, both resolved', fp, [2, 3]);

// Direct clip check
console.log('\nclip sanity:', JSON.stringify(clip('甲'.repeat(390) + '\n乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙乙', 400).slice(-5)));
