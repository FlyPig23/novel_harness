/**
 * 命令行的数字参数不校验：-k 不是数字时一场不写、退出码 0；-n 不是数字时 NaN 直接进了提示词，字数下限检查和 maxTokens 也跟着失效。
 * -k 用真的 cli.ts 跑（循环一次都不进，不会调用模型）；-n 用假模型按 cli.ts:110 传的值（Number('一千二')）调 writeNextScene。
 * 运行：cd <项目根目录> && npx tsx <本文件>
 */
import { spawnSync } from 'node:child_process';
import { ROOT, fake, sceneN, seededBook, snapshot } from './lib.mts';
const { writeNextScene } = await import(`${ROOT}/src/pipeline.ts`);

const book = await seededBook();
const r = spawnSync(`${ROOT}/node_modules/.bin/tsx`, [`${ROOT}/src/cli.ts`, 'next', book.dir, '-k', '3场'], { cwd: ROOT, encoding: 'utf8' });
console.log(`nh next <书> -k 3场 → 退出码 ${r.status}，stdout ${JSON.stringify(r.stdout)}，stderr ${JSON.stringify(r.stderr)}`);
console.log('之后', await snapshot(book));

const llm = fake(sceneN(1));
const rep = await writeNextScene(book, llm, { sceneChars: Number('一千二') });
const planPrompt: string = llm.calls[0].prompt;
console.log(`\n-n 一千二 → sceneChars=${Number('一千二')}：第 ${rep.index} 场照样保存（${rep.chars} 字）；规划提示词里的字数：${planPrompt.match(/.{0,12}NaN.{0,6}/)?.[0]}`);
