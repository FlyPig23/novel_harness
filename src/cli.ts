/** 命令行入口。正文输出到 stdout，进度和检查结果输出到 stderr。 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { Book } from './book.js';
import { Llm } from './llm.js';
import { readMeta, readRounds, rejudge, runEval, type Arm } from './eval.js';
import { NothingToStartFrom, importText, writeNextScene, type PipelineEvent } from './pipeline.js';
import { checkGenre, genreCheckText } from './genre-check.js';
import { describeAction, parseInput, parseRange, runAction, statusText, withDraft, type Action, type ChatEvent } from './session.js';
import { serve } from './server.js';
import { writeReport } from './report.js';
import { countChars, repetition } from './text.js';

const HELP = `novel-harness：给本地小模型用的长篇写作工具

  init   <书的文件夹> --title 书名 [--from 旧稿.txt] [--model 模型]   新建一本书；给了旧稿就先导入
  import <书的文件夹> <旧稿.txt>                                      导入已有正文（调用模型提取人物、悬念、事实）
  next   <书的文件夹> [-d 剧情方向] [-n 字数] [-k 场数] [--model 模型] 续写下一场（或连续 k 场）
  polish <书的文件夹> <你写的.txt> [-d 要求] [--model 模型]            你自己写了下一场：照原稿润色，只改文字，不改内容
  expand <书的文件夹> <框架.txt> [-d 要求] [-n 字数] [--model 模型]     你写了下一场的框架：扩写成完整的一场，不加框架里没有的情节
  keep   <书的文件夹> <你写的.txt>                                    你自己写的下一场原样收下，只记人物、悬念和事实
  chat   <书的文件夹> [--model 模型]                                  在终端里对话：输入方向就写一场，/help 看命令
  serve  <书的文件夹> [--port 4321] [--model 模型]                     打开本地网页：左边对话，右边人物、悬念、事实和各场
  status <书的文件夹>                                                 查看人物、悬念、事实和各场情况
  genre-check <书的文件夹> [起-止]                                    按题材约定检查已经写好的场次、悬念和事实（比如 14-22）
  undo   <书的文件夹>                                                 撤回最后一场（状态恢复，正文移到 trash/）
  export <书的文件夹> [-o 输出.txt]                                   把各场正文拼成一个文件
  check  <文本.txt> [--prev 前文.txt]                                 只做重复检测，不调用模型
  eval   <结果文件夹> --seed 开头.txt --facts 设定.md [-r 轮数] [-n 每轮字数] [--arms baseline,harness] [--model 模型]
                                                                      对比“直接续写”和 harness；中断后用同样的命令接着跑
  report <结果文件夹>                                                 根据已有结果重新生成报告
  rejudge <结果文件夹> --facts 设定.md                                  只用当前的裁判重新检查已写好的正文，再生成报告

运行方式：bin/nh <命令> ...  或  npm run nh -- <命令> ...`;

const err = (s: string) => process.stderr.write(s + '\n');
/** npm run 会把工作目录切到项目根目录；路径按用户运行命令时所在的目录解析。 */
const resolveUserPath = (p: string) => resolve(process.env.INIT_CWD ?? process.cwd(), p);
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

