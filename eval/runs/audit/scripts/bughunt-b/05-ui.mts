/**
 * 网页的两处状态问题，用无头 Chrome 打开真实的 web/index.html（服务指向临时目录里的书，模型是假的）：
 *   1. 旧卡片上的“重写这一场 / 撤回”一直能点，点了动的是最新的一场，不是卡片上那一场
 *   2. 服务端正在写的时候刷新页面（或另开一个标签页），页面会一直停在“正在处理”，写完了也不恢复
 * 运行：cd <项目根目录> && npx tsx <本文件>
 */
import { ROOT, fake, sceneN, seededBook } from './lib.mts';
import { launch } from './cdp.mts';
const { serve } = await import(`${ROOT}/src/server.ts`);

const book = await seededBook();
let gate: Promise<void> = Promise.resolve();
let n = 0;
const { server, url } = await serve(book, {
  port: 0,
  makeLlm: async () => {
    const llm = fake(sceneN(n++ % 4));
    const call = llm.call.bind(llm);
    llm.call = async (o: unknown) => { await gate; return call(o); };
    return llm;
  },
});
const browser = await launch();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const serverScenes = async () => (await (await fetch(`${url}api/book`)).json()).state.scenes.map((s: any) => s.index);
const status = `document.getElementById('statusText').textContent`;
/** 每张“第 N 场已保存”卡片：标题、按钮文字和是否可点 */
const cards = `[...document.querySelectorAll('.result')].map((r) => r.querySelector('.tag').textContent + ' ｜ ' + [...r.querySelectorAll('button')].map((b) => b.textContent + (b.disabled ? '(禁用)' : '(可点)')).join(' '))`;
try {
  const page = await browser.open(url);
  await page.until(`document.getElementById('title').textContent === '雨夜来信'`);

  // ---------- 1. 旧卡片上的按钮 ----------
  console.log('== 1. 旧卡片上的“撤回” ==');
  for (const want of [2, 3]) {
    await page.eval(`document.querySelector('[data-cmd="/next"]').click()`);
    await page.until(`document.querySelectorAll('.result').length === ${want - 1} && ${status} === '空闲'`);
  }
  console.log('写了两场以后，服务端的场次：', await serverScenes());
  console.log('页面上的卡片：', await page.eval(cards));
  // 点第一张卡片（第 2 场）上的“撤回”
  await page.eval(`document.querySelectorAll('.result')[0].querySelectorAll('button')[1].click()`);
  await page.until(`[...document.querySelectorAll('.info')].some((x) => x.textContent.startsWith('已撤回'))`);
  await page.until(`${status} === '空闲'`);
  console.log('点“第 2 场已保存”卡片上的“撤回”，页面回复：', await page.eval(`[...document.querySelectorAll('.info')].filter((x) => x.textContent.startsWith('已撤回')).at(-1).textContent`));
  console.log('服务端的场次：', await serverScenes());
  console.log('第 3 场撤回以后，它的卡片：', (await page.eval<string[]>(cards))[1]);
  // 再点“第 3 场已保存”卡片上的“重写这一场”：第 3 场已经不在了，被撤回重写的是第 2 场
  await page.eval(`document.querySelectorAll('.result')[1].querySelectorAll('button')[0].click()`);
  await page.until(`[...document.querySelectorAll('.info')].some((x) => x.textContent.includes('开始重写'))`);
  await page.until(`${status} === '空闲'`);
  console.log('点“第 3 场已保存”卡片上的“重写这一场”，页面回复：', await page.eval(`[...document.querySelectorAll('.info')].filter((x) => x.textContent.includes('开始重写')).at(-1).textContent`));

  // ---------- 2. 写到一半刷新页面 ----------
  console.log('\n== 2. 服务端正在写的时候刷新页面 ==');
  let release!: () => void;
  gate = new Promise<void>((r) => { release = r; });
  const before = await serverScenes();
  await page.eval(`document.querySelector('[data-cmd="/next"]').click()`);
  await page.until(`${status}.startsWith('正在处理')`);
  await page.reload();
  console.log('刷新后（服务端还在写）：', await page.eval(`${status} + ' ｜ 发送按钮' + (document.getElementById('send').disabled ? '禁用' : '可点') + ' ｜ ' + document.getElementById('meta').textContent.split(' · ')[0]`));
  release();
  gate = Promise.resolve();
  for (let i = 0; i < 100 && (await (await fetch(`${url}api/book`)).json()).busy !== null; i++) await sleep(100);
  const info = await (await fetch(`${url}api/book`)).json();
  console.log(`服务端写完了：busy=${info.busy}，场次 ${JSON.stringify(before)} → ${JSON.stringify(info.state.scenes.map((s: any) => s.index))}`);
  await sleep(3000);
  console.log('3 秒后的页面：        ', await page.eval(`${status} + ' ｜ 发送按钮' + (document.getElementById('send').disabled ? '禁用' : '可点') + ' ｜ 快捷按钮' + ([...document.querySelectorAll('.quick button')].every((b) => b.disabled) ? '全部禁用' : '可点') + ' ｜ ' + document.getElementById('meta').textContent.split(' · ')[0]`));
  // 页面上能做的事都被挡住：输入方向再提交，没有发出请求
  await page.eval(`(() => { const i = document.getElementById('input'); i.value = '/status'; document.getElementById('form').requestSubmit(); return true; })()`);
  await sleep(500);
  console.log('提交 /status 以后：    对话里的用户消息 ' + await page.eval(`document.querySelectorAll('.msg.user').length`) + ' 条，输入框里还是“' + await page.eval(`document.getElementById('input').value`) + '”');
  // 在“意图与重点”里保存一次会触发 refresh()，也不恢复
  await page.eval(`(async () => { openDocs('focus'); const ta = document.getElementById('doc-focus'); ta.value = '先别揭开谜底'; ta.dispatchEvent(new Event('input')); ta.parentElement.querySelector('.bar button').click(); await new Promise((r) => setTimeout(r, 800)); return true; })()`);
  console.log('保存当前重点以后：     ', await page.eval(`${status} + ' ｜ ' + document.getElementById('meta').textContent.split(' · ')[0]`));
} finally {
  await browser.close();
  server.close();
  server.closeAllConnections?.();
}
