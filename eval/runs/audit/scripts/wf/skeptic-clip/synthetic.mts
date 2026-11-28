/**
 * Fresh repro: does a passage chunk get picked as "relevant" because of words in the part
 * that clip(chunk, 200) hides, so the detail itself is not in the write prompt?
 * Uses the real writeNextScene with a faux LLM (no real model). Stops after the write call.
 */
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { chunkParagraphs, Memory, recentStart } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { clip } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const PEOPLE = ['林晚', '周叙', '老金', '沈姨'];
const PLACES = ['码头', '菜市场', '车站', '学校', '医院'];
const MOODS = ['雨一直没停，屋檐下的水滴得很急。', '路灯一盏一盏亮起来，街上没什么人。', '风从海上吹过来，带着一股咸腥味。', '屋里只剩钟摆的声音，一下一下。', '她把外套的领子竖了起来。', '远处有人在喊收摊，声音被风吹散了。'];
let seed = 11;
const r = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const one = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
const sent = () => { const p = one(PEOPLE); const q = one(PEOPLE.filter((x) => x !== p)); return one([`${p}在${one(PLACES)}等了${q}很久。`, `${p}和${q}在${one(PLACES)}说了几句话。`, `${p}一个人走到${one(PLACES)}门口。`]); };
const para = () => `${sent()}${one(MOODS)}${sent()}${one(MOODS)}${sent()}`;

// The long paragraph in scene 8: ~190 chars of description, then the detail as the last sentence.
const DESC = '那间屋子很久没有人住了，墙皮一块块剥落下来，窗框上的油漆裂成细小的纹路，像干涸的河床。桌上的灰积得很厚，用手指一划就是一道清楚的印子。她站在门口看了很久，想起小时候每逢下雨，父亲总坐在这张桌子前面修东西，台灯的光圈很小，只照得到他的手。那些年他很少说话，也从来不解释自己在修什么，修好了就收进抽屉。母亲走后，这间屋子就锁上了，钥匙一直挂在门后的钉子上，谁也没有再进来过。';
const DETAIL = '后来她才知道，那只怀表的夹层里压着渡轮仓库的钥匙。';
const LONG = DESC + DETAIL;

const dir = await mkdtemp(join(tmpdir(), 'skeptic-clip-'));
const book = await Book.create(dir, '片段测试', { consistencyCheck: false, addressCheck: false, relations: false });
const state: State = { version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 };
PEOPLE.forEach((name) => state.characters.push({ name, traits: '镇上的人', status: '还在镇上', firstScene: 1, lastScene: 20 }));
// Plot terms 怀表/渡轮/仓库/钥匙 come from a hook and a later summary, NOT from a fact restating the detail.
state.hooks.push({ id: 'H1', text: '渡轮仓库的钥匙下落不明', status: 'open', opened: 5 });
state.nextHookId = 2;
let last = '';
for (let i = 1; i <= 20; i++) {
  const ps = Array.from({ length: 6 }, para);
  if (i === 8) ps.splice(3, 0, LONG);
  const text = ps.join('\n');
  await writeFile(book.scenePath(i), text + '\n', 'utf8');
  last = text;
  const summary = i === 15 ? '林晚在旧屋里翻出父亲留下的怀表，没有打开。' : `${sent()}${sent()}`.replace(/。/g, '，').replace(/，$/, '。');
  state.scenes.push({ index: i, source: 'generated', chars: text.length, summary, createdAt: '2026-11-24T00:00:00Z' });
  for (let k = 0; k < 2; k++) state.facts.push({ text: sent().replace(/。$/, ''), scene: i });
}
await book.commit(last, state);
await book.setControlDoc('genre', '写实的悬疑故事。');

// Chunk facts for scene 8
const chunks8 = chunkParagraphs((await book.sceneText(8)).trim());
const k8 = chunks8.findIndex((c) => c.includes(DETAIL));
console.log('LONG paragraph length', LONG.length, '| scene-8 chunk lengths', chunks8.map((c) => c.length).join(','));
console.log(`detail chunk = P8-${k8 + 1}, len ${chunks8[k8]!.length}; clip(chunk,200) contains detail:`, clip(chunks8[k8]!, 200).includes(DETAIL));
console.log('recentStart (scenes >= this excluded from passages):', recentStart(state, 2400));

