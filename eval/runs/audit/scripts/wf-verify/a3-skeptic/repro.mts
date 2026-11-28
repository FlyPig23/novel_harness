/**
 * R4：leakedNotes 用 /前文|上文/ 做子串匹配，正常的句子（“纸上文字”“桌上文件”“之前文件”）被当成漏出的写作资料。
 */
import { leakedNotes } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { fakeLlm, longBook, plan, extract, clean } from '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/bughunt-a/lib.mts';

for (const t of [
  '信纸上文字已经洇开，只剩下半个“塔”字。',
  '桌上文件散了一地，她一张张捡起来。',
  '周叙把之前文件袋里的照片倒在桌上。',
  '皇上文武双全。',
  '目前文物局还没有答复。',
  '他晚上文思泉涌，写到天亮。',
  '她在实验室里量了一杯 H2O。',
  '那年 H7N9 闹得很凶。',
]) console.log(JSON.stringify(leakedNotes(t).map((l) => `${l.kind}:${l.snippet}`)), '←', t);

// 后果：正常的一版因为“纸上文字”被判成漏了写作资料（+3 分），排在两处矛盾的版本后面
const fine = clean.replace('她转身回到客厅。', '她转身回到客厅。信纸上文字已经洇开，只剩下半个“塔”字。');
const wrongBoth = clean.replace('思绪飘回了十二年前。', '思绪飘回了十年前。').replace('她转身回到客厅。', '她转身回到客厅。周叙上周还来家里吃过饭，碗还没洗。');
const yearsIssue = { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头说失踪了十二年', verdict: '矛盾' };
const dinnerIssue = { fact: '也是她发誓这辈子不会再联系的人', evidence: '周叙上周还来家里吃过饭', reason: '发誓不再联系却上周来吃饭', verdict: '矛盾' };
const book = await longBook(1, { maxRetries: 1 });
const { llm } = fakeLlm([JSON.stringify(plan), fine, wrongBoth, JSON.stringify({ checks: [yearsIssue, dinnerIssue] }), JSON.stringify(extract)]);
const steps: string[] = [];
const report = await writeNextScene(book, llm, { sceneChars: 500, onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });
console.log('调用：', llm.calls.map((c) => c.step).join(' '));
console.log('各版：', report.attempts.map((a) => `${a.attempt}: [${a.problems.join('；')}]`));
console.log('保存第', report.chosenAttempt, '版；保存的正文里有“十年前”：', (await book.sceneText(2)).includes('十年前'));
const retry = llm.calls.find((c) => c.step === 'write-2')!.prompt;
console.log('重写提示：', retry.slice(retry.indexOf('【上一版的问题】'), retry.indexOf('写作要求：')).trim());
