// D：项目自带的 200 场合成书（test/helpers/longbook.ts，recall-check 用的那本），10 条细节原本既在正文里、也写成了事实。
// 这里把这 10 条事实从状态里删掉（模拟提取没记下），再看写作那一步的原文段能不能找回细节：filter / none / loose。
// 规划按 recall-check 的假规划：目标 = 方向，情节点 = [方向, “她把东西收好”]，结尾 “她关了灯”。
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NEEDLES, longBook } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/helpers/longbook.ts';
import { namesIn } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { writeMemory, writeQueryParts, pickPassages, looseQuery, buildQuery } from './common.mts';

const book = await longBook(await mkdtemp(join(tmpdir(), 'mem-detail-long-')), 200);
for (const drop of [false, true]) {
  const state = await book.state();
  if (drop) {
    const facts = new Set(NEEDLES.map((n) => n.fact));
    state.facts = state.facts.filter((f) => !facts.has(f.text));
    await writeFile(book.statePath, JSON.stringify(state, null, 2) + '\n');
  }
  const mem = await writeMemory(book, state);
  const tally: Record<string, number> = {};
  for (const n of NEEDLES) {
    for (const kind of ['lexical', 'paraphrase'] as const) {
      const direction = n[kind];
      const plan = { goal: direction, beats: [direction, '她把东西收好'], ending: '她关了灯', characters: namesIn(state, direction), advanceHooks: [] };
      const { parts, recentTail } = await writeQueryParts(book, state, plan, direction);
      const full = buildQuery(parts);
      const marks: string[] = [];
      for (const [qn, q] of Object.entries({ filter: mem.plotQuery(full), none: full, loose: looseQuery(mem, parts, recentTail) })) {
        const ok = pickPassages(mem, q).lines.some((l) => l.includes(n.passage.slice(0, 12)));
        tally[`${kind}-${qn}`] = (tally[`${kind}-${qn}`] ?? 0) + (ok ? 1 : 0);
        marks.push(`${qn}:${ok ? '是' : '否'}`);
      }
      if (drop) console.log(`  第 ${n.scene} 场 ${kind === 'lexical' ? '重合' : '换说法'}「${direction}」 ${marks.join(' ')}`);
    }
  }
  console.log(`${drop ? '删掉 10 条事实后' : '原样（细节也是事实）'}：原文段找回细节（每格 10 条里）`, JSON.stringify(tally));
}
