/**
 * 评测：同一个开头、同一个模型、同样的轮数和每轮字数，对比两组。
 *   baseline（直接续写）：每轮把全文加上续写要求发给模型。
 *   harness：走 writeNextScene 的完整流程（包括写作中的一致性检查，它只能看到从正文里提取出来的资料）。
 * 两组都不给作者意图和设定表；设定表只给裁判，用来找矛盾。
 * 每轮结果立刻追加到 <组>/rounds.jsonl，中断后用同样的命令可以接着跑。
 * 接着跑以 rounds.jsonl 为准：没记下来的那一轮不算数，它已经写出来的正文先挪开（不删），这一轮重新写。
 */
import { createHash } from 'node:crypto';
import { access, appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Book, DEFAULT_CONFIG, type Config, type Language } from './book.js';
import { diagnostic, withDiagnostics } from './diagnostics.js';
import { fill, loadPrompt } from './context.js';
import { Llm, LlmError, type CallRecord } from './llm.js';
import { JudgeSchema, countIssues, scoreScene, type Issue, type SceneScores } from './metrics.js';
import { EnglishChecks, ensureGenre, importText, pipelineProblem, writeNextScene } from './pipeline.js';
import { countChars, singleSpaced } from './text.js';

export type Arm = 'baseline' | 'harness';
export const ARM_NAMES: Record<Arm, string> = { baseline: '直接续写', harness: 'harness' };
export const armName = (arm: Arm, lang: Language) => lang === 'en' ? (arm === 'baseline' ? 'Baseline' : 'Harness') : ARM_NAMES[arm];
type EvalIssue = Omit<Issue, 'type'> & { type: Issue['type'] | 'contradiction' | 'supernatural' };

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
  issues: EvalIssue[];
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
  firstDraftIssues?: EvalIssue[];
  firstDraftFile?: string;
}

/** 让裁判对照设定检查一段正文，只计入结论明确、引用都能核对上的矛盾。 */
const EnglishJudge = JudgeSchema.extend({ checks: EnglishChecks });
async function judgeScene(judge: Llm, template: string, facts: string, scene: string, step: string, language: Language) {
  const request = { step, prompt: fill(template, { facts: facts.trim(), scene }), temperature: 0.1, maxTokens: 1500 };
  if (language !== 'en') return countIssues((await judge.json(request, JudgeSchema)).checks, scene, facts);
  const { checks } = await judge.json(request, EnglishJudge);
  const { counted, dropped } = countIssues(checks.map((c) => ({ ...c,
    verdict: c.verdict === 'contradiction' ? '矛盾' : '不矛盾',
  })), scene, facts);
  return { counted: counted.map((c): EvalIssue => ({ ...c, type: c.type === '超自然' ? 'supernatural' : 'contradiction' })), dropped };
}

export interface EvalMeta {
  language?: Language;
  model: string;
  rounds: number;
  sceneChars: number;
  arms: Arm[];
  seedChars: number;
  startedAt: string;
  /** 开头导入完了才有：续跑时靠它判断 harness 组的书是不是完整的起点 */
  harnessImport?: { calls: number; inputTokens: number; outputTokens: number; ms: number };
  /**
   * 开头和设定表的指纹。续跑时对不上就不接着跑：两组要从同一个开头出发，每一轮要按同一份设定表判。
   * 早先的评测没有这两项，续跑时不比也不补（补上的未必是当初用的那一份）。
   * rejudge 之后已有的轮次都是按它给的设定表判的，factsHash 记成那一份（早先的评测也从这时起有这一项）。
   */
  seedHash?: string;
  factsHash?: string;
  /**
   * rejudge 改写第一组的记录之前记下，全部判完才去掉。留着就是上次 rejudge 停在了半路：已有的轮次一部分是重新判的、
   * 一部分还是原来的，factsHash 说的还是原来那份设定表。这时不接着跑评测
   */
  rejudging?: true;
}

