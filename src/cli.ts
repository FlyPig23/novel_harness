/** 命令行入口。正文输出到 stdout，进度和检查结果输出到 stderr。 */
import { access, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { Book } from './book.js';
import { EncodingError, decodeUserText } from './encoding.js';
import { Llm } from './llm.js';
import { readMeta, readRounds, rejudge, runEval, type Arm } from './eval.js';
import { NothingToStartFrom, failedSceneOf, importText, writeNextScene, type PipelineEvent, type SceneReport } from './pipeline.js';
import { checkGenre, genreCheckText } from './genre-check.js';
import { CHAT_HELP, KEPT_IS_YOURS, describeAction, parseInput, parseRange, runAction, statusText, withDraft, type Action, type ChatEvent, type SceneSummary } from './session.js';
import { serve } from './server.js';
import { rebuildMemory } from './manuscript.js';
import { writeReport } from './report.js';
import { countChars, repetition } from './text.js';

const HELP = `novel-harness：给本地小模型用的长篇写作工具

  init   <书的文件夹> --title 书名 [--from 旧稿.txt] [--model 模型] [--language zh|en]   新建一本书；给了旧稿就先导入
  language <书的文件夹> <zh|en>  设置书稿语言 / Set the writing language without translating existing scenes
  import <书的文件夹> <旧稿.txt>                                      导入已有正文（调用模型提取人物、悬念、事实）
                                                                      中途出错的话，修好以后原样再运行一次，会从断的地方接着导
  rebuild-memory <书的文件夹> [--model 模型]                          重读全书，更新记忆和撤回快照。正文不变，旧记忆备份到 trash/
  next   <书的文件夹> [-d 剧情方向] [-n 字数] [-k 场数] [--model 模型] 续写下一场（或连续 k 场；-d 的方向用于这 k 场中的每一场）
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

你交来的文件（旧稿、原稿、框架、开头、设定）按 UTF-8 读，开头带标记的 UTF-16 也认得。
别的编码要说明，比如中文 Windows 记事本存的旧稿多半是 GBK：加上 --encoding gb18030

运行方式：bin/nh <命令> ...  或  npm run nh -- <命令> ...`;

const HELP_EN = `novel-harness · Long-form fiction with a local model

  init <book> --title <title> --language en [--from draft.txt]    Create a book or start from a manuscript
  language <book> zh|en         Set the language for future writing. Existing scenes stay as written.
  serve <book> [--port 4321]    Open the local editor
  chat <book>                   Write or ask questions in the terminal. Type /help for commands.
  next <book> [-d "direction"] [-n characters] [-k scenes]    Continue the story
  polish <book> draft.txt [-d "notes"]    Edit the wording of your draft
  expand <book> outline.txt [-d "notes"] [-n characters]    Turn an outline into a scene
  keep <book> draft.txt         Save a scene verbatim and update memory
  import <book> draft.txt       Import a manuscript. Rerun to resume an interrupted import.
  status <book>                 Review the cast, open threads, facts and recent scenes
  genre-check <book> [14-22]    Review scenes and memory against the genre rules
  undo <book>                   Restore the previous state and move the last scene to trash/
  rebuild-memory <book>         Rebuild memory and undo snapshots from the manuscript
  export <book> [-o full.txt]   Combine all scenes in order
  check draft.txt [--prev earlier.txt]    Measure repetition locally
  eval <results> --seed opening.txt --facts notes.md [-r rounds] [-n characters] [--arms baseline,harness]
  report <results>              Regenerate the evaluation report
  rejudge <results> --facts notes.md    Reassess an existing evaluation

Use bin/nh <command> or npm run nh -- <command>. Pass --model to override the configured model.
Lengths exclude whitespace. Input files default to UTF-8. Use --encoding for other encodings.`;

const CHAT_HELP_EN = `Type a direction to write the next scene, or end a question with a question mark.
Try “What did Mara know by scene 4?”

  /next [direction]        Continue the story
  /rewrite [direction]     Rewrite the last scene, reusing its direction if omitted
  /undo                    Move the last scene to trash/ and restore the previous state
  /polish file [notes]     Edit a scene without changing its events
  /expand file [notes]     Write a scene from your outline
  /keep file               Save your draft verbatim and update memory
  /ask question            Ask about the book
  /focus text              Set the focus for upcoming scenes
  /genre-check [14-22]     Check the whole book or a range against the genre rules
  /status                  Review the cast, open threads, facts and recent scenes
  /find text               Find records by phrase, thread ID (H3) or scene (scene 12)
  /remove text             Remove one matching fact or thread from memory
  /putback [text]          Restore a record, or list removed records if no text is given
  /help                    Show these commands

Quote file names that contain spaces. Press Ctrl-D to exit.`;

const err = (s: string) => process.stderr.write(s + '\n');
/** npm run 会把工作目录切到项目根目录；路径按用户运行命令时所在的目录解析。 */
const resolveUserPath = (p: string) => resolve(process.env.INIT_CWD ?? process.cwd(), p);
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
/** 打印给人看的路径写成相对运行命令时所在的目录：终端的输出常被存成日志、跟书一起提交，完整路径会带出本机的用户名和目录 */
const shownPath = (p: string) => relative(process.env.INIT_CWD ?? process.cwd(), p) || '.';
/** 提示里给出的命令要能照着敲：带空格的路径加上引号 */
const quoted = (s: string) => (/\s/.test(s) ? `"${s}"` : s);
/** 提示里让作者接着运行的那条导入命令。读旧稿时说明过编码的也带上，不然照着敲又会读不了 */
const importCommand = (book: string, file: string, encoding: string | undefined) =>
  `bin/nh import ${quoted(book)} ${quoted(file)}${encoding ? ` --encoding ${encoding}` : ''}`;

/**
 * 提取出错时留底的那一版正文（pipeline.ts 的 withFailedScene）。报错里的路径是相对书的文件夹的，
 * 命令行却按运行命令时所在的目录找文件，照抄过去会找不到：这里换成能照着敲的写法。没有留底就没有。
 */
function stashShown(book: Book, e: unknown): string | undefined {
  const stash = failedSceneOf(e);
  return stash === undefined ? undefined : quoted(shownPath(join(book.dir, stash)));
}

/**
 * 写下一场、润色、扩写（都不是重写：书里没有要让位的旧场）时提取出错：报错后面补一条能照着敲的命令，把留底的那一版原样收下。
 * 别的错原样返回。
 */
function withKeepCommand(e: unknown, book: Book, target: string): unknown {
  const file = stashShown(book, e);
  if (file === undefined) return e;
  if (english) return new Error(`${e instanceof Error ? e.message : String(e)}\nTo keep this version as your own draft (no model rewrite), run bin/nh keep ${quoted(target)} ${file}`, { cause: e });
  return new Error(`${e instanceof Error ? e.message : String(e)}\n想用这一版${KEPT_IS_YOURS}，运行：bin/nh keep ${quoted(target)} ${file}`, { cause: e });
}

/**
 * 读作者交来的文本文件（旧稿、原稿、框架、开头、设定）。不直接按 UTF-8 读：
 * 不是 UTF-8 的文件 Node 不报错，换成一串“�”接着往下走，乱码会照常导入、存成场次。
 */
async function readUserText(p: string, encoding: string | undefined): Promise<string> {
  return decodeUserText(await readFile(resolveUserPath(p)), p, encoding);
}

/** 导入完的那句话。重跑同一份稿子时，已经在书里的块不会再导一遍：说这次实际导了几块，不把跳过的也算进去 */
function importDone(r: { scenes: number; skipped: number; rejected: unknown[] }): string {
  if (english) return r.skipped >= r.scenes ? 'All ' + r.scenes + ' chunks are already in the book.'
    : 'Imported ' + (r.scenes - r.skipped) + ' of ' + r.scenes + ' chunks. Skipped ' + r.skipped + ' existing chunks. Discarded ' + r.rejected.length + ' unverified records.';
  if (r.skipped >= r.scenes) return `没有再导入：这份稿子的 ${r.scenes} 块已经全部在书里。`;
  const done = r.skipped ? `${r.scenes} 块里前 ${r.skipped} 块原来就在书里，这次导入了 ${r.scenes - r.skipped} 块` : `${r.scenes} 块`;
  return `导入完成：${done}，丢弃 ${r.rejected.length} 条没通过核对的提取结果。`;
}

/**
 * 被中断的重写、改稿，要等下一次拿到写锁才恢复；看状态、开对话、开网页都不拿写锁，作者先看到的会是中断时的样子。
 * 所以这几条命令开始时先空拿一次写锁。拿不到是别的进程正在写（它自己会恢复），不等，也不当成错误。
 */
async function recoverInterrupted(book: Book): Promise<void> {
  try {
    await book.withWriteLock(async () => {});
  } catch (e) {
    if ((e as { status?: number } | null)?.status === 409) return;
    // 别的原因。书要是连读都读不了（改稿日志坏了、恢复原稿要用的清单坏了），下面这一句会把同一个原因报出来，命令到此为止
    await book.state();
    // 读得了，只是拿不到写锁：多半是这个文件夹不能写（只读的盘、没有权限）。这几条命令只是看，不拦着，但要说一声
    const why = (e instanceof Error ? e.message : String(e)).split('\n')[0];
    if (english) err(`Warning — Could not get a write lock (${why}). An interrupted edit may still need recovery.`);
    else err(`提醒：拿不到这本书的写锁（${why}），没法检查上次有没有没做完的重写或改稿。下面看到的可能是中断时的样子；之后写入时会再报这个错。`);
  }
}

/** 命令行里的数字：必须是正整数。“-k 3场”“-n 一千”直接报错，不然会什么都不写、或者把 NaN 写进提示词 */
function positiveInt(raw: string | undefined, fallback: number, what: string): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(english ? `${what} must be a positive integer. Received “${raw}”.` : `${what} 要填一个正整数，现在是“${raw}”`);
  return n;
}

