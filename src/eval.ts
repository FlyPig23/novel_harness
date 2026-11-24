/**
 * 评测：同一个开头、同一个模型、同样的轮数和每轮字数，对比两组。
 *   baseline（直接续写）：每轮把全文加上续写要求发给模型。
 *   harness：走 writeNextScene 的完整流程（包括写作中的一致性检查，它只能看到从正文里提取出来的资料）。
 * 两组都不给作者意图和设定表；设定表只给裁判，用来找矛盾。
 * 每轮结果立刻追加到 <组>/rounds.jsonl，中断后用同样的命令可以接着跑。
 */
import { access, appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Book, DEFAULT_CONFIG, type Config } from './book.js';
import { fill, loadPrompt } from './context.js';
import { Llm, type CallRecord } from './llm.js';
import { JudgeSchema, countIssues, scoreScene, type Issue, type SceneScores } from './metrics.js';
import { importText, writeNextScene } from './pipeline.js';
import { countChars, singleSpaced } from './text.js';

export type Arm = 'baseline' | 'harness';
export const ARM_NAMES: Record<Arm, string> = { baseline: '直接续写', harness: 'harness' };

export interface RoundResult extends SceneScores {
  arm: Arm;
  round: number;
  calls: number;
  /** 这一轮所有调用的输入 / 输出 token 合计（输入含缓存命中的部分） */
  inputTokens: number;
  outputTokens: number;
  /** 这一轮里单次调用的最大输入：token 数和提示词字数 */
  maxCallTokens: number;
  maxPromptChars: number;
  ms: number;
  /** 裁判找到、且依据确实在正文里的问题 */
  issues: Issue[];
  /** 裁判列出、但没有计入的可疑之处数 */
  droppedIssues: number;
  /** 这一轮之后全书的字数 */
  bookChars: number;
  /** 这一轮正文的文件（相对评测文件夹） */
  sceneFile?: string;
  /** harness：这一轮写了哪几版，每版的代码检查问题和一致性检查计入的矛盾数（null 表示没做一致性检查） */
  drafts?: { attempt: number; problems: string[]; checkIssues: number | null }[];
  chosenAttempt?: number;
  /** harness 最终用的不是第一版时：裁判（用设定表）对第一版的检查结果，用来看重写有没有真的减少矛盾 */
  firstDraftIssues?: Issue[];
  firstDraftFile?: string;
}

/** 让裁判对照设定检查一段正文，只计入结论明确、引用都能核对上的矛盾。 */
async function judgeScene(judge: Llm, template: string, facts: string, scene: string, step: string) {
  const verdict = await judge.json(
    { step, prompt: fill(template, { facts: facts.trim(), scene }), temperature: 0.1, maxTokens: 1500 },
    JudgeSchema,
  );
  return countIssues(verdict.checks, scene, facts);
}

export interface EvalMeta {
  model: string;
  rounds: number;
  sceneChars: number;
  arms: Arm[];
  seedChars: number;
  startedAt: string;
  harnessImport?: { calls: number; inputTokens: number; outputTokens: number; ms: number };
}

export interface EvalOptions {
  outDir: string;
  seed: string;
  facts: string;
  rounds: number;
  sceneChars: number;
  arms: Arm[];
  model?: string;
  /** 测试时注入假模型 */
  makeLlm?: (role: Arm | 'judge') => Llm;
  onEvent?: (msg: string) => void;
}

const exists = (p: string) => access(p).then(() => true, () => false);
const pad = (i: number) => String(i).padStart(4, '0');
const totalInput = (c: CallRecord) => c.inputTokens + c.cachedTokens;

