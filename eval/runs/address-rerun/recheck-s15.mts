// 从正文记那本第 15 场：保存的第 1 版没过代码检查、没查称呼和矛盾。按现在的代码，保存前会补查它。
// 这里用模型真的补查一次（标说话人、一致性检查各一次调用，不改书里的任何文件），再按写作时的打分算会保存哪一版。
// 在项目根目录运行：npx tsx eval/runs/address-rerun/recheck-s15.mts
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { addressCheck, buildFamily } from '../../../src/address.ts';
import { Book, StateSchema } from '../../../src/book.ts';
import { loadPrompt } from '../../../src/context.ts';
import { Llm } from '../../../src/llm.ts';
import { checkScene } from '../../../src/pipeline.ts';
import { authoredLines } from '../../../src/relations.ts';
import { namesIn } from '../../../src/retrieve.ts';
import { singleSpaced } from '../../../src/text.ts';

const dir = resolve('eval/runs/address-rerun/with-check');
const book = new Book(dir);
const cfg = await book.config();
const run = join(dir, 'runs', (await readdir(join(dir, 'runs'))).find((r) => r.endsWith('scene-0015'))!);
const rep = JSON.parse(await readFile(join(run, 'report.json'), 'utf8'));
const calls: { step: string; output: string }[] = JSON.parse(await readFile(join(run, 'calls.json'), 'utf8'));
const state = StateSchema.parse(JSON.parse(await readFile(book.historyPath(15), 'utf8')));
const text = singleSpaced(calls.find((c) => c.step === 'write-1')!.output);
const llm = Llm.fromConfig(cfg);

const info = buildFamily(state, authoredLines(await book.controlDoc('relations')));
const addr = await addressCheck(llm, await loadPrompt(book, 'speakers'), state, info, text, namesIn(state, text), 'speakers-1');
console.log(`查称呼：要问 ${addr.candidates.length} 处，叫错 ${addr.issues.length} 处${addr.error ? `（${addr.error}）` : ''}`);
for (const i of addr.issues) console.log(`  · ${i.claim}｜“${i.evidence}”`);
const plan = rep.plan;
const chk = await checkScene(book, llm, state, text, 'check-1', plan.characters, undefined, [plan.goal, ...plan.beats, plan.ending].join('\n'));
console.log(`一致性检查：矛盾 ${chk.counted.length} 处（另有 ${chk.dropped.length} 条没计入）`);
for (const i of chk.counted) console.log(`  · ${i.claim}｜“${i.evidence}”`);

// 写作时的打分：没过代码检查加 1，加上重复率；查过的每处问题再加 0.5
const base = (a: any) => (a.problems.some((p: string) => !/^(和前文矛盾|称呼不对)/.test(p)) ? 1 : 0) + a.selfRepeat + a.overlapPrev;
const scores = rep.attempts.map((a: any) => base(a) + 0.5 * (a.attempt === 1 ? addr.issues.length + chk.counted.length : a.issues.length));
rep.attempts.forEach((a: any, i: number) => console.log(`第 ${a.attempt} 版：${scores[i].toFixed(4)}`));
const best = scores.indexOf(Math.min(...scores)) + 1;
console.log(`当时保存第 ${rep.chosenAttempt} 版；补查以后保存第 ${best} 版`);
