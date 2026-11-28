import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';

const ch = (name: string, aliases: string[] = []) => ({ name, ...(aliases.length ? { aliases } : {}), traits: '沈家的人', status: '在老宅', firstScene: 1, lastScene: 1 });
const dir = await mkdtemp(join(tmpdir(), 'nh-c5-'));
try {
  const book = await Book.create(dir, '老宅', { addressCheck: true });
  const state: State = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 120, summary: '沈知秋回到老宅，表弟韩舟来接她。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪'), ch('沈立梅', ['小姑']), ch('韩舟')],
    hooks: [], facts: [], relations: [], nextHookId: 1,
  };
  await book.commit('沈知秋拖着箱子走进巷子，天快黑了。老宅门口的灯笼还是当年那一对，红漆掉了一半。韩舟靠在门框上抽烟，看见她就把烟掐了。', state);
  await book.setControlDoc('genre', '写实的家庭故事，不出现超自然现象。');
  await book.setControlDoc('relations', [
    '沈立山是沈知秋的父亲，十二年前出车祸去世',
    '沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲',
    '周岚是沈立言的妻子，沈若溪的母亲，沈知秋的二婶',
    '沈立梅是沈知秋的小姑，韩舟的母亲',
    '韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公',
  ].join('\n'));
  const filler = '院子里的桂花树比记忆里矮了一些，枝叶却更密了，落了一地细碎的黄。沈知秋站在树下看了很久，想起小时候爬上去摘花，被父亲从下面接住的事。厨房那边飘来炖肉的味道，有人在剁葱，刀落在案板上一下一下，很有耐心。堂屋的门半开着，能看见供桌上新换的蜡烛和一盘没动过的苹果。她把箱子放在台阶边，拍了拍裤腿上的灰。风从巷口吹进来，带着河边潮湿的气味，檐下的风铃响了两声又停了。韩舟把她的箱子拎进屋，又折回来，站在她旁边，也不说话。过了一会儿，他指了指东厢房的窗户，那里亮着灯，窗纸上映出一个人影来回走动。';
  const draft1 = `${filler}“谁在那儿？”沈知秋问。韩舟想了想，说：“知秋姐的二叔不就是我二舅吗？他下午就到了。”沈知秋笑了一下，没再问。`;
  const draft2 = `${filler}“谁在那儿？”沈知秋问。韩舟想了想，说：“知秋姐的二舅不就是我二舅吗？他下午就到了。”沈知秋笑了一下，没再问。`;
  const plan = { goal: '沈知秋到老宅', beats: ['进院子', '问东厢房是谁'], characters: ['沈知秋', '韩舟'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她笑了' };
  const sp1 = { lines: [{ n: 1, speaker: "韩舟", refers: [{ term: '二舅', who: '沈立言' }] }] };
  const sp2 = { lines: [{ n: 1, speaker: "韩舟", refers: [{ term: '二舅', who: '沈立言' }] }] };
  const noIssues = JSON.stringify({ checks: [] });
  const extract = { summary: '沈知秋到老宅，韩舟说二舅下午到了。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
  const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
  faux.setResponses([JSON.stringify(plan), draft1, JSON.stringify(sp1), noIssues, draft2, JSON.stringify(sp2), noIssues, JSON.stringify(extract)].map((r) => fauxAssistantMessage(r)));
  const llm = new Llm(models, faux.getModel(), true);
  let report: Awaited<ReturnType<typeof writeNextScene>>;
  try { report = await writeNextScene(book, llm, { sceneChars: 500 }); } catch (e) { console.log("ERR", String(e)); for (const c of llm.calls) console.log("CALL", c.step, JSON.stringify(c.output).slice(0, 200)); throw e; }
  console.log('steps:', llm.calls.map((c) => c.step).join(','), 'pending:', faux.getPendingResponseCount());
  const sp = llm.calls.find((c) => c.step === 'speakers-1');
  console.log('speakers-1 marked scene tail:', sp?.prompt.slice(-120));
  console.log('attempt problems:', JSON.stringify(report.attempts.map((a) => [a.attempt, a.problems, a.issues?.map((i) => i.claim)])));
  const w2 = llm.calls.find((c) => c.step === 'write-2')?.prompt ?? '';
  const i = w2.indexOf('称呼');
  console.log('write-2 retry note excerpt:', w2.slice(Math.max(0, i - 20), i + 260));
  console.log('chosen:', report.chosenAttempt);
  const saved = await readFile(join(dir, 'scenes', '0002.txt'), 'utf8');
  console.log('saved scene tail:', saved.slice(-60));
} finally {
  await rm(dir, { recursive: true, force: true });
}
