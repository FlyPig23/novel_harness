// C8 skeptic: is most of the boundary scene neither in the recent window nor searchable?
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { Book } = await import(`${P}/src/book.ts`);
const { LIMITS } = await import(`${P}/src/context.ts`);
const { Llm } = await import(`${P}/src/llm.ts`);
const { writeNextScene } = await import(`${P}/src/pipeline.ts`);
const { Memory, recentStart, chunkParagraphs } = await import(`${P}/src/retrieve.ts`);
const { tailParagraphs } = await import(`${P}/src/text.ts`);

const clean = await readFile(`${P}/test/fixtures/clean.txt`, 'utf8');
const json = (x: unknown) => JSON.stringify(x);
function fake(responses: string[]) {
  const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}

const N = 12;
const PLACES = ['灯塔', '码头', '仓库', '诊所', '车站', '学校', '渡轮', '菜场', '阁楼', '井边', '柴房', '邮局'];
const OBJ = ['怀表', '车票', '围巾', '日记', '雨伞', '信封', '照片', '钥匙', '录音带', '胸针', '手套', '戒指'];
// one distinct detail per scene, in paragraph 2
const detail = (i: number) => `林晚把那枚${OBJ[i - 1]}偷偷藏进了${PLACES[i - 1]}的砖缝里，谁也没告诉。`;
const MOODS = ['雨下得很大，街上一个人也没有，只有路灯在水洼里晃。', '天色暗下来，楼道里的灯一盏接一盏亮起，她听见自己的脚步声。',
  '风从海上吹过来，带着一股咸腥味，窗框被吹得咯吱作响。', '屋里很安静，只有墙上的钟在走，她坐在沙发上一动不动。',
  '远处传来轮船的汽笛声，低低的，像是有人在叹气。', '她把外套裹紧了一点，手指冻得发僵，呼出的气变成白雾。'];
let seed = 11; const r = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const one = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)]!;
const para = () => { let s = ''; while (s.length < 95) s += one(MOODS); return s; };

async function makeBook(): Promise<any> {
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'c8-skeptic-')), 'c8', {});
  await book.setControlDoc('genre', '写实的悬疑故事。');
  const state: any = { version: 1, scenes: [], characters: [{ name: '林晚', traits: '记者', status: '在找妹妹', firstScene: 1, lastScene: N }], hooks: [], facts: [], relations: [], nextHookId: 1 };
  let last = '';
  for (let i = 1; i <= N; i++) {
    const paras = Array.from({ length: 10 }, para);
    paras.splice(1, 0, detail(i));
    const text = paras.join('\n');
    await writeFile(book.scenePath(i), text + '\n', 'utf8');
    last = text;
    // summaries mention the place and object (so they are plot terms), but not the hiding detail itself
    state.scenes.push({ index: i, source: 'generated', chars: text.replace(/\s/g, '').length, summary: `林晚去了${PLACES[i - 1]}，手里拿着${OBJ[i - 1]}。`, createdAt: '2026-11-28T00:00:00Z' });
  }
  await book.commit(last, state);
  return book;
}

// ---- 1. static view ----
const book = await makeBook();
const state = await book.state();
const cfg = await book.config();
console.log('cfg.recentChars =', cfg.recentChars, '| LIMITS.recent =', LIMITS.recent, '| scene chars =', state.scenes.map((s: any) => s.chars).join(','));
const from = recentStart(state, Math.min(cfg.recentChars, LIMITS.recent));
const recent = await book.recentText(state, LIMITS.recent * 2);
const usedRecent = tailParagraphs(recent, Math.min(cfg.recentChars, LIMITS.recent));
const mem = await Memory.load(book, state, { passages: true, passagesBefore: from });
console.log('recentStart =', from);
const s10 = (await book.sceneText(10)).trim();
const chunks10 = chunkParagraphs(s10);
const inWin = chunks10.filter((c: string) => usedRecent.includes(c)).length;
const s10paras = s10.split('\n');
const s10inWin = s10paras.filter((p: string) => usedRecent.includes(p));
console.log(`scene 10: ${s10paras.length} paragraphs, ${s10inWin.length} fully in the recent window (${s10inWin.join('').length}/${s10.replace(/\s/g, '').length} chars); chunks in window ${inWin}/${chunks10.length}; chunks in passage index ${mem.passages.items.filter((c: any) => c.key.startsWith('P10-')).length}`);
for (let i = 8; i <= N; i++) {
  console.log(`  scene ${i}: detail in recent window=${usedRecent.includes(detail(i))} | in passage index=${mem.passages.items.some((c: any) => c.text.includes(detail(i)))}`);
}

// ---- 2. end-to-end writeNextScene with a fake model, direction pointing at scene N's detail ----
async function run(target: number) {
  const b = await makeBook();
  const dir = `林晚回到${PLACES[target - 1]}，去找那枚${OBJ[target - 1]}`;
  const plan = json({ goal: dir, beats: [dir, '她在砖缝里摸索'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她关了灯' });
  const extract = json({ summary: '林晚回去找东西。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
  const llm = fake([plan, clean, json({ checks: [] }), extract, clean, json({ checks: [] }), clean, json({ checks: [] }), extract]);
  await writeNextScene(b, llm, { direction: dir, sceneChars: 500 });
  const get = (step: string) => llm.calls.find((c: any) => c.step === step)?.prompt ?? '';
  const out: Record<string, boolean> = {};
  for (const step of ['plan', 'write-1', 'check-1']) out[step] = get(step).includes(detail(target));
  console.log(`direction -> scene ${target} detail; steps: ${llm.calls.map((c: any) => c.step).join(',')}; detail present in prompt:`, out);
  if (target === 10) {
    const chk = get('check-1');
    const raw = Array.from({ length: N }, (_, k) => k + 1).filter((i) => chk.includes(detail(i)));
    console.log('  check-1 prompt contains raw details of scenes:', raw.join(',') || '(none)', '| has 【最近的原文】:', chk.includes('最近的原文'));
  }
}
for (const t of [9, 10, 11]) await run(t);
