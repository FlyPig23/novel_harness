import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/';
const { Book } = await import(P + 'book.ts');
const { Memory, recentStart } = await import(P + 'retrieve.ts');
const { LIMITS } = await import(P + 'context.ts');
const { tailParagraphs, countChars, clip } = await import(P + 'text.ts');

const FILL = '雨水沿着屋檐落下她站在窗边看着远处的灯塔心里想着那些年发生过的事情风很冷街上没有行人只有路灯在湿漉漉的地面上投下昏黄的光';
function para(scene: number, k: number, len: number) {
  const tag = `标记${scene}号${k}段`;
  let body = tag;
  let i = (scene * 7 + k * 3) % FILL.length;
  while (body.length < len - 1) { body += FILL[i % FILL.length]; i++; }
  return body + '。';
}
function sceneText(scene: number, chars: number, rnd: () => number) {
  const ps: string[] = []; let n = 0; let k = 1;
  while (n < chars) { const len = Math.min(30 + Math.floor(rnd() * 50), chars - n); if (len < 5) break; ps.push(para(scene, k++, len)); n += len; }
  return ps.join('\n');
}
function mulberry(a: number) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

async function run(lengths: number[], seed: number, verbose = false) {
  const rnd = mulberry(seed);
  const dir = await mkdtemp(join(tmpdir(), 'nh-c8-'));
  try {
    const book = await Book.create(dir, '测试');
    const state: any = { version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 };
    const texts: string[] = [];
    for (let i = 0; i < lengths.length; i++) {
      const t = sceneText(i + 1, lengths[i]!, rnd);
      texts.push(t);
      state.scenes.push({ index: i + 1, source: 'generated', chars: countChars(t), summary: `第${i + 1}场摘要`, createdAt: '2026-11-23T00:00:00Z' });
      await book.commit(t, structuredClone(state));
    }
    const st = await book.state();
    const cfg = await book.config();
    const recent = await book.recentText(st, LIMITS.recent * 2);
    const used = tailParagraphs(recent, Math.min(cfg.recentChars, LIMITS.recent));
    const rs = recentStart(st, Math.min(cfg.recentChars, LIMITS.recent));
    const mem = await Memory.load(book, st, { passages: true, passagesBefore: rs });
    const idx = mem.passages.items.map((c: any) => c.text).join('\n');
    let lost = 0; let lostChars = 0; const lostScenes = new Set<number>();
    for (let i = 0; i < texts.length; i++) {
      for (const p of texts[i]!.split('\n')) {
        const tag = p.slice(0, p.indexOf('段') + 1);
        if (!used.includes(tag) && !idx.includes(tag)) { lost++; lostChars += p.length; lostScenes.add(i + 1); }
      }
    }
    if (verbose) {
      console.log('lengths', lengths.join(','), 'recentStart', rs, 'usedRecent chars', used.length);
      for (let i = Math.max(0, texts.length - 4); i < texts.length; i++) {
        const ps = texts[i]!.split('\n');
        const inW = ps.filter((p) => used.includes(p.slice(0, p.indexOf('段') + 1))).length;
        const inI = ps.filter((p) => idx.includes(p.slice(0, p.indexOf('段') + 1))).length;
        console.log(`  scene ${i + 1}: ${countChars(texts[i]!)} chars, ${ps.length} paras, in window ${inW}, in index ${inI}`);
      }
      console.log('  lost paragraphs', lost, 'lost chars', lostChars, 'scenes', [...lostScenes]);
    }
    return { lostChars, rs, n: lengths.length };
  } finally { await rm(dir, { recursive: true, force: true }); }
}

// Claim scenario
await run(Array(12).fill(1070), 1, true);
// Exactly-target scenes
await run(Array(12).fill(1200), 2, true);
// Default target 1200 with spread +-25%
const r = mulberry(99);
const res: number[] = [];
for (let t = 0; t < 200; t++) {
  const L = Array.from({ length: 12 }, () => Math.round(900 + r() * 600));
  res.push((await run(L, t)).lostChars);
}
res.sort((a, b) => a - b);
const mean = res.reduce((a, b) => a + b, 0) / res.length;
console.log('random 900-1500: mean lost', mean.toFixed(0), 'median', res[100], 'p90', res[180], 'zero-lost share', res.filter((x) => x === 0).length / res.length);
const res2: number[] = [];
for (let t = 0; t < 200; t++) {
  const L = Array.from({ length: 12 }, () => Math.round(600 + r() * 400));
  res2.push((await run(L, 1000 + t)).lostChars);
}
res2.sort((a, b) => a - b);
console.log('random 600-1000 (800 target): mean lost', (res2.reduce((a, b) => a + b, 0) / res2.length).toFixed(0), 'median', res2[100], 'p90', res2[180]);
