import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(`${P}/node_modules/@earendil-works/pi-ai/dist/index.js`);
const { Book } = await import(`${P}/src/book.ts`);
const { Llm } = await import(`${P}/src/llm.ts`);
const { writeNextScene } = await import(`${P}/src/pipeline.ts`);

const opening = await readFile(`${P}/test/fixtures/opening.txt`, 'utf8');
const clean = await readFile(`${P}/test/fixtures/clean.txt`, 'utf8');
const scene2 = '第二天清晨，林晚去了派出所旧址。门口的梧桐树还在，树下的长椅换成了铁的。她在长椅上坐了很久，看着来往的人，想起林晓小时候总爱在这里等她下班。中午时周叙打来电话，说他已经从省城赶到了镇上，晚上可以见面。';
const scene3 = '傍晚，周叙坐在林晚家的沙发上，把当年的卷宗摊在茶几上。他翻到最后一页，指着一张模糊的照片说这里有问题。九点刚过，他的手机响了，局里有急事。周叙收起卷宗，说今晚必须连夜赶回省城，这几天都回不来。林晚送他到楼下，看着车灯消失在雨里。';
const dir = await mkdtemp(join(tmpdir(), 'nh-skeptic-'));
const book = await Book.create(dir, '雨夜来信');
const base = {
  version: 1, hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
  facts: [{ text: '约定的日期是十月十七日', scene: 1 }], relations: [], nextHookId: 2,
};
const ch = (last: number, zstatus: string) => [
  { name: '林晚', traits: '冷静', status: '在家', firstScene: 1, lastScene: last },
  { name: '周叙', traits: '当年的警察', status: zstatus, firstScene: 1, lastScene: last },
];
const sc = (i: number, chars: number, summary: string) => ({ index: i, source: i === 1 ? 'imported' : 'generated', chars, summary, createdAt: '2026-11-23T00:00:00Z' });
const s1 = sc(1, opening.length, '林晚收到失踪妹妹的照片，给周叙打电话。');
const s2 = sc(2, scene2.length, '林晚去派出所旧址回忆林晓，周叙来电说已到镇上。');
const s3 = sc(3, scene3.length, '周叙在林晚家翻看卷宗，指出一张照片有问题。');
await book.commit(opening, { ...base, scenes: [s1], characters: ch(1, '接起了电话') });
await book.commit(scene2, { ...base, scenes: [s1, s2], characters: ch(2, '到了镇上') });
await book.commit(scene3, { ...base, scenes: [s1, s2, s3], characters: ch(3, '翻看卷宗') });
await book.setControlDoc('genre', '写实的悬疑故事。');

const plan = JSON.stringify({ goal: '林晚和周叙整夜研究照片', beats: ['周叙一整夜都坐在沙发上', '天亮时他们发现线索'], characters: ['林晚', '周叙'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '天亮' });
const draft = clean + '\n周叙一整夜都坐在沙发上，没有离开过。';
const extract = JSON.stringify({ summary: 's', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] });
const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
faux.setResponses([plan, draft, JSON.stringify({ checks: [] }), extract].map((r) => fauxAssistantMessage(r)));
const llm = new Llm(models, faux.getModel(), true);
await writeNextScene(book, llm, { sceneChars: 500 });
const prompt = (step: string) => llm.calls.find((c: any) => c.step === step)?.prompt ?? '';
const w = prompt('write-1'), c = prompt('check-1');
console.log('steps:', llm.calls.map((x: any) => x.step).join(','));
console.log('write has 连夜赶回省城:', w.includes('连夜赶回省城'));
console.log('check has 连夜赶回省城:', c.includes('连夜赶回省城'));
console.log('check has 【最近的原文】:', c.includes('【最近的原文】'));
const m = c.match(/【较早场次里相关的原文】\n([\s\S]*?)\n\n【/); console.log('check passages:', JSON.stringify(m?.[1]));
const ms = c.match(/【前情摘要】\n([\s\S]*?)\n\n【/); console.log('check summaries:', JSON.stringify(ms?.[1]));
const mc = c.match(/【人物】\n([\s\S]*?)\n\n【/); console.log('check characters:', JSON.stringify(mc?.[1]));
console.log('check has opening text (第1场原文):', c.includes(opening.trim().slice(0, 20)));
console.log('check has scene2 text:', c.includes('派出所旧址'));
console.log('check length', c.length, 'write length', w.length);
