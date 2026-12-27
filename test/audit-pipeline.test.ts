/**
 * 审查后补的回归测试（流水线）：导入旧稿中途失败后的续传和报错、导完以后的收尾、空稿、CRLF 的替代摘要、
 * 润色扩写时作者原稿里本来就有的写法、提取失败时给正文留底、运行记录里的路径。
 */
import { existsSync, readdirSync, rmdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Book, emptyState, type Config, type State } from '../src/book.js';
import { LlmError, type Llm } from '../src/llm.js';
import { applyExtract, failedSceneOf, importText, keepText, writeNextScene, type Extract, type PipelineEvent, type Plan } from '../src/pipeline.js';
import { runAction, statusText, type ChatEvent } from '../src/session.js';
import { clip, countChars } from '../src/text.js';
import { fakeLlm } from './helpers/audit-p.js';

const opening = await readFile(new URL('./fixtures/opening.txt', import.meta.url), 'utf8');
const clean = (await readFile(new URL('./fixtures/clean.txt', import.meta.url), 'utf8')).trim();
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
const json = (x: unknown) => JSON.stringify(x);
const noIssues = json({ checks: [] });
const BAD = '这不是 JSON';
/** 提取连续三次拿不到合法的 JSON，llm.json 就放弃 */
const extractFails = [BAD, BAD, BAD];

const stepsOf = (events: (PipelineEvent | ChatEvent)[]) => events.filter((e) => e.type === 'step').map((e) => (e as { text: string }).text);
const calls = (llm: Llm) => llm.calls.map((c) => c.step);
const caught = async (work: Promise<unknown>): Promise<Error> => {
  try { await work; } catch (e) { return e as Error; }
  throw new Error('应该出错，却成功了');
};

