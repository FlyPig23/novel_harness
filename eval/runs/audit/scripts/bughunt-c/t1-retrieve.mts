// retrieve.ts probes
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
import { Index, Memory, bigrams, buildQuery, chunkParagraphs, pick, recentStart, type Candidate } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { tailParagraphs } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

console.log('=== 1. bigrams / query edge cases ===');
console.log('empty:', bigrams(''), 'punct only:', bigrams('……！？“”'), 'single chars:', bigrams('疤。雨。'));
console.log('成都:', bigrams('她去了成都'), '| 和平饭店:', bigrams('和平饭店'), '| 林一:', bigrams('林一说'), '| 十一月:', bigrams('十一月十一日'), '| 目的地:', bigrams('目的地'));

console.log('\n=== 2. passage line clipped to 200 chars while scoring uses the whole chunk ===');
{
  const filler = (n: number, c = '雨') => `${c.repeat(n - 1)}。`;
  // one 180-char paragraph + a short last paragraph that holds the detail
  const scene = `林晚站在码头上看船。${filler(170, '浪')}\n她把那枚铜纽扣缝在了妹妹的红色雨靴里。`;
  const chunks = chunkParagraphs(scene);
  console.log('chunks:', chunks.map((c) => c.length));
  const dir = await mkdtemp(join('/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/bughunt-c/tmp', 'bh-'));
  const book = await Book.create(dir, 't', {});
  const state: State = { version: 1, scenes: [], characters: [], hooks: [], facts: [{ text: '铜纽扣缝在红色雨靴里', scene: 1 }], relations: [], nextHookId: 1 };
  const texts = [scene, ...Array.from({ length: 6 }, (_, i) => `第${i}天。${filler(1300, '风')}`)];
  for (let i = 0; i < texts.length; i++) {
    await writeFile(book.scenePath(i + 1), texts[i] + '\n', 'utf8');
    state.scenes.push({ index: i + 1, source: 'generated', chars: texts[i]!.replace(/\s/g, '').length, summary: `第 ${i + 1} 场`, createdAt: '2026-11-28T00:00:00Z' });
  }
  await writeFile(book.statePath, JSON.stringify(state), 'utf8');
  const mem = await Memory.load(book, state, { passages: true, passagesBefore: recentStart(state, LIMITS.recent) });
  const q = mem.plotQuery(mem.query([{ text: '林晚找到了那枚铜纽扣', weight: 1 }]));
  const r = pick(mem.passages, { max: LIMITS.passages, query: q, fill: false, minRelative: 0.35, display: 'oldest' });
  console.log('picks:', JSON.stringify(r.picks));
  for (const l of r.lines) console.log('line has 铜纽扣:', l.includes('铜纽扣'), '| line length', l.length, '| tail:', l.slice(-30));
}

console.log('\n=== 3. recentStart: the boundary scene is neither in the recent window nor searchable ===');
{
  const dir = await mkdtemp(join('/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/bughunt-c/tmp', 'bh-'));
  const book = await Book.create(dir, 't', {});
  const state: State = { version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 };
  const N = 10; const LEN = 1100;
  for (let i = 1; i <= N; i++) {
    const paras = Array.from({ length: 10 }, (_, k) => `第${i}场第${k}段${'字'.repeat(LEN / 10 - 8)}。`);
    const text = paras.join('\n');
    await writeFile(book.scenePath(i), text + '\n', 'utf8');
    state.scenes.push({ index: i, source: 'generated', chars: text.replace(/\s/g, '').length, summary: `第 ${i} 场`, createdAt: '2026-11-28T00:00:00Z' });
  }
  await writeFile(book.statePath, JSON.stringify(state), 'utf8');
  const from = recentStart(state, LIMITS.recent);
  const recent = tailParagraphs(await book.recentText(state, LIMITS.recent * 2), LIMITS.recent);
  const mem = await Memory.load(book, state, { passages: true, passagesBefore: from });
  const boundary = (await book.sceneText(from)).trim().split('\n');
  const inRecent = boundary.filter((p) => recent.includes(p)).length;
  const inPassages = boundary.filter((p) => mem.passages.items.some((c) => c.text.includes(p))).length;
  console.log(`scene chars ${state.scenes[0]!.chars}; recentStart = ${from} of ${N}; paragraphs of scene ${from}: ${boundary.length}, in recent window: ${inRecent}, in passages index: ${inPassages}, in neither: ${boundary.length - inRecent - inPassages}`);
}

console.log('\n=== 4. pick: oldest picks get recovered=true when a query is present ===');
{
  const cand = (i: number, text: string): Candidate => ({ key: `H${i}`, line: `- ${text}`, text, order: i });
  const items = Array.from({ length: 40 }, (_, i) => cand(i, `第${i}条普通的事情发生在码头`));
  const r = pick(new Index(items), { max: 200, newestShare: 0.3, oldest: 2, query: buildQuery([{ text: '灯塔钥匙', weight: 1 }]) });
  console.log(JSON.stringify(r.picks.filter((p) => p.why === 'oldest')));
}
