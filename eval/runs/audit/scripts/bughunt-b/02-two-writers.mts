/**
 * 网页正在写一场的时候，终端里对同一本书跑 nh undo / nh next：没有任何跨进程的锁，
 * commit() 也不核对磁盘上的状态还是不是开始写时读到的那份。
 * 运行：cd <项目根目录> && npx tsx <本文件>
 */
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT, fake, oneScene, sceneN, seededBook, snapshot } from './lib.mts';
const { runAction } = await import(`${ROOT}/src/session.ts`);
const { serve } = await import(`${ROOT}/src/server.ts`);
const { writeNextScene } = await import(`${ROOT}/src/pipeline.ts`);

const cli = (...args: string[]) => {
  try {
    return execFileSync(`${ROOT}/node_modules/.bin/tsx`, [`${ROOT}/src/cli.ts`, ...args], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() || '(成功，无输出)';
  } catch (e: any) { return `exit ${e.status}: ${String(e.stderr).trim().split('\n')[0]}`; }
};
/** 模型的第一次调用卡在 gate 上：这时 writeNextScene 已经读完了 state.json */
function gated(responses: string[], gate: Promise<void>) {
  const llm = fake(responses);
  const call = llm.call.bind(llm);
  llm.call = async (o: unknown) => { await gate; return call(o); };
  return llm;
}
const post = (url: string, input: string) => fetch(`${url}api/act`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input }) });
const lastEvent = async (r: Response) => { const e = JSON.parse((await r.text()).trim().split('\n').at(-1)!); return e.type === 'error' ? `error: ${e.message}` : e.type; };

// ---------- A. 网页在写第 3 场，终端里 nh undo ----------
{
  const book = await seededBook();
  await runAction(book, async () => fake(oneScene), { type: 'next', direction: '翻出旧日记' }, () => {});
  console.log('A 开始时          ', await snapshot(book));
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let n = 0;
  const { server, url } = await serve(book, { port: 0, makeLlm: async () => (n++ === 0 ? gated(sceneN(1), gate) : fake(sceneN(2))) });
  const first = await post(url, '去青石湾');                    // 网页：写第 3 场，卡在规划
  await new Promise((r) => setTimeout(r, 300));
  console.log('A 终端 nh undo    ', cli('undo', book.dir));     // 另一个进程：撤回第 2 场
  release();
  console.log('A 网页写完        ', await lastEvent(first));
  console.log('A 之后            ', await snapshot(book));
  console.log('A 再写一场（网页）', await lastEvent(await post(url, '/next')));
  console.log('A nh undo         ', cli('undo', book.dir));
  console.log('A nh export       ', cli('export', book.dir));
  console.log('A history/0003 里的场次', JSON.parse(await readFile(join(book.dir, 'history', '0003.json'), 'utf8')).scenes.map((s: any) => s.index));
  server.close();
}

// ---------- B. 网页在写第 2 场，终端里也写下一场（子进程 02b-child.mts：和 nh next 一样调 writeNextScene，只是换成假模型）----------
{
  const book = await seededBook();
  console.log('\nB 开始时          ', await snapshot(book));
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const { server, url } = await serve(book, { port: 0, makeLlm: async () => gated(sceneN(1), gate) });
  const first = await post(url, '去青石湾');                    // 网页：写第 2 场，卡在规划
  await new Promise((r) => setTimeout(r, 300));
  const child = execFileSync(`${ROOT}/node_modules/.bin/tsx`, [new URL('./02b-child.mts', import.meta.url).pathname, book.dir], { cwd: ROOT, encoding: 'utf8' }).trim();
  console.log('B 终端（子进程）  ', child);
  const mid = (await readFile(join(book.dir, 'scenes', '0002.txt'), 'utf8')).slice(0, 16);
  release();
  const events = (await first.text()).trim().split('\n').map((l) => JSON.parse(l));
  const scene = events.find((e) => e.type === 'scene')?.scene;
  console.log(`B 网页写完         ${events.at(-1).type}，第 ${scene?.index} 场已保存`);
  console.log('B 之后            ', await snapshot(book));
  const saved = (await readFile(join(book.dir, 'scenes', '0002.txt'), 'utf8')).slice(0, 16);
  const s = await book.state();
  console.log(`B scenes/0002.txt 开头：终端写完时“${mid}” → 现在“${saved}”；state 里第 2 场的方向：${s.scenes[1].direction}`);
  console.log('B history/0002 里的场次', JSON.parse(await readFile(join(book.dir, 'history', '0002.json'), 'utf8')).scenes.map((x: any) => x.index));
  console.log('B nh undo         ', cli('undo', book.dir));
  console.log('B /rewrite（网页）', await lastEvent(await post(url, '/rewrite')));
  server.close();
}