/** 八段各两百七十来字、互不相同的旧稿：importChunk=500 时每两段一块，正好四块，各块以甲、丙、戊、庚开头 */
const MARKS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛'];
const paragraph = (m: string) => `${m}段开头。${`${m}地的雨下了一整夜，码头上的灯一盏一盏灭了。`.repeat(12)}`;
const manuscript = MARKS.map(paragraph).join('\n');
/** 第 k 块（从 0 数）的提取结果：各记一条能在这一块里找到依据的事实 */
const exFor = (k: number) => json({
  summary: '码头下着雨。', characters: [], newHooks: [], resolvedHooks: [], relations: [],
  facts: [{ text: `${MARKS[2 * k]}地的雨下了一整夜`, evidence: `${MARKS[2 * k]}地的雨下了一整夜` }],
} satisfies Extract);
const anyEx = json({ summary: '码头下着雨。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] } satisfies Extract);
/** 报错里引的那一块的开头：二十来个字。怎么截由 clip 定，这里只管是这一块的开头 */
const head = (m: string) => clip(paragraph(m), 20);

/** 临时的书都建在这里记下的文件夹里，这个文件的测试跑完以后一起删掉（不留在系统的临时目录里越积越多） */
const made: string[] = [];
const tmp = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nh-audit-'));
  made.push(dir);
  return dir;
};
afterAll(async () => { await Promise.all(made.map((d) => rm(d, { recursive: true, force: true }))); });

/** 一本空书；题材约定先写好，导入就只调用提取 */
async function emptyBook(overrides: Partial<Config> = {}, genre = GENRE): Promise<Book> {
  const book = await Book.create(await tmp(), '码头', { importChunk: 500, ...overrides });
  if (genre) await book.setControlDoc('genre', genre);
  return book;
}
const firstChars = async (book: Book) => Promise.all((await book.state()).scenes.map(async (s) => (await book.sceneText(s.index))[0]));
/** 导入留下的运行记录文件夹。同一秒里建的第二个，名字后面多一截随机的字（见 Book.newRunDir），也要算上 */
const importRuns = async (book: Book) => (await readdir(join(book.dir, 'runs'))).filter((d) => /-import(-|$)/.test(d)).sort();
const noSpace = (s: string) => s.replace(/\s/g, '');

describe('导入旧稿中途失败：说清导到了哪里，重跑接着导', () => {
  /** 第 3 块提取失败，书里留下前 2 块 */
  async function half(): Promise<{ book: Book; error: Error; llm: Llm }> {
    const book = await emptyBook();
    const { llm } = fakeLlm([exFor(0), exFor(1), ...extractFails]);
    const error = await caught(importText(book, llm, manuscript));
    return { book, error, llm };
  }

  it('报错以原来的错误开头，后面写明前几块存成了哪几场、从哪一块起没导、怎么接着来', async () => {
    const { book, error } = await half();
    const original = (error.cause as Error).message;
    expect(original).toContain('没有得到合法的 JSON');
    expect(error.message.startsWith(original)).toBe(true);
    expect(error.message.slice(original.length)).toBe(`。前 2 块已经存为第 1–2 场，第 3 块（开头是“${head('戊')}”）起没有导入；修好以后用 nh import 把同一份稿子再导入一次，会从这里接着导`);
    // 引的是这一块的开头，只有二十来个字，不是把整块正文贴进报错
    expect(head('戊')).toMatch(/^戊段开头。/);
    expect(head('戊').length).toBeLessThan(30);
    // 别处按错误的种类判断的，照样认得
    expect(error).toBeInstanceOf(LlmError);
    expect(await firstChars(book)).toEqual(['甲', '丙']);
    // 这次已经做完的调用也留了记录
    const [run] = await importRuns(book);
    const saved = JSON.parse(await readFile(join(book.dir, 'runs', run!, 'calls.json'), 'utf8')) as { step: string }[];
    expect(saved.map((c) => c.step).slice(0, 2)).toEqual(['extract', 'extract']);
  });

  it('原样重跑：跳过已经在书里的前 2 块并说明，每一块在书里只出现一次', async () => {
    const { book } = await half();
    const { llm } = fakeLlm([exFor(2), exFor(3)]);
    const events: PipelineEvent[] = [];
    const r = await importText(book, llm, manuscript, (e) => events.push(e));
    expect(calls(llm)).toEqual(['extract', 'extract']);
    expect(r).toMatchObject({ scenes: 4, skipped: 2 });
    const steps = stepsOf(events);
    expect(steps[0]).toMatch(/^前 2 块已经在书里（第 1–2 场），从第 3 块接着导/);
    // 故意把同一份稿子再导一遍的人，要知道为什么被跳过、该怎么办
    expect(steps[0]).toContain('keep');
    expect(steps.filter((s) => s.startsWith('导入第'))).toEqual([expect.stringMatching(/^导入第 3\/4 块/), expect.stringMatching(/^导入第 4\/4 块/)]);
    const state = await book.state();
    expect(await firstChars(book)).toEqual(['甲', '丙', '戊', '庚']);
    expect(noSpace(await book.fullText(state))).toBe(noSpace(manuscript));
    expect(state.facts.map((f) => f.text)).toEqual([0, 1, 2, 3].map((k) => `${MARKS[2 * k]}地的雨下了一整夜`));
    expect(state.scenes.every((s) => s.source === 'imported')).toBe(true);
  });

  it('重跑时第 3 块又失败：报错里的进度把上次存下的也算上', async () => {
    const { book } = await half();
    const { llm } = fakeLlm(extractFails);
    const error = await caught(importText(book, llm, manuscript));
    expect(error.message).toContain(`前 2 块已经存为第 1–2 场，第 3 块（开头是“${head('戊')}”）起没有导入`);
    expect(await firstChars(book)).toEqual(['甲', '丙']);
  });

  it('整份稿子已经在书里：不调用模型，不重复导入，说明原因和办法', async () => {
    const book = await emptyBook();
    await importText(book, fakeLlm([0, 1, 2, 3].map(exFor)).llm, manuscript);
    const before = await readFile(book.statePath, 'utf8');
    const runs = await importRuns(book);
    const { llm } = fakeLlm([]);
    const events: PipelineEvent[] = [];
    const r = await importText(book, llm, manuscript, (e) => events.push(e));
    expect(llm.calls).toEqual([]);
    expect(r).toMatchObject({ scenes: 4, skipped: 4, rejected: [] });
    expect(stepsOf(events)).toEqual([expect.stringMatching(/已经全部在书里（第 1–4 场），没有重复导入.*keep/)]);
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    // 什么都没做，就不留一个空的运行记录文件夹
    expect(await importRuns(book)).toEqual(runs);
  });

  it('第 1 块就失败：一块都没存，原样抛出', async () => {
    const book = await emptyBook();
    const original = new LlmError('extract：模型服务断开了');
    const llm = { calls: [], json: async () => { throw original; } } as unknown as Llm;
    expect(await caught(importText(book, llm, manuscript))).toBe(original);
    expect(original.message).toBe('extract：模型服务断开了');
    expect((await book.state()).scenes).toEqual([]);
  });

  it('不是模型的错（比如存盘失败）也说清进度，原来的错误留在 cause 里', async () => {
    const book = await emptyBook();
    const original = Object.assign(new Error('磁盘满了'), { status: 507 });
    let n = 0;
    const llm = { calls: [], json: async () => { if (++n === 2) throw original; return JSON.parse(anyEx) as Extract; } } as unknown as Llm;
    const error = await caught(importText(book, llm, manuscript));
    expect(error.message.startsWith(`磁盘满了。前 1 块已经存为第 1 场，第 2 块（开头是“${head('丙')}”）起没有导入`)).toBe(true);
    expect(error).not.toBeInstanceOf(LlmError);
    expect(error.cause).toBe(original);
    // 原来的错误上带着的别的字段（网页用 status 定状态码）也还在
    expect(error).toMatchObject({ status: 507 });
  });

  it('书里先有写出来的场次：报错里的场次范围是这次存下的那几场，不是书的开头', async () => {
    const book = await emptyBook();
    const written = (index: number) => ({ index, source: 'generated' as const, chars: 10, summary: '她出了门。', createdAt: '2026-12-01T00:00:00Z' });
    await book.commit('写出来的第一场。', { ...emptyState(), scenes: [written(1)] });
    await book.commit('写出来的第二场。', { ...emptyState(), scenes: [written(1), written(2)] });
    const error = await caught(importText(book, fakeLlm([anyEx, anyEx, ...extractFails]).llm, manuscript));
    expect(error.message).toContain(`前 2 块已经存为第 3–4 场，第 3 块（开头是“${head('戊')}”）起没有导入`);
    expect(await firstChars(book)).toEqual(['写', '写', '甲', '丙']);
  });

  it('出错时这次的调用记录也写不下来：抛出的还是带着进度的原来的错误', async () => {
    const book = await emptyBook();
    const original = new LlmError('extract：模型服务断开了');
    let n = 0;
    const llm = {
      calls: [],
      json: async () => {
        if (++n < 2) return JSON.parse(anyEx) as Extract;
        // 这次导入的记录文件夹没了：留调用记录这一步会失败
        for (const d of await importRuns(book)) await rm(join(book.dir, 'runs', d), { recursive: true });
        throw original;
      },
    } as unknown as Llm;
    const error = await caught(importText(book, llm, manuscript));
    expect(error).toBeInstanceOf(LlmError);
    expect(error.cause).toBe(original);
    expect(error.message.startsWith(`extract：模型服务断开了。前 1 块已经存为第 1 场，第 2 块（开头是“${head('丙')}”）起没有导入`)).toBe(true);
    expect(await importRuns(book)).toEqual([]);
  });

  it('书末的导入场次比这份稿子的块还多：照常比对，不出错', async () => {
    const book = await emptyBook();
    await importText(book, fakeLlm(Array<string>(4).fill(anyEx)).llm, manuscript);
    // 只有前四段（两块）的另一份稿子：书末四场都是导入的，但最后两场不是它的开头
    const firstHalf = MARKS.slice(0, 4).map(paragraph).join('\n');
    const { llm } = fakeLlm([anyEx, anyEx]);
    expect(await importText(book, llm, firstHalf)).toMatchObject({ scenes: 2, skipped: 0 });
    expect(await firstChars(book)).toEqual(['甲', '丙', '戊', '庚', '甲', '丙']);
  });

  it('原样收下不走续传：书末一场是导入的同一段，再原样收下还是多出一场', async () => {
    const text = '她把信放进口袋，走出了门。\n雨还在下。';
    const book = await emptyBook();
    await importText(book, fakeLlm([anyEx]).llm, text);
    const { llm } = fakeLlm([anyEx]);
    await keepText(book, llm, text);
    expect(calls(llm)).toEqual(['extract']);
    const scenes = (await book.state()).scenes;
    expect(scenes).toHaveLength(2);
    expect(scenes[1]!.keepGroup).toBeTruthy();
  });

  it('书里原来就有别的导入场次：只跳过和这份稿子开头对得上的那几场', async () => {
    const book = await emptyBook();
    const earlier = ['子', '丑', '寅', '卯'].map(paragraph).join('\n');          // 另一份稿子，两块
    await importText(book, fakeLlm([anyEx, anyEx]).llm, earlier);
    await caught(importText(book, fakeLlm([anyEx, anyEx, ...extractFails]).llm, manuscript));
    expect(await firstChars(book)).toEqual(['子', '寅', '甲', '丙']);
    const { llm } = fakeLlm([anyEx, anyEx]);
    const events: PipelineEvent[] = [];
    const r = await importText(book, llm, manuscript, (e) => events.push(e));
    expect(r).toMatchObject({ scenes: 4, skipped: 2 });
    expect(stepsOf(events)[0]).toMatch(/^前 2 块已经在书里（第 3–4 场），从第 3 块接着导/);
    expect(await firstChars(book)).toEqual(['子', '寅', '甲', '丙', '戊', '庚']);
  });

  it('段落开头缩进、CRLF 换行的旧稿：存进书里的每一块去掉了首尾空白，重跑照样认得出前 2 块', async () => {
    // 中文旧稿多半是这样：每段开头两个全角空格，Windows 记事本存的是 CRLF。切出来的块头上带缩进、尾上带 \r
    const indented = MARKS.map((m) => `　　${paragraph(m)}`).join('\r\n');
    const book = await emptyBook();
    await caught(importText(book, fakeLlm([anyEx, anyEx, ...extractFails]).llm, indented));
    expect(await firstChars(book)).toEqual(['甲', '丙']);
    const { llm } = fakeLlm([anyEx, anyEx]);
    expect(await importText(book, llm, indented)).toMatchObject({ scenes: 4, skipped: 2 });
    expect(calls(llm)).toEqual(['extract', 'extract']);
    expect(await firstChars(book)).toEqual(['甲', '丙', '戊', '庚']);
    expect(noSpace(await book.fullText(await book.state()))).toBe(noSpace(indented));
  });

  it('稿子开头有两块一模一样：按对得上的最多块数跳过，不把第 2 块再导一遍', async () => {
    const repeated = ['甲', '乙', '甲', '乙', '丙', '丁'].map(paragraph).join('\n');
    const book = await emptyBook();
    await caught(importText(book, fakeLlm([anyEx, anyEx, ...extractFails]).llm, repeated));
    expect(await firstChars(book)).toEqual(['甲', '甲']);
    const { llm } = fakeLlm([anyEx]);
    expect(await importText(book, llm, repeated)).toMatchObject({ scenes: 3, skipped: 2 });
    expect(calls(llm)).toEqual(['extract']);
    expect(await firstChars(book)).toEqual(['甲', '甲', '丙']);
  });

  it('书末那一场的正文文件读不出来：当成对不上，照常整份导入，不因为多看了这一眼就导不进去', async () => {
    const { book } = await half();
    await rm(book.scenePath(2));
    const { llm } = fakeLlm([0, 1, 2, 3].map(exFor));
    expect(await importText(book, llm, manuscript)).toMatchObject({ scenes: 4, skipped: 0 });
    expect((await book.state()).scenes.map((s) => s.index)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('改过 importChunk 以后块对不上：按字认出已经在书里的那一段，从它后面接着导，不重复也不丢字', async () => {
    const { book } = await half();
    const cfg = JSON.parse(await readFile(book.configPath, 'utf8')) as Config;
    await writeFile(book.configPath, JSON.stringify({ ...cfg, importChunk: 800 }), 'utf8');
    const { llm } = fakeLlm(Array<string>(2).fill(anyEx));
    const events: PipelineEvent[] = [];
    const r = await importText(book, llm, manuscript, (e) => events.push(e));
    // 剩下的四段按新的 importChunk 另切成两块；scenes 把已经在书里的 2 场也算上
    expect(r).toMatchObject({ scenes: 4, skipped: 2 });
    expect(calls(llm)).toEqual(['extract', 'extract']);
    const steps = stepsOf(events);
    expect(steps[0]).toMatch(/^书末的第 1–2 场就是这份稿子的开头/);
    expect(steps[0]).toContain(`从“${head('戊')}”接着导，剩下的切成 2 块`);
    expect(steps[0]).toContain('keep');
    expect(steps.filter((s) => s.startsWith('导入第'))).toEqual([expect.stringMatching(/^导入第 3\/4 块/), expect.stringMatching(/^导入第 4\/4 块/)]);
    expect(await firstChars(book)).toEqual(['甲', '丙', '戊', '辛']);
    expect(noSpace(await book.fullText(await book.state()))).toBe(noSpace(manuscript));
  });

  it('两次之间换行符变了（LF 存成了 CRLF，或者反过来）：照样接着导', async () => {
    for (const [first, second] of [[manuscript, manuscript.replace(/\n/g, '\r\n')], [manuscript.replace(/\n/g, '\r\n'), manuscript]] as const) {
      const book = await emptyBook();
      await caught(importText(book, fakeLlm([anyEx, anyEx, ...extractFails]).llm, first));
      const { llm } = fakeLlm([anyEx, anyEx]);
      expect(await importText(book, llm, second)).toMatchObject({ scenes: 4, skipped: 2 });
      expect(calls(llm)).toEqual(['extract', 'extract']);
      expect(await firstChars(book)).toEqual(['甲', '丙', '戊', '庚']);
      expect(noSpace(await book.fullText(await book.state()))).toBe(noSpace(manuscript));
    }
  });

  it('按字接着导的那一次又失败：报错里的进度把原来就在书里的也算上，再跑一次还是接着导', async () => {
    const { book } = await half();
    const cfg = JSON.parse(await readFile(book.configPath, 'utf8')) as Config;
    await writeFile(book.configPath, JSON.stringify({ ...cfg, importChunk: 800 }), 'utf8');
    const error = await caught(importText(book, fakeLlm([anyEx, ...extractFails]).llm, manuscript));
    expect(error.message).toContain(`前 3 块已经存为第 1–3 场，第 4 块（开头是“${head('辛')}”）起没有导入`);
    const { llm } = fakeLlm([anyEx]);
    expect(await importText(book, llm, manuscript)).toMatchObject({ scenes: 4, skipped: 3 });
    expect(await firstChars(book)).toEqual(['甲', '丙', '戊', '辛']);
    expect(noSpace(await book.fullText(await book.state()))).toBe(noSpace(manuscript));
  });

  it('已经导入的场次后来改过：没法接着导，照常整份导入，但先提醒这次会重复', async () => {
    const { book } = await half();
    const state = await book.state();
    await writeFile(book.scenePath(1), (await book.sceneText(1)).replace('甲段开头。', '甲段开头，改过。'), 'utf8');
    const { llm } = fakeLlm(Array<string>(4).fill(anyEx));
    const events: PipelineEvent[] = [];
    expect(await importText(book, llm, manuscript, (e) => events.push(e))).toMatchObject({ scenes: 4, skipped: 0 });
    expect(stepsOf(events)[0]).toMatch(/^注意：第 2 场里的话在这份稿子里也有.*没法接着导.*会重复/);
    expect((await book.state()).scenes).toHaveLength(state.scenes.length + 4);
  });

  it('书末的导入场次和这份稿子没有关系，或者短得说明不了什么：不提醒，也不当成续传', async () => {
    const book = await emptyBook();
    await importText(book, fakeLlm([anyEx, anyEx]).llm, ['子', '丑', '寅', '卯'].map(paragraph).join('\n'));
    const events: PipelineEvent[] = [];
    expect(await importText(book, fakeLlm(Array<string>(4).fill(anyEx)).llm, manuscript, (e) => events.push(e))).toMatchObject({ scenes: 4, skipped: 0 });
    expect(stepsOf(events).every((s) => s.startsWith('导入第'))).toBe(true);

    // 书末一场只有一句“第一章”，新稿子正好也这样开头：不到一百个字，不能据此跳过新稿子的开头
    const short = await emptyBook();
    await importText(short, fakeLlm([anyEx]).llm, '第一章');
    const next = `第一章\n${manuscript}`;
    const seen: PipelineEvent[] = [];
    expect(await importText(short, fakeLlm(Array<string>(4).fill(anyEx)).llm, next, (e) => seen.push(e))).toMatchObject({ skipped: 0 });
    expect(stepsOf(seen).every((s) => s.startsWith('导入第'))).toBe(true);
    expect(noSpace(await short.fullText(await short.state()))).toBe(noSpace(`第一章${next}`));
  });

  it('只认普通导入存下的场次：模型写的、原样收下的，正文一样也不跳过', async () => {
    const text = '她把信放进口袋，走出了门。\n雨还在下。';
    const scene = (source: 'imported' | 'generated'): State => ({
      ...emptyState(), scenes: [{ index: 1, source, chars: countChars(text), summary: '她出了门。', createdAt: '2026-12-01T00:00:00Z' }],
    });
    // 对照：普通导入存下的同一段，会跳过
    const imported = await emptyBook();
    await imported.commit(text, scene('imported'));
    const none = fakeLlm([]).llm;
    expect(await importText(imported, none, text)).toMatchObject({ scenes: 1, skipped: 1 });
    expect(none.calls).toEqual([]);

    const generated = await emptyBook();
    await generated.commit(text, scene('generated'));
    expect(await importText(generated, fakeLlm([anyEx]).llm, text)).toMatchObject({ scenes: 1, skipped: 0 });
    expect((await generated.state()).scenes.map((s) => s.source)).toEqual(['generated', 'imported']);

    const kept = await emptyBook();
    await keepText(kept, fakeLlm([anyEx]).llm, text);
    expect((await kept.state()).scenes[0]!.keepGroup).toBeTruthy();
    expect(await importText(kept, fakeLlm([anyEx]).llm, text)).toMatchObject({ scenes: 1, skipped: 0 });
    expect((await kept.state()).scenes).toHaveLength(2);
  });

  it('原样收下不受影响：同一份稿子收两次就是两份，中途失败还是什么都不存', async () => {
    const text = '她把信放进口袋，走出了门。\n雨还在下。';
    const book = await emptyBook();
    await keepText(book, fakeLlm([anyEx]).llm, text);
    await keepText(book, fakeLlm([anyEx]).llm, text);
    expect((await book.state()).scenes).toHaveLength(2);
    const before = await readFile(book.statePath, 'utf8');
    const original = new LlmError('extract：模型服务断开了');
    let n = 0;
    const llm = { calls: [], json: async () => { if (++n === 2) throw original; return JSON.parse(anyEx) as Extract; } } as unknown as Llm;
    expect(await caught(keepText(book, llm, manuscript))).toBe(original);
    expect(original.message).toBe('extract：模型服务断开了');
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
  });
});

describe('导入的正文都存好以后，收尾出错不算导入失败', () => {
  it('题材约定没写成：照常返回，说明下次写作会再试；运行记录照样写下来', async () => {
    const book = await emptyBook({}, '');
    const { llm } = fakeLlm([0, 1, 2, 3].map(exFor));          // 没有给题材约定的回复：那一次调用会失败
    const events: PipelineEvent[] = [];
    const r = await importText(book, llm, manuscript, (e) => events.push(e));
    expect(r).toMatchObject({ scenes: 4, skipped: 0 });
    expect((await book.state()).scenes).toHaveLength(4);
    const note = stepsOf(events).find((s) => s.includes('正文已经保存，后续整理出错'))!;
    expect(note).toContain('题材约定没写成');
    expect(note).toContain('下次写作时会再试');
    const [run] = await importRuns(book);
    expect((JSON.parse(await readFile(join(book.dir, 'runs', run!, 'calls.json'), 'utf8')) as unknown[]).length).toBe(4);
    expect(JSON.parse(await readFile(join(book.dir, 'runs', run!, 'rejected.json'), 'utf8'))).toEqual([]);
    expect(await book.controlDoc('genre')).toBe('');
  });

  it('运行记录写不下来：照常返回，说明是记录没写成', async () => {
    const book = await emptyBook();
    const { llm } = fakeLlm([0, 1, 2, 3].map(exFor));
    const events: PipelineEvent[] = [];
    let broken = false;
    const r = await importText(book, llm, manuscript, (e) => {
      events.push(e);
      // 开始导入以后，把这次的运行记录文件夹换成一个普通文件
      if (broken || e.type !== 'step') return;
      broken = true;
      const dir = join(book.dir, 'runs', readdirSync(join(book.dir, 'runs')).find((d) => d.endsWith('-import'))!);
      rmdirSync(dir);
      writeFileSync(dir, '不是文件夹');
    });
    expect(broken).toBe(true);
    expect(r).toMatchObject({ scenes: 4 });
    expect((await book.state()).scenes).toHaveLength(4);
    const note = stepsOf(events).find((s) => s.includes('正文已经保存，后续整理出错'))!;
    expect(note).toContain('运行记录没写下来');
    expect(note).not.toContain('题材约定');
  });
});

describe('导入空的旧稿', () => {
  it('空文件、只有空白、只有 BOM：不调用模型，不存场次，说清楚', async () => {
    for (const blank of ['', '  \r\n\n\t ', '\uFEFF\n\n', '　　\n　']) {
      const book = await emptyBook();
      const { llm } = fakeLlm([anyEx]);
      await expect(importText(book, llm, blank)).rejects.toThrow('没有可导入的正文：文件是空的，或者只有空白。');
      expect(llm.calls).toEqual([]);
      expect((await book.state()).scenes).toEqual([]);
      expect(await readdir(join(book.dir, 'scenes'))).toEqual([]);
    }
  });

  it('正文中间夹着很长一段空白：不把纯空白的那一块存成 0 字的场次', async () => {
    const book = await emptyBook();
    const { llm } = fakeLlm([anyEx, anyEx, anyEx]);
    const r = await importText(book, llm, `${'甲'.repeat(140)}${' '.repeat(1200)}${'乙'.repeat(160)}`);
    // 怎么切由切块的规则定；要紧的是没有 0 字的场次，字一个不少，每一块只调用一次模型
    const chars = (await book.state()).scenes.map((s) => s.chars);
    expect(chars.every((n) => n > 0)).toBe(true);
    expect(chars.reduce((a, b) => a + b, 0)).toBe(300);
    expect(r.scenes).toBe(chars.length);
    expect(calls(llm)).toEqual(chars.map(() => 'extract'));
  });
});

describe('CRLF 的正文改用正文开头当摘要', () => {
  const ungrounded: Extract = { summary: '过了三十七天。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };

  it('回车和换行都换成空格，摘要里不留 \\r', () => {
    const { next } = applyExtract(emptyState(), ungrounded, '甲。\r\n乙。\r丙。\n丁。', 1, 'imported');
    expect(next.scenes[0]!.summary).toBe('（未通过核对）甲。 乙。 丙。 丁。');
  });

  it('原样收下 Windows 记事本存的稿子：状态和 /status 里都没有 \\r', async () => {
    const book = await emptyBook();
    await keepText(book, fakeLlm([json(ungrounded)]).llm, '她把钥匙放回抽屉。\r\n窗外的雨停了。\r\n楼下有人敲门。');
    expect((await book.state()).scenes[0]!.summary).toBe('（未通过核对）她把钥匙放回抽屉。 窗外的雨停了。 楼下有人敲门。');
    expect(await statusText(book)).not.toContain('\r');
    // 正文还是作者的原样
    expect(await book.sceneText(1)).toBe('她把钥匙放回抽屉。\r\n窗外的雨停了。\r\n楼下有人敲门。');
  });
});

const plan: Plan = {
  goal: '林晚在雨夜重新翻看妹妹的东西', beats: ['林晚放下电话走到窗边', '她翻出林晓的旧日记'],
  characters: ['林晚'], newCharacter: '', advanceHooks: ['H1'], mustAvoid: [], ending: '她合上日记',
};
const sceneEx = json({
  summary: '林晚在雨夜翻出林晓的旧日记。', characters: [{ name: '林晚', aliases: [], status: '决定今晚不睡', traits: '' }],
  newHooks: [], resolvedHooks: [], facts: [{ text: '林晓失踪那年十五岁', evidence: '那年林晓十五岁' }], relations: [],
} satisfies Extract);

/** 已经有第 1 场（开头）的书 */
async function seededBook(overrides: Partial<Config> = {}): Promise<Book> {
  const book = await Book.create(await tmp(), '雨夜来信', { sceneChars: 500, ...overrides });
  const state: State = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [
      { name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 },
      { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 },
    ],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [{ text: '约定的日期是十月十七日', scene: 1 }],
    relations: [],
    nextHookId: 2,
  };
  await book.commit(opening, state);
  await book.setControlDoc('genre', GENRE);
  await book.setControlDoc('intent', '一个发生在海边小城的悬疑故事。');
  return book;
}

describe('润色、扩写：作者原稿里本来就有的写法不算模型的问题', () => {
  /** 只改了几个词的润色稿 */
  const polish = (draft: string) => draft.replace('心绪纷乱', '心里很乱').replace('发出沉闷的声响', '声音发闷').replace('显得格外刺耳', '格外刺耳');
  const NOTE = '正文里出现了写作资料的说法';

  it('原稿里有“资料上说”、括号里的旁白、阿拉伯数字的“第3场”：忠实的润色一版就过，句子都留着', async () => {
    const own = ['档案室的资料上说，周叙十二年前就调离了刑警队。', '她苦笑了一下（这种设定放在哪本小说里都嫌老套）。', '电视里在重播第3场比赛。'];
    const draft = `${clean}\n${own.join('\n')}`;
    const book = await seededBook();
    const { llm } = fakeLlm([polish(draft), noIssues, sceneEx]);
    const events: PipelineEvent[] = [];
    const r = await writeNextScene(book, llm, { assist: { mode: 'polish', draft }, onEvent: (e) => events.push(e) });
    expect(calls(llm)).toEqual(['polish-1', 'check-1', 'extract']);
    expect(r.attempts[0]!.problems).toEqual([]);
    const saved = await book.sceneText(2);
    for (const line of own) expect(saved).toContain(line);
    expect(stepsOf(events).some((s) => s.includes('写作资料漏进正文'))).toBe(false);
  });

  it('模型自己多写的照样算：原稿没有的说法、比原稿多出来的那一处', async () => {
    const draft = `${clean}\n档案室的资料上说，周叙十二年前就调离了刑警队。`;
    for (const added of ['如前文所述，雨还在下。', '根据资料，那座灯塔早就废弃了。']) {
      const book = await seededBook({ maxRetries: 1 });
      const { llm } = fakeLlm([`${polish(draft)}\n${added}`, polish(draft), noIssues, sceneEx]);
      const r = await writeNextScene(book, llm, { assist: { mode: 'polish', draft } });
      expect(calls(llm)).toEqual(['polish-1', 'polish-2', 'check-2', 'extract']);
      expect(r.attempts[0]!.problems).toEqual([expect.stringContaining(NOTE)]);
      expect(llm.calls[1]!.prompt).toContain('正文里不能出现悬念编号、场次编号');
      expect(r.chosenAttempt).toBe(2);
      expect(await book.sceneText(2)).not.toContain(added);
    }
  });

  it('每一版都有模型自己漏的：提醒作者时不把原稿里的那一处也算进去', async () => {
    const draft = `${clean}\n她苦笑了一下（这种设定放在哪本小说里都嫌老套）。`;
    const leaky = `${polish(draft)}\n如前文所述，雨还在下。`;
    const book = await seededBook({ maxRetries: 0 });
    const events: PipelineEvent[] = [];
    await writeNextScene(book, fakeLlm([leaky, noIssues, sceneEx]).llm, { assist: { mode: 'polish', draft }, onEvent: (e) => events.push(e) });
    const warn = stepsOf(events).find((s) => s.includes('写作资料漏进正文'))!;
    expect(warn).toContain('如前文所述');
    expect(warn).not.toContain('这种设定');
  });

  it('模型多写的那一处排在作者那一句前面：指出来的是模型写的，不是作者的句子', async () => {
    const mine = '档案室的资料上说，周叙十二年前就调离了刑警队。';
    const draft = `${clean}\n${mine}`;
    const book = await seededBook({ maxRetries: 0 });
    const events: PipelineEvent[] = [];
    const r = await writeNextScene(book, fakeLlm([`根据资料，那座灯塔早就废弃了。\n${polish(draft)}`, noIssues, sceneEx]).llm, {
      assist: { mode: 'polish', draft }, onEvent: (e) => events.push(e),
    });
    expect(r.attempts[0]!.problems).toEqual([expect.stringContaining('根据资料')]);
    const warn = stepsOf(events).find((s) => s.includes('写作资料漏进正文'))!;
    expect(warn).toContain('根据资料');
    expect(warn).not.toContain('档案室的资料上说');
    expect(await book.sceneText(2)).toContain(mine);
  });

  it('扩写：框架里写了“第3场比赛”，照着写进正文不算场次编号；模型自己多写的一处照样算', async () => {
    const outline = '林晚放下手机，走到窗边。\n她翻出林晓的旧日记。\n客厅的电视里正在重播第3场比赛，她没有心思看。';
    const faithful = `${clean}\n客厅的电视里正在重播第3场比赛，她没有心思看。`;
    const book = await seededBook();
    const { llm } = fakeLlm([faithful, noIssues, sceneEx]);
    const r = await writeNextScene(book, llm, { assist: { mode: 'expand', draft: outline } });
    expect(calls(llm)).toEqual(['expand-1', 'check-1', 'extract']);
    expect(r.attempts[0]!.problems).toEqual([]);
    expect(await book.sceneText(2)).toContain('第3场比赛');

    const again = await seededBook({ maxRetries: 1 });
    const second = fakeLlm([`${faithful}\n这已经是第4场了。`, faithful, noIssues, sceneEx]);
    const r2 = await writeNextScene(again, second.llm, { assist: { mode: 'expand', draft: outline } });
    expect(r2.attempts[0]!.problems).toEqual([expect.stringContaining('第4场')]);
    expect(r2.attempts[0]!.problems[0]).not.toContain('第3场');
    expect(r2.chosenAttempt).toBe(2);
  });

  it('润色动了作者那一句旁边的字：还是按种类一处抵一处，不算模型漏的', async () => {
    const draft = `${clean}\n她定了定神，档案室的资料上说周叙十二年前就调离了刑警队。`;
    // 紧挨着的“定了定神”改成了“稳住心神”：连着前后几个字比就对不上了，但这一处还是作者的
    const polished = `${polish(clean)}\n她稳住心神，档案室的资料上说周叙十二年前就调离了刑警队。`;
    const book = await seededBook();
    const { llm } = fakeLlm([polished, noIssues, sceneEx]);
    const r = await writeNextScene(book, llm, { assist: { mode: 'polish', draft } });
    expect(calls(llm)).toEqual(['polish-1', 'check-1', 'extract']);
    expect(r.attempts[0]!.problems).toEqual([]);
  });

  it('模型在前面多写一句，又动了作者那一句旁边的字：指出来的还是模型写的那一句', async () => {
    const draft = `${clean}\n她定了定神，档案室的资料上说周叙十二年前就调离了刑警队。`;
    // 连着前后几个字比，作者那一句对不上了；按种类照先后抵，抵掉的会是排在前面的、模型写的那一句
    const polished = `根据资料，那座灯塔早就废弃了。\n${polish(clean)}\n她稳住心神，档案室的资料上说周叙十二年前就调离了刑警队。`;
    const book = await seededBook({ maxRetries: 0 });
    const events: PipelineEvent[] = [];
    const r = await writeNextScene(book, fakeLlm([polished, noIssues, sceneEx]).llm, { assist: { mode: 'polish', draft }, onEvent: (e) => events.push(e) });
    expect(r.attempts[0]!.problems).toEqual([expect.stringContaining('根据资料')]);
    expect(r.attempts[0]!.problems[0]).not.toContain('档案室的资料上说');
    const warn = stepsOf(events).find((s) => s.includes('写作资料漏进正文'))!;
    expect(warn).toContain('根据资料');
    expect(warn).not.toContain('档案室的资料上说');
  });

  it('扩写：框架里给模型看的括号说明不是正文，模型原样留着或者自己另写一句，都照查', async () => {
    const outline = '林晚放下手机，走到窗边。（此处细写雨夜的气氛）\n她翻出林晓的旧日记。\n客厅的电视里正在重播第3场比赛，她没有心思看。';
    const faithful = `${clean}\n客厅的电视里正在重播第3场比赛，她没有心思看。`;
    for (const leaked of [faithful.replace('\n', '（此处细写雨夜的气氛）\n'), `${faithful}（此处省略后续，正文到这里结束）`]) {
      const book = await seededBook({ maxRetries: 1 });
      const { llm } = fakeLlm([leaked, faithful, noIssues, sceneEx]);
      const r = await writeNextScene(book, llm, { assist: { mode: 'expand', draft: outline } });
      expect(calls(llm)).toEqual(['expand-1', 'expand-2', 'check-2', 'extract']);
      expect(r.attempts[0]!.problems).toEqual([expect.stringContaining(NOTE)]);
      // 框架里的“第3场比赛”是要写进正文的，照旧不算
      expect(r.attempts[0]!.problems[0]).not.toContain('第3场');
      expect(r.chosenAttempt).toBe(2);
      expect(await book.sceneText(2)).not.toContain('此处');
    }
  });

  it('原稿里有一句和自己写的词条一样：照原稿留着，不算照抄词条', async () => {
    const WATER = '武夷岩茶，焙火后干仓存放，隔一两年复焙一次，不靠受潮陈化。';
    const draft = `${clean}\n她想起父亲说过的老丛水仙：${WATER}`;
    const book = await seededBook();
    await book.setControlDoc('lore', `## 老丛水仙\n写法：${WATER}\n`);
    const { llm } = fakeLlm([polish(draft), noIssues, sceneEx]);
    const r = await writeNextScene(book, llm, { assist: { mode: 'polish', draft } });
    expect(llm.calls[0]!.prompt).toContain(`- 老丛水仙：${WATER}`);          // 这条词条确实给模型看了
    expect(calls(llm)).toEqual(['polish-1', 'check-1', 'extract']);
    expect(r.attempts[0]!.problems).toEqual([]);
    expect(await book.sceneText(2)).toContain(WATER);
  });

  it('原稿里没有、模型自己把词条的原话搬进来：还是要重写', async () => {
    const WATER = '武夷岩茶，焙火后干仓存放，隔一两年复焙一次，不靠受潮陈化。';
    const draft = `${clean}\n她想起父亲说过的老丛水仙。`;
    const book = await seededBook({ maxRetries: 1 });
    await book.setControlDoc('lore', `## 老丛水仙\n写法：${WATER}\n`);
    const { llm } = fakeLlm([`${polish(draft)}${WATER}`, polish(draft), noIssues, sceneEx]);
    const r = await writeNextScene(book, llm, { assist: { mode: 'polish', draft } });
    expect(r.attempts[0]!.problems).toContain('照抄词条连续 25 字');
    expect(r.chosenAttempt).toBe(2);
  });

  it('普通续写不放宽：正文里出现“资料上说”还是算漏了写作资料', async () => {
    const book = await seededBook({ maxRetries: 1 });
    const { llm } = fakeLlm([json(plan), `${clean}\n档案室的资料上说，周叙十二年前就调离了刑警队。`, clean, noIssues, sceneEx]);
    const r = await writeNextScene(book, llm);
    expect(r.attempts[0]!.problems).toEqual([expect.stringContaining(NOTE)]);
    expect(r.chosenAttempt).toBe(2);
  });
});

describe('提取这一步出错：选中的那一版正文留一份底', () => {
  const failedDirs = async (book: Book) => (await readdir(join(book.dir, 'runs'))).filter((d) => d.endsWith('-failed'));

  it('书不变；正文和已经做完的调用存在 runs/ 下，报错里带着路径，照着提示能原样收下', async () => {
    const book = await seededBook();
    const before = await readFile(book.statePath, 'utf8');
    const { llm } = fakeLlm([json(plan), clean, noIssues, ...extractFails]);
    const error = await caught(writeNextScene(book, llm));
    const original = (error.cause as Error).message;
    expect(original).toContain('没有得到合法的 JSON');
    expect(error).toBeInstanceOf(LlmError);
    const [dir] = await failedDirs(book);
    expect(dir).toMatch(/^\d{8}T\d{6}-scene-0002-failed$/);
    // 报错只说留底在哪（相对书的文件夹，也写明了），不说怎么收下：那要看是写下一场还是重写，由 session.ts、cli.ts 交代
    expect(error.message).toBe(`${original}。选中的这一版正文存在 ${join('runs', dir!, 'scene.txt')}（在书的文件夹里），书没有改动`);
    expect(error.message).not.toMatch(/nh keep|原样收下/);
    expect(failedSceneOf(error)).toBe(join('runs', dir!, 'scene.txt'));
    expect(failedSceneOf(original)).toBeUndefined();
    expect(await readFile(join(book.dir, 'runs', dir!, 'scene.txt'), 'utf8')).toBe(`${clean}\n`);
    const saved = JSON.parse(await readFile(join(book.dir, 'runs', dir!, 'calls.json'), 'utf8')) as { step: string }[];
    expect(saved.map((c) => c.step).slice(0, 4)).toEqual(['plan', 'write-1', 'check-1', 'extract']);
    // 书没有动：状态一字不差，scenes/ 里没有多出文件（不然下一次会被当成中断留下的残留），也没有往 drafts/ 里放
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    expect(await readdir(join(book.dir, 'scenes'))).toEqual(['0001.txt']);
    expect(await book.orphanScenes(await book.state())).toEqual([]);
    expect(existsSync(join(book.dir, 'drafts'))).toBe(false);
    // 把留底的那一份原样收下
    await keepText(book, fakeLlm([sceneEx]).llm, await readFile(join(book.dir, 'runs', dir!, 'scene.txt'), 'utf8'));
    expect((await book.sceneText(2)).trim()).toBe(clean);
  });

  it('重写时提取出错：旧的那一场照样放回去，新写的那一版留了底', async () => {
    const book = await seededBook();
    await writeNextScene(book, fakeLlm([json(plan), clean, noIssues, sceneEx]).llm);
    const before = await readFile(book.statePath, 'utf8');
    const rewritten = clean.replace('她决定今晚不睡了', '她决定今晚先不睡');
    const events: ChatEvent[] = [];
    const error = await caught(runAction(book, async () => fakeLlm([json(plan), rewritten, noIssues, ...extractFails]).llm, { type: 'rewrite', direction: '' }, (e) => events.push(e)));
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    expect((await book.sceneText(2)).trim()).toBe(clean);
    const [dir] = await failedDirs(book);
    // 重写时旧的一场已经放回去：怎么改用留底的那一版（要先撤回）由这句提示交代
    expect(events).toContainEqual({
      type: 'info',
      text: `没有写成，第 2 场已经放回去了。新写的那一版留了底（${join('runs', dir!, 'scene.txt')}）：想改用它，要先撤回第 2 场，再把这份留底原样收下（收下以后算你自己交的稿子，不能再让模型重写）；直接收下的话它会接在第 2 场后面`,
    });
    expect(error.message).toContain(`选中的这一版正文存在 ${join('runs', dir!, 'scene.txt')}`);
    // 作者最后读到的是这句报错：里面不能再劝人直接收下（照做会把新的一版接在旧的第 2 场后面）
    expect(error.message).not.toMatch(/nh keep|原样收下/);
    expect(await readFile(join(book.dir, 'runs', dir!, 'scene.txt'), 'utf8')).toBe(`${rewritten}\n`);
  });

  it('留底写不下来：抛出的还是原来的错误', async () => {
    const book = await seededBook();
    await rm(join(book.dir, 'runs'), { recursive: true });
    await writeFile(join(book.dir, 'runs'), '不是文件夹', 'utf8');
    const { llm } = fakeLlm([json(plan), clean, noIssues, ...extractFails]);
    const error = await caught(writeNextScene(book, llm));
    expect(error).toBeInstanceOf(LlmError);
    expect(error.message).toContain('没有得到合法的 JSON');
    expect(error.message).not.toContain('选中的这一版');
    expect((await book.state()).scenes).toHaveLength(1);
  });
});

describe('控制文档不是 UTF-8', () => {
  // “一个发生在海边小城的悬疑故事。”存成 GBK
  const GBK_INTENT = Buffer.from('d2bbb8f6b7a2c9fad4dabaa3b1dfd0a1b3c7b5c4d0fcd2c9b9cacac2a1a3', 'hex');

  it('写一场、导入、原样收下之前都停下，说清是哪个文件；不调用模型，书不变', async () => {
    const book = await seededBook();
    await writeFile(book.docPath('intent'), GBK_INTENT);
    const before = await readFile(book.statePath, 'utf8');
    const { llm } = fakeLlm([]);
    for (const work of [() => writeNextScene(book, llm, { direction: '让林晚翻日记' }), () => importText(book, llm, clean), () => keepText(book, llm, clean)]) {
      const error = await caught(work());
      expect(error.message).toMatch(/^intent\.md 不是 UTF-8 编码的文本/);
      expect(error.message).toContain('另存为 UTF-8');
    }
    expect(llm.calls).toEqual([]);
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    // 读还是照旧宽松地读：网页和 /status 要能把内容显示出来
    expect(await book.controlDoc('intent')).toContain('\uFFFD');
  });

  it('带 BOM 的 UTF-8、没有这个文件：照常', async () => {
    const book = await seededBook();
    await writeFile(book.docPath('intent'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('一个发生在海边小城的悬疑故事。', 'utf8')]));
    await rm(book.docPath('lore'), { force: true });
    await expect(book.assertControlDocsReadable()).resolves.toBeUndefined();
  });
});

describe('运行记录里的路径', () => {
  it('report.json 里存相对书的文件夹的路径，返回给调用方的还是完整路径', async () => {
    const book = await seededBook();
    const r = await writeNextScene(book, fakeLlm([json(plan), clean, noIssues, sceneEx]).llm);
    expect(isAbsolute(r.runDir)).toBe(true);
    const text = await readFile(join(r.runDir, 'report.json'), 'utf8');
    const saved = JSON.parse(text) as { runDir: string };
    expect(saved.runDir).toMatch(/^runs[\\/]\d{8}T\d{6}-scene-0002$/);
    expect(join(book.dir, saved.runDir)).toBe(r.runDir);
    // 书的文件夹交给别人时，不带出本机的目录
    expect(text).not.toContain(book.dir);
  });
});
