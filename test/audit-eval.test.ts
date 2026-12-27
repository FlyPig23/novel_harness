/** 审查后补的回归测试：评测中断以后接着跑、裁判理由里的自我否定（清单 #76、#77）。 */
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { afterAll, describe, expect, it } from 'vitest';
import { Book } from '../src/book.js';
import { readMeta, readRounds, rejudge, runEval, type Arm } from '../src/eval.js';
import { Llm, LlmError } from '../src/llm.js';
import { countIssues } from '../src/metrics.js';
import { countChars, singleSpaced } from '../src/text.js';

const opening = await readFile(new URL('./fixtures/opening.txt', import.meta.url), 'utf8');
const clean = await readFile(new URL('./fixtures/clean.txt', import.meta.url), 'utf8');

function fake(responses: string[]): Llm {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}

const json = (x: unknown) => JSON.stringify(x);
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象。';
const FACTS = '- 林晓十二年前失踪';
const importExtract = json({
  summary: '林晚收到失踪妹妹的照片，给周叙打电话。',
  characters: [{ name: '林晚', status: '刚收到照片', traits: '姐姐' }],
  newHooks: [], resolvedHooks: [], facts: [],
});
const plan = json({ goal: '林晚回想往事', beats: ['翻看照片', '找到日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' });
const sceneExtract = json({ summary: '林晚找到林晓的日记。', characters: [{ name: '林晚', status: '决定不睡', traits: '' }], newHooks: [], resolvedHooks: [], facts: [] });
const noIssues = json({ checks: [] });
/** 重跑时模型写出的另一段正文，和 clean 没有重合 */
const second = [
  '码头上的风比城里硬得多，吹得铁皮棚子哐哐作响。许平蹲在第七号仓库门口，用指甲抠开一只生锈的铜扣，里面掉出半张被水泡皱的船票。',
  '船票上的日期只剩下一个“九”字，墨迹晕成一团青灰。他把船票夹进工作证的塑料套里，抬头看见远处吊机的影子慢慢压过来，像一只收拢翅膀的大鸟。',
  '看仓库的老头从岗亭里探出头，问他找谁。许平说找一个二十年前在这里拍过照的人。老头笑了一声，说那时候拍照的只有照相馆的瘸子，早就搬去南边了。',
  '许平道了谢，沿着铁轨往回走。枕木之间长满了野苋菜，踩上去软绵绵的。他数到第四十三根的时候，口袋里的手机震了一下，是一条没有号码的短信。',
  '短信只有五个字：别再往下查。他站在原地，把这五个字看了三遍，然后删掉，继续朝出口的方向走，脚步比刚才慢了许多。',
].join('\n');
/** harness 组导入一块开头、写一轮要用的回复 */
const importOne = [importExtract, GENRE];
const oneRound = (text: string) => [plan, text, noIssues, sceneExtract];

type Role = Arm | 'judge';
/** 每个角色一份假模型；没给回复的角色，一调用就是 LlmError（“No more faux responses queued”） */
function roles(replies: Partial<Record<Role, string[]>>) {
  const llms: Record<Role, Llm> = { baseline: fake(replies.baseline ?? []), harness: fake(replies.harness ?? []), judge: fake(replies.judge ?? []) };
  return Object.assign((role: Role) => llms[role], { llms });
}

const exists = (p: string) => access(p).then(() => true, () => false);
/** 评测的结果文件夹都记在这里，这个文件的测试跑完以后一起删掉 */
const made: string[] = [];
const newDir = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nh-audit-eval-'));
  made.push(dir);
  return dir;
};
afterAll(async () => { await Promise.all(made.map((d) => rm(d, { recursive: true, force: true }))); });
const baseText = (outDir: string) => readFile(join(outDir, 'baseline', 'text.txt'), 'utf8');
const scenesOf = async (outDir: string) => (await new Book(join(outDir, 'harness')).state()).scenes.map((s) => `${s.index}:${s.source}`);
const collect = (into: string[]) => (m: string) => { into.push(m); };
/** 这一次运行有没有动过上次留下的东西 */
const repaired = (log: string[]) => log.filter((m) => /重建|撤回|重新导入/.test(m));

