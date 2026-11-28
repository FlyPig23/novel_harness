import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { checkScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { recentStart } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';

function fakeLlm(n: number) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(Array.from({ length: n }, () => fauxAssistantMessage(JSON.stringify({ checks: [] }))));
  return new Llm(models, faux.getModel(), true);
}
const filler = (tag: string, n: number) => {
  const ps: string[] = [];
  let i = 0;
  while (ps.join('\n').length < n) ps.push(`${tag}第${++i}段，雨还在下，林晚站在窗前看着楼下的路灯一盏一盏地亮起来，屋里很安静。`);
  return ps.join('\n');
};
const LEAVE = '周叙看了看表，说今晚要连夜赶回省城，案子那边等不了，说完拿起外套出了门。';
async function run(label: string, status: string, summary3: string, sceneChars = 1200) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-probe-'));
  const book = await Book.create(dir, 'probe', { sceneChars });
  const texts = [filler('一', sceneChars), filler('二', sceneChars), filler('三', sceneChars - 60) + '\n' + LEAVE];
  const state: State = { version: 1, scenes: [], characters: [
    { name: '林晚', traits: '主角', status: '在家', firstScene: 1, lastScene: 3 },
    { name: '周叙', traits: '当年的警察', status, firstScene: 1, lastScene: 3 },
  ], hooks: [], facts: [], relations: [], nextHookId: 1 };
  for (let i = 0; i < 3; i++) {
    state.scenes.push({ index: i + 1, source: 'generated', chars: texts[i]!.length, summary: i === 2 ? summary3 : `第${i + 1}场的摘要。`, createdAt: new Date().toISOString() });
    await writeFile(book.scenePath(i + 1), texts[i] + '\n', 'utf8');
  }
  await writeFile(book.statePath, JSON.stringify(state, null, 2));
  const llm = fakeLlm(2);
  const draft = '那一夜周叙一直坐在沙发上，没有合眼，天亮时他还在。林晚给他倒了一杯水。';
  await checkScene(book, llm, state, draft, 'check', ['周叙']);
  const p = llm.calls[0]!.prompt as string;
  const passages = p.split('【较早场次里相关的原文】')[1]!.split('【新写的一场】')[0]!.trim();
  console.log(`[${label}] recentStart=${recentStart(state, 2400)} | check has 连夜赶回省城: ${p.includes('连夜赶回省城')} | has 省城 anywhere: ${p.includes('省城')} | passages: ${JSON.stringify(passages.slice(0, 40))} | 周叙 line: ${JSON.stringify(p.split('\n').find((l) => l.startsWith('- 周叙')))}`);
}
await run('status records departure', '连夜赶回省城', '周叙来访后连夜赶回省城。');
await run('status+summary miss it', '和林晚谈完案子', '周叙和林晚谈了案子。');
