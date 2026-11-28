import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(P + '/node_modules/@earendil-works/pi-ai/dist/index.js');
const { Book } = await import(P + '/src/book.ts');
const { Llm } = await import(P + '/src/llm.ts');
const { writeNextScene } = await import(P + '/src/pipeline.ts');
const { Memory, pick, Index } = await import(P + '/src/retrieve.ts');
const { LIMITS } = await import(P + '/src/context.ts');

const opening = await readFile(P + '/test/fixtures/opening.txt', 'utf8');
const clean = await readFile(P + '/test/fixtures/clean.txt', 'utf8');

const SUR = '赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜';
const GIV = ['建华', '秀英', '志强', '海燕', '国庆', '丽娟', '文斌', '晓东', '春梅', '振宇', '雪松', '玉兰'];
const RELS = ['同事', '邻居', '房东', '老同学', '上司', '朋友', '线人', '医生', '律师', '表哥', '师傅', '客户', '前男友', '学生'];
const castName = (i: number) => SUR[i % SUR.length]! + GIV[Math.floor(i / SUR.length) % GIV.length]!;

/** K = current relations involving 林晚 other than the father tie; changed = how many carry （之前是…） */
async function run(K: number, opts: { changed?: number; scenes?: number; planChars?: string[] } = {}) {
  const scenes = opts.scenes ?? Math.max(10, K * 3);
  const dir = await mkdtemp(join(tmpdir(), 'nh-skeptic-'));
  const book = await Book.create(dir, '测试', {});
  const state: any = { version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 };
  for (let i = 1; i <= scenes; i++) {
    state.scenes.push({ index: i, source: 'generated', chars: opening.length, summary: `第${i}场林晚继续调查。`, createdAt: '2026-11-23T00:00:00Z' });
    await writeFile(book.scenePath(i), opening, 'utf8');
  }
  state.characters.push({ name: '林晚', traits: '冷静', status: '在调查', firstScene: 1, lastScene: scenes });
  state.characters.push({ name: '林国栋', traits: '守灯塔的人', status: '已去世', firstScene: 2, lastScene: 2 });
  state.relations.push({ a: '林国栋', b: '林晚', relation: '父亲', since: 2, evidence: '林国栋是林晚的父亲' });
  const changed = opts.changed ?? 0;
  for (let k = 0; k < K; k++) {
    const name = castName(k);
    const since = 3 + Math.floor((k * (scenes - 3)) / Math.max(K, 1));
    state.characters.push({ name, traits: '配角', status: '', firstScene: since, lastScene: since });
    const [a, b] = k % 2 ? [name, '林晚'] : ['林晚', name];
    if (k < changed) {
      state.relations.push({ a, b, relation: '陌生人', since: Math.max(3, since - 1), until: since, evidence: `${name}出现` });
    }
    state.relations.push({ a, b, relation: RELS[k % RELS.length]!, since, evidence: `${name}和林晚` });
  }
  state.nextHookId = 1;
  await book.commit(opening, state);
  await book.setControlDoc('genre', '写实的悬疑故事。');

  const plan = {
    goal: '林晚独自去灯塔', beats: ['林晚爬上灯塔', '她在灯塔下想起死去的父亲'],
    characters: opts.planChars ?? ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她锁上门',
  };
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const extract = { summary: 'x', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
  faux.setResponses([JSON.stringify(plan), clean, JSON.stringify({ checks: [] }), JSON.stringify(extract), clean, JSON.stringify({ checks: [] }), clean, JSON.stringify({ checks: [] }), JSON.stringify(extract)].map((r) => fauxAssistantMessage(r)));
  const llm = new Llm(models, faux.getModel(), true);
  try { await writeNextScene(book, llm, { sceneChars: 500 }); } catch (e) { if (process.env.DBG) console.log("ERR", String(e).slice(0,300)); }
  if (process.env.DBG) { console.log("steps", llm.calls.map((x: any) => x.step)); const w = llm.calls.find((x: any) => x.step.startsWith("write")); if (w) console.log(w.prompt.slice(0, 1500)); }
  const sec = (step: string) => {
    const c = llm.calls.find((x: any) => x.step === step || x.step.startsWith(step + "-"));
    if (!c) return null;
    const m = c.prompt.match(/【人物关系】\n?([\s\S]*?)(?=\n【|$)/);
    return m ? m[1] : null;
  };
  const writeSec = sec('write');
  const checkSec = sec('check');
  const extractSec = sec('extract');
  const has = (s: string | null) => s == null ? 'n/a' : String(s.includes('林国栋是林晚的父亲'));

  // counterfactual: same Memory, same items, but pin only items where both persons are in the scene (n=2) -> does BM25 pick father?
  const st = await book.state();
  const mem = await Memory.load(book, st);
  const q = mem.query([{ text: [plan.goal, ...plan.beats, plan.ending].join('\n'), weight: 2 }, { text: plan.characters.join('\n'), weight: 3 }]);
  const allPins: string[] = mem.relationPins(plan.characters);
  const realPick = pick(mem.relations, { max: LIMITS.relations, query: q, pinned: allPins });
  const fatherKey = mem.relations.items.find((i: any) => i.line.includes('林国栋是林晚的父亲'))!.key;
  const cf = pick(mem.relations, { max: LIMITS.relations, query: q, pinned: [] });
  const cfFather = cf.picks.find((p: any) => p.key === fatherKey);
  const used = realPick.lines.join('\n').length;
  const total = mem.relations.items.reduce((n: number, c: any) => n + c.line.length + 1, 0);
  const whys = [...new Set(realPick.picks.map((p: any) => p.why))].join(',');
  const fatherPinIdx = allPins.indexOf(fatherKey);
  console.log(`K=${K} scenes=${scenes} changed=${changed} planChars=${plan.characters.join('+')} | write:${has(writeSec)} check:${has(checkSec)} extract:${has(extractSec)} | used ${used}/${total} lines=${realPick.lines.length} whys=${whys} fatherPinRank=${fatherPinIdx + 1}/${allPins.length} | no-pin counterfactual father: ${cfFather ? cfFather.why + (cfFather.score ? ' score=' + cfFather.score : '') : 'absent'}`);
  if (process.env.SHOW && writeSec) console.log(writeSec.split('\n').slice(0, 4).join(' | '), '...', writeSec.split('\n').slice(-2).join(' | '));
  await rm(dir, { recursive: true, force: true });
}

if (process.env.ONE) { await run(Number(process.env.ONE)); process.exit(0); }
for (const K of [5, 15, 25, 30, 33, 35, 38, 40, 45, 60]) await run(K);
console.log('--- with （之前是…） on half the relations');
for (const K of [20, 25, 28, 30, 35]) await run(K, { changed: Math.floor(K / 2) });
console.log('--- realistic eval rate: ~5 protagonist relations per 15 scenes');
for (const sc of [15, 60, 100, 150, 200]) await run(Math.round(sc / 3), { scenes: sc });