describe('评测中断以后接着跑（#76）', () => {
  it('直接续写：裁判那次调用失败，这一轮不落盘；重跑时从开头接着写，不会多出一轮没记录的', async () => {
    const outDir = await newDir();
    const opts = { outDir, seed: opening, facts: FACTS, rounds: 1, sceneChars: 500, arms: ['baseline'] as Arm[] };
    await expect(runEval({ ...opts, makeLlm: roles({ baseline: [clean] }) })).rejects.toThrow(LlmError);
    expect(await readRounds(outDir, 'baseline')).toEqual([]);
    expect(await baseText(outDir)).toBe(`${singleSpaced(opening)}\n`);

    const make = roles({ baseline: [second], judge: [noIssues] });
    const log: string[] = [];
    const { results } = await runEval({ ...opts, makeLlm: make, onEvent: collect(log) });
    expect(make.llms.baseline.calls[0]!.prompt).not.toContain('冰箱压缩机');          // 上一次没记下的那一轮不在全文里
    expect(results.map((r) => [r.arm, r.round, r.bookChars])).toEqual([['baseline', 1, countChars(opening) + countChars(second)]]);
    expect(await baseText(outDir)).toBe(`${singleSpaced(opening)}\n${second}\n`);
    expect(await readFile(join(outDir, results[0]!.sceneFile!), 'utf8')).toBe(`${second}\n`);
    expect(repaired(log)).toEqual([]);
  });

  it('直接续写：上次留下的 text.txt 比记录多出一轮（正文写了、这一轮没记下），重跑时按记录重建', async () => {
    const outDir = await newDir();
    const opts = { outDir, seed: opening, facts: FACTS, rounds: 2, sceneChars: 500, arms: ['baseline'] as Arm[] };
    await runEval({ ...opts, rounds: 1, makeLlm: roles({ baseline: [clean], judge: [noIssues] }) });
    const recorded = await baseText(outDir);
    expect(recorded).toBe(`${singleSpaced(opening)}\n${singleSpaced(clean)}\n`);
    // 第 2 轮的正文已经写进全文和 scenes/，这一轮却没有记进 rounds.jsonl（老版本在裁判之前就落盘；现在是停在两次写文件之间）
    const lost = '这一轮没有记录。许平在码头上等了一夜，天亮的时候船还没有来。';
    await writeFile(join(outDir, 'baseline', 'text.txt'), `${recorded.trim()}\n${lost}\n`, 'utf8');
    await writeFile(join(outDir, 'baseline', 'scenes', '0003.txt'), `${lost}\n`, 'utf8');

    const make = roles({ baseline: [second], judge: [noIssues] });
    const log: string[] = [];
    const { results } = await runEval({ ...opts, makeLlm: make, onEvent: collect(log) });
    expect(make.llms.baseline.calls[0]!.prompt).toContain('冰箱压缩机');              // 记下的第 1 轮还在
    expect(make.llms.baseline.calls[0]!.prompt).not.toContain('这一轮没有记录');
    expect(results.map((r) => [r.round, r.bookChars])).toEqual([
      [1, countChars(opening) + countChars(clean)],
      [2, countChars(opening) + countChars(clean) + countChars(second)],
    ]);
    expect(await baseText(outDir)).toBe(`${recorded.trim()}\n${second}\n`);
    expect(repaired(log)).toHaveLength(1);
    expect(repaired(log)[0]).toContain('text.txt');
  });

  it('harness：这一场已经存进书里、裁判失败，重跑时先撤回没记录的那一场再写这一轮', async () => {
    const outDir = await newDir();
    const opts = { outDir, seed: opening, facts: FACTS, rounds: 1, sceneChars: 500, arms: ['harness'] as Arm[] };
    await expect(runEval({ ...opts, makeLlm: roles({ harness: [...importOne, ...oneRound(clean)] }) })).rejects.toThrow(LlmError);
    expect(await readRounds(outDir, 'harness')).toEqual([]);
    expect(await scenesOf(outDir)).toEqual(['1:imported', '2:generated']);
    expect((await readMeta(outDir)).harnessImport?.calls).toBe(2);

    const make = roles({ harness: oneRound(second), judge: [noIssues] });
    const log: string[] = [];
    const { results } = await runEval({ ...opts, makeLlm: make, onEvent: collect(log) });
    // 没有重新导入：没有再写题材约定，导入的记录没变，书的文件夹也没被挪走
    expect(make.llms.harness.calls.map((c) => c.step)).not.toContain('genre');
    expect((await readMeta(outDir)).harnessImport?.calls).toBe(2);
    expect(await exists(join(outDir, 'trash'))).toBe(false);
    expect(await scenesOf(outDir)).toEqual(['1:imported', '2:generated']);
    expect(results.map((r) => [r.arm, r.round, r.sceneFile, r.bookChars])).toEqual([
      ['harness', 1, join('harness', 'scenes', '0002.txt'), countChars(opening) + countChars(second)],
    ]);
    expect(await readFile(join(outDir, 'harness', 'scenes', '0002.txt'), 'utf8')).toBe(`${second}\n`);
    // 撤回的那一场没有删，在书的 trash/ 里，日志里说了挪到哪儿
    expect(repaired(log)).toHaveLength(1);
    expect(repaired(log)[0]).toContain('第 2 场');
    const trashed = /正文挪到了 (.+?)）/.exec(repaired(log)[0]!)![1]!;
    expect(trashed.startsWith(join(outDir, 'harness', 'trash'))).toBe(true);
    expect(await readFile(trashed, 'utf8')).toContain('冰箱压缩机');
  });

  it('harness：导入开头时写题材约定的那次调用失败：再试一次算在导入里；还不成就当导入没做完，不带进第 1 轮', async () => {
    const opts = { seed: opening, facts: FACTS, rounds: 1, sceneChars: 500, arms: ['harness'] as Arm[] };
    /** 前 times 次 genre 调用失败 */
    const flaky = (times: number, replies: string[]) => {
      const make = roles({ harness: replies, judge: [noIssues] });
      const llm = make.llms.harness;
      const call = llm.call.bind(llm);
      llm.call = async (o) => {
        if (o.step === 'genre' && times-- > 0) throw new LlmError('genre 调用失败：模型服务断了一下');
        return call(o);
      };
      return make;
    };
    // 断了一次：导入里补上，开销记在导入上，第 1 轮和没出故障时一样是 4 次调用
    const once = await newDir();
    const ok = await runEval({ ...opts, outDir: once, makeLlm: flaky(1, [...importOne, ...oneRound(clean)]) });
    expect(ok.meta.harnessImport!.calls).toBe(2);
    expect(ok.results.map((r) => r.calls)).toEqual([4]);
    expect(await new Book(join(once, 'harness')).controlDoc('genre')).toBe(GENRE);

    // 两次都不成：报错，导入不算做完；原样重跑时挪开重新导入
    const twice = await newDir();
    await expect(runEval({ ...opts, outDir: twice, makeLlm: flaky(2, [...importOne, ...oneRound(clean)]) }))
      .rejects.toThrow(/genre 调用失败[^]*\n（这是评测里的导入：不用运行 nh import。/);
    expect((await readMeta(twice)).harnessImport).toBeUndefined();
    expect(await readRounds(twice, 'harness')).toEqual([]);
    const log: string[] = [];
    const again = await runEval({ ...opts, outDir: twice, makeLlm: flaky(0, [...importOne, ...oneRound(clean)]), onEvent: collect(log) });
    expect(repaired(log)).toHaveLength(1);
    expect(again.meta.harnessImport!.calls).toBe(2);
    expect(again.results.map((r) => r.calls)).toEqual([4]);
  });

  it('harness：导入开头的第一块就失败（连着两次），再重跑能导入完，并记下导入完成', async () => {
    const outDir = await newDir();
    const opts = { outDir, seed: opening, facts: FACTS, rounds: 1, sceneChars: 500, arms: ['harness'] as Arm[] };
    await expect(runEval({ ...opts, makeLlm: roles({}) })).rejects.toThrow();
    expect(await exists(join(outDir, 'harness', 'book.json'))).toBe(true);
    expect(await scenesOf(outDir)).toEqual([]);
    expect((await readMeta(outDir)).harnessImport).toBeUndefined();
    // 模型服务还是没起来：不会卡在“这本书还没有正文”，每次都是从头导入
    await expect(runEval({ ...opts, makeLlm: roles({}) })).rejects.toThrow();
    expect(await scenesOf(outDir)).toEqual([]);

    const log: string[] = [];
    const { meta, results } = await runEval({ ...opts, makeLlm: roles({ harness: [...importOne, ...oneRound(clean)], judge: [noIssues] }), onEvent: collect(log) });
    expect(meta.harnessImport?.calls).toBe(2);
    expect((await readMeta(outDir)).harnessImport?.calls).toBe(2);
    expect(await scenesOf(outDir)).toEqual(['1:imported', '2:generated']);
    expect(results.map((r) => r.bookChars)).toEqual([countChars(opening) + countChars(clean)]);
    expect(repaired(log)).toHaveLength(1);
    // 两次没导入完的文件夹都挪到了一边，同一秒里挪的也不会互相盖掉
    const aside = await readdir(join(outDir, 'trash'));
    expect(aside).toHaveLength(2);
    for (const name of aside) expect(await exists(join(outDir, 'trash', name, 'book.json'))).toBe(true);
  });

  it('harness：这本书正被别的进程写着（同一条评测命令又运行了一次，前一个还在导入开头）：不当成“上次没导入完”挪走', async () => {
    const outDir = await newDir();
    const opts = { outDir, seed: opening, facts: FACTS, rounds: 1, sceneChars: 500, arms: ['harness'] as Arm[] };
    await expect(runEval({ ...opts, makeLlm: roles({}) })).rejects.toThrow();          // 留下一本建了、没导入完的书
    const book = new Book(join(outDir, 'harness'));
    const full = () => roles({ harness: [...importOne, ...oneRound(clean)], judge: [noIssues] });
    // 导入全程拿着这本书的写锁：锁被占着，就是有人正在导入
    await book.withWriteLock(async () => {
      const make = full();
      const log: string[] = [];
      await expect(runEval({ ...opts, makeLlm: make, onEvent: collect(log) })).rejects.toThrow('这本书正在写入');
      expect(make.llms.harness.calls).toEqual([]);
      expect(log).toEqual([]);
      expect(await exists(join(outDir, 'trash'))).toBe(false);
      expect(await exists(book.configPath)).toBe(true);
    });
    // 锁放开了（那个进程结束了，或者被杀了）：这才是“上次没做完”，照常挪开重新导入
    const log: string[] = [];
    const { results } = await runEval({ ...opts, makeLlm: full(), onEvent: collect(log) });
    expect(results).toHaveLength(1);
    expect(repaired(log)).toHaveLength(1);
    expect(await readdir(join(outDir, 'trash'))).toHaveLength(1);
    expect(await scenesOf(outDir)).toEqual(['1:imported', '2:generated']);
  });

  it('harness：开头分两块、第二块失败，重跑时从头导入，两组还是同一个开头', async () => {
    const outDir = await newDir();
    const para = (who: string) => [opening.trim().split('\n').slice(1).join('\n'), clean.trim()].join('\n').replace(/林晚/g, who);
    const seed = [opening.trim().split('\n')[0], para('林晚'), para('沈知秋'), para('许平'), para('周岚'), para('陆衡')].join('\n');
    const opts = { outDir, seed, facts: FACTS, rounds: 1, sceneChars: 500, arms: ['baseline', 'harness'] as Arm[] };
    // 导入的报错末尾让人“用 nh import 再导入一次”，那是对写书说的；评测里另外说明不用，重跑评测命令就行
    await expect(runEval({ ...opts, makeLlm: roles({ harness: [importExtract] }) })).rejects.toThrow(/再导入一次，会从这里接着导\n（这是评测里的导入：不用运行 nh import。修好以后把评测命令原样再运行一次，开头会重新导入。）$/);
    expect(await scenesOf(outDir)).toEqual(['1:imported']);                       // 只导入了前一块
    const half = (await new Book(join(outDir, 'harness')).state()).scenes[0]!.chars;
    expect(half).toBeLessThan(countChars(seed));

    const log: string[] = [];
    const make = roles({ baseline: [clean], harness: [importExtract, importExtract, GENRE, ...oneRound(second)], judge: [noIssues, noIssues] });
    const { meta, results } = await runEval({ ...opts, makeLlm: make, onEvent: collect(log) });
    expect(meta.harnessImport?.calls).toBe(3);                                   // 两块，加上题材约定
    expect(await scenesOf(outDir)).toEqual(['1:imported', '2:imported', '3:generated']);
    const bookChars = Object.fromEntries(results.map((r) => [r.arm, r.bookChars]));
    expect(bookChars).toEqual({ baseline: countChars(seed) + countChars(clean), harness: countChars(seed) + countChars(second) });
    // 上次没导入完的那个文件夹没有删，挪到了评测文件夹的 trash/ 里
    const aside = await readdir(join(outDir, 'trash'));
    expect(aside).toHaveLength(1);
    expect(aside[0]).toMatch(/^\d{8}T\d{6}-harness$/);
    expect(await exists(join(outDir, 'trash', aside[0]!, 'book.json'))).toBe(true);
    expect(await exists(join(outDir, 'trash', aside[0]!, 'scenes', '0001.txt'))).toBe(true);
    expect(repaired(log)).toHaveLength(1);
    expect(repaired(log)[0]).toContain(join(outDir, 'trash', aside[0]!));
  });

  it('harness：这一轮提取失败，报错后面说明评测里接着跑就行、不要把留底收进书里，留底给评测文件夹下的完整路径', async () => {
    const outDir = await newDir();
    const opts = { outDir, seed: opening, facts: FACTS, rounds: 1, sceneChars: 500, arms: ['harness'] as Arm[] };
    // 写完、检查完，提取那一次没有回复
    const err: unknown = await runEval({ ...opts, makeLlm: roles({ harness: [...importOne, plan, clean, noIssues] }) }).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(LlmError);
    const message = (err as Error).message;
    expect(message).toMatch(/（在书的文件夹里），书没有改动\n（这是评测里的一轮：修好以后把评测命令原样再运行一次，这一轮会重新写。不要用 nh keep 把留底收进评测的书里/);
    expect(message).not.toContain('原样收下');
    const saved = /留底在 (.+scene\.txt)。）$/.exec(message)?.[1] ?? '';
    expect(saved.startsWith(join(outDir, 'harness', 'runs'))).toBe(true);
    expect((await readFile(saved, 'utf8')).trim()).toBe(clean.trim());
    expect(await scenesOf(outDir)).toEqual(['1:imported']);
    // 原样重跑：这一轮重新写，起点还是只有开头
    const { results } = await runEval({ ...opts, makeLlm: roles({ harness: oneRound(second), judge: [noIssues] }) });
    expect(results.map((r) => r.bookChars)).toEqual([countChars(opening) + countChars(second)]);
    expect(await scenesOf(outDir)).toEqual(['1:imported', '2:generated']);
  });

  it('harness：多出来的那一场撤回不了（没有撤回记录）时说清楚原因，书和记录都不动', async () => {
    const outDir = await newDir();
    const opts = { outDir, seed: opening, facts: FACTS, rounds: 1, sceneChars: 500, arms: ['harness'] as Arm[] };
    await expect(runEval({ ...opts, makeLlm: roles({ harness: [...importOne, ...oneRound(clean)] }) })).rejects.toThrow(LlmError);
    await rm(new Book(join(outDir, 'harness')).historyPath(2));

    const make = roles({ harness: oneRound(second), judge: [noIssues] });
    await expect(runEval({ ...opts, makeLlm: make })).rejects.toThrow(/多出 1 场.*撤回不了/);
    expect(make.llms.harness.calls).toEqual([]);
    expect(await scenesOf(outDir)).toEqual(['1:imported', '2:generated']);
    expect(await readFile(join(outDir, 'harness', 'scenes', '0002.txt'), 'utf8')).toContain('冰箱压缩机');
    expect(await readRounds(outDir, 'harness')).toEqual([]);
  });

  it('harness：没记下的那一场不在书末（老版本裁判失败以后接着跑过）：报错，不撤任何一场，记录和书都不动', async () => {
    const outDir = await newDir();
    const opts = { outDir, seed: opening, facts: FACTS, rounds: 2, sceneChars: 500, arms: ['harness'] as Arm[] };
    await runEval({ ...opts, makeLlm: roles({ harness: [...importOne, ...oneRound(clean), ...oneRound(second)], judge: [noIssues, noIssues] }) });
    // 老版本留下的样子：第 2 场写了没记下，后一场记成了第 1 轮。书里比记录多一场，多的不是最后那一场
    const rows = await readRounds(outDir, 'harness');
    expect(rows.map((r) => r.sceneFile)).toEqual([join('harness', 'scenes', '0002.txt'), join('harness', 'scenes', '0003.txt')]);
    const roundsPath = join(outDir, 'harness', 'rounds.jsonl');
    await writeFile(roundsPath, JSON.stringify({ ...rows[1]!, round: 1 }) + '\n', 'utf8');
    const files = [roundsPath, join(outDir, 'harness', 'state.json'), join(outDir, 'harness', 'scenes', '0003.txt')];
    const snapshot = () => Promise.all(files.map((f) => readFile(f, 'utf8')));
    const before = await snapshot();

    for (const rounds of [1, 2]) {                                              // 原样重跑、多跑一轮都一样
      const make = roles({ harness: oneRound(clean), judge: [noIssues] });
      const log: string[] = [];
      await expect(runEval({ ...opts, rounds, makeLlm: make, onEvent: collect(log) })).rejects.toThrow(/第 1 轮记的正文是 .*0003\.txt.*第 1 个生成的场次却是第 2 场/);
      expect(make.llms.harness.calls).toEqual([]);
      expect(repaired(log)).toEqual([]);
    }
    expect(await snapshot()).toEqual(before);
    expect(await scenesOf(outDir)).toEqual(['1:imported', '2:generated', '3:generated']);
    expect(await exists(join(outDir, 'harness', 'trash'))).toBe(false);
    // 记录还指着它当初判的那份正文，rejudge 照样能用
    const re = await rejudge(outDir, FACTS, { makeJudge: () => fake([noIssues]) });
    expect(re.results.map((r) => r.sceneFile)).toEqual([join('harness', 'scenes', '0003.txt')]);
  });

  it('直接续写：记下的某一轮正文文件不见了，没法按记录重建全文：报错，不拿剩下的凑', async () => {
    const outDir = await newDir();
    const opts = { outDir, seed: opening, facts: FACTS, rounds: 1, sceneChars: 500, arms: ['baseline'] as Arm[] };
    const { results } = await runEval({ ...opts, makeLlm: roles({ baseline: [clean], judge: [noIssues] }) });
    const text = await baseText(outDir);
    await rm(join(outDir, results[0]!.sceneFile!));

    const make = roles({ baseline: [second], judge: [noIssues] });
    await expect(runEval({ ...opts, rounds: 2, makeLlm: make })).rejects.toThrow(/第 1 轮的正文.*读不出来/);
    expect(make.llms.baseline.calls).toEqual([]);
    expect(await baseText(outDir)).toBe(text);
    expect(await readRounds(outDir, 'baseline')).toHaveLength(1);
    expect(await exists(join(outDir, 'trash'))).toBe(false);
  });

  it('harness：要撤回的那一场，正文文件本来就不在：照实说只恢复了状态，不报一个不存在的路径', async () => {
    const outDir = await newDir();
    const opts = { outDir, seed: opening, facts: FACTS, rounds: 1, sceneChars: 500, arms: ['harness'] as Arm[] };
    await expect(runEval({ ...opts, makeLlm: roles({ harness: [...importOne, ...oneRound(clean)] }) })).rejects.toThrow(LlmError);   // 裁判没有回复
    await rm(join(outDir, 'harness', 'scenes', '0002.txt'));

    const log: string[] = [];
    const { results } = await runEval({ ...opts, makeLlm: roles({ harness: oneRound(second), judge: [noIssues] }), onEvent: collect(log) });
    expect(repaired(log)).toHaveLength(1);
    expect(repaired(log)[0]).toContain('正文文件本来就不在');
    expect(repaired(log)[0]).not.toContain('挪到了');
    expect(results.map((r) => r.bookChars)).toEqual([countChars(opening) + countChars(second)]);
  });

  it('已经记了轮次的 harness 不会被当成“没导入完”挪走，哪怕 meta.json 里没有导入的记录', async () => {
    const outDir = await newDir();
    const opts = { outDir, seed: opening, facts: FACTS, rounds: 1, sceneChars: 500, arms: ['harness'] as Arm[] };
    await runEval({ ...opts, makeLlm: roles({ harness: [...importOne, ...oneRound(clean)], judge: [noIssues] }) });
    const { harnessImport: _i, seedHash: _s, factsHash: _f, ...old } = await readMeta(outDir);
    await writeFile(join(outDir, 'meta.json'), JSON.stringify(old, null, 2) + '\n', 'utf8');

    const log: string[] = [];
    const again = await runEval({ ...opts, makeLlm: roles({}), onEvent: collect(log) });     // 一次模型调用都不能有
    expect(again.results).toHaveLength(1);
    expect(await scenesOf(outDir)).toEqual(['1:imported', '2:generated']);
    expect(await exists(join(outDir, 'trash'))).toBe(false);
    expect(await exists(join(outDir, 'harness', 'trash'))).toBe(false);
    expect(log).toEqual([]);
  });

  it('两组都跑完的评测原样重跑：不调用模型，不撤回，不重建，文件都不变', async () => {
    const outDir = await newDir();
    const opts = { outDir, seed: opening, facts: FACTS, rounds: 1, sceneChars: 500, arms: ['baseline', 'harness'] as Arm[] };
    await runEval({ ...opts, makeLlm: roles({ baseline: [clean], harness: [...importOne, ...oneRound(second)], judge: [noIssues, noIssues] }) });
    const files = ['meta.json', join('baseline', 'text.txt'), join('baseline', 'rounds.jsonl'), join('harness', 'rounds.jsonl'), join('harness', 'state.json')];
    const snapshot = () => Promise.all(files.map((f) => readFile(join(outDir, f), 'utf8')));
    const before = await snapshot();

    const log: string[] = [];
    const again = await runEval({ ...opts, makeLlm: roles({}), onEvent: collect(log) });
    expect(again.results).toHaveLength(2);
    expect(await snapshot()).toEqual(before);
    expect(log).toEqual([]);
    expect(await exists(join(outDir, 'trash'))).toBe(false);
    expect(await exists(join(outDir, 'harness', 'trash'))).toBe(false);
  });

  it('续跑时换了开头或者设定表：报错，什么都不动；只差空白和空行的算同一份', async () => {
    const outDir = await newDir();
    const opts = { outDir, seed: opening, facts: FACTS, rounds: 1, sceneChars: 500, arms: ['baseline'] as Arm[] };
    const first = await runEval({ ...opts, makeLlm: roles({ baseline: [clean], judge: [noIssues] }) });
    expect(first.meta.seedHash).toMatch(/^[0-9a-f]{16}$/);
    expect(first.meta.factsHash).toMatch(/^[0-9a-f]{16}$/);
    const files = ['meta.json', join('baseline', 'text.txt'), join('baseline', 'rounds.jsonl')];
    const snapshot = () => Promise.all(files.map((f) => readFile(join(outDir, f), 'utf8')));
    const before = await snapshot();

    const more = () => roles({ baseline: [second], judge: [noIssues] });
    await expect(runEval({ ...opts, rounds: 2, seed: second, makeLlm: more() })).rejects.toThrow('开头');
    await expect(runEval({ ...opts, rounds: 2, facts: '- 完全不同的设定', makeLlm: more() })).rejects.toThrow('设定表');
    expect(await snapshot()).toEqual(before);

    const again = await runEval({ ...opts, seed: `\n${opening.replace(/\n/g, '\n\n')}\n\n`, facts: `\n${FACTS}\n\n`, makeLlm: roles({}) });
    expect(again.results).toHaveLength(1);
    expect(await snapshot()).toEqual(before);
  });

  it('早先的评测、全文里夹着一轮没记下来的正文（老版本裁判失败以后接着跑过）：拦住，但不说成换了开头', async () => {
    const outDir = await newDir();
    const opts = { outDir, seed: opening, facts: FACTS, rounds: 1, sceneChars: 500, arms: ['baseline'] as Arm[] };
    await runEval({ ...opts, makeLlm: roles({ baseline: [clean], judge: [noIssues] }) });
    const { seedHash: _s, factsHash: _f, ...old } = await readMeta(outDir);
    await writeFile(join(outDir, 'meta.json'), JSON.stringify(old, null, 2) + '\n', 'utf8');
    // 老版本留下的样子：开头，一轮写了没记下的，然后才是记成第 1 轮的那一场
    const polluted = `${singleSpaced(opening)}\n${second}\n${clean.trim()}\n`;
    await writeFile(join(outDir, 'baseline', 'text.txt'), polluted, 'utf8');

    for (const rounds of [1, 2]) {
      const make = roles({ baseline: [second], judge: [noIssues] });
      const err: unknown = await runEval({ ...opts, rounds, makeLlm: make }).then(() => null, (e: unknown) => e);
      expect((err as Error).message).toMatch(/开头对得上.*夹着没记下来的正文.*换一个文件夹重跑/);
      expect((err as Error).message).not.toContain('换了开头');
      expect(make.llms.baseline.calls).toEqual([]);
    }
    expect(await baseText(outDir)).toBe(polluted);
    expect(await readRounds(outDir, 'baseline')).toHaveLength(1);
    expect(await exists(join(outDir, 'trash'))).toBe(false);
    // 真的换了开头，还是原来那句
    await expect(runEval({ ...opts, seed: second, makeLlm: roles({}) })).rejects.toThrow('多半是换了开头');
  });

  it('早先的评测没记开头和设定表的指纹：不比、不补，照常接着跑；直接续写的全文开头对不上时照样拦住', async () => {
    const outDir = await newDir();
    const opts = { outDir, seed: opening, facts: FACTS, rounds: 1, sceneChars: 500, arms: ['baseline'] as Arm[] };
    await runEval({ ...opts, makeLlm: roles({ baseline: [clean], judge: [noIssues] }) });
    const { seedHash: _s, factsHash: _f, ...old } = await readMeta(outDir);
    await writeFile(join(outDir, 'meta.json'), JSON.stringify(old, null, 2) + '\n', 'utf8');

    const again = await runEval({ ...opts, rounds: 2, facts: '- 另一份设定', makeLlm: roles({ baseline: [second], judge: [noIssues] }) });
    expect(again.results).toHaveLength(2);
    expect(await readMeta(outDir)).toEqual({ ...old, rounds: 2 });

    const text = await baseText(outDir);
    await expect(runEval({ ...opts, rounds: 3, seed: second, makeLlm: roles({ baseline: [clean], judge: [noIssues] }) })).rejects.toThrow('开头');
    expect(await baseText(outDir)).toBe(text);
    expect(await readRounds(outDir, 'baseline')).toHaveLength(2);
  });

  it('rejudge 换了设定表、判完一组以后失败：接着跑评测要拦住（哪份设定表都不行），rejudge 跑完才放行', async () => {
    const outDir = await newDir();
    const opts = { outDir, seed: opening, facts: FACTS, rounds: 1, sceneChars: 500, arms: ['baseline', 'harness'] as Arm[] };
    const first = await runEval({ ...opts, makeLlm: roles({ baseline: [clean], harness: [...importOne, ...oneRound(second)], judge: [noIssues, noIssues] }) });
    const changed = '- 林晓十二年前失踪\n- 林晚住在老城区';
    const hit = json({ checks: [{ fact: '林晚住在老城区', evidence: clean.trim().slice(0, 12), reason: '住处对不上', verdict: '矛盾' }] });

    // 第一组的裁判就失败：什么都没改写，不留标记，照常能接着跑
    await expect(rejudge(outDir, changed, { makeJudge: () => fake([]) })).rejects.toThrow(LlmError);
    expect(await readMeta(outDir)).toEqual(first.meta);

    // 直接续写组按新表判完写回去了，harness 组的裁判失败
    await expect(rejudge(outDir, changed, { makeJudge: () => fake([hit]) })).rejects.toThrow(LlmError);
    expect((await readRounds(outDir, 'baseline')).map((r) => r.issues.length)).toEqual([1]);
    expect((await readRounds(outDir, 'harness')).map((r) => r.issues.length)).toEqual([0]);
    const stuck = await readMeta(outDir);
    expect(stuck).toEqual({ ...first.meta, rejudging: true });

    const more = () => roles({ baseline: [second], harness: oneRound(clean), judge: [noIssues, noIssues] });
    for (const facts of [FACTS, changed]) {
      const make = more();
      await expect(runEval({ ...opts, rounds: 2, facts, makeLlm: make })).rejects.toThrow('上次 rejudge 没有做完');
      expect([make.llms.baseline.calls, make.llms.harness.calls, make.llms.judge.calls]).toEqual([[], [], []]);
    }
    expect(await readMeta(outDir)).toEqual(stuck);

    // rejudge 跑完：标记去掉，指纹换成新表的
    const re = await rejudge(outDir, changed, { makeJudge: () => fake([hit, noIssues]) });
    expect(re.meta.rejudging).toBeUndefined();
    expect((await readMeta(outDir)).rejudging).toBeUndefined();
    await expect(runEval({ ...opts, rounds: 2, makeLlm: more() })).rejects.toThrow('设定表');
    const next = await runEval({ ...opts, rounds: 2, facts: changed, makeLlm: more() });
    expect(next.results.map((r) => [r.arm, r.round])).toEqual([['baseline', 1], ['baseline', 2], ['harness', 1], ['harness', 2]]);
  });

  it('rejudge 可以换设定表；换过以后接着跑评测，要用换过的那一份', async () => {
    const outDir = await newDir();
    const opts = { outDir, seed: opening, facts: FACTS, rounds: 1, sceneChars: 500, arms: ['baseline'] as Arm[] };
    await runEval({ ...opts, makeLlm: roles({ baseline: [clean], judge: [noIssues] }) });
    const changed = '- 林晓十二年前失踪\n- 林晚住在老城区';
    const re = await rejudge(outDir, changed, { makeJudge: () => fake([noIssues]) });
    expect(re.results).toHaveLength(1);

    const more = () => roles({ baseline: [second], judge: [noIssues] });
    await expect(runEval({ ...opts, rounds: 2, makeLlm: more() })).rejects.toThrow('设定表');       // 还用原来的：已有的轮次不是按它判的了
    const next = await runEval({ ...opts, rounds: 2, facts: changed, makeLlm: more() });
    expect(next.results.map((r) => r.round)).toEqual([1, 2]);
  });
});