/** The shared pipeline also feeds the web editor. Format its notices here, never the manuscript stream. */
function englishNotice(text: string): string {
  if (text === CHAT_HELP) return CHAT_HELP_EN;
  const notices: Record<string, string> = {
    '写作': 'Writing', '润色': 'Polishing', '扩写': 'Expanding',
    '检查和前文有没有矛盾': 'Checking continuity',
    '提取人物、悬念和事实': 'Extracting characters, threads and facts',
    '上一版只有一个段落需要改，保留其他段落。': 'Revising one paragraph and keeping the rest.',
    '没有拿到可单独替换的一段，按原要求重新写。': 'No usable replacement paragraph. Retrying the full scene.',
    '已去掉指定末句前多出的引导语，保留作者原话。': 'Removed the added lead-in to your closing line.',
    '已在作者指定的末句停笔，省去模型在这句话后面续写的部分。': 'Stopped at your closing line.',
    '当前重点已更新，之后每一场都会参考。': 'Focus updated for future scenes.',
    '没有删掉的事实和悬念。': 'No removed facts or threads.',
    '写到长度上限被截断': 'Truncated at the length limit',
    '这本书还没有任何一场，没有可以撤回的': 'No scenes to undo.',
    '最后一场不是写出来的（或者还没有任何一场），没有可以重写的': 'Only a generated scene can be rewritten.',
    '没有收到原稿：要收下的文字是空的。': 'The draft is empty.',
    '输入为空。写下一场请输入方向，或者用 /next。': 'Enter a direction or use /next.',
    '/focus 后面要写新的当前重点': 'Use /focus followed by the new focus.',
    '/ask 后面要写问题': 'Use /ask followed by a question.',
  };
  if (Object.hasOwn(notices, text)) return notices[text];
  if (text.startsWith('从前文找回：') || text.startsWith('计划里的')) {
    const labels: Record<string, string> = { 人物认知: 'perspectives', 剧情变化: 'plot changes', 人物: 'characters',
      悬念: 'threads', 事实: 'facts', 摘要: 'summaries', 原文: 'passages', 选择: 'choice', 代价: 'cost', 结果: 'result' };
    return text.replace(/^从前文找回：/, 'Retrieved — ').replace(/^计划里的(.+)未找到成稿证据，可在本场阅读器中核对。$/, 'No evidence in the draft for the planned $1. Review the scene.')
      .replace(/人物认知|剧情变化|人物|悬念|事实|摘要|原文|选择|代价|结果/g, (name) => labels[name]).replaceAll(' 条', '').replaceAll('、', ', ');
  }
  if (/^(?:已删掉|已放回去：|删掉的有 |“.+”(?:对上了|已经删掉了))/.test(text)) {
    return text.split('\n').map((line) => line
      .replace(/^已删掉/, 'Removed — ').replace(/^已放回去：/, 'Restored — ')
      .replace(/^之后的规划、写作和检查不再用它，.+$/, 'Manuscript unchanged. To restore this record, use /putback with its ID or a phrase.')
      .replace(/^删掉的有 (\d+) 条.+$/, 'Removed records ($1). Use /putback with an ID or a phrase to restore one.')
      .replace(/^编号从 (\S+) 换成了 (\S+)：.+$/, 'Reassigned $1 to $2 after an edit or undo.')
      .replace(/^“(.+)”已经删掉了，.+$/, '“$1” has already been removed.')
      .replace(/^“(.+)”对上了 (\d+) 条，.+$/, '“$1” matched $2 records. Nothing changed. Try a longer phrase or an ID.')
      .replace(/^文字一样、.+比如：第(\d+)场 (.+)$/, 'Specify the scene to distinguish duplicates, e.g. scene $1 $2')
      .replace(/^(  |Removed — |Restored — )事实，第 (\d+) 场：/, '$1Fact, scene $2 — ')
      .replace(/^(  |Removed — |Restored — )悬念 (\S+)（第 (\d+) 场，第 (\d+) 场已解决）：/, '$1$2, scene $3 (resolved in scene $4) — ')
      .replace(/^(  |Removed — |Restored — )悬念 (\S+)（第 (\d+) 场）：/, '$1$2, scene $3 — ')
      .replace(/^  ……还有 (\d+) 条.+$/, '  $1 more records. Narrow your search.')).join('\n');
  }
  const kept = /^已原样收下：第 (\d+)(?:–(\d+))? 场(?:（太长，分成了 \d+ 场）)?，共 (\d+) 字，正文一个字没改。记下了人物、悬念和事实(?:，有 (\d+) 条没通过核对、没有记)?。$/.exec(text);
  if (kept) return 'Saved ' + (kept[2] ? 'scenes ' + kept[1] + '–' + kept[2] : 'scene ' + kept[1])
    + ' verbatim (' + kept[3] + ' characters). Updated characters, threads and facts.'
    + (kept[4] ? ' Skipped ' + kept[4] + ' unverified records.' : '');
  // Stop at the first match. Text supplied by authors or models can itself resemble another label.
  const formats: [RegExp, string][] = [
    [/^没有找到带“(.+)”的事实或悬念，.+$/, 'No matches for “$1”. Use /find to search.'],
    [/^删掉的里面没有带“(.+)”的事实或悬念，.+$/, 'No removed records matching “$1”. Use /putback to list them.'],
    [/^规划第 (\d+) 场$/, 'Planning scene $1'],
    [/^润色第 (\d+) 场：原稿 (\d+) 字$/, 'Polishing scene $1 from a $2-character draft'],
    [/^扩写第 (\d+) 场：框架 (\d+) 字，写到约 (\d+) 字$/, 'Expanding scene $1 from $2 to about $3 characters'],
    [/^目标：/, 'Goal — '],
    [/^按作者要求补选了 (\d+) 条已有记录。$/, 'Selected $1 additional records for this direction.'],
    [/^用到的词条：/, 'Glossary entries — '],
    [/^重(?:写|新润色|新扩写)（第 (\d+) 版）$/, 'Revising (draft $1)'],
    [/^第 (\d+) 版没过代码检查，.+$/, 'Checking draft $1 for consistency before saving.'],
    [/^修订建议：/, 'Suggested revision — '],
    [/^这一场内部重复 (.+)$/, 'Repetition $1'],
    [/^和前文重合 (.+)$/, 'Overlap $1'],
    [/^只有 (\d+) 字$/, 'Too short ($1 characters)'],
    [/^照抄前文连续 (\d+) 字$/, 'Copied $1 consecutive characters from earlier scenes'],
    [/^和前文矛盾 (\d+) 处$/, '$1 possible contradictions'],
    [/^计划中有悬念没找到推进证据，仍待跟进：/, 'No evidence of progress on these threads — '],
    [/^导入第 (\d+)\/(\d+) 块（(\d+) 字）$/, 'Importing chunk $1/$2 ($3 characters)'],
    [/^这份稿子(?:的 \d+ 块)?已经全部在书里.+$/, 'Manuscript already imported. Use keep to append a second copy.'],
    [/^前 (\d+) 块已经在书里.+从第 (\d+) 块接着导。.+$/, 'Skipped $1 existing chunks. Resuming at chunk $2.'],
    [/^“(.+)”和“(.+)”是同一个人，合成一条：.+$/, 'Merged “$1” into “$2”.'],
    [/^已撤回第 (\d+) 场，正文移到了 /, 'Undid scene $1. Text moved to '],
    [/^已撤回第 (\d+) 场，(?:开始重写|照你的原稿重新润色|照你的原稿重新扩写)(?:，(?:方向|要求)：)?/, 'Rewriting scene $1. '],
    [/^不认识的命令：\/(.+?)。输入 .+$/, 'Unknown command /$1. Type /help for commands.'],
    [/^\/find 后面要写.+$/, 'Use /find with a phrase, a thread ID or a scene number.'],
    [/^\/(\S+) 后面要写悬念编号.+$/, 'Use /$1 with a thread ID or at least two characters.'],
    [/^(?:看不懂范围|范围的开头比结尾大).+$/, 'Use a scene range such as 14-22, 23- or 23.'],
    [/^这本书还没有正文，作者意图和当前重点都没写[\s\S]*$/, 'Give the first scene a direction or add a premise in intent.md.'],
    [/^要重写的是全书的第一场[\s\S]*$/, 'Scene 1 is unchanged. Give a new direction or add a premise in intent.md.'],
  ];
  for (const [pattern, format] of formats) if (pattern.test(text)) return text.replace(pattern, format);
  return text;
}

