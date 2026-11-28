import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(P + '/node_modules/@earendil-works/pi-ai/dist/index.js');
const { Book } = await import(P + '/src/book.ts');
const { Llm } = await import(P + '/src/llm.ts');
const { focusForPrompt, writeNextScene } = await import(P + '/src/pipeline.ts');
const { LIMITS } = await import(P + '/src/context.ts');
const { clip } = await import(P + '/src/text.ts');

const opening = await readFile(P + '/test/fixtures/opening.txt', 'utf8');
const clean = await readFile(P + '/test/fixtures/clean.txt', 'utf8');

const h1 = '码头仓库里那只旧皮箱为什么会在半夜自己打开，箱子里那封没有署名的信又是谁放进去的';
const h2 = '林晓失踪前一晚在电话里提到的那个穿灰色雨衣的男人究竟是谁，他和周叙当年办的案子有没有关系';
const pad = (s: string, n: number) => s + '，'.repeat(0) + '这件事要让人物自己一点点查出来，不要靠旁人一口气讲完，也不要一次把所有细节都交代清楚，留到后面几场再慢慢交代。'.slice(0, Math.max(0, n));
let line1 = `给这件旧事一个符合题材约定的解释：${h1}。这件事要让人物自己一点点查出来，不要靠旁人一口气讲完。`;
let line2 = `给这件旧事一个符合题材约定的解释：${h2}。这件事要让人物自己一点点查出来，留到后面几场再慢慢交代。`;
let line3 = '接下来让林晚独自去海边的灯塔，在灯塔第三级台阶下面找到那把生锈的钥匙，但先别让她知道钥匙能开哪扇门。';
let focus = [line1, line2, line3].join('\n');
// grow line3 so total trimmed length lands at ~383 (under 400)
while (focus.trim().length < 383) { line2 = line2.replace(/交代。$/, '慢交代。'); focus = [line1, line2, line3].join(String.fromCharCode(10)); }
console.log('focus trimmed length =', focus.trim().length, '/ LIMITS.focus =', LIMITS.focus, '-> counter over?', focus.trim().length > LIMITS.focus);

const state: any = {
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到照片', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
  hooks: [
    { id: 'H1', text: h1, status: 'resolved', opened: 1, resolved: 1 },
    { id: 'H2', text: h2, status: 'resolved', opened: 1, resolved: 1 },
  ],
  facts: [], relations: [], nextHookId: 3,
};
const marked = focusForPrompt(focus, state);
console.log('marked length =', marked.text.length);
const clipped = clip(marked.text, LIMITS.focus);
console.log('clipped length =', clipped.length, '| contains 灯塔第三级台阶 =', clipped.includes('灯塔第三级台阶'));
console.log('tail:', JSON.stringify(clipped.slice(-40)));
console.log('query contains 灯塔 =', marked.query.includes('灯塔'));

// end to end via writeNextScene and faux LLM
const dir = await mkdtemp(join(tmpdir(), 'nh-skeptic-'));
const book = await Book.create(dir, '雨夜来信', {});
await book.commit(opening, state);
await book.setControlDoc('genre', '写实的悬疑故事。');
await book.setControlDoc('focus', focus);
const saved = await book.controlDoc('focus');
console.log('saved focus length (as controlDoc returns) =', saved.length, saved.trim().length);
const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
const plan = { goal: '林晚去灯塔', beats: ['林晚出门', '她到了灯塔'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她站在灯塔下' };
const extract = { summary: '林晚去灯塔。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
faux.setResponses([JSON.stringify(plan), clean, JSON.stringify({ checks: [] }), JSON.stringify(extract)].map((r) => fauxAssistantMessage(r)));
const llm = new Llm(models, faux.getModel(), true);
await writeNextScene(book, llm, { sceneChars: 500 });
const planCall = llm.calls.find((c: any) => c.step === 'plan');
const m = planCall.prompt.match(/【当前重点】[\s\S]*?(?=\n【|$)/);
const sec = m ? m[0] : '(no section)';
console.log('plan prompt focus section length =', sec.length, '| contains 灯塔第三级台阶 =', planCall.prompt.includes('灯塔第三级台阶'));
console.log('plan section tail:', JSON.stringify(sec.slice(-50)));
for (const c of llm.calls) console.log(c.step, 'has 灯塔第三级台阶:', c.prompt.includes('灯塔第三级台阶'));
await writeFile('/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf/skeptic-focus-clip/plan-prompt.txt', planCall.prompt);
// how much author headroom remains with k done lines
const MARK = '（第 1 场已经做到了，不要再重复）';
console.log('marker length =', MARK.length, ' -> with 2 done lines author budget effectively', 400 - 2 * MARK.length);
