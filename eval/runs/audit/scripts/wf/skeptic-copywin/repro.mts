/**
 * Fresh reproduction: does the 20-char copy rule catch a draft that copies prose the write
 * prompt itself showed (opening snippet, older passages) once the book is longer than 8000 chars?
 * Fake LLM only (fauxProvider). Books live in os.tmpdir().
 */
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(`${P}/node_modules/@earendil-works/pi-ai/dist/index.js`);
const { Book } = await import(`${P}/src/book.ts`);
const { Llm } = await import(`${P}/src/llm.ts`);
const { writeNextScene } = await import(`${P}/src/pipeline.ts`);
const { normalize, longestCopy } = await import(`${P}/src/text.ts`);

const opening = (await readFile(`${P}/test/fixtures/opening.txt`, 'utf8')).trim();
const clean = (await readFile(`${P}/test/fixtures/clean.txt`, 'utf8')).trim();

// Filler prose from a pool of hanzi with a seeded PRNG: no 8-char overlap with the drafts by chance.
const POOL = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥金木水火土山川河岳松柏桐梧桑榆槐柳鹤鹭鸥雁鲤鲫鲈鳜琴瑟笙箫鼓磬钟铎墨砚笔纸绢帛锦绣丹青朱紫赭黛芷兰蕙荃菖蒲苇荻橘柚枇杷樱桃菱藕芡莼'.split('');
let seed = 12345;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const filler = (n: number) => {
  const paras: string[] = [];
  let total = 0;
  while (total < n) {
    let p = '';
    for (let s = 0; s < 3; s++) {
      let sent = '';
      const len = 12 + Math.floor(rnd() * 12);
      for (let i = 0; i < len; i++) sent += POOL[Math.floor(rnd() * POOL.length)];
      p += sent + '。';
    }
    paras.push(p);
    total += p.length + 1;
  }
  return paras;
};

const NEEDLE = '码头值班室的登记簿上，十月十七日那一页被人撕掉了一半，只剩下几个模糊的签名。';
const NEEDLE_FACT = '码头值班室登记簿上十月十七日那一页被撕掉了一半';

async function buildBook(n: number, needleScene: number) {
  const dir = await mkdtemp(join(tmpdir(), 'skeptic-copywin-'));
  const book = await Book.create(dir, '窗口测试', { sceneChars: 1200 });
  const state: any = { version: 1, scenes: [], characters: [
    { name: '林晚', traits: '冷静', status: '在查妹妹的事', firstScene: 1, lastScene: 1 },
    { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 },
  ], hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }], facts: [], relations: [], nextHookId: 2 };
  let last = '';
  for (let i = 1; i <= n; i++) {
    let text: string;
    if (i === 1) text = opening;
    else {
      const paras = filler(1200);
      if (i === needleScene) paras.splice(3, 0, NEEDLE);
      text = paras.join('\n');
    }
    await writeFile(book.scenePath(i), text + '\n', 'utf8');
    last = text;
    state.scenes.push({ index: i, source: 'generated', chars: text.length, summary: i === needleScene ? `林晚在码头值班室发现登记簿被撕掉了一页。` : `第${i}场的事情。`, createdAt: '2026-11-24T00:00:00Z' });
    if (i === needleScene) state.facts.push({ text: NEEDLE_FACT, scene: i });
  }
  await book.commit(last, state);
  await book.setControlDoc('genre', '写实的悬疑故事。不出现超自然现象。');
  return { book, dir, state };
}

