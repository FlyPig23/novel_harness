// B：没进人物/悬念/事实/摘要的细节（只在原文里），作者给的方向提到那件东西、不说答案。
// 没有真模型的规划，用两种代替：V1 规划 = 方向本身；V2 规划 = 方向 + 这本书最后一场的真实规划（模拟规划里带着最近几场的内容）。
// 三种查询：filter（现在的做法）、none（不过滤）、loose（只过滤最近原文结尾）。另看把原文段的上限从 800 放到 1600。
// 再模拟检查那一步：新的一场 = 书的最后一场原文 + 一句写错这条细节的话，查询 = 这一场 + 规划（= 方向）。
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { bigrams, namesIn } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { ROOT, copyBook, writeMemory, writeQueryParts, pickPassages, rankOf, looseQuery, buildQuery } from './common.mts';

type P = { id: string; passage: string; detail: string; needles: string[]; direction: string; wrong: string };
const cfg = JSON.parse(await readFile(new URL('./extra-probes.json', import.meta.url), 'utf8')) as Record<string, { pov: string[]; probes: P[] }>;
const has = (s: string, ns: string[]) => ns.some((n) => s.includes(n));
const table: string[] = [];
const tally: Record<string, number> = {};
const bump = (k: string, v: boolean) => { tally[k] = (tally[k] ?? 0) + (v ? 1 : 0); };
let total = 0;

for (const [rel, { pov, probes }] of Object.entries(cfg)) {
  const src = join(ROOT, rel);
  const book = await copyBook(src);
  const state = await book.state();
  const mem = await writeMemory(book, state);
  const runs = (await readdir(join(src, 'runs'))).filter((d) => d.includes('scene')).sort();
  const lastPlan = JSON.parse(await readFile(join(src, 'runs', runs.at(-1)!, 'report.json'), 'utf8')).plan;
  const noise = [lastPlan.goal, ...lastPlan.beats, lastPlan.ending].join('\n');
  const lastScene = (await book.sceneText(state.scenes.at(-1)!.index)).trim();
  const memText = [
    ...state.facts.map((f) => f.text + (f.evidence ?? '')), ...state.scenes.map((s) => s.summary),
    ...state.hooks.map((h) => h.text + (h.evidence ?? '')), ...state.characters.map((c) => c.traits + c.status),
  ].join('\n');
  console.log(`\n# ${rel}：${state.scenes.length} 场，可检索段落 ${mem.passages.items.length}（到 ${mem.passages.items.at(-1)?.key}），最后一场规划 ${noise.length} 字`);
  for (const p of probes) {
    total++;
    const item = mem.passages.items.find((c) => c.key === p.passage);
    if (!item || !has(item.text, p.needles)) throw new Error(`${p.id}: 段落 ${p.passage} 不含细节`);
    const detailKeys = mem.passages.items.filter((c) => has(c.text, p.needles)).map((c) => c.key);
    const inMemory = has(memText, p.needles);
    const dirGrams = [...new Set(bigrams(p.direction))];
    const kept = dirGrams.filter((g) => mem.plotTerms.has(g));
    const dropped = dirGrams.filter((g) => !mem.plotTerms.has(g));
    const chars = [...new Set([...pov, ...namesIn(state, p.direction)])];
    const res: Record<string, { hit: boolean; inLine: boolean; rank: number; rel: number; keys: string[]; terms: string[] }> = {};
    for (const [vname, planText] of [['V1', p.direction], ['V2', `${p.direction}\n${noise}`]] as const) {
      const plan = { goal: planText, beats: [], ending: '', characters: chars, advanceHooks: [] };
      const { parts, recentTail } = await writeQueryParts(book, state, plan, p.direction);
      const full = buildQuery(parts);
      const qs = { filter: mem.plotQuery(full), none: full, loose: looseQuery(mem, parts, recentTail) };
      for (const [qname, q] of Object.entries(qs)) {
        for (const max of [800, 1600]) {
          if (max === 1600 && qname === 'loose') continue;
          const r = pickPassages(mem, q, max);
          const keys = r.picks.map((x) => x.key);
          const best = rankOf(mem.passages, q, detailKeys).sort((a, b) => a.rank - b.rank)[0]!;
          const k = `${vname}-${qname}-${max}`;
          res[k] = { hit: keys.some((x) => detailKeys.includes(x)), inLine: r.lines.some((l) => has(l, p.needles)), rank: best.rank, rel: best.rel, keys, terms: best.terms };
          bump(k, res[k].inLine);
        }
      }
    }
    // 检查那一步
    const scene = `${lastScene}\n${p.wrong}`;
    const cq = buildQuery([{ text: scene, weight: 1 }, { text: p.direction, weight: 1 }]);
    const chk: Record<string, boolean> = {};
    for (const [qname, q] of Object.entries({ filter: mem.plotQuery(cq), none: cq })) {
      const r = pickPassages(mem, q);
      chk[qname] = r.lines.some((l) => has(l, p.needles));
      bump(`check-${qname}`, chk[qname]);
    }
    const wrongGrams = [...new Set(bigrams(p.wrong))];
    console.log(`\n## ${p.id} ${p.detail}（${p.passage}；含细节的段落 ${detailKeys.join(' ')}；资料里有细节词：${inMemory}）`);
    console.log(`  方向：${p.direction}`);
    console.log(`  方向里留下的情节词 ${kept.length}/${dirGrams.length}：${kept.join(' ')}；被滤掉的：${dropped.join(' ')}`);
    for (const [k, v] of Object.entries(res)) console.log(`  ${k.padEnd(16)} 选中含细节段落 ${v.inLine ? '是' : '否'}  最好名次 ${v.rank} 相对分 ${v.rel} 片段 ${v.terms.join('/')}  选中 ${v.keys.join(' ')}`);
    console.log(`  检查（最后一场 + “${p.wrong}”）：filter ${chk.filter ? '是' : '否'} / none ${chk.none ? '是' : '否'}；错句里的情节词 ${wrongGrams.filter((g) => mem.plotTerms.has(g)).join(' ') || '无'}`);
    const f = (k: string) => `${res[k]!.inLine ? '是' : '否'}(#${res[k]!.rank})`;
    table.push(`| ${p.id} | ${p.detail} | ${f('V1-filter-800')} | ${f('V1-none-800')} | ${f('V1-loose-800')} | ${f('V2-filter-800')} | ${f('V2-none-800')} | ${f('V2-loose-800')} | ${f('V2-filter-1600')} | ${chk.filter ? '是' : '否'} / ${chk.none ? '是' : '否'} |`);
  }
}
console.log('\n| 探针 | 细节 | V1 filter | V1 none | V1 loose | V2 filter | V2 none | V2 loose | V2 filter 1600 字 | 检查 filter / none |');
console.log('|---|---|---|---|---|---|---|---|---|---|');
for (const r of table) console.log(r);
console.log(`\n合计（共 ${total} 条，细节进了提示词的条数）：`);
for (const [k, v] of Object.entries(tally)) console.log(`  ${k}: ${v}/${total}`);