export async function readRounds(outDir: string, arm: Arm): Promise<RoundResult[]> {
  const p = join(outDir, arm, 'rounds.jsonl');
  if (!(await exists(p))) return [];
  return (await readFile(p, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as RoundResult);
}

export async function readMeta(outDir: string): Promise<EvalMeta> {
  return JSON.parse(await readFile(join(outDir, 'meta.json'), 'utf8')) as EvalMeta;
}

export async function runEval(o: EvalOptions): Promise<{ meta: EvalMeta; results: RoundResult[] }> {
  const log = o.onEvent ?? (() => {});
  await mkdir(o.outDir, { recursive: true });
  const cfg: Config = { ...DEFAULT_CONFIG, title: 'eval', ...(o.model ? { model: o.model } : {}) };
  const metaPath = join(o.outDir, 'meta.json');
  let meta: EvalMeta;
  if (await exists(metaPath)) {
    meta = await readMeta(o.outDir);
    if (meta.model !== cfg.model || meta.sceneChars !== o.sceneChars) {
      throw new Error(`这个文件夹里已经有一次参数不同的评测（模型 ${meta.model}，每轮 ${meta.sceneChars} 字），换一个文件夹`);
    }
    meta.rounds = Math.max(meta.rounds, o.rounds);
    meta.arms = [...new Set([...meta.arms, ...o.arms])];
  } else {
    meta = {
      model: cfg.model, rounds: o.rounds, sceneChars: o.sceneChars, arms: o.arms,
      seedChars: countChars(o.seed), startedAt: new Date().toISOString(),
    };
  }
  await writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n');

  const makeLlm = o.makeLlm ?? (() => Llm.fromConfig(cfg));
  const promptHome = new Book(o.outDir);           // eval 文件夹里的 prompts/ 可以覆盖默认提示词
  const judgeTpl = await loadPrompt(promptHome, 'judge');
  const judge = makeLlm('judge');
  const llms: Partial<Record<Arm, Llm>> = {};
  for (const arm of o.arms) llms[arm] = makeLlm(arm);

  // 准备两组的起点：同一个开头
  const baseDir = join(o.outDir, 'baseline');
  const baseText = join(baseDir, 'text.txt');
  if (o.arms.includes('baseline') && !(await exists(baseText))) {
    await mkdir(join(baseDir, 'scenes'), { recursive: true });
    await writeFile(baseText, singleSpaced(o.seed) + '\n');
  }
  const book = new Book(join(o.outDir, 'harness'));
  if (o.arms.includes('harness') && !(await exists(book.configPath))) {
    log('harness：导入开头');
    await Book.create(book.dir, 'eval', { model: cfg.model, sceneChars: o.sceneChars });
    const llm = llms.harness!;
    const t0 = performance.now();
    const before = llm.calls.length;
    await importText(book, llm, o.seed);
    const calls = llm.calls.slice(before);
    meta.harnessImport = {
      calls: calls.length,
      inputTokens: calls.reduce((n, c) => n + totalInput(c), 0),
      outputTokens: calls.reduce((n, c) => n + c.outputTokens, 0),
      ms: Math.round(performance.now() - t0),
    };
    await writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n');
  }
  const baselineTpl = await loadPrompt(promptHome, 'baseline');

  const done: Record<Arm, number> = {
    baseline: (await readRounds(o.outDir, 'baseline')).length,
    harness: (await readRounds(o.outDir, 'harness')).length,
  };

  // 两组按轮交替进行：中途停下时，两组的进度也差不多
  for (let r = 1; r <= o.rounds; r++) {
    for (const arm of o.arms) {
      if (r <= done[arm]) continue;
      const llm = llms[arm]!;
      const before = llm.calls.length;
      let scene: string;
      let previous: string;
      let ms: number;
      let sceneFile: string;
      let harnessExtra: Partial<RoundResult> = {};
      log(`第 ${r}/${o.rounds} 轮 · ${ARM_NAMES[arm]}`);
      if (arm === 'baseline') {
        previous = (await readFile(baseText, 'utf8')).trim();
        const t0 = performance.now();
        const rec = await llm.call({
          step: `baseline-${r}`,
          prompt: fill(baselineTpl, { text: previous, sceneChars: String(o.sceneChars) }),
          maxTokens: Math.ceil((o.sceneChars / 1.6) * 2) + 300,
        });
        ms = Math.round(performance.now() - t0);
        scene = singleSpaced(rec.output);
        await writeFile(baseText, `${previous}\n${scene}\n`);
        sceneFile = join('baseline', 'scenes', `${pad(r + 1)}.txt`);
        await writeFile(join(o.outDir, sceneFile), scene + '\n');
      } else {
        previous = (await book.fullText(await book.state())).trim();
        const report = await writeNextScene(book, llm, { sceneChars: o.sceneChars });
        ms = report.ms;
        scene = (await book.sceneText(report.index)).trim();
        sceneFile = join('harness', 'scenes', `${pad(report.index)}.txt`);
        harnessExtra = {
          drafts: report.attempts.map((a) => ({ attempt: a.attempt, problems: a.problems, checkIssues: a.issues?.length ?? null })),
          chosenAttempt: report.chosenAttempt,
        };
        if (report.chosenAttempt !== 1) {
          // 第一版也交给裁判，和最终稿配对比较：同一场、同样的上下文，只差有没有重写
          const firstDraftFile = join('harness', 'drafts', `${pad(report.index)}-1.txt`);
          await mkdir(join(o.outDir, 'harness', 'drafts'), { recursive: true });
          await writeFile(join(o.outDir, firstDraftFile), report.drafts[0]!.trim() + '\n');
          const first = await judgeScene(judge, judgeTpl, o.facts, report.drafts[0]!.trim(), `judge-harness-${r}-draft1`);
          harnessExtra.firstDraftIssues = first.counted;
          harnessExtra.firstDraftFile = firstDraftFile;
        }
      }
      const calls = llm.calls.slice(before);
      const { counted, dropped } = await judgeScene(judge, judgeTpl, o.facts, scene, `judge-${arm}-${r}`);
      const row: RoundResult = {
        arm,
        round: r,
        ...scoreScene(scene, previous, o.sceneChars),
        calls: calls.length,
        inputTokens: calls.reduce((n, c) => n + totalInput(c), 0),
        outputTokens: calls.reduce((n, c) => n + c.outputTokens, 0),
        maxCallTokens: Math.max(...calls.map(totalInput)),
        maxPromptChars: Math.max(...calls.map((c) => c.prompt.length)),
        ms,
        issues: counted,
        droppedIssues: dropped.length,
        bookChars: countChars(previous) + countChars(scene),
        sceneFile,
        ...harnessExtra,
      };
      await mkdir(join(o.outDir, arm), { recursive: true });
      await appendFile(join(o.outDir, arm, 'rounds.jsonl'), JSON.stringify(row) + '\n');
      log(`  ${row.chars} 字，内部重复 ${(row.selfRepeat * 100).toFixed(1)}%，和前文重合 ${(row.overlapPrev * 100).toFixed(1)}%，`
        + `矛盾 ${counted.length} 条，单次最大输入 ${row.maxPromptChars} 字，${(ms / 1000).toFixed(0)} 秒`);
    }
  }
  await writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n');
  const results = [...(await readRounds(o.outDir, 'baseline')), ...(await readRounds(o.outDir, 'harness'))];
  return { meta, results };
}

/** 找到某一轮正文的文件。早期结果没有记录 sceneFile，按“开头之后的第 r 场”推算。 */
async function sceneFileOf(outDir: string, row: RoundResult): Promise<string> {
  if (row.sceneFile) return row.sceneFile;
  if (row.arm === 'baseline') return join('baseline', 'scenes', `${pad(row.round + 1)}.txt`);
  const state = await new Book(join(outDir, 'harness')).state();
  const generated = state.scenes.filter((s) => s.source === 'generated');
  return join('harness', 'scenes', `${pad(generated[row.round - 1]!.index)}.txt`);
}

/** 只换裁判、不重新生成正文：用当前的裁判提示词重新检查所有已完成的轮次。 */
export async function rejudge(
  outDir: string, facts: string, opts: { model?: string; makeJudge?: () => Llm; onEvent?: (m: string) => void } = {},
): Promise<{ meta: EvalMeta; results: RoundResult[] }> {
  const meta = await readMeta(outDir);
  const judge = opts.makeJudge?.() ?? Llm.fromConfig({ ...DEFAULT_CONFIG, title: 'eval', model: opts.model ?? meta.model });
  const template = await loadPrompt(new Book(outDir), 'judge');
  const results: RoundResult[] = [];
  for (const arm of ['baseline', 'harness'] as Arm[]) {
    const rows = await readRounds(outDir, arm);
    if (!rows.length) continue;
    for (const row of rows) {
      const file = await sceneFileOf(outDir, row);
      const scene = (await readFile(join(outDir, file), 'utf8')).trim();
      const { counted, dropped } = await judgeScene(judge, template, facts, scene, `rejudge-${arm}-${row.round}`);
      Object.assign(row, { issues: counted, droppedIssues: dropped.length, sceneFile: file });
      if (row.firstDraftFile) {
        const draft = (await readFile(join(outDir, row.firstDraftFile), 'utf8')).trim();
        row.firstDraftIssues = (await judgeScene(judge, template, facts, draft, `rejudge-${arm}-${row.round}-draft1`)).counted;
      }
      opts.onEvent?.(`${ARM_NAMES[arm]} 第 ${row.round} 轮：矛盾 ${counted.length} 条（未计入 ${dropped.length} 条）`);
    }
    await writeFile(join(outDir, arm, 'rounds.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    results.push(...rows);
  }
  return { meta, results };
}
