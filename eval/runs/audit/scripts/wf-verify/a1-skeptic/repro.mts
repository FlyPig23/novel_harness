/** A1 skeptic repro: does a draft that copies the prompt's opening / retrieved passage pass on a long book? */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { countChars } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

// seeded PRNG -> distinct pseudo-Chinese text so no accidental 8-gram overlap between scenes
let seed = 12345;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; // mulberry32
const ch = () => String.fromCharCode(0x4e00 + Math.floor(rnd() * 0x51a5));
const sentence = () => Array.from({ length: 10 + Math.floor(rnd() * 10) }, ch).join('') + '。';
const para = (len = 130) => { let p = ''; while (p.length < len) p += sentence(); return p; };
const sceneText = (chars = 1000, extra = '') => { const ps: string[] = extra ? [extra] : []; let n = extra.length; while (n < chars) { const p = para(); ps.push(p); n += p.length + 1; } return ps.join('\n'); };

const PASSAGE = '林晚在灯塔下挖出了那只生锈的铁盒，铁盒的盖子上刻着林晓的名字，她用指甲抠开锈住的搭扣，里面只有一张泛黄的船票和半截蜡烛。林晚把船票翻过来，背面写着一个日期。';

async function buildBook(n: number): Promise<Book> {
  const dir = await mkdtemp(join(tmpdir(), 'nh-a1-'));
  const book = await Book.create(dir, 'A1测试', { sceneChars: 1000 });
  await book.setControlDoc('genre', '写实的悬疑故事。不出现鬼魂和超能力。');
  let state: State = { version: 1, scenes: [], characters: [
    { name: '林晚', traits: '冷静', status: '在找妹妹', firstScene: 1, lastScene: 1 },
    { name: '林晓', traits: '失踪的妹妹', status: '下落不明', firstScene: 1, lastScene: 1 },
  ], hooks: [{ id: 'H1', text: '铁盒里的船票是谁留下的', status: 'open', opened: 1 }], facts: [{ text: '铁盒埋在灯塔下', scene: 1 }], relations: [], nextHookId: 2 };
  for (let i = 1; i <= n; i++) {
    const t = sceneText(1000, i === 3 ? PASSAGE : '');
    state = { ...state, scenes: [...state.scenes, { index: i, source: 'imported', chars: countChars(t), summary: i === 3 ? '林晚在灯塔下挖出生锈的铁盒，里面有船票' : `第${i}场的普通经过`, createdAt: '2026-11-23T00:00:00Z' }] };
    await book.commit(t, state);
  }
  return book;
}

const plan = { goal: '林晚拿着铁盒里的船票去码头', beats: ['林晚想起灯塔下的铁盒', '她去码头问船票的事'], characters: ['林晚'], newCharacter: '', advanceHooks: ['H1'], mustAvoid: [], ending: '她站在码头' };
const extract = { summary: '林晚去了码头。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };

function promptOf(ctx: any): string {
  const msgs = ctx.messages ?? [];
  const last = msgs[msgs.length - 1];
  if (!last) return '';
  if (typeof last.content === 'string') return last.content;
  return (last.content ?? []).map((c: any) => c.text ?? '').join('');
}
function section(prompt: string, header: string): string {
  const i = prompt.indexOf(header);
  if (i < 0) return '';
  const rest = prompt.slice(i + header.length);
  const j = rest.indexOf('\n【');
  return (j < 0 ? rest : rest.slice(0, j)).trim();
}

type Mode = 'opening' | 'passage';
async function run(n: number, mode: Mode) {
  const book = await buildBook(n);
  const state = await book.state();
  const total = state.scenes.reduce((a, s) => a + s.chars, 0);
  const copiedLog: string[] = [];
  const fresh = sceneText(650); // brand-new text the "model" adds after the copied part
  const dispatcher = (ctx: any) => {
    const p = promptOf(ctx);
    if (p.startsWith('你是这部小说的作者，正在规划')) return fauxAssistantMessage(JSON.stringify(plan));
    if (p.startsWith('你是这部小说的作者。根据下面的资料')) {
      let copied = '';
      if (mode === 'opening') {
        copied = section(p, '\n【开头片段（基调和文风的参考）】\n').replace(/……$/, '');
        if (copied.startsWith('（和下面')) { const r = section(p, '\n【最近的原文】\n'); copied = r.slice(0, r.lastIndexOf('。', 600) + 1); } // 1-scene book: opening is shown as recent
      } else {
        const sec = section(p, '\n【较早场次里相关的原文（细节以这里为准）】\n');
        copied = sec.split('\n').filter((l) => l.includes('灯塔')).map((l) => l.replace(/^第 \d+ 场：/, '')).join('\n');
      }
      copiedLog.push(copied);
      return fauxAssistantMessage(`${copied}\n${fresh}`);
    }
    if (p.startsWith('你是这部小说的编辑')) return fauxAssistantMessage(JSON.stringify({ checks: [] }));
    if (p.startsWith('下面是小说的一段正文')) return fauxAssistantMessage(JSON.stringify(extract));
    throw new Error('unexpected prompt: ' + p.slice(0, 40));
  };
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(Array.from({ length: 20 }, () => dispatcher));
  const llm = new Llm(models, faux.getModel(), true);
  const report = await writeNextScene(book, llm, { sceneChars: 1000 });
  const saved = (await book.sceneText(n + 1)).trim();
  const copied = copiedLog[0] ?? '';
  const scene1 = (await book.sceneText(1)).trim();
  const scene3 = n >= 3 ? (await book.sceneText(3)).trim() : '';
  { const { repetition } = await import('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts');
    const win = await book.recentText(state, 8000);
    console.log('diag: window has scene1 start?', win.includes(scene1.slice(0, 40)), '; overlap(scene1 vs window)=', repetition(scene1, win).overlapPrev.toFixed(3)); }
  console.log(`\n=== mode=${mode} book=${n} scenes, ${total} chars (8000 window ${total > 8000 ? 'EXCLUDES' : 'includes'} scene 1)`);
  console.log(`copied ${copied.length} chars from prompt; copied text is verbatim in ${mode === 'opening' ? 'scene 1' : 'scene 3'}:`, mode === 'opening' ? scene1.includes(copied) : copied.length > 0 && scene3.includes(copied));
  console.log('attempts:', JSON.stringify(report.attempts.map((a) => ({ a: a.attempt, overlapPrev: +a.overlapPrev.toFixed(3), copyChars: a.copyChars, problems: a.problems }))));
  console.log('chosen attempt', report.chosenAttempt, '; saved scene contains copied text:', copied.length > 0 && saved.includes(copied));
  await rm(book.dir ?? '', { recursive: true, force: true }).catch(() => {});
}

for (const n of [1, 4, 12]) await run(n, 'opening');
for (const n of [6, 14]) await run(n, 'passage');
