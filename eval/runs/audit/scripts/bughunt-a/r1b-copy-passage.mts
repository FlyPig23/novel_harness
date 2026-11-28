/**
 * R1b：照抄提示词里【较早场次里相关的原文】也查不出来（那一场在最后 8000 字之外）。
 * 第 2 场用 test/fixtures/clean.txt，之后是 12 场不相干的正文；模型把第 2 场原样又写了一遍。
 */
import { writeFile } from 'node:fs/promises';
import { fakeLlm, longBook, plan, extract, noIssues, clean, filler } from './lib.mts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';

const book = await longBook(14, {}, (i) => (i === 2 ? clean : filler(i, 1200)));
const st = await book.state();
st.scenes[1]!.summary = '林晚翻出林晓的旧日记，第一页写着去灯塔找我。';
await writeFile(book.statePath, JSON.stringify(st), 'utf8');

const { llm } = fakeLlm([JSON.stringify(plan), clean, noIssues, JSON.stringify(extract)]);
const report = await writeNextScene(book, llm, { sceneChars: 500 });
const prompt = llm.calls.find((c) => c.step === 'write-1')!.prompt;
const from = prompt.indexOf('【较早场次里相关的原文');
const passages = prompt.slice(from, prompt.indexOf('【最近的原文】', from));
console.log('写作提示词里的这一段（共', passages.trim().length, '字）：');
console.log(passages.trim().split('\n').map((l) => l.slice(0, 50)).join('\n'));
console.log('各版：', report.attempts.map((a) => ({ attempt: a.attempt, overlapPrev: a.overlapPrev, copyChars: a.copyChars, problems: a.problems })));
console.log('保存的是第', report.chosenAttempt, '版，和第 2 场一字不差：', (await book.sceneText(15)) === (await book.sceneText(2)));
