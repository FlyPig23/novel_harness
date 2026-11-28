import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/';
const { Book } = await import(P + 'src/book.ts');
const { Memory, recentStart } = await import(P + 'src/retrieve.ts');
const { LIMITS } = await import(P + 'src/context.ts');
const { tailParagraphs, countChars } = await import(P + 'src/text.ts');
const { writeNextScene } = await import(P + 'src/pipeline.ts');
const { Llm } = await import(P + 'src/llm.ts');
const { createModels, fauxAssistantMessage, fauxProvider } = await import(P + 'node_modules/@earendil-works/pi-ai/dist/index.js');

const NAMES = ['林晚','周叙','陈默','老金'];
const PLACES = ['灯塔','码头','仓库','车站','医院','学校'];
function para(i: number, k: number) {
  // ~100 chars of distinct filler per paragraph
  const n = NAMES[(i + k) % 4], pl = PLACES[(i * 3 + k) % 6];
  return `第${i}场第${k}段：${n}在${pl}附近慢慢走着，雨水顺着屋檐一滴一滴落下来，街上的灯一盏接一盏亮起，远处传来轮船低沉的汽笛声，她把外套裹紧了一点，心里想着很多年前的那个夜晚和那封始终没有寄出去的信件。`;
}
const DETAIL = '老金的旧怀表背面刻着一行小字：一九八三年冬，北岸灯塔。';

async function build(sceneLen: number, scenes = 12) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-c8-'));
  const book = await Book.create(dir, 'c8');
  const state: any = { version: 1, scenes: [], characters: NAMES.map((name) => ({ name, traits: 't', status: 's', firstScene: 1, lastScene: 1 })), hooks: [], facts: [], relations: [], nextHookId: 1 };
  let last = '';
  for (let i = 1; i <= scenes; i++) {
    const paras: string[] = [];
    let k = 1;
    while (countChars(paras.join('\n')) < sceneLen) paras.push(para(i, k++));
    if (i === 10) paras.splice(1, 0, DETAIL); // paragraph 2 of scene 10
    const text = paras.join('\n');
    await writeFile(book.scenePath(i), text + '\n', 'utf8');
    last = text;
    state.facts.push({ text: `第${i}场的事实`, scene: i });
    state.scenes.push({ index: i, source: 'generated', chars: countChars(text), summary: `第${i}场摘要：${NAMES[i % 4]}去了${PLACES[i % 6]}`, createdAt: '2026-11-24T00:00:00Z' });
  }
  await book.commit(last, state);
  await book.setControlDoc('genre', '写实的悬疑故事。');
  return book;
}

const book = await build(1000);
const state = await book.state();
const cfg = await book.config();
console.log('scene chars', state.scenes.map((s: any) => s.chars).join(','));
const recentUsed = Math.min(cfg.recentChars, LIMITS.recent);
const from = recentStart(state, recentUsed);
const recent = await book.recentText(state, LIMITS.recent * 2);
const window = tailParagraphs(recent, recentUsed);
const mem = await Memory.load(book, state, { passages: true, passagesBefore: from });
const s10 = (await book.sceneText(10)).trim();
const s10paras = s10.split('\n');
const inWin = s10paras.filter((p: string) => window.includes(p)).length;
console.log('recentStart =', from);
console.log(`scene 10: ${s10paras.length} paragraphs, ${inWin} in recent window; chars in window ~`, s10paras.filter((p: string) => window.includes(p)).join('').length, 'of', s10.length);
console.log('detail in recent window:', window.includes(DETAIL));
console.log('detail in passages index:', mem.passages.items.some((c: any) => c.text.includes(DETAIL)));
console.log('scene 10 chunks in passage index:', mem.passages.items.filter((c: any) => c.key.startsWith('P10-')).length);
console.log('summary S10 in summaries index:', mem.summaries.items.some((c: any) => c.key === 'S10'));

// Full pipeline with fake LLM: does the detail reach plan/write/check prompts?
const json = (x: unknown) => JSON.stringify(x);
const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
const plan = json({ goal: '老金拿出旧怀表，看背面刻的字', beats: ['老金的旧怀表背面刻着一行小字', '北岸灯塔'], characters: ['老金'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她关了灯' });
const sceneOut = ['老金从口袋里掏出旧怀表，翻过来给林晚看背面刻的字：一九八四年春，南岸码头。林晚盯着那行字看了很久。', '雨还在下。'].join('\n').repeat(4);
const extract = json({ summary: '老金给林晚看怀表。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
faux.setResponses([plan, sceneOut, json({ checks: [] }), extract].map((r) => fauxAssistantMessage(r)));
const llm = new Llm(models, faux.getModel(), true);
try {
  await writeNextScene(book, llm, { direction: '老金拿出旧怀表', sceneChars: 300 });
} catch (e) { console.log('pipeline error', (e as Error).message); }
for (const c of llm.calls) console.log(`prompt ${c.step}: contains detail = ${c.prompt.includes('一九八三年冬')}; contains any scene-10 text = ${c.prompt.includes('第10场第')}; contains scene-11 raw = ${c.prompt.includes('第11场第')}`);

// Transience: after scene 13 is written, is scene 10 searchable?
const st2 = await book.state();
const from2 = recentStart(st2, recentUsed);
const mem2 = await Memory.load(book, st2, { passages: true, passagesBefore: from2 });
console.log('after scene 13: recentStart =', from2, '; detail in passages:', mem2.passages.items.some((c: any) => c.text.includes(DETAIL)));

// gap size distribution across scene sizes
for (const len of [600, 800, 1000, 1070, 1200, 1500, 2000]) {
  const b = await build(len, 12); const st = await b.state();
  const f = recentStart(st, recentUsed);
  const w = tailParagraphs(await b.recentText(st, LIMITS.recent * 2), recentUsed);
  const t = (await b.sceneText(f)).trim();
  const missing = t.split('\n').filter((p: string) => !w.includes(p)).join('').length;
  console.log(`sceneLen ${len}: recentStart ${f}, boundary scene ${t.length} chars, missing from window+index: ${missing}`);
}
