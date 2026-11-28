import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Book } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Memory, pick } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';

const dir = await mkdtemp(join(tmpdir(), 'nh-c7-'));
const book = await Book.create(dir, '测试');
const filler = (n: number, seed: string) => { let s = ''; while (s.length < n - 1) s += seed; return s.slice(0, n - 1) + '。'; };
// scene 1: 若干段，然后一个 195 字的段落，最后一句短段落
const p195 = filler(195, '雨从屋檐上落下来打在青石板上溅起细碎水花街角');
const tail = '她把那枚铜纽扣缝进了妹妹的红色雨靴。';
const s1 = [filler(120, '码头的风很大船只来来往往'), p195, tail].join('\n');
// scene 2: 320 字长段落，细节在末尾
const p320 = filler(300, '旧仓库里堆满木箱灰尘在光柱里翻滚墙角') + '抽屉里压着一张写有门牌号七十三的车票。';
const s2 = [p320].join('\n');
const scenes = [s1, s2, '后面的场次。'.repeat(500)];
for (let i = 0; i < scenes.length; i++) await writeFile(book.scenePath(i + 1), scenes[i]! + '\n');
const now = new Date().toISOString();
const state = {
  version: 1 as const,
  scenes: scenes.map((t, i) => ({ index: i + 1, source: 'imported' as const, chars: t.length, summary: `第${i + 1}场`, createdAt: now })),
  characters: [], hooks: [], relations: [], nextHookId: 1,
  facts: [{ text: '林晚把铜纽扣缝进了红色雨靴', scene: 1 }, { text: '车票上写着门牌号七十三', scene: 2 }],
};
await writeFile(book.statePath, JSON.stringify(state));
const st = await book.state();
const mem = await Memory.load(book, st, { passages: true, passagesBefore: 3 });
for (const [q, needle] of [['林晚找到了那枚铜纽扣', '铜纽扣'], ['车票上的门牌号七十三', '七十三']] as const) {
  const r = pick(mem.passages, { max: 800, query: mem.plotQuery(mem.query([{ text: q, weight: 1 }])), fill: false, minRelative: 0.35, display: 'oldest' });
  for (let i = 0; i < r.picks.length; i++) {
    const c = mem.passages.items.find(x => x.key === r.picks[i]!.key)!;
    console.log(q, r.picks[i], 'chunkLen', c.text.length, 'lineHasNeedle', r.lines[i]!.includes(needle), 'chunkHasNeedle', c.text.includes(needle));
  }
}
await rm(dir, { recursive: true, force: true });