/** 命令行里的数字：必须是正整数。“-k 3场”“-n 一千”直接报错，不然会什么都不写、或者把 NaN 写进提示词 */
function positiveInt(raw: string | undefined, fallback: number, what: string): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${what} 要填一个正整数，现在是“${raw}”`);
  return n;
}

function printer(): (e: PipelineEvent | ChatEvent) => void {
  let inText = false;
  return (e) => {
    if (e.type === 'delta') {
      process.stdout.write(e.text);
      inText = true;
      return;
    }
    if (inText) { process.stdout.write('\n'); inText = false; }
    if (e.type === 'step') err(`· ${e.text}`);
    else if (e.type === 'attempt') {
      err(`  第 ${e.attempt} 版：${e.chars} 字，内部重复 ${pct(e.rep.selfRepeat)}，和前文重合 ${pct(e.rep.overlapPrev)}`
        + (e.kept === undefined ? '' : e.mode === 'expand' ? `，框架里的字用上了 ${pct(e.kept)}` : `，${pct(e.kept)} 的字是原稿的`)
        + (e.problems.length ? ` → ${e.problems.join('；')}` : ' → 通过'));
      if (e.problems.some((p) => p.startsWith('照抄前文'))) err(`    照抄的一段：“${e.rep.longestCopy}”`);
    } else if (e.type === 'check') {
      err(`  一致性检查：${e.issues.length ? `发现 ${e.issues.length} 处矛盾` : '通过'}${e.dropped ? `（另有 ${e.dropped} 条可疑之处没有计入）` : ''}`);
      for (const i of e.issues) err(`    ✗ 正文“${i.evidence}”——${i.claim}（资料：“${i.fact}”）`);
    } else if (e.type === 'rejected') err(`  ✗ 丢弃${e.item.kind}「${e.item.text}」：${e.item.reason}`);
    else if (e.type === 'info') err(e.text);
    else if (e.type === 'scene') {
      const r = e.scene;
      err(`✓ 第 ${r.index} 场已保存：${r.chars} 字，用了第 ${r.chosenAttempt} 版（共写 ${r.attempts.length} 版），${(r.ms / 1000).toFixed(0)} 秒`
        + (r.issues?.length ? `；仍有 ${r.issues.length} 处可能的矛盾` : ''));
      if (r.assist) {
        err(`  你写的${r.assist.mode === 'polish' ? '原稿' : '框架'}（${r.assist.draftChars} 字）存在 drafts/${r.assist.draft}，没有动。`
          + (r.assist.mode === 'polish' ? `保存的这一版里 ${pct(r.assist.kept)} 的字是原稿的。` : `框架里的字用上了 ${pct(r.assist.kept)}。`)
          + '不合适就撤回，或者重写时加上要求再来一次');
      }
    }
  };
}

/**
 * 终端里的辅助创作：对话框里一行放不下一场正文，命令后面先写文件名，再写要求（“/polish 第八场.txt 对话再短一点”）。
 * 把文件读进来放进动作里；文件名有空格的用引号括起来。
 */
async function readDraftFile(action: Action): Promise<Action | { type: 'error'; message: string }> {
  if (action.type !== 'assist' || action.draft) return action;
  const m = action.note.match(/^(?:"([^"]+)"|“([^”]+)”|'([^']+)'|(\S+))\s*([\s\S]*)$/);
  const file = m?.[1] ?? m?.[2] ?? m?.[3] ?? m?.[4];
  if (!file) return { type: 'error', message: '命令后面要写你写的那个文件，比如：/polish 第八场.txt（后面还可以接着写要求）' };
  try {
    return withDraft(action, await readFile(resolveUserPath(file), 'utf8'), m![5]!.trim());
  } catch (e) {
    return { type: 'error', message: `读不了文件 ${file}：${e instanceof Error ? e.message : String(e)}` };
  }
}

async function llmFor(book: Book, model?: string): Promise<Llm> {
  const cfg = await book.config();
  return Llm.fromConfig(model ? { ...cfg, model } : cfg);
}

async function main(argv: string[]): Promise<number> {
  const { values: v, positionals: p } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      title: { type: 'string' }, from: { type: 'string' }, model: { type: 'string' },
      direction: { type: 'string', short: 'd' }, words: { type: 'string', short: 'n' }, count: { type: 'string', short: 'k' },
      output: { type: 'string', short: 'o' }, prev: { type: 'string' }, help: { type: 'boolean', short: 'h' },
      seed: { type: 'string' }, facts: { type: 'string' }, rounds: { type: 'string', short: 'r' }, arms: { type: 'string' },
      port: { type: 'string' },
    },
  });
  const [cmd, target, extra] = p;
  if (v.help || !cmd || !target) { err(HELP); return cmd ? 1 : 0; }
  const book = new Book(resolveUserPath(target));

  switch (cmd) {
    case 'init': {
      await Book.create(book.dir, v.title ?? 'untitled', v.model ? { model: v.model } : {});
      err(`已创建：${book.dir}\n建议先写作者意图和当前重点，规划会更贴近你的想法：直接改 intent.md、focus.md，\n或者运行 bin/nh serve ${book.dir}，在网页右边的“意图与重点”里写。\n题材约定（genre.md）可以自己写；留空的话，写第一场之前会根据作者意图和开头自动写一句。\n要写到专业的东西、或者你自己造的词，先在 lore.md（网页上的“词条”一栏）里写定该怎么写，模型才不会自己编。`);
      if (v.from) {
        const r = await importText(book, await llmFor(book, v.model), await readFile(resolveUserPath(v.from), 'utf8'), printer());
        err(`导入完成：${r.scenes} 块，丢弃 ${r.rejected.length} 条没通过核对的提取结果。`);
      }
      return 0;
    }
    case 'import': {
      if (!extra) { err('缺少要导入的 .txt 文件'); return 1; }
      const r = await importText(book, await llmFor(book, v.model), await readFile(resolveUserPath(extra), 'utf8'), printer());
      err(`导入完成：${r.scenes} 块，丢弃 ${r.rejected.length} 条没通过核对的提取结果。`);
      return 0;
    }
    case 'next': {
      const llm = await llmFor(book, v.model);
      const k = positiveInt(v.count, 1, '-k（写几场）');
      const words = v.words === undefined ? undefined : positiveInt(v.words, 0, '-n（每场字数）');
      for (let i = 0; i < k; i++) {
        const r = await writeNextScene(book, llm, {
          ...(v.direction ? { direction: v.direction } : {}),
          ...(words !== undefined ? { sceneChars: words } : {}),
          onEvent: printer(),
        });
        err(`✓ 第 ${r.index} 场已保存：${r.chars} 字，用了第 ${r.chosenAttempt} 版（共写 ${r.attempts.length} 版），`
          + `${(r.ms / 1000).toFixed(0)} 秒，输入 ${r.inputTokens} / 输出 ${r.outputTokens} token。${r.runDir ? `记录：${r.runDir}` : '运行记录没能保存'}`);
        if (r.issues?.length) err(`  注意：保存的这一版仍有 ${r.issues.length} 处可能的矛盾${r.runDir ? '，详见记录里的 check.json' : ''}。`);
      }
      return 0;
    }
    case 'polish': case 'expand': case 'keep': {
      if (!extra) { err(`缺少你写的文件：bin/nh ${cmd} <书的文件夹> <文件.txt>`); return 1; }
      const words = v.words === undefined ? undefined : positiveInt(v.words, 0, '-n（扩写到多少字）');
      const action: Action = {
        type: 'assist', mode: cmd, draft: await readFile(resolveUserPath(extra), 'utf8'), note: v.direction ?? '',
        ...(words !== undefined && cmd === 'expand' ? { sceneChars: words } : {}),
      };
      err(`· ${describeAction(action)}`);
      await runAction(book, () => llmFor(book, v.model), action, printer());
      return 0;
    }
    case 'status':
      err(await statusText(book));
      return 0;
    case 'genre-check': {
      const range = parseRange(extra ?? '');
      if (range.type !== 'genreCheck') { err(range.type === 'error' ? range.message : '范围不对'); return 1; }
      const r = await checkGenre(book, await llmFor(book, v.model), {
        ...(range.from !== undefined ? { from: range.from } : {}),
        ...(range.to !== undefined ? { to: range.to } : {}),
        emit: printer(),
      });
      err('');
      err(genreCheckText(r, await book.controlDoc('genre')));
      return 0;
    }
    case 'chat': {
      const cfg = await book.config();
      const state = await book.state();
      err(`《${cfg.title}》${state.scenes.length} 场。输入这一场的方向就写下一场，以问号结尾是提问，/help 看命令，Ctrl-D 退出。`);
      // 用异步迭代读行：动作执行期间输入的行会排队，管道输入也不会丢
      const rl = createInterface({ input: process.stdin, output: process.stderr, prompt: '\n你> ' });
      const show = printer();
      let closed = false;
      rl.on('close', () => { closed = true; });
      rl.prompt();
      for await (const line of rl) {
        const parsed = parseInput(line);
        const action = parsed.type === 'error' ? parsed : await readDraftFile(parsed);
        if (action.type === 'error') err(action.message);
        else {
          err(`· ${describeAction(action)}`);
          try {
            await runAction(book, () => llmFor(book, v.model), action, show);
            if (action.type === 'ask') process.stdout.write('\n');
          } catch (e) {
            err(`出错：${e instanceof Error ? e.message : String(e)}`);
          }
        }
        if (!closed) rl.prompt();
      }
      return 0;
    }
    case 'serve': {
      await book.config();
      const { url } = await serve(book, { port: positiveInt(v.port, 4321, '--port'), makeLlm: () => llmFor(book, v.model) });
      err(`已打开：${url}  （只监听本机，Ctrl-C 停止）`);
      return new Promise<number>(() => {});
    }
    case 'undo': {
      const r = await book.undo();
      err(`已撤回第 ${r.index} 场，正文移到了 ${r.trashed}`);
      return 0;
    }
    case 'export': {
      const text = await book.readConsistent(async () => book.fullText(await book.state()));
      if (v.output) {
        await writeFile(resolveUserPath(v.output), text, 'utf8');
        err(`已导出 ${countChars(text)} 字到 ${resolveUserPath(v.output)}`);
      } else process.stdout.write(text);
      return 0;
    }
    case 'check': {
      const text = await readFile(resolveUserPath(target), 'utf8');
      const prev = v.prev ? await readFile(resolveUserPath(v.prev), 'utf8') : '';
      const r = repetition(text, prev);
      err(`${countChars(text)} 字｜内部重复 ${pct(r.selfRepeat)}｜和前文重合 ${pct(r.overlapPrev)}`);
      for (const s of r.snippets) err(`  重复：${s}`);
      if (r.longestCopy) err(`  和前文相同的最长一段（${r.longestCopy.length} 字）：${r.longestCopy}`);
      return 0;
    }
    case 'eval': {
      if (!v.seed || !v.facts) { err('eval 需要 --seed 开头.txt 和 --facts 设定.md'); return 1; }
      const arms = (v.arms ?? 'baseline,harness').split(',').map((s) => s.trim());
      if (!arms.every((a): a is Arm => a === 'baseline' || a === 'harness')) { err('--arms 只能是 baseline、harness'); return 1; }
      const { meta, results } = await runEval({
        outDir: book.dir,
        seed: await readFile(resolveUserPath(v.seed), 'utf8'),
        facts: await readFile(resolveUserPath(v.facts), 'utf8'),
        rounds: positiveInt(v.rounds, 8, '-r（轮数）'),
        sceneChars: positiveInt(v.words, 800, '-n（每场字数）'),
        arms,
        ...(v.model ? { model: v.model } : {}),
        onEvent: (m) => err(m),
      });
      err(`报告：${await writeReport(book.dir, meta, results)}`);
      return 0;
    }
    case 'rejudge': {
      if (!v.facts) { err('rejudge 需要 --facts 设定.md'); return 1; }
      const { meta, results } = await rejudge(book.dir, await readFile(resolveUserPath(v.facts), 'utf8'), {
        ...(v.model ? { model: v.model } : {}), onEvent: (m) => err(m),
      });
      err(`报告：${await writeReport(book.dir, meta, results)}`);
      return 0;
    }
    case 'report': {
      const meta = await readMeta(book.dir);
      const results = [...(await readRounds(book.dir, 'baseline')), ...(await readRounds(book.dir, 'harness'))];
      err(`报告：${await writeReport(book.dir, meta, results)}`);
      return 0;
    }
    default:
      err(`不认识的命令：${cmd}\n\n${HELP}`);
      return 1;
  }
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (e: unknown) => {
    // 空书上什么都没交代：是提醒，不是出错
    if (e instanceof NothingToStartFrom) err(`${e.message}\n在这里给方向：加上 -d "第一场写什么"`);
    else err(`出错：${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  },
);
