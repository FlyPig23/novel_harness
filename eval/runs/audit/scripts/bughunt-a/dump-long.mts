/** 把 eval 里最长的一本书（36 场）复制到临时目录，用假模型写一场，看各步骤的提示词。只读 eval，不改项目。 */
import { cp, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Book } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { fakeLlm, plan, extract, noIssues, clean } from './lib.mts';

const src = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs/pullback-focus-v3/book';
const dir = await mkdtemp(join(tmpdir(), 'nh-bughunt-'));
await cp(src, dir, { recursive: true });
const book = new Book(dir);
const st = await book.state();
console.log('场', st.scenes.length, '人物', st.characters.length, '悬念', st.hooks.length, '事实', st.facts.length);
const { llm } = fakeLlm([JSON.stringify({ ...plan, characters: ['林晚', '周叙'], advanceHooks: [] }), clean, noIssues, JSON.stringify(extract)]);
const report = await writeNextScene(book, llm, { sceneChars: 800, direction: process.argv[2] ?? '' });
for (const c of llm.calls) { console.log(`\n\n=================== ${c.step}（${c.prompt.length} 字）`); console.log(c.prompt); }
console.log(report.attempts);
