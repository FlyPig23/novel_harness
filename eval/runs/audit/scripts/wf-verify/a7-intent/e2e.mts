import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const R = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(R + '/node_modules/@earendil-works/pi-ai/dist/index.js');
const { Book } = await import(R + '/src/book.ts');
const { Llm } = await import(R + '/src/llm.ts');
const { writeNextScene } = await import(R + '/src/pipeline.ts');

const opening = await readFile(R + '/test/fixtures/opening.txt', 'utf8');
const clean = await readFile(R + '/test/fixtures/clean.txt', 'utf8');
const P = '给这件旧事一个符合题材约定的解释：';
const texts = [
  '为什么地下室墙缝里会渗出带着体温的黑色触须一样的东西并且在灯光下缓慢地收缩回去',
  '周叙的瞳孔里为什么会在黑暗中闪着一种冷冰冰的蓝白色光而且只有林晚一个人看见过',
  '码头那只钟为什么每到午夜就倒着走一个小时然后又若无其事地恢复正常的走时',
  '妹妹留下的那张照片背面的字迹为什么会在潮湿的夜里自己慢慢变成另一句话',
];
const pending = '接下来两三场让林晚和当年负责妹妹失踪案的老警察重新接触，先别揭开谜底，老警察要一直躲着她，林晚要从他家楼下的邻居和旧同事那里一点点打听到他当年为什么提前退休，以及他手里是不是还留着一份没交上去的笔录，这些线索要分两三场慢慢给出来';
const focus = [...texts.map((t) => P + t), pending].join('\n');

const dir = await mkdtemp(join(tmpdir(), 'nh-a7-'));
const book = await Book.create(dir, '雨夜来信');
const state: any = {
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
  hooks: texts.map((t, i) => ({ id: `H${i + 1}`, text: t, status: 'resolved', opened: 1, resolved: 1 })),
  facts: [], relations: [], nextHookId: 5,
};
await book.commit(opening, state);
await book.setControlDoc('genre', '写实的悬疑故事。');
await book.setControlDoc('focus', focus);
const stored = await book.controlDoc('focus');
console.log('stored focus length', stored.length, '(limit 400)');

const plan = { goal: '林晚去找老警察', beats: ['林晚出门'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她敲门' };
const extract = { summary: '林晚出门。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([JSON.stringify(plan), clean, JSON.stringify({ checks: [] }), JSON.stringify(extract)].map((r) => fauxAssistantMessage(r)));
const llm = new Llm(models, faux.getModel(), true);
await writeNextScene(book, llm, { sceneChars: 500 });
const p = llm.calls.find((c: any) => c.step === 'plan')!.prompt as string;
const sec = p.slice(p.indexOf('【当前重点】'), p.indexOf('【', p.indexOf('【当前重点】') + 2));
console.log('plan prompt focus section:\n' + sec);
console.log('pending line in plan prompt?', p.includes(pending));
console.log('pending first 20 chars in plan prompt?', p.includes(pending.slice(0, 20)));
await rm(dir, { recursive: true, force: true });
