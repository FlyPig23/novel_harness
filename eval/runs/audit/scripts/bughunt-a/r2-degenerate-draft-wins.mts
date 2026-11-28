/**
 * R2：打分没有“这一版根本不能用”的下限。
 *  (a) 三版都是空字符串 → 照样提交一场 0 字的正文。
 *  (b) 一版正常但带一处“写作资料”（+3 分），后两版是空的 / 复读的（约 +2 分）→ 保存空的 / 复读的那一版。
 */
import { fakeLlm, longBook, plan, extract, noIssues, clean } from './lib.mts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';

const show = async (label: string, drafts: string[], extra: string[] = [noIssues]) => {
  const book = await longBook(1);
  const { llm, faux } = fakeLlm([JSON.stringify(plan), ...drafts, ...extra, JSON.stringify(extract)]);
  const steps: string[] = [];
  const report = await writeNextScene(book, llm, { sceneChars: 500, onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });
  const saved = await book.sceneText(2);
  const st = await book.state();
  console.log(`--- ${label}`);
  console.log('调用：', llm.calls.map((c) => c.step).join(' '));
  console.log('各版：', report.attempts.map((a) => `${a.attempt}: ${a.chars}字 自重复${(a.selfRepeat * 100).toFixed(0)}% [${a.problems.join('；')}]`));
  console.log('保存第', report.chosenAttempt, '版，', JSON.stringify(saved.slice(0, 60)), `（${saved.trim().length} 字）`);
  console.log('state.scenes[1]：', JSON.stringify({ chars: st.scenes[1]!.chars, summary: st.scenes[1]!.summary }));
  console.log('没用完的假回复：', faux.getPendingResponseCount());
};

await show('(a) 三版都是空的', ['', '', '']);
const leaked = clean.replace('她转身回到客厅。', '她转身回到客厅。H1的谜团在此刻有了着落。');
await show('(b1) 第 1 版正常但漏了一处 H1，后两版是空的', [leaked, '', '']);
const looped = Array(8).fill('她推开门，冷风灌进来，走廊尽头的灯一闪一闪，像是有人在远处眨眼。').join('\n');
await show('(b2) 第 1 版正常但漏了一处 H1，后两版整段复读', [leaked, looped, looped]);

// (c) 不靠“漏写作资料”也会出：第 1 版是正常的新正文，被判 4 处矛盾（+2.0）；第 2 版九成是照抄上一场（1 + 重合率 ≈ 1.9）。
//     保存前补查照抄的那一版：它就是前文，当然查不出矛盾 → 保存照抄的那一版。
{
  const { opening } = await import('./lib.mts');
  const four = clean
    .replace('思绪飘回了十二年前。', '思绪飘回了十年前。')
    .replace('她转身回到客厅。', '她转身回到客厅。周叙上周还来家里吃过饭，碗还没洗。照片背面写着十月十八日，老地方。今天已经是十月十六日了。');
  const issues = [
    { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头说失踪了十二年', verdict: '矛盾' },
    { fact: '也是她发誓这辈子不会再联系的人', evidence: '周叙上周还来家里吃过饭', reason: '发誓不再联系却上周来吃饭', verdict: '矛盾' },
    { fact: '十月十七日，老地方', evidence: '照片背面写着十月十八日，老地方', reason: '照片上写的是十七日', verdict: '矛盾' },
    { fact: '今天是十月十五日', evidence: '今天已经是十月十六日了', reason: '开头说今天是十五日', verdict: '矛盾' },
  ];
  const mostlyCopy = `${opening.trim()}\n她把手机攥得更紧了些，指节发白，等着那头先开口。`;
  const book = await longBook(1, { maxRetries: 1 });
  const { llm, faux } = fakeLlm([JSON.stringify(plan), four, JSON.stringify({ checks: issues }), mostlyCopy, noIssues, JSON.stringify(extract)]);
  const report = await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('--- (c) 第 1 版 4 处矛盾，第 2 版九成照抄上一场');
  console.log('调用：', llm.calls.map((c) => c.step).join(' '));
  console.log('各版：', report.attempts.map((a) => `${a.attempt}: ${a.chars}字 和前文重合${(a.overlapPrev * 100).toFixed(0)}% [${a.problems.join('；')}]${a.checkedBeforeSave ? '（保存前补查过）' : ''}`));
  const s1 = (await book.sceneText(1)).trim(), s2 = (await book.sceneText(2)).trim();
  console.log('保存第', report.chosenAttempt, '版；第 2 场的前', s1.length, '字和第 1 场一字不差：', s2.startsWith(s1));
  console.log('没用完的假回复：', faux.getPendingResponseCount());
}
