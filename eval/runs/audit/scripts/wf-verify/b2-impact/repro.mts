import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const pi = await import(`${ROOT}/node_modules/@earendil-works/pi-ai/dist/index.js`);
const { Book } = await import(`${ROOT}/src/book.ts`);
const { Llm } = await import(`${ROOT}/src/llm.ts`);
const { writeNextScene } = await import(`${ROOT}/src/pipeline.ts`);
const { runAction } = await import(`${ROOT}/src/session.ts`);
const { serve } = await import(`${ROOT}/src/server.ts`);

const opening = await readFile(`${ROOT}/test/fixtures/opening.txt`, 'utf8');
const clean = await readFile(`${ROOT}/test/fixtures/clean.txt`, 'utf8');
const j = JSON.stringify;
const plan = j({ goal: 'g', beats: ['a', 'b'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: 'e' });
const extract = j({ summary: 's', characters: [{ name: '林晚', status: 'x', traits: '' }], newHooks: [], resolvedHooks: [], facts: [] });
const noIssues = j({ checks: [] });
const T2 = `天亮以前，林晚搭上了去青石湾的头班渡轮。甲板上只有两个卖鱼的妇人，裹着塑料雨披，谁也不说话。船开出港口的时候，她看见防波堤尽头那座白色的塔，塔顶的灯已经很多年没有亮过。\n售票员是个缺了门牙的老头，接过零钱时多看了她一眼。“这个季节没人上岛，”他说，“旅馆都关了。”林晚没有回答，把车票折成小块塞进手套里。\n海面起了雾，汽笛响了三声。她想起小时候父亲说过，雾天听见三声笛，就是有船认不得路了。那时候妹妹总要捂住耳朵，躲到她背后去。\n靠岸的木栈桥有一半泡在水里。她踩着湿滑的木板往上走，远远看见坡顶站着一个撑黑伞的人，像是已经等了很久。`;
function fake(responses: string[], gate?: Promise<void>): any {
  const faux = pi.fauxProvider(); const models = pi.createModels(); models.setProvider(faux.provider);
  faux.setResponses(responses.map((r: string) => pi.fauxAssistantMessage(r)));
  const llm = new Llm(models, faux.getModel(), true);
  if (gate) { const c = llm.call.bind(llm); llm.call = async (o: unknown) => { await gate; return c(o); }; }
  return llm;
}
async function seeded() {
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-b2-')), '雨夜来信', { sceneChars: 500 });
  await book.commit(opening, { version: 1, scenes: [{ index: 1, source: 'imported', chars: 387, summary: 'x', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [{ name: '林晚', traits: '姐姐', status: 's', firstScene: 1, lastScene: 1 }], hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }], facts: [], relations: [], nextHookId: 2 });
  await book.setControlDoc('genre', '写实的悬疑故事。');
  return book;
}
const ls = async (d: string) => (await readdir(d).catch(() => [])).sort().join(',');
const snap = async (b: any) => `state=[${(await b.state()).scenes.map((s: any) => s.index)}] scenes/=[${await ls(join(b.dir,'scenes'))}] history/=[${await ls(join(b.dir,'history'))}] trash/=[${await ls(join(b.dir,'trash'))}]`;
const cli = (...a: string[]) => { try { return 'ok: ' + execFileSync(`${ROOT}/node_modules/.bin/tsx`, [`${ROOT}/src/cli.ts`, ...a], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).slice(0,60); } catch (e: any) { return `exit ${e.status}: ${String(e.stderr).trim().split('\n')[0]}`; } };
const tryIt = async (f: () => Promise<unknown>) => { try { await f(); return 'ok'; } catch (e: any) { return 'ERR ' + String(e.message).slice(0, 120); } };

// Realistic C: terminal batch `nh next` (simulated in-process writer, gated mid-scene) while author clicks 撤回 in the web UI (real server, different Book instance, busy=null there)
{
  const book = await seeded();
  await writeNextScene(book, fake([plan, clean, noIssues, extract]));
  console.log('C start      ', await snap(book));
  let release!: () => void; const gate = new Promise<void>((r) => (release = r));
  const writer = writeNextScene(new Book(book.dir), fake([plan, T2, noIssues, extract], gate)); // "terminal" writing scene 3
  await new Promise((r) => setTimeout(r, 300));
  const { server, url } = await serve(new Book(book.dir), { port: 0, makeLlm: async () => fake([]) });
  const r = await fetch(`${url}api/act`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: j({ input: '/undo' }) });
  console.log('C web /undo  ', (await r.text()).trim().split('\n').at(-1));
  release(); console.log('C writer     ', await tryIt(() => writer));
  console.log('C after      ', await snap(book));
  console.log('C next       ', await tryIt(() => writeNextScene(new Book(book.dir), fake([plan, clean, noIssues, extract]))));
  console.log('C cli export ', cli('export', book.dir));
  console.log('C cli undo   ', cli('undo', book.dir));
  console.log('C status     ', cli('status', book.dir).slice(0, 80));
  server.close();
}
// A: web writing scene 3 (in-process writer), real CLI `nh undo` in another process
{
  const book = await seeded();
  await writeNextScene(book, fake([plan, clean, noIssues, extract]));
  let release!: () => void; const gate = new Promise<void>((r) => (release = r));
  const writer = writeNextScene(book, fake([plan, T2, noIssues, extract], gate));
  await new Promise((r) => setTimeout(r, 300));
  console.log('\nA cli undo   ', cli('undo', book.dir));
  release(); console.log('A writer     ', await tryIt(() => writer));
  console.log('A after      ', await snap(book));
  console.log('A hist/0003  ', JSON.parse(await readFile(join(book.dir,'history','0003.json'),'utf8')).scenes.map((s: any) => s.index));
  console.log('A cli export ', cli('export', book.dir));
  console.log('A cli undo   ', cli('undo', book.dir));
}
// B: two writers on the same index
{
  const book = await seeded();
  let release!: () => void; const gate = new Promise<void>((r) => (release = r));
  const w1 = writeNextScene(book, fake([plan, clean, noIssues, extract], gate), { direction: 'first' });
  await new Promise((r) => setTimeout(r, 300));
  const w2 = await writeNextScene(new Book(book.dir), fake([plan, T2, noIssues, extract]), { direction: 'second' });
  const t2 = (await readFile(join(book.dir,'scenes','0002.txt'),'utf8')).slice(0,10);
  release(); const r1 = await w1;
  const t = (await readFile(join(book.dir,'scenes','0002.txt'),'utf8')).slice(0,10);
  console.log('\nB after      ', await snap(book), `w1=${r1.index} w2=${w2.index}`);
  console.log('B 0002 text  ', `after w2: ${t2} -> now: ${t}`, 'direction', (await book.state()).scenes[1].direction);
  console.log('B hist/0002  ', JSON.parse(await readFile(join(book.dir,'history','0002.json'),'utf8')).scenes.map((s: any) => s.index));
  console.log('B cli undo   ', cli('undo', book.dir));
  const runs = (await readdir(join(book.dir,'runs'))).sort();
  let found = false; for (const d of runs) { const c = await readFile(join(book.dir,'runs',d,'calls.json'),'utf8'); if (c.includes(T2.slice(0,20))) found = true; }
  console.log('B lost text recoverable from runs/calls.json:', found, runs);
}