const plan = { goal: '林晚去码头值班室，翻那本被撕过的登记簿', beats: ['林晚来到码头值班室', '她找到十月十七日那页登记簿'], characters: ['林晚'], newCharacter: '', advanceHooks: ['H1'], mustAvoid: [], ending: '她把登记簿合上' };
const extract = { summary: '林晚在雨夜回想妹妹的事。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };

function section(prompt: string, head: string): string {
  const i = prompt.indexOf(head);
  if (i < 0) return '';
  const rest = prompt.slice(i + head.length);
  const j = rest.indexOf('\n【');
  return j < 0 ? rest : rest.slice(0, j);
}

async function run(n: number, needleScene: number) {
  const { book, dir, state } = await buildBook(n, needleScene);
  const total = state.scenes.reduce((a: number, s: any) => a + s.chars, 0);
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const info: any = { writes: 0 };
  const factory = (ctx: any) => {
    const m = ctx.messages.at(-1);
    const prompt: string = typeof m.content === 'string' ? m.content : m.content.map((c: any) => c.text ?? '').join('');
    if (prompt.startsWith('你是这部小说的作者，正在规划')) return fauxAssistantMessage(JSON.stringify(plan));
    if (prompt.startsWith('你是这部小说的作者。根据下面的资料')) {
      info.writes++;
      if (info.writes > 1) return fauxAssistantMessage(clean);
      const op = section(prompt, '【开头片段（基调和文风的参考）】');
      const ps = section(prompt, '【较早场次里相关的原文（细节以这里为准）】');
      // copy one long opening sentence that the prompt actually showed
      const openSent = op.split(/(?<=。)/).map((s) => s.trim()).find((s) => normalize(s).length >= 22 && !s.includes('第一章')) ?? '';
      info.openShown = openSent;
      info.passageShown = ps.includes(NEEDLE);
      let draft = clean.replace('她转身回到客厅。', `她转身回到客厅。${openSent}`);
      if (info.passageShown) draft = draft.replace('思绪飘回了十二年前。', `思绪飘回了十二年前。${NEEDLE}`);
      info.draft1 = draft;
      return fauxAssistantMessage(draft);
    }
    if (prompt.startsWith('你是这部小说的编辑')) return fauxAssistantMessage(JSON.stringify({ checks: [] }));
    if (prompt.startsWith('下面是小说的一段正文')) return fauxAssistantMessage(JSON.stringify(extract));
    throw new Error('unexpected prompt: ' + prompt.slice(0, 40));
  };
  faux.setResponses(Array.from({ length: 12 }, () => factory));
  const llm = new Llm(models, faux.getModel(), true);
  const report = await writeNextScene(book, llm, { sceneChars: 500 });
  const a1 = report.attempts[0]!;
  // what would the copy check report if it compared with the full book instead of the last 8000 chars?
  const full = await book.fullText(await book.state());
  const fullMinusNew = full.slice(0, full.length - report.drafts[report.chosenAttempt - 1]!.length - 2);
  const fullCopy = longestCopy(info.draft1, fullMinusNew).length;
  const saved = (await book.state()).scenes.at(-1);
  const savedText = (await readFile(book.scenePath(saved.index), 'utf8'));
  console.log(`N=${n} total=${total} chars (window 8000) | prompt shows opening sentence=${!!info.openShown && normalize(info.openShown).length}字, needle(scene ${needleScene}) passage shown=${info.passageShown}`
    + `\n   attempt1: copyChars=${a1.copyChars} overlapPrev=${(a1.overlapPrev * 100).toFixed(1)}% problems=${JSON.stringify(a1.problems)} | attempts=${report.attempts.length} chosen=${report.chosenAttempt}`
    + `\n   longest copy vs whole book (what full-book check would see)=${fullCopy} | saved scene contains opening copy=${savedText.includes(info.openShown)} needle copy=${savedText.includes(NEEDLE)} metrics.copyChars=${saved.metrics?.copyChars}`);
  await rm(dir, { recursive: true, force: true });
}

const args = process.argv.slice(2);
for (const [n, needle] of [[3, 2], [6, 2], [7, 2], [8, 2], [10, 2], [12, 8], [12, 2], [60, 9], [200, 9]] as [number, number][]) {
  try { await run(n, needle); } catch (e) { console.log(`N=${n} error`, (e as Error).message); }
}
