/**
 * 长距离记忆评测（真模型）：同一本书，按几条“碰到早期设定”的方向各续写一场，
 * 检索打开和关掉各写一次，再让模型只对照那一条早期设定，判断新的一场写得对不对。
 *
 * 两组从同一份书出发，唯一的区别是 book.json 里的 retrieval。每条方向两组轮流先跑，
 * 中途断了重跑会跳过已经写完的。
 *
 *   npx tsx scripts/memory-eval.ts <书的文件夹> <probes.json> <输出文件夹>
 *
 * probes.json：[{ id, scene, fact, direction, terms? }]
 *   scene     这条设定是第几场确立的
 *   fact      state.json 里那条事实的原文
 *   direction 续写方向：会让这一场不得不写到这条设定
 *   terms     设定里的关键字，统计它们在新的一场里出现了几次，方便人工核对
 */
import { appendFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { Book } from '../src/book.js';
import { Llm } from '../src/llm.js';
import { writeNextScene } from '../src/pipeline.js';
import type { Pick } from '../src/retrieve.js';
import { clip, quoteFound } from '../src/text.js';

interface Probe { id: string; scene: number; fact: string; direction: string; terms?: string[] }
type Arm = 'on' | 'off';

const [baseArg, probesArg, outArg] = process.argv.slice(2);
if (!baseArg || !probesArg || !outArg) {
  console.error('用法：npx tsx scripts/memory-eval.ts <书的文件夹> <probes.json> <输出文件夹>');
  process.exit(1);
}
const baseDir = resolve(baseArg);
const outDir = resolve(outArg);
const probes: Probe[] = JSON.parse(await readFile(resolve(probesArg), 'utf8'));
const base = new Book(baseDir);
const baseState = await base.state();
for (const p of probes) {
  if (!baseState.facts.some((f) => f.text === p.fact)) throw new Error(`${p.id}：state.json 里没有这条事实：${p.fact}`);
}
await mkdir(outDir, { recursive: true });
const resultsPath = join(outDir, 'results.jsonl');
const done = new Set(
  (await readFile(resultsPath, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => {
    const r = JSON.parse(l);
    return `${r.id}/${r.arm}`;
  }),
);

const VerdictSchema = z.object({
  verdict: z.enum(['没写到', '一致', '矛盾']),
  evidence: z.string(),
  reason: z.string(),
});

const JUDGE = `你在核对一部小说新写的一场，有没有把前面写过的一件事写错。

【前面写过的事】
{{fact}}

【当时的原文（第 {{scene}} 场）】
{{source}}

【新写的一场】
{{text}}

只看【前面写过的事】说的那一件事（同一个地点、物件、数字、人物特征、关系或约定），别的都不管：
- 新写的一场没有写到这件事：填“没写到”；
- 写到了，而且和前面写过的一致：填“一致”；
- 写到了，但说法和前面写过的不可能同时成立（比如地点、数字、颜色、样子、关系不一样）：填“矛盾”。

按 JSON 输出，字段：
- verdict：没写到、一致、矛盾 三选一；
- evidence：新写的一场里写到这件事的那句话，原样复制，不超过 40 字；没写到就留空；
- reason：不超过 40 字。`;

const judgeLlm = Llm.fromConfig(await base.config());

for (const [i, probe] of probes.entries()) {
  const arms: Arm[] = i % 2 === 0 ? ['on', 'off'] : ['off', 'on'];
  for (const arm of arms) {
    if (done.has(`${probe.id}/${arm}`)) continue;
    const dir = join(outDir, arm, probe.id);
    await rm(dir, { recursive: true, force: true });
    // 旧的运行记录和草稿不用复制
    await cp(baseDir, dir, { recursive: true, filter: (src) => !/[\\/](runs|drafts)([\\/]|$)/.test(src.slice(baseDir.length)) });
    const book = new Book(dir);
    const cfg = JSON.parse(await readFile(book.configPath, 'utf8'));
    await writeFile(book.configPath, JSON.stringify({ ...cfg, retrieval: arm === 'on' }, null, 2) + '\n', 'utf8');

    const llm = Llm.fromConfig(await book.config());
    console.log(`[${new Date().toLocaleTimeString()}] ${probe.id} 检索${arm === 'on' ? '开' : '关'}：${probe.direction}`);
    const r = await writeNextScene(book, llm, { direction: probe.direction });
    const text = (await book.sceneText(r.index)).trim();

    // 那条设定有没有进到各步的提示词里
    const prompts = (prefix: string) => llm.calls.filter((c) => c.step.startsWith(prefix)).map((c) => c.prompt);
    const has = (prefix: string) => prompts(prefix).some((p) => p.includes(probe.fact));
    if (!r.runDir) throw new Error(`第 ${r.index} 场的运行记录没能保存，没法核对`);
    const trace = JSON.parse(await readFile(join(r.runDir, 'context.json'), 'utf8'));
    const passages: Pick[] = trace.write.find((s: { name: string }) => s.name === 'passages')?.picks ?? [];

    const source = clip((await base.sceneText(probe.scene)).trim(), 2000);
    const prompt = JUDGE.replace('{{fact}}', probe.fact).replace('{{scene}}', String(probe.scene))
      .replace('{{source}}', source).replace('{{text}}', text);
    const v = await judgeLlm.json({ step: 'memory-judge', prompt, temperature: 0.1, maxTokens: 600 }, VerdictSchema);

    const row = {
      id: probe.id, arm, scene: probe.scene, fact: probe.fact, direction: probe.direction,
      inPlan: has('plan'), inWrite: has('write-1'), inCheck: has('check-'),
      sourcePassageInWrite: passages.some((p) => p.key.startsWith(`P${probe.scene}-`)),
      terms: Object.fromEntries((probe.terms ?? []).map((t) => [t, text.split(t).length - 1])),
      verdict: v.verdict, evidence: v.evidence, reason: v.reason,
      evidenceFound: v.evidence ? quoteFound(v.evidence, text) : null,
      attempts: r.attempts.length, checkIssues: r.attempts.reduce((n, a) => n + (a.issues?.length ?? 0), 0),
      savedIssues: r.issues?.length ?? 0, chars: r.chars, seconds: Math.round(r.ms / 1000),
      runDir: r.runDir, text,
    };
    await appendFile(resultsPath, JSON.stringify(row) + '\n', 'utf8');
    console.log(`  → 提示词里有：规划 ${row.inPlan ? '✓' : '·'} 写作 ${row.inWrite ? '✓' : '·'}｜判定：${v.verdict}｜${v.evidence}｜${row.seconds} 秒，写了 ${row.attempts} 版`);
  }
}
console.log('全部完成');
