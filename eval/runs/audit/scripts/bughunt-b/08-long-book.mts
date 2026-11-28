/** 500 场的书：网页接口、状态、撤回记录的大小和耗时。只是量一量，没有调用真模型。运行：cd <项目根目录> && npx tsx <本文件> */
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, TEXTS, extract, fake, noIssues, plan, sceneN } from './lib.mts';
import { launch } from './cdp.mts';
const { longBook } = await import(`${ROOT}/test/helpers/longbook.ts`);
const { serve } = await import(`${ROOT}/src/server.ts`);
const { statusText, runAction } = await import(`${ROOT}/src/session.ts`);

const N = 500;
const book = await longBook(await mkdtemp(join(tmpdir(), 'nh-bughunt-long-')), N);
const t = async <T,>(label: string, f: () => Promise<T>) => { const t0 = performance.now(); const r = await f(); console.log(`${label}：${(performance.now() - t0).toFixed(0)} ms`); return r; };
console.log(`state.json：${((await stat(book.statePath)).size / 1024).toFixed(0)} KB（${N} 场；测试用的书每场 3 条事实、没有原文依据，真书更大）`);
const { server, url } = await serve(book, { port: 0, makeLlm: async () => fake(sceneN(1)) });
const body = await t('GET /api/book', async () => (await fetch(`${url}api/book`)).text());
console.log(`  响应 ${(body.length / 1024).toFixed(0)} KB`);
await t('statusText', async () => (await statusText(book)).length);
// 这本书每场目标 800 字，假正文不够长，三版都会被判“字数不够”，所以给三份正文
await t('写一场（假模型，3 版）', () => runAction(book, async () => fake([plan, TEXTS[1]!, TEXTS[1]!, TEXTS[1]!, noIssues, extract]), { type: 'next', direction: '去青石湾' }, () => {}));
console.log(`history/0501.json：${((await stat(book.historyPath(N + 1))).size / 1024).toFixed(0)} KB（每写一场存一份完整的 state.json）`);
await t('undo', () => book.undo());
const browser = await launch();
try {
  const page = await t('无头 Chrome 打开页面到画完“各场”', async () => {
    const p = await browser.open(url);
    await p.until(`document.querySelectorAll('#pane .item').length === ${N}`);
    return p;
  });
  console.log('  页面标题栏：', await page.eval(`document.getElementById('meta').textContent`));
} finally {
  await browser.close();
  server.close(); server.closeAllConnections?.();
}
