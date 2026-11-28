import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT, newBook, view, fakeLlm, sceneResponses } from './common.mts';
const { serve } = await import('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/server.ts');
const { writeNextScene } = await import('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts');
const pexec = promisify(execFile);
const TSX = `${ROOT}/node_modules/.bin/tsx`;
const nh = async (...args: string[]) => {
  try { const r = await pexec(TSX, [`${ROOT}/src/cli.ts`, ...args], { cwd: ROOT, encoding: 'utf8' }); return `exit 0 ${(r.stderr || '').trim().split('\n')[0]} ${(r.stdout||'').length} bytes stdout`; }
  catch (e: any) { return `exit ${e.code}: ${String(e.stderr).trim().split('\n').slice(-1)[0]}`; }
};
const post = async (url: string, input: string) => {
  const r = await fetch(`${url}api/act`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input }) });
  return r;
};
const finish = async (r: Response) => (await r.text()).trim().split('\n').map((l) => JSON.parse(l));
const waitFor = async (cond: () => boolean, ms = 5000) => { const t = Date.now(); while (!cond()) { if (Date.now() - t > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 20)); } };

// ================= Scenario A: web writing scene 3, terminal runs `nh undo` =================
{
  const book = await newBook();
  await writeNextScene(book, fakeLlm(sceneResponses('二', 0)), { direction: '第二场' });
  console.log('A0 before:', await view(book));
  let release!: () => void; const gate = new Promise<void>((r) => (release = r));
  let gateHit = false; let n = 0;
  const { server, url } = await serve(book, { port: 0, makeLlm: async () => {
    n++;
    if (n === 1) { const l = fakeLlm(sceneResponses('网页三', 1), gate); const c = l.call.bind(l); l.call = async (o: any) => { gateHit = true; return c(o); }; return l; }
    return fakeLlm(sceneResponses('网页四', 2));
  } });
  console.log('A server on', url);
  const webReq = post(url, '去码头');
  await waitFor(() => gateHit);   // web has read state.json and is waiting on the model
  console.log('A1 web blocked in model call; terminal nh undo ->', await nh('undo', book.dir));
  console.log('A1 after undo:', await view(book));
  release();
  const ev = await finish(await webReq);
  console.log('A2 web finished:', ev.filter((e) => ['scene','error','done'].includes(e.type)).map((e) => e.type === 'scene' ? `scene#${e.scene.index}` : e.type === 'error' ? `error:${e.message}` : e.type).join(' '));
  console.log('A2 after web commit:', await view(book));
  const h3 = JSON.parse(await readFile(join(book.dir, 'history', '0003.json'), 'utf8'));
  console.log('A2 history/0003.json scenes:', h3.scenes.map((s: any) => s.index));
  console.log('A3 nh export ->', await nh('export', book.dir));
  console.log('A3 nh status ->', await nh('status', book.dir));
  console.log('A3 nh undo   ->', await nh('undo', book.dir));
  const ev2 = await finish(await post(url, '/next'));
  console.log('A3 web /next ->', ev2.filter((e) => ['scene','error','done'].includes(e.type)).map((e) => e.type === 'error' ? `error:${e.message}` : e.type).join(' '));
  const ev3 = await finish(await post(url, '/rewrite'));
  console.log('A3 web /rewrite ->', ev3.filter((e) => ['scene','error','done'].includes(e.type)).map((e) => e.type === 'error' ? `error:${e.message}` : e.type).join(' '));
  console.log('A3 final:', await view(book));
  await new Promise<void>((r) => server.close(() => r()));
}

// ================= Scenario B: web and a second process both write scene 2 =================
{
  const book = await newBook();
  console.log('\nB0 before:', await view(book));
  let release!: () => void; const gate = new Promise<void>((r) => (release = r));
  let gateHit = false;
  const { server, url } = await serve(book, { port: 0, makeLlm: async () => {
    const l = fakeLlm(sceneResponses('网页', 1), gate); const c = l.call.bind(l); l.call = async (o: any) => { gateHit = true; return c(o); }; return l;
  } });
  const webReq = post(url, '网页方向');
  await waitFor(() => gateHit);
  const child = await pexec(TSX, [new URL('./child-next.mts', import.meta.url).pathname, book.dir], { cwd: ROOT, encoding: 'utf8' });
  console.log('B1 other process:', child.stdout.trim(), '(my pid', process.pid + ')');
  const midText = await readFile(join(book.dir, 'scenes', '0002.txt'), 'utf8');
  console.log('B1 after other process:', await view(book), '| 0002.txt starts', midText.slice(0, 5));
  release();
  const ev = await finish(await webReq);
  console.log('B2 web finished:', ev.filter((e) => ['scene','error','done'].includes(e.type)).map((e) => e.type === 'scene' ? `scene#${e.scene.index}` : e.type === 'error' ? `error:${e.message}` : e.type).join(' '));
  const st = await book.state();
  const nowText = await readFile(join(book.dir, 'scenes', '0002.txt'), 'utf8');
  console.log('B2 after:', await view(book), '| 0002.txt starts', nowText.slice(0, 5), '| state scene2 direction', st.scenes[1]?.direction);
  const h2 = JSON.parse(await readFile(join(book.dir, 'history', '0002.json'), 'utf8'));
  console.log('B2 history/0002.json scenes:', h2.scenes.map((s: any) => s.index));
  // is the terminal's text anywhere on disk now?
  const runs = await readdir(join(book.dir, 'runs'));
  let found = [] as string[];
  for (const r of runs) for (const f of await readdir(join(book.dir, 'runs', r))) { const t = await readFile(join(book.dir, 'runs', r, f), 'utf8'); if (t.includes('【终端】')) found.push(`runs/${r}/${f}`); }
  console.log('B2 runs dirs:', runs.length, '| files mentioning terminal text:', found);
  console.log('B3 nh undo ->', await nh('undo', book.dir));
  const ev2 = await finish(await post(url, '/rewrite'));
  console.log('B3 web /rewrite ->', ev2.filter((e) => ['scene','error','done'].includes(e.type)).map((e) => e.type === 'error' ? `error:${e.message}` : e.type).join(' '));
  console.log('B3 final:', await view(book));
  await new Promise<void>((r) => server.close(() => r()));
}
