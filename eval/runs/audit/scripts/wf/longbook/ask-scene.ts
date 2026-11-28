/** askBook with a question naming a scene number: the index is only in Candidate.line, not in the scored text. */
import { askBook } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/session.ts';
import { buildLongBook, StepLlm } from './mkbook.ts';
for (const N of [12, 300]) {
  const { book } = await buildLongBook(N, { seed: 11 });
  const k = Math.floor(N / 2);
  const llm = new StepLlm(() => '答');
  await askBook(book, llm as any, `第 ${k} 场发生了什么？`);
  const p = llm.calls[0]!.prompt;
  console.log(`N=${N}: ask "第 ${k} 场发生了什么？" -> summary line "第 ${k} 场：" in prompt: ${p.includes(`第 ${k} 场：`)}`);
}