describe('理由里的自我否定（#77）', () => {
  const scene = clean.replace('思绪飘回了十二年前。', '思绪飘回了十年前。');
  const facts = '- 林晓在十二年前失踪。';
  /** 结论是“矛盾”、两处引用都核对得上，只换理由 */
  const judged = (reason: string) => countIssues([{ fact: '林晓在十二年前失踪', evidence: '思绪飘回了十年前', reason, verdict: '矛盾' }], scene, facts);

  it.each([
    '年数与设定不符',
    '正文写十年，不符合设定的十二年',
    '年数不符合设定',
    '失踪的年数并不符合设定',
    '不太符合设定',
    '难以符合设定',
    '并非符合设定',
    '是否符合设定先不说，年数对不上',
    '十年和十二年对不上，无法与设定一致',
    '正文的年数未与设定一致',
    '没有与设定一致',
    '这和设定不冲突吗？设定写的是十二年，正文写成了十年',
    '正文写十年，设定是十二年，两者存在矛盾',
    '时间对不上',
    '开头说失踪了十二年',
    // 不是双重否定：“无”后面跟的不是“不”
    '年数无疑不符合设定',
    '毫无疑问不符合设定',
  ])('“%s”说的是有矛盾：计入', (reason) => {
    const { counted, dropped } = judged(reason);
    expect(counted.map((x) => x.claim)).toEqual([reason]);
    expect(dropped).toEqual([]);
  });

  it.each([
    '设定没有规定，这里没有矛盾',
    '这里没有矛盾',
    '正文符合设定',
    '完全符合设定',
    '两处并不冲突',
    '和设定不冲突',
    '与设定一致，不算问题',
    // 双重否定也是承认没问题
    '经核对，这一段没有不符合设定的地方',
    '并无不符合设定之处',
    '并非不符合设定',
    '未发现任何不符合设定的内容',
    '正文的年数无不与设定一致',
    '没有不与设定一致的地方',
    // 先说不算矛盾、后面又指出矛盾的长理由：仍然不计入，偏保守的一边
    '人物称呼不算矛盾，但年数从十二年变成了十年，是矛盾',
  ])('“%s”是自己承认没问题：不计入', (reason) => {
    const { counted, dropped } = judged(reason);
    expect(counted).toEqual([]);
    expect(dropped.map((x) => x.reason)).toEqual([reason]);
  });
});