function actionLabel(action: Action): string {
  if (!english) return describeAction(action);
  switch (action.type) {
    case 'assist': return ({ polish: 'Polish draft', expand: 'Expand outline', keep: 'Keep draft' })[action.mode]
      + ' (' + countChars(action.draft) + ' characters)' + (action.note ? ' — ' + action.note : '');
    case 'next': case 'rewrite': return (action.type === 'next' ? 'Write next scene' : 'Rewrite last scene')
      + (action.direction ? ' — ' + action.direction : '');
    case 'ask': return 'Ask — ' + action.question;
    case 'focus': return 'Set focus — ' + action.text;
    case 'find': return 'Find — ' + action.text;
    case 'remove': return 'Remove — ' + action.text;
    case 'putBack': return action.text ? 'Restore — ' + action.text : 'List removed records';
    case 'genreCheck': return 'Check genre rules' + (action.from ? ' for scenes ' + action.from + '–' + (action.to ?? 'end') : '');
    case 'undo': return 'Undo last scene';
    case 'status': return 'Book status';
    case 'help': return 'Help';
  }
}

function savedScene(r: SceneSummary | SceneReport): string {
  return '✓ Saved scene ' + r.index + ' (' + r.chars + ' characters, draft ' + r.chosenAttempt + ' of '
    + r.attempts.length + ', ' + (r.ms / 1000).toFixed(0) + 's).';
}

