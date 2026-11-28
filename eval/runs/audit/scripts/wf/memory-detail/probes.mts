// A：memory-long 的 8 条探针。用当时写作那一步真正用的规划（probes/on/<p>/runs/*/report.json）重建写作查询，
// 看“含有这条细节的旧原文段落”在三种查询下能不能被挑进【较早场次里相关的原文】：
//   filter = 现在的做法（只留情节词）；none = 不过滤；loose = 只过滤“最近原文结尾”那一部分。
// 同时看事实、摘要两段有没有带上这条细节（这两段不过滤情节词）。
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pick } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { ROOT, copyBook, writeMemory, writeQueryParts, pickPassages, rankOf, looseQuery, buildQuery, LIMITS } from './common.mts';

const ML = join(ROOT, 'eval/runs/memory-long');
const NEEDLES: Record<string, string[]> = {
  p1: ['礁石平台'], p2: ['十月十七'], p3: ['X'], p4: ['长柄'], p5: ['荧光蓝'], p6: ['棉线'], p7: ['警靴'], p8: ['17'],
};
const probes = JSON.parse(await readFile(join(ML, 'probes.json'), 'utf8')) as { id: string; scene: number; fact: string; direction: string }[];
const book = await copyBook(join(ML, 'base'));
const state = await book.state();
const mem = await writeMemory(book, state);
const has = (s: string, ns: string[]) => ns.some((n) => s.includes(n));

const rows: string[] = [];
let reproOk = 0;
for (const p of probes) {
  const runRoot = join(ML, 'probes/on', p.id, 'runs');
  const run = join(runRoot, (await readdir(runRoot)).find((d) => d.includes('scene'))!);
  const report = JSON.parse(await readFile(join(run, 'report.json'), 'utf8'));
  const ctx = JSON.parse(await readFile(join(run, 'context.json'), 'utf8'));
  const recorded: string[] = ctx.write.find((s: any) => s.name === 'passages').picks.map((x: any) => x.key);
  const recordedFacts: string[] = ctx.write.find((s: any) => s.name === 'facts').picks.map((x: any) => x.key);
  const { parts, recentTail } = await writeQueryParts(book, state, report.plan, p.direction);
  const full = buildQuery(parts);
  const qs = { filter: mem.plotQuery(full), none: full, loose: looseQuery(mem, parts, recentTail) };
  const needles = NEEDLES[p.id]!;
  const detailKeys = mem.passages.items.filter((c) => has(c.text, needles)).map((c) => c.key);
  const out: Record<string, any> = {};
  for (const [name, q] of Object.entries(qs)) {
    const r = pickPassages(mem, q);
    const keys = r.picks.map((x) => x.key);
    const hit = keys.filter((k) => detailKeys.includes(k));
    // 选中的段落里，细节有没有在截断后的那一行里（line 截到 200 字）
    const inLine = r.lines.some((l) => has(l, needles));
    const best = rankOf(mem.passages, q, detailKeys).sort((a, b) => a.rank - b.rank)[0];
    out[name] = { keys, hit, inLine, best, qsize: q.size };
  }
  const same = JSON.stringify(out.filter.keys) === JSON.stringify(recorded);
  if (same) reproOk++;
  // 事实段：不过滤情节词
  const facts = pick(mem.facts, { max: LIMITS.facts, query: full, newestShare: 0.35 });
  const factIdx = state.facts.findIndex((f) => f.text === p.fact);
  const factPicked = facts.picks.some((x) => x.key === `F${factIdx}`);
  const factRecorded = recordedFacts.includes(`F${factIdx}`);
  const factLinesWithNeedle = facts.lines.filter((l) => has(l, needles)).length;
  const sums = pick(mem.summaries, { max: LIMITS.summaries, query: full, newestShare: 0.6, display: 'oldest' });
  const sumWithNeedle = sums.lines.filter((l) => has(l, needles)).map((l) => l.slice(0, 5)).join(',');
  // 规划文字里有没有细节（规划那一步拿到了事实时，规划常把细节写进去，写作查询就带上了它）
  const planHas = has([report.plan.goal, ...report.plan.beats, report.plan.ending].join('\n'), needles);
  console.log(`\n## ${p.id} 细节场次 ${p.scene}；含细节的段落 ${detailKeys.join(' ')}；重建与记录一致：${same}（记录 ${recorded.join(' ')}）`);
  console.log(`  规划里有细节词：${planHas}；事实原句（F${factIdx}）进写作提示：重建 ${factPicked} / 记录 ${factRecorded}；事实段里含细节词的行 ${factLinesWithNeedle}；摘要段里含细节词的：${sumWithNeedle || '无'}`);
  for (const [name, o] of Object.entries(out)) {
    console.log(`  ${name.padEnd(6)} 查询片段 ${String(o.qsize).padStart(3)}  选中 ${o.keys.join(' ')}  含细节的段落选中 ${o.hit.join(' ') || '无'}  细节在提示行里 ${o.inLine}  最好的含细节段落 ${o.best.key} 名次 ${o.best.rank}/${mem.passages.items.length} 相对分 ${o.best.rel} 主要片段 ${o.best.terms.join('/')}`);
  }
  rows.push(`| ${p.id} | ${p.scene} | ${factRecorded ? '是' : '否'} | ${out.filter.hit.length ? '是' : '否'}（${out.filter.best.key} #${out.filter.best.rank}, ${out.filter.best.rel}） | ${out.none.hit.length ? '是' : '否'}（${out.none.best.key} #${out.none.best.rank}, ${out.none.best.rel}） | ${out.loose.hit.length ? '是' : '否'}（${out.loose.best.key} #${out.loose.best.rank}, ${out.loose.best.rel}） |`);
}
console.log(`\n重建与记录一致的探针：${reproOk}/${probes.length}；可检索段落共 ${mem.passages.items.length} 段（第 1 场到第 ${mem.passages.items.at(-1)?.key} 之前）`);
console.log('\n| 探针 | 细节在第几场 | 事实原句进写作提示（记录） | filter 选中含细节段落（最好名次, 相对分） | none | loose |');
console.log('|---|---|---|---|---|---|');
for (const r of rows) console.log(r);
