// 本次方向超过 200 字：规划看到的是截过的，有没有任何提示？
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/';
const opening = await readFile(root + 'opening.txt', 'utf8');
const clean = await readFile(root + 'clean.txt', 'utf8');
const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-')), '测试', {});
await book.commit(opening, { version: 1, scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到照片。', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 }], hooks: [], facts: [], relations: [], nextHookId: 1 } as any);
await book.setControlDoc('genre', '写实悬疑。');
const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
const plan = { goal: '林晚翻看旧物', beats: ['她走到窗边', '她翻出日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她合上日记' };
const extract = { summary: '林晚翻出日记。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
faux.setResponses([JSON.stringify(plan), clean, JSON.stringify({ checks: [] }), JSON.stringify(extract)].map((r) => fauxAssistantMessage(r)));
const llm = new Llm(models, faux.getModel(), true);
// 前 190 字是铺垫，关键的解释放在后面
const direction = '林晚去码头找老船工问话。' + '这一场要写得慢一点，先写天气和码头的样子，再写她怎么开口。'.repeat(6) + '注意：“走水”在这本书里指的是私运货物，不是失火，老船工说“那年走水”是在说走私的事。';
const events: string[] = [];
await writeNextScene(book, llm, { sceneChars: 500, direction, onEvent: (e) => { if (e.type === 'step' || e.type === 'info') events.push(e.text); } });
const p = llm.calls[0]!.prompt;
const sent = p.slice(p.indexOf('【本次方向】') + 7, p.indexOf('请规划紧接着')).trim();
console.log('方向字数：', direction.length, '｜规划看到的字数：', sent.length);
console.log('规划看到的结尾：', sent.slice(-40));
console.log('规划里有“走水”的解释：', p.includes('私运货物'), '｜写作提示里有：', llm.calls[1]!.prompt.includes('私运货物'));
console.log('提示作者方向被截断的事件：', events.filter((t) => /截|太长|超过/.test(t)));
console.log('存进 state 的方向字数：', (await book.state()).scenes.at(-1)!.direction?.length);
const st = await book.state(); const runsDir = join(book.dir, "runs"); const { readdir } = await import("node:fs/promises"); const rd = await readdir(runsDir); console.log("runs:", rd); for (const r of rd) { try { const rep = JSON.parse(await readFile(join(runsDir, r, "report.json"), "utf8")); console.log("plan trace names:", JSON.stringify((rep.sections ?? rep.trace ?? {}).plan?.map((t:any)=>t.name))); console.log("report keys:", Object.keys(rep)); } catch (e) { console.log("err", String(e)); } }
