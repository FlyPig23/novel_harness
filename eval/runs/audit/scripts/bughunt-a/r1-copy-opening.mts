/**
 * R1：书一长，照抄提示词里的【开头片段】查不出来。
 * 查重只对照最后 8000 字（pipeline.ts: previousForRepetition = book.recentText(state, 8000)），
 * 但写作提示词固定附上全书开头 600 字，还附上检索出来的旧场次原文——这些都在 8000 字窗口之外。
 */
import { fakeLlm, longBook, plan, extract, noIssues, opening } from './lib.mts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';

for (const n of [1, 12]) {
  const book = await longBook(n);
  // 模型把开头原样又写了一遍（小模型常见的“从头再来”）
  const { llm, faux } = fakeLlm([JSON.stringify(plan), opening, ...(n === 1 ? [opening, opening] : []), noIssues, JSON.stringify(extract)]);
  const report = await writeNextScene(book, llm, { sceneChars: 500 });
  const write1 = llm.calls.find((c) => c.step === 'write-1')!.prompt;
  console.log(`--- 全书 ${n} 场`);
  console.log('写作提示词里有开头片段：', write1.includes('林晚把伞靠在门边的时候'));
  console.log('各版：', report.attempts.map((a) => ({ attempt: a.attempt, overlapPrev: a.overlapPrev, copyChars: a.copyChars, problems: a.problems })));
  console.log('保存的是第', report.chosenAttempt, '版；保存的正文就是开头原文：', (await book.sceneText(n + 1)).trim() === opening.trim().split('\n').filter(Boolean).join('\n'));
  console.log('没用完的假回复：', faux.getPendingResponseCount());
}