function printEnglish(event: Exclude<ChatEvent, { type: 'delta' }>, action?: Action['type']) {
  switch (event.type) {
    case 'step': err('· ' + englishNotice(event.text)); break;
    case 'info':
      // These reports already come localized and may start with the author's exact text.
      err(action === 'status' || action === 'find' || action === 'genreCheck' ? event.text : englishNotice(event.text));
      break;
    case 'attempt':
      err(`  Draft ${event.attempt} · ${event.chars} characters, repetition ${pct(event.rep.selfRepeat)}, overlap ${pct(event.rep.overlapPrev)}`
        + (event.kept === undefined ? '' : event.mode === 'expand' ? `, ${pct(event.kept)} of the outline used` : `, ${pct(event.kept)} from your draft`)
        + (event.problems.length ? ' → ' + event.problems.map(englishNotice).join(' · ') : ' → passed'));
      if (event.problems.some((p) => p.startsWith('照抄前文'))) err(`    Repeated passage “${event.rep.longestCopy}”`);
      break;
    case 'check':
      err('  Continuity check · ' + (event.issues.length ? event.issues.length + ' possible contradictions' : 'passed')
        + (event.dropped ? ` (${event.dropped} unverified items excluded)` : ''));
      for (const i of event.issues) err(`    ✗ “${i.evidence}” — ${i.claim} (recorded as “${i.fact}”)`);
      break;
    case 'rejected': {
      const kinds = new Map(Object.entries({
        人物: 'character', 事实: 'fact', 人物关系: 'relationship', 新悬念: 'thread', 已解决的悬念: 'resolution',
        摘要: 'summary', 证据核对: 'evidence check', 变更: 'change', 规划里的人物: 'planned character', 规划里的悬念: 'planned thread',
      }));
      const reasons = new Map(Object.entries({
        正文里没有这个名字: 'name absent from the text', 独立核对未能确认这条结论: 'independent review could not confirm this',
        没有这个未解决的悬念编号: 'no open thread with this ID', 数字或日期和正文对不上: 'number or date differs from the text',
        '含未核实的结论，改用原文': 'unverified conclusion, using the source text instead',
        '只有编号，没有答案和原文依据': 'missing answer and evidence',
      }));
      const { kind, text, reason } = event.item;
      err(`  ✗ Skipped ${kinds.get(kind) ?? kind} “${text}” — ${reasons.get(reason) ?? reason}`);
      break;
    }
    case 'scene': {
      const { assist, issues } = event.scene;
      err(savedScene(event.scene) + (issues?.length ? ` ${issues.length} possible contradictions remain.` : ''));
      if (assist) err(`  Original (${assist.draftChars} characters) preserved in drafts/${assist.draft}. `
        + (assist.mode === 'expand' ? `Used ${pct(assist.kept)} of the outline.` : `${pct(assist.kept)} came from your draft.`)
        + ' Use /undo to remove this scene or /rewrite to revise it.');
      break;
    }
  }
}

