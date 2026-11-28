import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { applyExtract, importText } = await import(`${P}/src/pipeline.ts`);
const { Book } = await import(`${P}/src/book.ts`);
const { Llm } = await import(`${P}/src/llm.ts`);
const { Memory } = await import(`${P}/src/retrieve.ts`);
const pi: any = await import(`${P}/node_modules/@earendil-works/pi-ai/dist/index.js`);

const scene = '林晚打开抽屉，发现一把生锈的铜钥匙。她不知道这把钥匙能打开哪扇门。周叙看着她没说话。';
const state = {
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: 40, summary: '林晚收到照片。', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [], hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
  facts: [], relations: [], nextHookId: 2,
};
const mkEx = (resolved: string[]) => ({
  summary: '林晚发现一把钥匙。', characters: [],
  newHooks: [{ text: '钥匙能打开哪扇门', evidence: '她不知道这把钥匙能打开哪扇门' }],
  resolvedHooks: resolved, facts: [], relations: [],
});

console.log('=== 1. direct applyExtract, resolvedHooks [H2] ===');
const r1 = applyExtract(state, mkEx(['H2']), scene, 2, 'generated');
console.log('hooks:', JSON.stringify(r1.next.hooks));
console.log('rejected:', JSON.stringify(r1.rejected));
console.log('nextHookId:', r1.next.nextHookId);

console.log('=== 2. control: resolvedHooks [H3] (also nonexistent before extract) ===');
const r2 = applyExtract(state, mkEx(['H3']), scene, 2, 'generated');
console.log('hooks:', JSON.stringify(r2.next.hooks));
console.log('rejected:', JSON.stringify(r2.rejected));

console.log('=== 3. control: no new hook, resolvedHooks [H2] ===');
const ex3 = { ...mkEx(['H2']), newHooks: [] };
const r3 = applyExtract(state, ex3, scene, 2, 'generated');
console.log('hooks:', JSON.stringify(r3.next.hooks));
console.log('rejected:', JSON.stringify(r3.rejected));

console.log('=== 4. end-to-end via importText with fauxProvider, temp book ===');
const dir = await mkdtemp(join(tmpdir(), 'nh-a6-'));
const book = await Book.create(dir, '测试');
await book.commit('林晚收到一张照片。照片是谁寄来的？', state as any);
await book.setControlDoc('genre', '写实悬疑。');
const faux = pi.fauxProvider();
const models = pi.createModels();
models.setProvider(faux.provider);
faux.setResponses([pi.fauxAssistantMessage(JSON.stringify(mkEx(['H2'])))]);
const llm = new Llm(models, faux.getModel(), true);
const res = await importText(book, llm, scene);
console.log('import scenes:', res.scenes, 'rejected:', JSON.stringify(res.rejected));
const st = await book.state();
console.log('persisted hooks:', JSON.stringify(st.hooks));
console.log('pending faux responses:', faux.getPendingResponseCount());
const extractPrompt = JSON.stringify(llm.calls.find((c: any) => c.step === 'extract'));
console.log('extract prompt mentions H2?', extractPrompt.includes('H2'));
const mem = Memory.build ? await Memory.build(book, st) : null;
const openCount = st.hooks.filter((h: any) => h.status === 'open').length;
console.log('open hooks after import:', openCount, st.hooks.filter((h: any) => h.status === 'open').map((h: any) => h.id));
console.log('book dir:', dir);
const call: any = llm.calls.find((c: any) => c.step === 'extract');
console.log('call keys:', Object.keys(call));
const input = JSON.stringify(call.messages ?? call.prompt ?? call.input ?? call.request ?? '');
console.log('extract INPUT mentions H2?', input.includes('H2'), 'mentions H1?', input.includes('H1'));
