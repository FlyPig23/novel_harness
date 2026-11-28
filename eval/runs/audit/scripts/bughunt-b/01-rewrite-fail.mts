/**
 * /rewrite 先撤回、后调用模型：模型一失败，最后一场就没了；再点一次重写，又吃掉前一场。
 * 运行：cd <项目根目录> && npx tsx <本文件>
 */
import { join } from 'node:path';
import { ROOT, Llm, fake, oneScene, sceneN, seededBook, snapshot } from './lib.mts';
const { runAction } = await import(`${ROOT}/src/session.ts`);
const { serve } = await import(`${ROOT}/src/server.ts`);

const book = await seededBook();
await runAction(book, async () => fake(oneScene), { type: 'next', direction: '翻出旧日记' }, () => {});
await runAction(book, async () => fake(sceneN(1)), { type: 'next', direction: '去灯塔' }, () => {});
console.log('开始时      ', await snapshot(book));

// (a) cli.ts 的 llmFor 走的就是这条路：book.json 里配了 apiKeyEnv，但环境变量没设，Llm.fromConfig 直接抛错（不连网）
const cfg = await book.config();
const brokenLlm = async () => Llm.fromConfig({ ...cfg, apiKeyEnv: 'NH_BUGHUNT_KEY_NOT_SET' });
for (const n of [1, 2]) {
  const err = await runAction(book, brokenLlm, { type: 'rewrite', direction: '' }, () => {}).then(() => null, (e: Error) => e.message);
  console.log(`第 ${n} 次 /rewrite 出错：“${err}”`);
  console.log('之后        ', await snapshot(book));
}

// (b) 模型调用失败（假模型没有回复可用，相当于 Ollama 没开）；通过网页的 /api/act 走一遍
const book2 = await seededBook();
await runAction(book2, async () => fake(oneScene), { type: 'next', direction: '翻出旧日记' }, () => {});
console.log('\n[网页] 开始时', await snapshot(book2));
const { server, url } = await serve(book2, { port: 0, makeLlm: async () => fake([]) });
const r = await fetch(`${url}api/act`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input: '/rewrite' }) });
const events = (await r.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));
console.log('[网页] 事件  ', events.map((e) => (e.type === 'error' ? `error(${e.message})` : e.type === 'info' ? `info(${e.text})` : e.type)).join(' → '));
console.log('[网页] 之后  ', await snapshot(book2));
server.close();

// (c) scenes/ 里有中断留下的文件时，/rewrite 也是先撤回最后一场，再因为残留文件拒绝写
const book3 = await seededBook();
await runAction(book3, async () => fake(oneScene), { type: 'next', direction: '翻出旧日记' }, () => {});
const { writeFile } = await import('node:fs/promises');
await writeFile(join(book3.dir, 'scenes', '0003.txt'), '上次中断留下的半场\n');
console.log('\n[残留] 开始时', await snapshot(book3));
const err3 = await runAction(book3, async () => fake(oneScene), { type: 'rewrite', direction: '' }, () => {}).then(() => null, (e: Error) => e.message);
console.log(`[残留] /rewrite 出错：“${err3}”`);
console.log('[残留] 之后  ', await snapshot(book3));
