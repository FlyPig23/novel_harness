// A 的补充：同样 8 条探针，(1) 用现在的 sanitizePlan 重新清理规划（悬念编号换成文字）后的查询；
// (2) 不过滤时去掉“H4”这个片段（第 4 场正文里漏出了“H4”，不过滤时会靠它匹配）；(3) 原文段上限 1600 字；
// (4) 实际选中的原文段里，来自第 10 场以后的有几段（被最近几场的词拉走的名额）。
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { sanitizePlan } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { ROOT, copyBook, writeMemory, writeQueryParts, pickPassages, buildQuery } from './common.mts';

const ML = join(ROOT, 'eval/runs/memory-long');
const NEEDLES: Record<string, string[]> = { p1: ['礁石平台'], p2: ['十月十七'], p3: ['X'], p4: ['长柄'], p5: ['荧光蓝'], p6: ['棉线'], p7: ['警靴'], p8: ['17'] };
const probes = JSON.parse(await readFile(join(ML, 'probes.json'), 'utf8')) as { id: string; direction: string }[];
const book = await copyBook(join(ML, 'base'));
const state = await book.state();
const mem = await writeMemory(book, state);
const has = (s: string, ns: string[]) => ns.some((n) => s.includes(n));
const sc = (k: string) => Number(k.slice(1).split('-')[0]);
let late = 0, slots = 0;
const tally: Record<string, number> = {};
for (const p of probes) {
  const runRoot = join(ML, 'probes/on', p.id, 'runs');
  const run = join(runRoot, (await readdir(runRoot)).find((d) => d.includes('scene'))!);
  const ctx = JSON.parse(await readFile(join(run, 'context.json'), 'utf8'));
  const recorded: string[] = ctx.write.find((s: any) => s.name === 'passages').picks.map((x: any) => x.key);
  late += recorded.filter((k) => sc(k) >= 10).length; slots += recorded.length;
  const raw = JSON.parse(await readFile(join(run, 'plan-raw.json'), 'utf8'));
  const report = JSON.parse(await readFile(join(run, 'report.json'), 'utf8'));
  const cur = sanitizePlan(raw, state).plan;
  const out: string[] = [];
  for (const [name, plan] of [['当时的规划', report.plan], ['现在的清理', cur]] as const) {
    const { parts } = await writeQueryParts(book, state, plan, p.direction);
    const full = buildQuery(parts);
    const noH = new Map([...full].filter(([g]) => !/^[H\d]/.test(g) || !/H\d|\dH/.test(g) && !/^H/.test(g)));
    for (const [qn, q, max] of [['filter', mem.plotQuery(full), 800], ['filter1600', mem.plotQuery(full), 1600], ['none', full, 800], ['none-noH', noH, 800]] as const) {
      const r = pickPassages(mem, q as Map<string, number>, max as number);
      const ok = r.lines.some((l) => has(l, NEEDLES[p.id]!));
      const k = `${name}-${qn}`;
      tally[k] = (tally[k] ?? 0) + (ok ? 1 : 0);
      out.push(`${k}:${ok ? '是' : '否'}`);
    }
  }
  console.log(p.id, `记录选中 ${recorded.join(' ')}（第 10 场以后 ${recorded.filter((k) => sc(k) >= 10).length}/${recorded.length}）`, out.join('  '));
}
console.log(`\n写作提示里实际选中的原文段：${slots} 段，其中来自第 10 场以后 ${late} 段`);
console.log('细节段落进了写作提示（8 条里）：', JSON.stringify(tally));