const plan = {
  goal: '林晚打开父亲的怀表，想找到渡轮仓库的钥匙',
  beats: ['林晚坐在旧屋的桌前拿起怀表', '她撬开怀表的夹层'],
  characters: ['林晚'], newCharacter: '', advanceHooks: ['H1'], mustAvoid: [], ending: '她握着钥匙出门',
};
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([fauxAssistantMessage(JSON.stringify(plan)), fauxAssistantMessage('林晚把怀表放在桌上。\n她没有马上打开。')]); // plan only; the write call then fails, we only need its prompt
const llm = new Llm(models, faux.getModel(), true);
try { await writeNextScene(book, llm, { sceneChars: 600 }); } catch (e) { console.log('stopped after write call as intended:', String((e as Error).message).slice(0, 80)); }

const write = llm.calls.find((c) => c.step.startsWith('write'));
if (!write) { console.log('calls:', llm.calls.map((c) => c.step)); process.exit(1); }
const sec = write.prompt.match(/第 \d+ 场：[^\n]*/g) ?? [];
const passageLines = sec.filter((l) => !/^第 \d+ 场：.{0,80}$/.test(l) || l.endsWith('……'));
console.log('\nwrite prompt length', write.prompt.length);
console.log('write prompt contains DETAIL:', write.prompt.includes(DETAIL), '| contains 夹层:', write.prompt.includes('夹层'));
const line8 = sec.find((l) => l.startsWith('第 8 场：') && l.includes('墙皮'));
console.log('scene-8 passage line in prompt:', line8 ? `${line8.length} chars, ends "${line8.slice(-24)}"` : 'NOT PRESENT');

// Which passages were picked and why (same Memory and options as passageSection)
const mem = await Memory.load(book, state, { passages: true, passagesBefore: recentStart(state, 2400), skipText: clip((await book.sceneText(1)).trim(), 600) });
const { pick } = await import('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts');
const planText = [plan.goal, ...plan.beats, plan.ending].join('\n');
const q = mem.query([{ text: planText, weight: 2 }, { text: '', weight: 2 }, { text: '渡轮仓库的钥匙下落不明', weight: 2 }, { text: '林晚', weight: 3 }]);
const pq = mem.plotQuery(q);
const res = pick(mem.passages, { max: 800, query: pq, fill: false, minRelative: 0.35, display: 'oldest' });
console.log('passage picks (approx write query, without recentTail):', JSON.stringify(res.picks));
const target = mem.passages.items.find((c) => c.text.includes(DETAIL))!;
const vis = target.line, hidden = target.text.slice(target.text.length - DETAIL.length);
const all = mem.passages.score(pq)[mem.passages.items.indexOf(target)]!;
// score with only terms that occur in the visible part
const { Index } = await import('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts');
console.log(`target ${target.key}: full-text score ${all.score.toFixed(2)} terms ${JSON.stringify(all.terms)}`);
const visibleOnlyQ = new Map([...pq].filter(([g]) => vis.includes(g)));
console.log('plot-query terms present in visible line:', JSON.stringify([...visibleOnlyQ.keys()]));
const ranks = mem.passages.score(pq).map((s, i) => ({ k: mem.passages.items[i]!.key, s: s.score })).sort((a, b) => b.s - a.s).slice(0, 5);
console.log('top-5 passage scores:', JSON.stringify(ranks.map((x) => [x.k, +x.s.toFixed(2)])));
void Index; void hidden; void passageLines;
// Also: the context trace from the actual run (write step)
console.log('\nplan prompt contains DETAIL:', llm.calls[0]!.prompt.includes(DETAIL));
// isolated counterfactual: score only P8-3 on its shown line
const shownOf = (c: string) => (c.length > 200 ? clip(c, 200).slice(0, -2) : c);
const iso = new Index(mem.passages.items.map((c) => (c.key === target.key ? { ...c, text: shownOf(c.text) } : c)));
const isoScore = iso.score(pq)[mem.passages.items.indexOf(target)]!;
const isoPick = pick(iso, { max: 800, query: pq, fill: false, minRelative: 0.35, display: 'oldest' });
console.log(`P8-3 scored on its shown line: ${isoScore.score.toFixed(2)} terms ${JSON.stringify(isoScore.terms)}; picks then: ${JSON.stringify(isoPick.picks.map((p) => p.key))}`);
// the write-step trace recorded by the real run (context.json is only written on success, so use the prompt): passage section text
const sect = write.prompt.split('【较早场次里相关的原文（细节以这里为准）】\n')[1]!.split('\n\n【最近的原文】')[0]!;
console.log('write prompt passage section (chars):', sect.length, '| lines:', sect.split('\n').length);
