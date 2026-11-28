/**
 * 题材检查的结果（genre-check.json）在撤回 / 重写以后不会作废：
 * 网页和 /status 继续显示已经不存在的那一版的引用；撤回会把 nextHookId 也退回去，重写时新悬念拿到同一个编号，
 * 网页按编号判断“这条悬念还开着”，于是把旧悬念的文字挂在新悬念的编号下，还给一个“加到当前重点”的按钮。
 * 运行：cd <项目根目录> && npx tsx <本文件>
 */
import { ROOT, TEXTS, fake, noIssues, plan, seededBook } from './lib.mts';
import { launch } from './cdp.mts';
const { runAction, statusText } = await import(`${ROOT}/src/session.ts`);
const { serve } = await import(`${ROOT}/src/server.ts`);
const json = (x: unknown) => JSON.stringify(x);
const ex = (hook: { text: string; evidence: string }) => json({ summary: '林晚继续追查。', characters: [], newHooks: [hook], resolvedHooks: [], facts: [] });

const book = await seededBook();
// 第 2 场（第一版）：埋下 H2
await runAction(book, async () => fake([plan, TEXTS[1]!, noIssues, ex({ text: '坡顶撑黑伞的人是谁', evidence: '远远看见坡顶站着一个撑黑伞的人' })]), { type: 'next', direction: '去青石湾' }, () => {});
// 题材检查：第 2 场有一处超出约定，H2 也超出约定
await runAction(book, async () => fake([
  json({ items: [] }),
  json({ items: [{ evidence: '塔顶的灯已经很多年没有亮过', kind: '违反', reason: '（假设这一句超出了约定）' }] }),
  json({ items: [{ id: 'H2', reason: '（假设这条悬念超出了约定）' }] }),
]), { type: 'genreCheck' }, () => {});
// 作者照着检查结果重写第 2 场：新的正文，新的悬念
await runAction(book, async () => fake([plan, TEXTS[2]!, noIssues, ex({ text: '签名栏里的字迹为什么不一样', evidence: '签名栏里的字迹和别的几份不一样' })]), { type: 'rewrite', direction: '改成查档案' }, () => {});

const state = await book.state();
const scene2 = await book.sceneText(2);
console.log('现在的 H2：', state.hooks.find((h: any) => h.id === 'H2').text);
console.log('现在的第 2 场里有没有“塔顶的灯已经很多年没有亮过”：', scene2.includes('塔顶的灯已经很多年没有亮过'));
console.log('/status：', (await statusText(book)).split('\n').find((l: string) => l.startsWith('题材检查')));

const { server, url } = await serve(book, { port: 0, makeLlm: async () => fake([]) });
const browser = await launch();
try {
  const page = await browser.open(url);
  await page.until(`document.getElementById('title').textContent === '雨夜来信'`);
  await page.eval(`(() => { openDocs('genre', false); return true; })()`);
  const panel = await page.eval<string[]>(`[...document.querySelector('.doc.gcheck').children].slice(2).map((n) => n.innerText.replace(/\\n+/g, ' ｜ '))`);
  console.log('网页“题材检查”面板：');
  for (const l of panel) console.log('   ', l);
  // 点“加到当前重点”
  await page.eval(`(() => { [...document.querySelectorAll('.doc.gcheck button')].find((b) => b.textContent === '加到当前重点').click(); return true; })()`);
  console.log('点“加到当前重点”以后，当前重点的草稿：', await page.eval(`document.getElementById('doc-focus').value`));
  // 点面板里的第 2 场，看到的是新的正文
  await page.eval(`(() => { [...document.querySelectorAll('.doc.gcheck .item.clickable')][0].click(); return true; })()`);
  await page.until(`document.getElementById('reader').open`);
  console.log('点开面板里的“第 2 场”，正文开头：', await page.eval(`document.getElementById('readerText').textContent.slice(0, 20)`));
} finally {
  await browser.close();
  server.close(); server.closeAllConnections?.();
}