export interface EvalOptions {
  language?: Language;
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
const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
/** 只差空行和首尾空白的算同一份：直接续写组用的是去掉空行的开头，裁判看到的是去掉首尾空白的设定表 */
const seedHashOf = (seed: string) => digest(singleSpaced(seed));
const factsHashOf = (facts: string) => digest(facts.trim());

/** 评测文件夹里和记录对不上的东西挪到 <评测文件夹>/trash/，不删。返回挪到了哪里。 */
async function setAside(outDir: string, from: string, name: string): Promise<string> {
  const trash = join(outDir, 'trash');
  await mkdir(trash, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '');
  for (let n = 0; ; n++) {
    const to = join(trash, `${stamp}${n ? `-${n}` : ''}-${name}`);
    if (await exists(to)) continue;
    await rename(from, to);
    return to;
  }
}

export async function readRounds(outDir: string, arm: Arm): Promise<RoundResult[]> {
  const p = join(outDir, arm, 'rounds.jsonl');
  if (!(await exists(p))) return [];
  return (await readFile(p, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as RoundResult);
}

export async function readMeta(outDir: string): Promise<EvalMeta> {
  const meta = JSON.parse(await readFile(join(outDir, 'meta.json'), 'utf8')) as EvalMeta;
  if (meta.language !== undefined && !['en', 'zh'].includes(meta.language)) throw new Error(diagnostic(
    '评测记录里的语言无效，请检查 meta.json', 'Invalid evaluation language. Check meta.json.'));
  return meta;
}

async function checkBookLanguage(book: Book, language: Language) {
  if (await exists(book.configPath) && ((await book.config()).language ?? 'zh') !== language) {
    throw new Error(diagnostic('评测用书和评测记录的语言不一致，请检查 harness/book.json',
      'The harness book language differs from the evaluation. Check harness/book.json.', language));
  }
}

export async function runEval(o: EvalOptions): Promise<{ meta: EvalMeta; results: RoundResult[] }> {
  const prior = await exists(join(o.outDir, 'meta.json')) ? await readMeta(o.outDir) : undefined;
  const language = o.language ?? prior?.language ?? 'zh';
  if (prior && (prior.language ?? 'zh') !== language) throw new Error(diagnostic(
    '续跑时不能切换评测语言，请沿用原语言或换一个文件夹',
    'The evaluation language cannot change on resume. Keep the original language or choose another directory.', language));
  return withDiagnostics(language, () => evaluate(o, prior, language));
}

async function evaluate(o: EvalOptions, prior: EvalMeta | undefined, language: Language) {
  const en = language === 'en';
  const log = o.onEvent ?? (() => {});
  await mkdir(o.outDir, { recursive: true });
  const cfg: Config = { ...DEFAULT_CONFIG, language, title: 'eval', ...(o.model ? { model: o.model } : {}) };
  const metaPath = join(o.outDir, 'meta.json');
  const book = new Book(join(o.outDir, 'harness'));
  if (o.arms.includes('harness') || prior?.arms.includes('harness')) await checkBookLanguage(book, language);
  let meta: EvalMeta;
  if (prior) {
    meta = prior;
    if (meta.model !== cfg.model || meta.sceneChars !== o.sceneChars) {
      throw new Error(en ? `This evaluation uses model ${meta.model} and ${meta.sceneChars} characters per round. Keep those settings or choose another directory.`
        : `这个文件夹里已经有一次参数不同的评测（模型 ${meta.model}，每轮 ${meta.sceneChars} 字），换一个文件夹`);
    }
    if (meta.rejudging) {
      throw new Error(en ? `Rejudging was interrupted. Finish rejudging both groups with the same reference facts before resuming.`
        : '上次 rejudge 没有做完：已有的轮次一部分是重新判过的、一部分还是原来的，接着跑的话两组的矛盾数不可比。先把 rejudge 跑完，再用它那份设定表接着跑评测');
    }
    if (meta.seedHash && meta.seedHash !== seedHashOf(o.seed)) {
      throw new Error(en ? `The opening has changed. Restore the original opening or use another directory.`
        : '这个文件夹里的评测用的是另一个开头，接着跑的话前后几轮、两组之间就不是同一个起点了：换回原来的开头，或者换一个文件夹');
    }
    if (meta.factsHash && meta.factsHash !== factsHashOf(o.facts)) {
      throw new Error(en ? `The reference facts have changed. Restore the original facts, rejudge earlier rounds first, or use another directory.`
        : '这个文件夹里已经判过的轮次用的是另一份设定表：换回原来的设定表；要换的话，先用 rejudge 按新的设定表把已有的轮次重新判一遍，或者换一个文件夹');
    }
    meta.rounds = Math.max(meta.rounds, o.rounds);
    meta.arms = [...new Set([...meta.arms, ...o.arms])];
  } else {
    meta = {
      language, model: cfg.model, rounds: o.rounds, sceneChars: o.sceneChars, arms: o.arms,
      seedChars: countChars(o.seed), startedAt: new Date().toISOString(),
      seedHash: seedHashOf(o.seed), factsHash: factsHashOf(o.facts),
    };
  }
  await writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n');

  const makeLlm = o.makeLlm ?? (() => Llm.fromConfig(cfg));
  const promptHome = new Book(o.outDir);           // eval 文件夹里的 prompts/ 可以覆盖默认提示词
  const judgeTpl = await loadPrompt(promptHome, 'judge', language);
  const judge = makeLlm('judge');
  const llms: Partial<Record<Arm, Llm>> = {};
  for (const arm of o.arms) llms[arm] = makeLlm(arm);

  // 准备两组的起点：同一个开头
  const baseDir = join(o.outDir, 'baseline');
  const baseText = join(baseDir, 'text.txt');
  if (o.arms.includes('baseline')) {
    await mkdir(join(baseDir, 'scenes'), { recursive: true });
    // 全文以记录为准：开头，加上记下的每一轮的正文。上次留下的 text.txt 可能多出一轮写了正文、没记下来的
    //（停在写全文和记这一轮之间；老版本在裁判之前就写了），照着它接着写，这一组从此比另一组多一场没计分的正文。
    const recorded = await readRounds(o.outDir, 'baseline');
    let text = singleSpaced(o.seed) + '\n';
    for (const row of recorded) {
      const file = await sceneFileOf(o.outDir, row);
      const scene = await readFile(join(o.outDir, file), 'utf8').catch(() => {
        throw new Error(en ? `Cannot read the baseline manuscript for round ${row.round} at ${file}. Restore the file or use another directory.`
          : `直接续写组第 ${row.round} 轮的正文（${file}）读不出来，没法按记录接着跑：把它放回去，或者换一个文件夹`);
      });
      text = `${text.trim()}\n${scene.trim()}\n`;
    }
    const left = await readFile(baseText, 'utf8').catch(() => null);
    if (left !== text) {
      if (left !== null) {
        // 早先的评测没记开头的指纹，全文是唯一能对的：除了“多出没记下的一轮”以外的对不上，多半是换了开头，不能拿这次的开头把原来的换掉
        if (!meta.seedHash && !left.startsWith(text.trimEnd() + '\n')) {
          // 开头对得上、后面对不上的不是换了开头：老版本在裁判失败以后接着跑过的评测，全文里夹着一轮没记下来的正文，
          // 后面几轮是接着它写的。这种没法按记录重建（重建出来的全文不是后面几轮写作时看到的那一份），也别让人去找“原来的开头”
          if (left.startsWith(singleSpaced(o.seed).trimEnd() + '\n')) {
            throw new Error(en ? `The opening matches, but baseline/text.txt differs from the saved rounds. The records and text are unchanged. Start again in a new directory.`
              : '直接续写组的全文（baseline/text.txt）开头对得上，后面却不是已经记下的各轮正文：全文里夹着没记下来的正文'
              + '（多半是旧版本中断以后接着跑过，后面几轮是接着它写的），或者 text.txt 被改过。这一组的记录和正文都没有动，但没法接着跑：换一个文件夹重跑');
          }
          throw new Error(en ? `The baseline manuscript differs from the opening and saved rounds. Restore the original opening or use another directory.`
            : '直接续写组的全文（baseline/text.txt）和“这次给的开头加上已经记下的各轮正文”对不上，多半是换了开头：换回原来的开头，或者换一个文件夹');
        }
        const kept = await setAside(o.outDir, baseText, 'baseline-text.txt');
        log(en ? `Baseline text differed from the ${recorded.length} completed rounds. Rebuilt it from saved scenes and moved the earlier copy to ${kept}.`
          : `直接续写：text.txt 和记下的 ${recorded.length} 轮对不上（多半是上次有一轮写了正文、没记下来），已按记录重建；原来的那份挪到了 ${kept}`);
      }
      await writeFile(baseText, text);
    }
  }
  // 导入完成的标记是 meta.harnessImport，不是 book.json 在不在：建书在导入之前，导入到一半失败时 book.json 已经有了，
  // 照着它跳过导入，这一组就带着半截开头（或者一本空书）跑完全程。没有标记、也没记过任何一轮的，挪到一边从头导入；
  // 记过轮次的不动（更早的评测可能没有这个标记）。
  if (o.arms.includes('harness') && !meta.harnessImport && (await exists(book.configPath))
    && !(await readRounds(o.outDir, 'harness')).length) {
    // 挪之前先拿这本书的写锁：导入全程持锁，拿不到就是另一个进程（同一条评测命令又被运行了一次）正在导入，
    // 不是“上次没做完”。这时挪走它，两个进程会按同一个路径写进后建的那本书里，记录和书就对不上了；照原样报“这本书正在写入”
    const kept = await book.withWriteLock(() => setAside(o.outDir, book.dir, 'harness'));
    log(en ? `Harness import was interrupted. Moved the incomplete book to ${kept} and started the import again.`
      : `harness：上次导入开头没有做完，重新导入；上次留下的文件夹挪到了 ${kept}`);
  }
  if (o.arms.includes('harness') && !(await exists(book.configPath))) {
    log(en ? `Harness · Importing the opening`
      : 'harness：导入开头');
    await Book.create(book.dir, 'eval', { language, model: cfg.model, sceneChars: o.sceneChars });
    const llm = llms.harness!;
    const t0 = performance.now();
    const before = llm.calls.length;
    try {
      await importText(book, llm, o.seed);
      // 导入时题材约定没写成，importText 只发一条提示、不算失败（写书时正文已经存下了，不该让作者重交）。
      // 评测里要算：不然导入记成做完了，补写题材约定的那次调用落在第 1 轮的开销里，日志里也看不出来。
      // 这里再试一次（已经写成的话不会调用模型）；还不成就当导入没做完，下次运行挪开重新导入
      await ensureGenre(book, llm, await book.state());
    } catch (e) {
      // 导入的报错末尾那句“用 nh import 再导入一次，会接着导”是对写书的人说的。评测不接着导：
      // 下次运行会把没导完的这本书挪开、从头导入（见上面）
      const message = en ? `${e instanceof Error ? e.message : String(e)}\nRun the same evaluation command again after fixing the error. It will import the opening from scratch.`
        : `${e instanceof Error ? e.message : String(e)}\n（这是评测里的导入：不用运行 nh import。修好以后把评测命令原样再运行一次，开头会重新导入。）`;
      throw Object.assign(e instanceof LlmError ? new LlmError(message) : new Error(message), { cause: e });
    }
    const calls = llm.calls.slice(before);
    meta.harnessImport = {
      calls: calls.length,
      inputTokens: calls.reduce((n, c) => n + totalInput(c), 0),
      outputTokens: calls.reduce((n, c) => n + c.outputTokens, 0),
      ms: Math.round(performance.now() - t0),
    };
    await writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n');
  }
  const baselineTpl = await loadPrompt(promptHome, 'baseline', language);

  const done: Record<Arm, number> = {
    baseline: (await readRounds(o.outDir, 'baseline')).length,
    harness: (await readRounds(o.outDir, 'harness')).length,
  };
  if (o.arms.includes('harness')) {
    // 书里生成的场次比记下的轮数多：上次有一场已经存进书里，裁判没判完就停了。先撤回（正文在书的 trash/ 里），这一轮重新写
    const generated = (await book.state()).scenes.filter((s) => s.source === 'generated').map((s) => s.index);
    // 撤的是书末那几场，所以先确认没记下来的确实在书末：记下的第 N 轮就是书里第 N 个生成的场次。
    // 老版本在裁判失败以后接着跑过的评测不是这样：没记下的那一场夹在中间，书末那一场是记了分的，撤掉它记录就指向不存在（或者别的）正文了。
    // 早期的记录没有 sceneFile，只能按位置算，不比
    const rows = await readRounds(o.outDir, 'harness');
    const off = rows.findIndex((row, i) => row.sceneFile !== undefined && Number(/(\d+)\.txt$/.exec(row.sceneFile)?.[1]) !== generated[i]);
    if (off >= 0) {
      const where = generated[off] === undefined ? `书里却没有第 ${off + 1} 个生成的场次` : `书里第 ${off + 1} 个生成的场次却是第 ${generated[off]} 场`;
      throw new Error(en ? `Harness round ${rows[off]!.round} lists ${rows[off]!.sceneFile}, but the book does not match the saved rounds. The records and text are unchanged. Start again in a new directory.`
        : `harness 组第 ${rows[off]!.round} 轮记的正文是 ${rows[off]!.sceneFile}，${where}：记录和书对不上`
        + '（多半是旧版本中断以后接着跑过，书里夹着一场没记下来的正文，后面几轮是接着它写的）。这一组的记录和正文都没有动，但没法接着跑：换一个文件夹重跑');
    }
    for (let extra = generated.length - done.harness; extra > 0; extra--) {
      const undone = await book.undo().catch((e: unknown) => {
        throw new Error(en ? `Unable to undo ${extra} unrecorded harness scenes. ${e instanceof Error ? e.message : String(e)}`
          : `harness 组的书比记下的轮数多出 ${extra} 场（上次有一轮写完了没记下来），撤回不了：${e instanceof Error ? e.message : String(e)}`);
      });
      // 正文文件本来就不在的（有人动过 scenes/），undo 只恢复状态，trashed 那个位置没有文件：不报一个不存在的路径
      log(en ? `Harness scene ${undone.index} was saved without a round record. ${undone.textMissing ? "Restored the book state. The scene file was already missing." : "Moved the text to " + undone.trashed + "."} Rewriting the round.`
        : undone.textMissing
        ? `harness：第 ${undone.index} 场上次存进了书里、这一轮却没记下来，已撤回（它的正文文件本来就不在 scenes/ 里，只恢复了状态，没有可以挪开的正文），这一轮重新写`
        : `harness：第 ${undone.index} 场上次存进了书里、这一轮却没记下来，已撤回（正文挪到了 ${undone.trashed}），这一轮重新写`);
    }
  }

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
      log(en ? `Round ${r}/${o.rounds} · ${armName(arm, language)}`
        : `第 ${r}/${o.rounds} 轮 · ${ARM_NAMES[arm]}`);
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
        sceneFile = join('baseline', 'scenes', `${pad(r + 1)}.txt`);
      } else {
        previous = (await book.fullText(await book.state())).trim();
        const report = await writeNextScene(book, llm, { sceneChars: o.sceneChars }).catch((e: unknown) => {
          // 提取出错时写作流程把新写的那一版留了底，报错里只说它存在书里的哪个位置。评测的人不知道书在哪：给评测文件夹下的完整路径。
          // 也说清这里不要收下：平时写书可以用 nh keep 收下留底，评测里照做，这一组的书就多出一场不计入轮次的正文
          // （来源记成导入的，上面“书比记录多就撤回”看不见它），两组从此不是同一个起点
          const failed = e instanceof Error ? (e as Error & { failedScene?: unknown }).failedScene : undefined;
          if (!(e instanceof Error) || typeof failed !== 'string') throw e;
          const message = en ? `${e.message}\nRerun the evaluation command to retry this round. Leave the draft at ${join(book.dir, failed)} outside the scored book.`
            : `${e.message}\n（这是评测里的一轮：修好以后把评测命令原样再运行一次，这一轮会重新写。`
            + `不要用 nh keep 把留底收进评测的书里，那样这一组会多出一场不计分的正文；留底在 ${join(book.dir, failed)}。）`;
          throw Object.assign(e instanceof LlmError ? new LlmError(message) : new Error(message), { cause: e });
        });
        ms = report.ms;
        scene = (await book.sceneText(report.index)).trim();
        sceneFile = join('harness', 'scenes', `${pad(report.index)}.txt`);
        harnessExtra = {
          drafts: report.attempts.map((a) => ({ attempt: a.attempt, problems: en ? a.problems.map(pipelineProblem) : a.problems,
            checkIssues: a.issues?.length ?? null })),
          chosenAttempt: report.chosenAttempt,
        };
        if (report.chosenAttempt !== 1) {
          // 第一版也交给裁判，和最终稿配对比较：同一场、同样的上下文，只差有没有重写
          const firstDraftFile = join('harness', 'drafts', `${pad(report.index)}-1.txt`);
          await mkdir(join(o.outDir, 'harness', 'drafts'), { recursive: true });
          await writeFile(join(o.outDir, firstDraftFile), report.drafts[0]!.trim() + '\n');
          const first = await judgeScene(judge, judgeTpl, o.facts, report.drafts[0]!.trim(), `judge-harness-${r}-draft1`, language);
          harnessExtra.firstDraftIssues = first.counted;
          harnessExtra.firstDraftFile = firstDraftFile;
        }
      }
      const calls = llm.calls.slice(before);
      const { counted, dropped } = await judgeScene(judge, judgeTpl, o.facts, scene, `judge-${arm}-${r}`, language);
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
      if (arm === 'baseline') {
        // 裁判判完才落盘：先写这一轮的正文，再写全文，最后记这一轮。停在这中间的，下次开头会按记录把全文重建回去
        await writeFile(join(o.outDir, sceneFile), scene + '\n');
        await writeFile(baseText, `${previous}\n${scene}\n`);
      }
      await mkdir(join(o.outDir, arm), { recursive: true });
      await appendFile(join(o.outDir, arm, 'rounds.jsonl'), JSON.stringify(row) + '\n');
      log(en ? `  ${row.chars} characters · ${(row.selfRepeat * 100).toFixed(1)}% repetition · ${(row.overlapPrev * 100).toFixed(1)}% overlap · ${counted.length} contradictions · largest input ${row.maxPromptChars} characters · ${(ms / 1000).toFixed(0)} s`
        : `  ${row.chars} 字，内部重复 ${(row.selfRepeat * 100).toFixed(1)}%，和前文重合 ${(row.overlapPrev * 100).toFixed(1)}%，`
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

interface RejudgeOptions { model?: string; language?: Language; makeJudge?: () => Llm; onEvent?: (m: string) => void }

/** 只换裁判、不重新生成正文：用当前的裁判提示词重新检查所有已完成的轮次。 */
export async function rejudge(
  outDir: string, facts: string, opts: RejudgeOptions = {},
): Promise<{ meta: EvalMeta; results: RoundResult[] }> {
  const meta = await readMeta(outDir);
  const language = meta.language ?? 'zh';
  if (opts.language && opts.language !== language) throw new Error(diagnostic(
    '重评时不能切换评测语言', 'Rejudging requires the original evaluation language.', opts.language));
  return withDiagnostics(language, () => reassess(outDir, facts, opts, meta, language));
}

async function reassess(outDir: string, facts: string, opts: RejudgeOptions, meta: EvalMeta, language: Language) {
  if (meta.arms.includes('harness')) await checkBookLanguage(new Book(join(outDir, 'harness')), language);
  const judge = opts.makeJudge?.() ?? Llm.fromConfig({ ...DEFAULT_CONFIG, language, title: 'eval', model: opts.model ?? meta.model });
  const template = await loadPrompt(new Book(outDir), 'judge', language);
  const results: RoundResult[] = [];
  for (const arm of ['baseline', 'harness'] as Arm[]) {
    const rows = await readRounds(outDir, arm);
    if (!rows.length) continue;
    for (const row of rows) {
      const file = await sceneFileOf(outDir, row);
      const scene = (await readFile(join(outDir, file), 'utf8')).trim();
      const { counted, dropped } = await judgeScene(judge, template, facts, scene, `rejudge-${arm}-${row.round}`, language);
      Object.assign(row, { issues: counted, droppedIssues: dropped.length, sceneFile: file });
      if (row.firstDraftFile) {
        const draft = (await readFile(join(outDir, row.firstDraftFile), 'utf8')).trim();
        row.firstDraftIssues = (await judgeScene(judge, template, facts, draft, `rejudge-${arm}-${row.round}-draft1`, language)).counted;
      }
      opts.onEvent?.(language === 'en' ? `${armName(arm, language)} · Round ${row.round} · ${counted.length} contradictions · ${dropped.length} excluded`
        : `${ARM_NAMES[arm]} 第 ${row.round} 轮：矛盾 ${counted.length} 条（未计入 ${dropped.length} 条）`);
    }
    // 重判不是一步到位的：一组判完就写回这一组，后一组的裁判再失败，两组就是按两份设定表（或者两版裁判）判的了。
    // 动第一组之前先在 meta 里记一笔，全部判完再去掉；runEval 看见它就不接着跑
    if (!meta.rejudging) {
      meta.rejudging = true;
      await writeFile(join(outDir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
    }
    await writeFile(join(outDir, arm, 'rounds.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    results.push(...rows);
  }
  delete meta.rejudging;
  // 已有的轮次现在都是按这份设定表判的：记下来，之后接着跑评测要用同一份
  meta.factsHash = factsHashOf(facts);
  await writeFile(join(outDir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  return { meta, results };
}