function printer(action?: Action['type']): (e: PipelineEvent | ChatEvent) => void {
  let inText = false;
  return (e) => {
    if (e.type === 'delta') {
      process.stdout.write(e.text);
      inText = true;
      return;
    }
    if (inText) { process.stdout.write('\n'); inText = false; }
    if (english) return printEnglish(e, action);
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
async function readDraftFile(action: Action, encoding: string | undefined): Promise<Action | { type: 'error'; message: string }> {
  if (action.type !== 'assist' || action.draft) return action;
  const m = action.note.match(/^(?:"([^"]+)"|“([^”]+)”|'([^']+)'|(\S+))\s*([\s\S]*)$/);
  const file = m?.[1] ?? m?.[2] ?? m?.[3] ?? m?.[4];
  if (!file) return { type: 'error', message: english ? 'Supply a draft file, e.g. /polish scene.txt Shorten the dialogue.' : '命令后面要写你写的那个文件，比如：/polish 第八场.txt（后面还可以接着写要求）' };
  try {
    return withDraft(action, await readUserText(file, encoding), m![5]!.trim());
  } catch (e) {
    // 编码不对的报错里已经写了是哪个文件、该怎么办；对话里没法给单独一条命令加 --encoding，补一句怎么换
    if (e instanceof EncodingError) {
      return { type: 'error', message: `${e.message}\n对话里读文件用的编码是启动时给的：要换，退出以后运行 bin/nh chat <书的文件夹> --encoding <编码> 再进来。` };
    }
    return { type: 'error', message: english ? `Could not read ${file} — ${e instanceof Error ? e.message : String(e)}` : `读不了文件 ${file}：${e instanceof Error ? e.message : String(e)}` };
  }
}

async function llmFor(book: Book, model?: string): Promise<Llm> {
  const cfg = await book.config();
  return Llm.fromConfig(model ? { ...cfg, model } : cfg);
}

/** 正在执行的是哪条命令：最后打印提醒时要看（见文件末尾） */
let running: string | undefined;
// One CLI process runs a single command. Locale follows the book, never the browser preference.
let english = false;

async function main(argv: string[]): Promise<number> {
  const { values: v, positionals: p } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      title: { type: 'string' }, language: { type: 'string' }, from: { type: 'string' }, model: { type: 'string' },
      direction: { type: 'string', short: 'd' }, words: { type: 'string', short: 'n' }, count: { type: 'string', short: 'k' },
      output: { type: 'string', short: 'o' }, prev: { type: 'string' }, help: { type: 'boolean', short: 'h' },
      seed: { type: 'string' }, facts: { type: 'string' }, rounds: { type: 'string', short: 'r' }, arms: { type: 'string' },
      port: { type: 'string' }, encoding: { type: 'string' },
    },
  });
  const [cmd, target, extra] = p;
  running = cmd;
  // 要了帮助就是成功，也不执行命令；缺参数才算用错了
  if (v.help) { err(v.language === 'en' ? HELP_EN : HELP); return 0; }
  if (!cmd || !target) { err(HELP); return cmd ? 1 : 0; }
  const book = new Book(resolveUserPath(target));

  if (cmd !== 'init' && v.language !== undefined) throw new Error('Use --language with init, or run bin/nh language <book> zh|en');
  if (cmd === 'init') english = v.language === 'en';
  else if ((cmd !== 'export' || v.output) && ['import', 'rebuild-memory', 'next', 'polish', 'expand', 'keep', 'undo', 'export', 'genre-check'].includes(cmd)) {
    // Export and undo must remain available when book.json is missing or damaged.
    english = await book.config().then((cfg) => cfg.language === 'en', () => false);
  }
  switch (cmd) {
    case 'language': {
      if ((extra !== 'zh' && extra !== 'en') || p.length !== 3) throw new Error('Usage: bin/nh language <book> zh|en');
      await book.setLanguage(extra);
      err(extra === 'en' ? 'Writing language set to English.' : '书稿语言已设为中文。');
      return 0;
    }
    case 'init': {
      // 先读旧稿，再建书：文件读不了（不存在、不是 UTF-8）或者是空的时候，不留下一本空书，
      // 不然改好以后重跑这条命令会报“这里已经有一本书了”
      const manuscript = v.from ? await readUserText(v.from, v.encoding) : undefined;
      if (manuscript !== undefined && !countChars(manuscript)) throw new Error(english ? `${v.from} is empty. No book was created.` : `${v.from} 里没有可导入的正文：文件是空的，或者只有空白。没有建书。`);
      const language = v.language ?? 'zh';
      if (language !== 'en' && language !== 'zh') throw new Error('Expected --language zh or --language en');
      await Book.create(book.dir, v.title ?? 'untitled', { language, ...(v.model ? { model: v.model } : {}) });
      // book.json 丢了以后对着原来的文件夹再 init：原来的状态留着，补上的只是 book.json
      const kept = (await book.state()).scenes.length;
      if (kept) {
        err(english ? `Restored book.json with default settings. Kept all ${kept} scenes and their records.` : `已补上 book.json（配置是默认值，原来改过的 sceneChars、model 等要重新设），原有的 ${kept} 场和资料都保留。`);
        // 这时再导入，旧稿会接在已有的书后面，多半不是作者的本意
        if (manuscript !== undefined) throw new Error(english ? `The book already has ${kept} scenes. To append more, run ${importCommand(target, v.from!, v.encoding)}` : `这本书已有 ${kept} 场，没有导入；要追加用 nh import：${importCommand(target, v.from!, v.encoding)}`);
        return 0;
      }
      if (language === 'en') err(`Created ${book.dir}. Set the premise in intent.md, or run bin/nh serve ${book.dir}.`);
      else err(`已创建：${book.dir}\n建议先写作者意图和当前重点，规划会更贴近你的想法：直接改 intent.md、focus.md，\n或者运行 bin/nh serve ${book.dir}，在网页右边的“意图与重点”里写。\n题材约定（genre.md）可以自己写；留空的话，写第一场之前会根据作者意图和开头自动写一句。\n要写到专业的东西、或者你自己造的词，先在 lore.md（网页上的“词条”一栏）里写定该怎么写，模型才不会自己编。`);
      if (manuscript !== undefined) {
        try {
          err(importDone(await importText(book, await llmFor(book, v.model), manuscript, printer())));
        } catch (e) {
          // 书已经建好了，再运行 init 会报“这里已经有一本书了”：告诉作者接着该用哪条命令
          throw new Error((english ? `${e instanceof Error ? e.message : String(e)}\nBook created. To resume the import, run ` : `${e instanceof Error ? e.message : String(e)}\n书已经建好，旧稿还没有导完。修好以后不用重新 init，运行：`)
            + importCommand(target, v.from!, v.encoding), { cause: e });
        }
      }
      return 0;
    }
    case 'import': {
      if (!extra) { err(english ? 'Supply a .txt file to import.' : '缺少要导入的 .txt 文件'); return 1; }
      const llm = await llmFor(book, v.model);
      err(importDone(await importText(book, llm, await readUserText(extra, v.encoding), printer())));
      return 0;
    }
    case 'rebuild-memory': {
      if (extra !== undefined || Object.keys(v).some((k) => k !== 'model')) {
        err(english ? 'Usage: bin/nh rebuild-memory <book> [--model name]' : '用法：bin/nh rebuild-memory <书的文件夹> [--model 模型]');
        return 1;
      }
      const count = await rebuildMemory(book, () => llmFor(book, v.model), (i, last) => {
        err(english ? `Rereading scene ${i} of ${last}` : `正在重读第 ${i} 场（全书至第 ${last} 场）`);
      });
      if (english) err(count ? `Rebuilt memory and undo snapshots for ${count} scene${count === 1 ? '' : 's'}. Manuscript unchanged. Previous memory is in trash/manuscript-*/.` : 'No scenes to rebuild.');
      else err(count ? `已重建 ${count} 场的记忆和撤回快照。正文未改，旧记忆在 trash/manuscript-*/ 里。` : '还没有正文，无需重建。');
      return 0;
    }
    case 'next': {
      // 方向只认 -d。顺手写成位置参数的话，以前是悄悄忽略，让模型自己发挥着写完一场
      if (extra !== undefined) { err(english ? 'Use bin/nh next <book> -d "direction".' : '方向要写在 -d 后面：bin/nh next <书的文件夹> -d "…"'); return 1; }
      const llm = await llmFor(book, v.model);
      const k = positiveInt(v.count, 1, english ? '-k' : '-k（写几场）');
      const words = v.words === undefined ? undefined : positiveInt(v.words, 0, english ? '-n' : '-n（每场字数）');
      for (let i = 0; i < k; i++) {
        const r = await writeNextScene(book, llm, {
          ...(v.direction ? { direction: v.direction } : {}),
          ...(words !== undefined ? { sceneChars: words } : {}),
          onEvent: printer(),
        }).catch((e: unknown) => { throw withKeepCommand(e, book, target); });
        if (english) {
          err(`${savedScene(r)} Tokens in ${r.inputTokens}, out ${r.outputTokens}. ` + (r.runDir ? `Log in ${shownPath(r.runDir)}` : 'Could not save the run log.'));
          if (r.issues?.length) err(`  ${r.issues.length} possible contradictions remain.` + (r.runDir ? ' See check.json.' : ''));
          continue;
        }
        err(`✓ 第 ${r.index} 场已保存：${r.chars} 字，用了第 ${r.chosenAttempt} 版（共写 ${r.attempts.length} 版），`
          + `${(r.ms / 1000).toFixed(0)} 秒，输入 ${r.inputTokens} / 输出 ${r.outputTokens} token。${r.runDir ? `记录：${shownPath(r.runDir)}` : '运行记录没能保存'}`);
        if (r.issues?.length) err(`  注意：保存的这一版仍有 ${r.issues.length} 处可能的矛盾${r.runDir ? '，详见记录里的 check.json' : ''}。`);
      }
      return 0;
    }
    case 'polish': case 'expand': case 'keep': {
      if (!extra) { err(english ? `Supply a draft file. Usage: bin/nh ${cmd} <book> <file.txt>` : `缺少你写的文件：bin/nh ${cmd} <书的文件夹> <文件.txt>`); return 1; }
      const words = v.words === undefined ? undefined : positiveInt(v.words, 0, english ? '-n' : '-n（扩写到多少字）');
      const action: Action = {
        type: 'assist', mode: cmd, draft: await readUserText(extra, v.encoding), note: v.direction ?? '',
        ...(words !== undefined && cmd === 'expand' ? { sceneChars: words } : {}),
      };
      err(`· ${actionLabel(action)}`);
      await runAction(book, () => llmFor(book, v.model), action, printer()).catch((e: unknown) => { throw withKeepCommand(e, book, target); });
      return 0;
    }
    case 'status':
      await book.config();
      await recoverInterrupted(book);
      err(await statusText(book));
      return 0;
    case 'genre-check': {
      const range = parseRange(extra ?? '');
      if (range.type !== 'genreCheck') { err(english ? 'Use a scene range such as 14-22, 23- or 23.' : range.type === 'error' ? range.message : '范围不对'); return 1; }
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
      english = cfg.language === 'en';
      await recoverInterrupted(book);
      const state = await book.state();
      if (english) err(`${cfg.title} · ${state.scenes.length} scene${state.scenes.length === 1 ? '' : 's'}. Enter a direction to write a scene. End questions with a question mark. Type /help for commands or Ctrl-D to exit.`);
      else err(`《${cfg.title}》${state.scenes.length} 场。输入这一场的方向就写下一场，以问号结尾是提问，/help 看命令，Ctrl-D 退出。`);
      // 用异步迭代读行：动作执行期间输入的行会排队，管道输入也不会丢
      const rl = createInterface({ input: process.stdin, output: process.stderr, prompt: english ? '\nYou> ' : '\n你> ' });
      let closed = false;
      rl.on('close', () => { closed = true; });
      rl.prompt();
      for await (const line of rl) {
        const parsed = parseInput(line);
        const action = parsed.type === 'error' ? parsed : await readDraftFile(parsed, v.encoding);
        if (action.type === 'error') err(english ? englishNotice(action.message) : action.message);
        else {
          err(`· ${actionLabel(action)}`);
          try {
            await runAction(book, () => llmFor(book, v.model), action, printer(action.type));
            if (action.type === 'ask') process.stdout.write('\n');
          } catch (e) {
            err(english ? 'Error — ' + englishNotice(e instanceof Error ? e.message : String(e)) : `出错：${e instanceof Error ? e.message : String(e)}`);
            // 怎么用留底的那一版，上面的提示已经说了（重写和写下一场的说法不一样）；这里只给出在这儿能照着敲的路径
            const file = stashShown(book, e);
            if (file !== undefined) err(english ? `Draft saved in ${file}` : `留底的那一版从这里看是 ${file}`);
          }
        }
        if (!closed) rl.prompt();
      }
      return 0;
    }
    case 'serve': {
      english = (await book.config()).language === 'en';
      await recoverInterrupted(book);
      const { url } = await serve(book, { port: positiveInt(v.port, 4321, '--port'), makeLlm: () => llmFor(book, v.model) });
      err(english ? `Local editor at ${url} (this computer only). Press Ctrl-C to stop.` : `已打开：${url}  （只监听本机，Ctrl-C 停止）`);
      return new Promise<number>(() => {});
    }
    case 'undo': {
      const r = await book.undo();
      // 正文文件本来就不在时也照常撤回（不然书就卡住了），但没有正文可挪：不能说“移到了”一个并不存在的文件
      if (english) err(r.textMissing
        ? `Undid scene ${r.index}. Text was missing. Previous state backed up in ${shownPath(r.backups[0]!)}`
        : `Undid scene ${r.index}. Text moved to ${shownPath(r.trashed)}`);
      else err(r.textMissing
        ? `已撤回第 ${r.index} 场。第 ${r.index} 场的正文文件本来就不在 scenes/ 里，只恢复了状态；撤回前的状态备份在 ${shownPath(r.backups[0]!)}`
        : `已撤回第 ${r.index} 场，正文移到了 ${shownPath(r.trashed)}`);
      return 0;
    }
    case 'export': {
      // 重写途中程序没了，标记还在：和 status、chat、serve 一样先空拿一次写锁，把那一场放回去，不然导出的全文会悄悄少掉最后一场。
      // 只在标记在的时候做：导出不靠 book.json（它丢了也要能把正文导出来），也不在不是书的文件夹里留下锁文件
      if (await access(book.rewriteMarkPath).then(() => true, () => false)) await recoverInterrupted(book);
      const text = await book.readConsistent(async () => book.fullText(await book.state()));
      if (v.output) {
        await writeFile(resolveUserPath(v.output), text, 'utf8');
        err(english ? `Exported ${countChars(text)} non-space characters to ${resolveUserPath(v.output)}` : `已导出 ${countChars(text)} 字到 ${resolveUserPath(v.output)}`);
      } else process.stdout.write(text);
      return 0;
    }
    case 'check': {
      const text = await readUserText(target, v.encoding);
      const prev = v.prev ? await readUserText(v.prev, v.encoding) : '';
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
      const seed = await readUserText(v.seed, v.encoding);
      // 空的开头没法续写。这里不拦的话，评测文件夹建到一半，才在导入开头的时候出错
      if (!countChars(seed)) { err(`--seed 的文件 ${v.seed} 是空的：评测要从一段开头接着写`); return 1; }
      const facts = await readUserText(v.facts, v.encoding);
      const { meta, results } = await runEval({
        outDir: book.dir,
        seed,
        facts,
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
      const { meta, results } = await rejudge(book.dir, await readUserText(v.facts, v.encoding), {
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
    // 空书上什么都没交代：是提醒，不是出错。“加上 -d”只对 next 说：别的命令（比如 eval）没有这个参数
    if (e instanceof NothingToStartFrom && english) err(englishNotice(e.message) + (running === 'next' ? ' Use -d "Describe the opening scene".' : ''));
    else if (e instanceof NothingToStartFrom) err(running === 'next' ? `${e.message}\n在这里给方向：加上 -d "第一场写什么"` : e.message);
    else err(english ? 'Error — ' + englishNotice(e instanceof Error ? e.message : String(e)) : `出错：${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  },
);
