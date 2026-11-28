/** Verify claim B2: web server + CLI on same book, no cross-process lock, commit() doesn't check disk. */
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT, fake, gated, sceneN, seededBook, snap } from './common.mts';
const { runAction } = await import('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/session.ts');
const { serve } = await import('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/server.ts');

const TSX = `${ROOT}/node_modules/.bin/tsx`;
const cli = (...args: string[]) => {
  try { return execFileSync(TSX, [`${ROOT}/src/cli.ts`, ...args], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() || 'ok(exit 0)'; }
  catch (e: any) { return `exit ${e.status}: ${String(e.stderr).trim().split('\n')[0]}`; }
};
const post = (url: string, input: string) => fetch(`${url}api/act`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input }) });
const last = async (r: Response) => { const e = JSON.parse((await r.text()).trim().split('\n').at(-1)!); return e.type === 'error' ? `error: ${e.message}` : e.type; };
const scenesOf = async (p: string) => JSON.parse(await readFile(p, 'utf8')).scenes.map((s: any) => s.index);

// ---- Control: same-process serialization works (two requests on one server) ----
{
  const book = await seededBook();
  let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
  const { server, url } = await serve(book, { port: 0, makeLlm: async () => gated(sceneN(1), gate) });
  const first = post(url, '去青石湾');
  await new Promise((r) => setTimeout(r, 300));
  const second = await post(url, '/undo');
  console.log('CTRL same server second request status', second.status, (await second.json()).error);
  release(); await last(await first); server.close();
}

// ---- A: web writing scene 3, terminal `nh undo` (real CLI subprocess) ----
{
  const book = await seededBook();
  await runAction(book, async () => fake(sceneN(0)), { type: 'next', direction: 'd2' }, () => {});
  console.log('\nA start          ', await snap(book));
  let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
  let n = 0;
  const { server, url } = await serve(book, { port: 0, makeLlm: async () => (n++ === 0 ? gated(sceneN(1), gate) : fake(sceneN(2))) });
  const first = post(url, '去青石湾');
  await new Promise((r) => setTimeout(r, 300));
  const busy = (await (await fetch(`${url}api/book`)).json()).busy;
  console.log('A web busy       ', busy);
  console.log('A nh undo        ', cli('undo', book.dir));
  release();
  console.log('A web finished   ', await last(await first));
  console.log('A after          ', await snap(book));
  console.log('A history/0003 scenes', await scenesOf(join(book.dir, 'history', '0003.json')));
  console.log('A nh status      ', cli('status', book.dir).split('\n')[0]);
  console.log('A nh export      ', cli('export', book.dir).slice(0, 120));
  console.log('A web /next      ', await last(await post(url, '/next')));
  console.log('A nh undo again  ', cli('undo', book.dir));
  console.log('A web /rewrite   ', await last(await post(url, '/rewrite')));
  server.close();
}

// ---- B: web writing scene 2, terminal writes scene 2 too (child calls writeNextScene like `nh next`) ----
{
  const book = await seededBook();
  console.log('\nB start          ', await snap(book));
  let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
  const { server, url } = await serve(book, { port: 0, makeLlm: async () => gated(sceneN(1), gate) });
  const first = post(url, 'web-direction');
  await new Promise((r) => setTimeout(r, 300));
  console.log('B child          ', execFileSync(TSX, [new URL('./child-next.mts', import.meta.url).pathname, book.dir], { cwd: ROOT, encoding: 'utf8' }).trim());
  const childText = (await readFile(join(book.dir, 'scenes', '0002.txt'), 'utf8')).slice(0, 12);
  release();
  console.log('B web finished   ', await last(await first));
  const nowText = (await readFile(join(book.dir, 'scenes', '0002.txt'), 'utf8')).slice(0, 12);
  console.log('B after          ', await snap(book));
  console.log(`B 0002.txt child wrote "${childText}" -> now "${nowText}"; direction in state: ${(await book.state()).scenes[1].direction}`);
  console.log('B history/0002 scenes', await scenesOf(join(book.dir, 'history', '0002.json')));
  console.log('B nh undo        ', cli('undo', book.dir));
  console.log('B web /rewrite   ', await last(await post(url, '/rewrite')));
  console.log('B dir', book.dir);
  server.close();
}
