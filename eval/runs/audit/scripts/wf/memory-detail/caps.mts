// C：其他限制细节的地方——事实/摘要的上限、原文段被截到 200 字、提取的密度。
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chunkParagraphs } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { ROOT, copyBook } from './common.mts';

for (const rel of ['eval/runs/memory-long/base', 'eval/runs/address-rerun/with-check']) {
  const book = await copyBook(join(ROOT, rel));
  const state = await book.state();
  let n = 0, over = 0, lost = 0, totalChars = 0, prose = 0;
  for (const s of state.scenes) {
    const t = (await book.sceneText(s.index)).trim();
    prose += t.length;
    for (const c of chunkParagraphs(t)) { n++; totalChars += c.length; if (c.length > 200) { over++; lost += c.length - 200; } }
  }
  const factChars = state.facts.reduce((a, f) => a + f.text.length, 0);
  const sumChars = state.scenes.reduce((a, s) => a + s.summary.length, 0);
  console.log(`# ${rel}：${state.scenes.length} 场，正文 ${prose} 字；事实 ${state.facts.length} 条 ${factChars} 字（平均每场 ${(state.facts.length / state.scenes.length).toFixed(1)} 条、${Math.round(factChars / state.scenes.length)} 字）；摘要合计 ${sumChars} 字；事实+摘要占正文 ${Math.round((factChars + sumChars) / prose * 100)}%`);
  console.log(`  全书切成 ${n} 段，超过 200 字、放进提示词时会被截断的 ${over} 段（${Math.round(over / n * 100)}%），截掉 ${lost} 字（占段落总字数 ${Math.round(lost / totalChars * 100)}%）`);
}

// memory-long 检索打开那 8 场：写作提示里事实、摘要、原文三段实际放了多少
const ML = join(ROOT, 'eval/runs/memory-long/probes/on');
for (const p of (await readdir(ML)).sort()) {
  const runRoot = join(ML, p, 'runs');
  const run = join(runRoot, (await readdir(runRoot)).find((d) => d.includes('scene'))!);
  const ctx = JSON.parse(await readFile(join(run, 'context.json'), 'utf8'));
  const sec = (name: string) => ctx.write.find((s: any) => s.name === name);
  const f = sec('facts'), s = sec('summaries'), ps = sec('passages');
  const sumScenes = s.picks.map((x: any) => Number(x.key.slice(1)));
  const missing = Array.from({ length: 22 }, (_, i) => i + 1).filter((i) => !sumScenes.includes(i));
  console.log(`${p} 写作：事实 ${f.picks.length}/77 条 ${f.usedChars}/${f.originalChars} 字（最新 ${f.picks.filter((x: any) => x.why === 'newest').length}、有关 ${f.picks.filter((x: any) => x.why === 'relevant').length}、补满 ${f.picks.filter((x: any) => x.why === 'fill').length}）；摘要 ${s.picks.length}/22 场，没放的第 ${missing.join('、')} 场；原文 ${ps.picks.length} 段 ${ps.usedChars} 字`);
}
