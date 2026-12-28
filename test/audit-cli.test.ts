/**
 * 审查后补的回归测试（命令行）：读作者的文件时认编码、导入中途出错以后怎么接着来、next 后面多写的参数、
 * 记录的路径、book.json 丢了以后的 init、--help 的退出码、只读的命令开始前先恢复中断的写入。
 * 命令行都在子进程里跑（cli.ts 一导入就执行 main）；模型是测试进程里起的假服务，只监听 127.0.0.1 的随机端口，不联网。
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { Book, type Config, type State } from '../src/book.js';
import { decodeUserText, EncodingError } from '../src/encoding.js';
import type { Extract, Plan } from '../src/pipeline.js';
import { countChars } from '../src/text.js';
import { fakeModelServer, runCli, type Seen } from './helpers/audit-p.js';

const opening = await readFile(new URL('./fixtures/opening.txt', import.meta.url), 'utf8');
const clean = (await readFile(new URL('./fixtures/clean.txt', import.meta.url), 'utf8')).trim();
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
const json = (x: unknown) => JSON.stringify(x);
const BAD = '这不是 JSON';
const anyEx = json({ summary: '下着雨。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] } satisfies Extract);
const plan: Plan = {
  goal: '林晚在雨夜重新翻看妹妹的东西', beats: ['林晚放下电话走到窗边', '她翻出林晓的旧日记'],
  characters: ['林晚'], newCharacter: '', advanceHooks: ['H1'], mustAvoid: [], ending: '她合上日记',
};
/** 用不着模型的书：地址指到本机一个没人听的端口，万一连过去也只是连不上 */
const NO_MODEL = 'http://127.0.0.1:1/v1';

// —— 几种编码的同一句话。字节是写死的，不靠被测的解码器生成 ——
const TEXT = '林晚回到老宅的那天夜里下着雨。她在父亲的书房里找到一只上了锁的木匣。';
const GBK = Buffer.from('c1d6cdedbbd8b5bdc0cfd5acb5c4c4c7ccecd2b9c0efcfc2d7c5d3eaa1a3cbfdd4dab8b8c7d7b5c4cae9b7bfc0efd5d2b5bdd2bbd6bbc9cfc1cbcbf8b5c4c4becfbba1a3', 'hex');
const BIG5_TEXT = '林晚回到老宅的那天夜裡下著雨。她在父親的書房裡找到一隻上了鎖的木匣。';
const BIG5 = Buffer.from('aa4cb1dfa65ea8eca6d1a676aabaa8baa4d1a95db8cca455b5dbab42a143a66fa662a4f7bfcbaabaaed1a9d0b8cca7e4a8eca440b0a6a457a446c2eaaabaa4eca758a143', 'hex');
const utf16le = (s: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')]);
const utf16be = (s: string) => Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(s, 'utf16le').swap16()]);
const failure = (work: () => unknown): Error => {
  try { work(); } catch (e) { return e as Error; }
  throw new Error('应该出错，却成功了');
};

/** 八段各两百七十来字、互不相同的旧稿：importChunk=500 时每两段一块，正好四块，各块以甲、丙、戊、庚开头 */
const MARKS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛'];
const manuscript = MARKS.map((m) => `${m}段开头。${`${m}地的雨下了一整夜，码头上的灯一盏一盏灭了。`.repeat(12)}`).join('\n');

// 一条测试要起好几个子进程，机器忙的时候（几套测试同时跑）默认的 5 秒不够
vi.setConfig({ testTimeout: 30_000 });

const made: string[] = [];
const tmp = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nh-audit-cli-'));
  made.push(dir);
  return dir;
};
afterAll(async () => { await Promise.all(made.map((d) => rm(d, { recursive: true, force: true }))); });

type Model = Awaited<ReturnType<typeof fakeModelServer>>;
/** 起一个假模型跑完 work 再关掉。提取回一条摘要，规划、正文、检查照写一场要的回；bad 说了算的那些请求一直回不合法的 JSON */
async function withModel<T>(work: (m: Model) => Promise<T>, bad: (seen: Seen) => boolean = () => false): Promise<T> {
  const m = await fakeModelServer((seen) => {
    if (bad(seen)) return BAD;
    if (seen.step === 'extract') return anyEx;
    if (seen.step === 'plan') return json(plan);
    if (seen.step.startsWith('check')) return json({ checks: [] });
    return seen.maxTokens === 400 ? GENRE : clean;
  });
  try { return await work(m); } finally { await m.close(); }
}

/**
 * 命令行自己建的书（nh init、nh eval）用的是默认的模型地址，也就是本机的 Ollama。
 * 这段代码在子进程里先于命令行执行：把默认地址换成假服务的，并且不许连别的地方。测试里绝不调用真的模型。
 */
const only = (url: string, more = '') => `
const { DEFAULT_CONFIG } = await import('./src/book.ts');
Object.assign(DEFAULT_CONFIG, { baseUrl: ${JSON.stringify(url)}, model: 'fake' });
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const to = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!to.startsWith(${JSON.stringify(url)})) throw new Error('测试里不许连别的服务：' + to);
  return realFetch(input, init);
};
${more}`;

/** 一本空书，模型指到 url；题材约定先写好，导入、收下就只调用提取 */
async function emptyBook(url: string, overrides: Partial<Config> = {}): Promise<Book> {
  const book = await Book.create(join(await tmp(), 'book'), '码头', { baseUrl: url, model: 'fake', importChunk: 500, ...overrides });
  await book.setControlDoc('genre', GENRE);
  return book;
}

/** 已经有第 1 场（开头）的书 */
async function seededBook(url: string): Promise<Book> {
  const book = await Book.create(join(await tmp(), 'book'), '雨夜来信', { baseUrl: url, model: 'fake', sceneChars: 500 });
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
const sceneCount = async (book: Book) => (await book.state()).scenes.length;
const firstChars = async (book: Book) => Promise.all((await book.state()).scenes.map(async (s) => (await book.sceneText(s.index))[0]));

/** 一个放了各种编码的文件的临时文件夹 */
async function files() {
  const dir = await tmp();
  const put = async (name: string, data: string | Uint8Array) => {
    await writeFile(join(dir, name), data);
    return join(dir, name);
  };
  return { dir, gbk: await put('旧稿-gbk.txt', GBK), utf8: await put('旧稿-utf8.txt', TEXT), put };
}

describe('整书重建记忆', () => {
  it('空书和多余的输出参数都不调用模型，旧书可以主动重读', () => withModel(async (m) => {
    const blank = await emptyBook(m.url);
    const empty = await runCli(['rebuild-memory', blank.dir]);
    expect(empty.status).toBe(0);
    expect(empty.stderr).toContain('无需重建');
    const book = await seededBook(m.url);
    const original = await book.sceneText(1);
    const refused = await runCli(['rebuild-memory', book.dir, '-o', 'other']);
    expect(refused.status).toBe(1);
    expect(m.seen).toHaveLength(0);
    const result = await runCli(['rebuild-memory', book.dir]);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('已重建 1 场');
    expect(m.seen.map((s) => s.step)).toEqual(['extract']);
    expect(await book.sceneText(1)).toBe(original);
  }));
});

describe('读作者的文件：解码', () => {
  it('UTF-8 原样返回，换行、缩进、空格一个字不改；只去掉开头的 BOM', () => {
    const raw = '　　第一章\r\n\r\n\t“你到底在哪里？”  \n她问。\uFFFD 这个字符正文里本来就有。\n\n';
    expect(decodeUserText(Buffer.from(raw, 'utf8'), 'a.txt')).toBe(raw);
    expect(decodeUserText(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(raw, 'utf8')]), 'a.txt')).toBe(raw);
    expect(decodeUserText(Buffer.from(raw, 'utf8'), 'a.txt', 'UTF8')).toBe(raw);
    expect(decodeUserText(new Uint8Array(0), 'a.txt')).toBe('');
  });

  it('带 BOM 的 UTF-16（记事本的“Unicode”）自己认得出来', () => {
    const raw = `　　${TEXT}\r\n第二段。\r\n`;
    expect(decodeUserText(utf16le(raw), 'a.txt')).toBe(raw);
    expect(decodeUserText(utf16be(raw), 'a.txt')).toBe(raw);
  });

  it('GBK 的旧稿没说编码：报错，不照着乱码往下走；报错里有按 GB18030 读出来的头几个字和办法', () => {
    const e = failure(() => decodeUserText(GBK, '旧稿.txt'));
    expect(e).toBeInstanceOf(EncodingError);
    expect(e.message).toMatch(/^旧稿\.txt 不是 UTF-8 编码的文本/);
    expect(e.message).toContain('看起来像 GBK/GB18030');
    expect(e.message).toContain('“林晚回到老宅的那天夜里下着雨。她在父亲的书房里找”');
    expect(e.message).toContain('--encoding gb18030');
    expect(e.message).toContain('另存为 UTF-8');
  });

  it('说了编码就按它读：gb18030、gbk、big5、utf-16le 都读得对', () => {
    for (const name of ['gb18030', 'gbk', 'GBK']) expect(decodeUserText(GBK, '旧稿.txt', name)).toBe(TEXT);
    expect(decodeUserText(BIG5, '旧稿.txt', 'big5')).toBe(BIG5_TEXT);
    // 不带 BOM 的 UTF-16 认不出来，说了就能读
    expect(decodeUserText(Buffer.from(TEXT, 'utf16le'), '旧稿.txt', 'utf-16le')).toBe(TEXT);
    // GB18030 自己的 BOM 也去掉
    expect(decodeUserText(Buffer.concat([Buffer.from('84319533', 'hex'), GBK]), '旧稿.txt', 'gb18030')).toBe(TEXT);
  });

  it('Big5 的文件按 GB18030 也“读得出来”，是另一种乱码：所以不替作者猜，只把读出来的头几个字给作者看', () => {
    // 这就是不能悄悄换成 GB18030 再读一遍的原因
    expect(new TextDecoder('gb18030', { fatal: true }).decode(BIG5)).not.toBe(BIG5_TEXT);
    const e = failure(() => decodeUserText(BIG5, '旧稿.txt'));
    expect(e.message).toMatch(/^旧稿\.txt 不是 UTF-8 编码的文本/);
    expect(e.message).toContain('读不通就是别的编码');
    expect(e.message).toContain('big5');
    expect(e.message).not.toContain('林晚');
  });

  it('编码的名字不认识、按说的编码读不了：都说清楚', () => {
    expect(failure(() => decodeUserText(GBK, '旧稿.txt', 'gb2313')).message).toBe('不认识的编码：gb2313，常用的有 utf-8、gb18030、gbk、big5、utf-16le');
    expect(failure(() => decodeUserText(GBK, '旧稿.txt', '')).message).toContain('不认识的编码');
    expect(failure(() => decodeUserText(GBK, '旧稿.txt', 'utf-8')).message).toMatch(/^旧稿\.txt 按 utf-8 读不了/);
    expect(failure(() => decodeUserText(utf16le(TEXT), '旧稿.txt', 'gbk')).message).toMatch(/^旧稿\.txt 按 gbk 读不了/);
  });

  it('文件本身是 UTF-8，却说了别的编码：不照着硬读成乱码', () => {
    const facts = Buffer.from('设定：林晚是姐姐', 'utf8');
    // 短文件按 GBK 硬读是读得出来的，读出来是“璁惧畾锛氭灄鏅氭槸濮愬”
    expect(new TextDecoder('gbk', { fatal: true }).decode(facts)).not.toContain('林晚');
    for (const name of ['gbk', 'gb18030', 'utf-16le']) {
      const e = failure(() => decodeUserText(facts, '设定.md', name));
      expect(e).toBeInstanceOf(EncodingError);
      expect(e.message).toMatch(/^设定\.md 本身是 UTF-8 编码的，不能按 /);
    }
    // 全是英文的文件在哪种编码里都一样，照常读
    expect(decodeUserText(Buffer.from('plain ascii\r\n'), 'a.txt', 'gbk')).toBe('plain ascii\r\n');
  });

  it('UTF-8 的文件坏了个别字节：以前带着乱码字读进来，现在不读，说明只有几处、在第几行', () => {
    const text = Array.from({ length: 6 }, (_, i) => `第${i + 1}行。${'码头上的灯一盏一盏灭了。'.repeat(4)}`).join('\n');
    const bytes = Buffer.from(text, 'utf8');
    bytes[bytes.indexOf(Buffer.from('第3行', 'utf8')) + 12] = 0xff;
    const e = failure(() => decodeUserText(bytes, 'a.txt'));
    expect(e.message).toMatch(/^a\.txt 不是 UTF-8 编码的文本/);
    expect(e.message).toContain('只有 1 处读不通（第一处在第 3 行）');
    expect(e.message).not.toContain('看起来像');
    // 文件被截断在一个字的中间
    const cut = failure(() => decodeUserText(Buffer.from(text, 'utf8').subarray(0, -1), 'a.txt'));
    expect(cut.message).toContain('只有 1 处读不通（第一处在第 6 行）');
  });

  it('GBK 的旧稿坏了一两处（按字节分卷，末尾切在半个汉字上）：编码说对了就不再让作者去确认编码，说清几处、在哪', () => {
    const lines = Array.from({ length: 8 }, () => GBK);
    const whole = Buffer.concat(lines.flatMap((l, i) => (i ? [Buffer.from('\n'), l] : [l])));
    // 对照：完好的读得出来
    expect(decodeUserText(whole, '旧稿.txt', 'gbk')).toBe(Array<string>(8).fill(TEXT).join('\n'));
    const cut = whole.subarray(0, -1);
    for (const name of ['gbk', 'gb18030']) {
      const e = failure(() => decodeUserText(cut, '旧稿.txt', name));
      expect(e).toBeInstanceOf(EncodingError);
      expect(e.message).toMatch(new RegExp(`^旧稿\\.txt 按 ${name} 读只有 1 处读不通（第一处在第 8 行，在文件末尾）`));
      expect(e.message).toContain('“林晚回到老宅的那天夜里下着雨。她在父亲的书房里找”');
      expect(e.message).toContain('文件不完整');
      expect(e.message).toContain('另存为 UTF-8');
      // 说错了编码也可能只有几处读不通：留着这句，由作者看头几个字判断
      expect(e.message).toContain('读不通就是别的编码');
      expect(e.message).not.toContain('先确认文件是什么编码');
    }
    // 没说编码：照样给出“看起来像 GBK”和头几个字；加 --encoding 也读不了，所以不劝作者加
    const guess = failure(() => decodeUserText(cut, '旧稿.txt'));
    expect(guess.message).toMatch(/^旧稿\.txt 不是 UTF-8 编码的文本/);
    expect(guess.message).toContain('看起来像 GBK/GB18030，但有 1 处读不通（第一处在第 8 行，在文件末尾）');
    expect(guess.message).toContain('“林晚回到老宅的那天夜里下着雨。她在父亲的书房里找”');
    expect(guess.message).not.toContain('--encoding gb18030 再运行一次');
    // 中间坏了一个字节
    const broken = Buffer.from(whole);
    broken[(GBK.length + 1) * 2 + 1] = 0xff;
    const mid = failure(() => decodeUserText(broken, '旧稿.txt', 'gbk'));
    expect(mid.message).toContain('按 gbk 读只有 1 处读不通（第一处在第 3 行）');
    expect(mid.message).not.toContain('文件不完整');
    // 满篇读不通的（编码说错了）还是原来那句
    expect(failure(() => decodeUserText(Buffer.from(Array<string>(8).fill(TEXT).join('\n'), 'utf16le'), '旧稿.txt', 'utf-8')).message).toMatch(/^旧稿\.txt 按 utf-8 读不了/);
  });

  it('UTF-32、不完整的 UTF-16：说清楚读不了，不读成夹着空字符的乱码', () => {
    expect(failure(() => decodeUserText(Buffer.from([0xff, 0xfe, 0, 0, 0x97, 0x67, 0, 0]), 'a.txt')).message).toContain('UTF-32');
    expect(failure(() => decodeUserText(utf16le(TEXT).subarray(0, -1), 'a.txt')).message).toContain('按 UTF-16 读不了');
  });

  it('这个 Node 没有 GB18030（精简 ICU）：不给“看起来像 GBK”的提示，照样说不是 UTF-8', () => {
    const Real = globalThis.TextDecoder;
    vi.stubGlobal('TextDecoder', class {
      constructor(label = 'utf-8', options?: TextDecoderOptions) {
        if (/^(gb18030|gbk)$/i.test(label)) throw new RangeError(`The "${label}" encoding is not supported`);
        return new Real(label, options);
      }
    });
    try {
      const e = failure(() => decodeUserText(GBK, '旧稿.txt'));
      expect(e.message).toMatch(/^旧稿\.txt 不是 UTF-8 编码的文本/);
      expect(e.message).not.toContain('看起来像');
      expect(e.message).toContain('另存为 UTF-8');
      expect(failure(() => decodeUserText(GBK, '旧稿.txt', 'gb18030')).message).toContain('不认识的编码：gb18030');
      expect(decodeUserText(Buffer.from(TEXT, 'utf8'), 'a.txt')).toBe(TEXT);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('命令行读作者的文件：不是 UTF-8 就不往下走', () => {
  it('nh init --from 一份 GBK 的旧稿：建书之前就报错，不留下一本空书，不调用模型；照提示加上 --encoding 就导得进去', () => withModel(async (m) => {
    const f = await files();
    const dir = join(f.dir, 'book');
    const r = await runCli(['init', dir, '--title', '老宅', '--from', f.gbk], { before: only(m.url) });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`出错：${f.gbk} 不是 UTF-8 编码的文本`);
    expect(r.stderr).toContain('“林晚回到老宅的那天夜里下着雨。她在父亲的书房里找”');
    expect(r.stderr).toContain('--encoding gb18030');
    expect(r.stderr).not.toContain('已创建');
    expect(existsSync(dir)).toBe(false);
    expect(m.seen).toEqual([]);

    // 没有留下空书，所以同一条命令加上编码就能重跑，不会报“这里已经有一本书了”
    const again = await runCli(['init', dir, '--title', '老宅', '--from', f.gbk, '--encoding', 'gb18030'], { before: only(m.url) });
    expect(again.stderr).toContain('已创建');
    expect(again.stderr).toContain('导入完成：1 块');
    expect(again.status).toBe(0);
    const book = new Book(dir);
    expect((await book.config()).baseUrl).toBe(m.url);
    expect((await book.sceneText(1)).trim()).toBe(TEXT);
  }));

  it('nh init --from 的文件不存在、是空的：也不留下一本空书', () => withModel(async (m) => {
    const f = await files();
    const dir = join(f.dir, 'book');
    const missing = await runCli(['init', dir, '--title', '老宅', '--from', join(f.dir, '没有这个文件.txt')], { before: only(m.url) });
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('出错');
    expect(existsSync(dir)).toBe(false);

    const empty = await runCli(['init', dir, '--title', '老宅', '--from', await f.put('空的.txt', '\uFEFF\r\n　　\n')], { before: only(m.url) });
    expect(empty.status).toBe(1);
    expect(empty.stderr).toContain('没有可导入的正文');
    expect(empty.stderr).toContain('没有建书');
    expect(existsSync(dir)).toBe(false);
    expect(m.seen).toEqual([]);
  }));

  it('nh import、keep、polish、expand 一个 GBK 的文件：说清楚，书不变，不调用模型；空文件也不导入', () => withModel(async (m) => {
    const f = await files();
    const book = await seededBook(m.url);
    for (const cmd of ['import', 'keep', 'polish', 'expand']) {
      const r = await runCli([cmd, book.dir, f.gbk]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`出错：${f.gbk} 不是 UTF-8 编码的文本`);
    }
    const empty = await runCli(['import', book.dir, await f.put('空的.txt', '\n\n')]);
    expect(empty.status).toBe(1);
    expect(empty.stderr).toContain('没有可导入的正文');
    expect(await sceneCount(book)).toBe(1);
    expect(m.seen).toEqual([]);
  }));

  it('nh keep 带 BOM 的 UTF-16、nh import --encoding gbk：读进来的正文和原文一个字不差', () => withModel(async (m) => {
    const f = await files();
    const book = await seededBook(m.url);
    const draft = `　　${TEXT}\r\n\r\n　　“谁在那儿？”她问。\r\n`;
    const kept = await runCli(['keep', book.dir, await f.put('第二场-utf16.txt', utf16le(draft))]);
    expect(kept.stderr).toContain('已原样收下：第 2 场');
    expect(kept.status).toBe(0);
    // 只有编码变了：没有 BOM，没有乱码，换行和缩进都是原来的
    expect(await readFile(book.scenePath(2), 'utf8')).toBe(draft);

    const imported = await runCli(['import', book.dir, f.gbk, '--encoding', 'gbk']);
    expect(imported.stderr).toContain('导入完成：1 块');
    expect(imported.status).toBe(0);
    expect((await book.sceneText(3)).trim()).toBe(TEXT);
  }));

  it('对话里 /keep 一个 GBK 的文件：说清楚怎么换编码，书不变；启动 chat 时给了 --encoding 就读得进来', () => withModel(async (m) => {
    const f = await files();
    const book = await seededBook(m.url);
    const r = await runCli(['chat', book.dir], { input: `/keep ${f.gbk}\n` });
    expect(r.stderr).toContain(`${f.gbk} 不是 UTF-8 编码的文本`);
    expect(r.stderr).toContain('bin/nh chat <书的文件夹> --encoding');
    expect(await sceneCount(book)).toBe(1);
    expect(m.seen).toEqual([]);

    const ok = await runCli(['chat', book.dir, '--encoding', 'gbk'], { input: `/keep ${f.gbk}\n` });
    expect(ok.stderr).toContain('已原样收下：第 2 场');
    expect(await readFile(book.scenePath(2), 'utf8')).toBe(TEXT);
  }));

  it('nh check 读文件也认编码：GBK 的文件不再照着乱码报字数；--encoding 对每个文件都生效', async () => {
    const f = await files();
    const r = await runCli(['check', f.gbk]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`出错：${f.gbk} 不是 UTF-8 编码的文本`);
    const ok = await runCli(['check', f.gbk, '--encoding', 'gbk']);
    expect(ok.status).toBe(0);
    expect(ok.stderr).toContain(`${countChars(TEXT)} 字｜`);
    const prev = await runCli(['check', f.utf8, '--prev', f.gbk]);
    expect(prev.status).toBe(1);
    expect(prev.stderr).toContain(`出错：${f.gbk} 不是 UTF-8 编码的文本`);
    const mixed = await runCli(['check', f.gbk, '--prev', f.utf8, '--encoding', 'gbk']);
    expect(mixed.status).toBe(1);
    expect(mixed.stderr).toContain(`出错：${f.utf8} 本身是 UTF-8 编码的`);
    const unknown = await runCli(['check', f.gbk, '--encoding', 'gb2313']);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain('出错：不认识的编码：gb2313');
  });

  it('nh eval、rejudge 的 --seed、--facts 也认编码：读不了、开头是空的，都不开始，不留下做了一半的评测文件夹', () => withModel(async (m) => {
    const f = await files();
    const out = join(f.dir, 'eval-out');
    const facts = await f.put('设定.md', '林晚是姐姐，林晓是妹妹。');
    const run = (...args: string[]) => runCli([...args, '-r', '1', '--arms', 'baseline'], { before: only(m.url) });
    for (const args of [['--seed', f.gbk, '--facts', facts], ['--seed', f.utf8, '--facts', f.gbk]]) {
      const r = await run('eval', out, ...args);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`出错：${f.gbk} 不是 UTF-8 编码的文本`);
    }
    const empty = await run('eval', out, '--seed', await f.put('空的.txt', '\n'), '--facts', facts);
    expect(empty.status).toBe(1);
    expect(empty.stderr).toContain('--seed');
    expect(empty.stderr).toContain('空的');
    expect(existsSync(out)).toBe(false);

    const rejudged = await runCli(['rejudge', out, '--facts', f.gbk], { before: only(m.url) });
    expect(rejudged.status).toBe(1);
    expect(rejudged.stderr).toContain(`出错：${f.gbk} 不是 UTF-8 编码的文本`);
    expect(m.seen).toEqual([]);
  }));

  it('帮助里写了 --encoding', async () => {
    const r = await runCli(['--help']);
    expect(r.stderr).toContain('--encoding gb18030');
    expect(r.stderr).toContain('UTF-8');
  });
});

describe('导入中途出错以后', () => {
  it('nh import：报错里有进度；原样再运行一次接着导，说的是这次实际导了几块；再来一次什么都不导', async () => {
    let broken = true;
    await withModel(async (m) => {
      const book = await emptyBook(m.url);
      const file = join(dirname(book.dir), '旧稿.txt');
      await writeFile(file, manuscript);

      const first = await runCli(['import', book.dir, file]);
      expect(first.status).toBe(1);
      expect(first.stderr).toMatch(/出错：.*前 2 块已经存为第 1–2 场，第 3 块（开头是“戊段开头。[^”]*”）起没有导入；修好以后用 nh import 把同一份稿子再导入一次，会从这里接着导/);
      expect(first.stderr).not.toContain('导入完成');
      expect(await firstChars(book)).toEqual(['甲', '丙']);

      broken = false;
      const before = m.seen.length;
      const second = await runCli(['import', book.dir, file]);
      expect(second.stderr).toContain('· 前 2 块已经在书里（第 1–2 场），从第 3 块接着导');
      expect(second.stderr).toContain('导入完成：4 块里前 2 块原来就在书里，这次导入了 2 块，丢弃 0 条没通过核对的提取结果。');
      expect(second.status).toBe(0);
      expect(m.seen.length - before).toBe(2);
      expect(await firstChars(book)).toEqual(['甲', '丙', '戊', '庚']);

      const third = await runCli(['import', book.dir, file]);
      expect(third.stderr).toContain('没有再导入：这份稿子的 4 块已经全部在书里。');
      expect(third.stderr).not.toContain('导入完成');
      expect(third.status).toBe(0);
      expect(m.seen.length - before).toBe(2);
      expect(await sceneCount(book)).toBe(4);
    }, (seen) => broken && seen.step === 'extract' && seen.prompt.includes('戊段开头。'));
  });

  it('nh init --from：书已经建好，再 init 会报“已经有一本书”，所以报错后面写明接着该用哪条命令', async () => {
    let failAt = '戊段开头。';
    await withModel(async (m) => {
      const dir = await tmp();
      const file = join(dir, '旧稿.txt');
      await writeFile(file, manuscript);
      const init = (book: string) => runCli(['init', book, '--title', '码头', '--from', file], { before: only(m.url, 'DEFAULT_CONFIG.importChunk = 500;') });

      // 导了两块以后出错
      const half = join(dir, 'half');
      const r = await init(half);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('已创建');
      expect(r.stderr).toContain('前 2 块已经存为第 1–2 场');
      expect(r.stderr).toContain(`不用重新 init，运行：bin/nh import ${half} ${file}`);
      expect((await init(half)).stderr).toContain('这里已经有一本书了');
      expect(await sceneCount(new Book(half))).toBe(2);

      // 第 1 块就出错：一块都没导，书也已经建好了
      failAt = '甲段开头。';
      const none = join(dir, 'none');
      const first = await init(none);
      expect(first.status).toBe(1);
      expect(first.stderr).not.toContain('已经存为');
      expect(first.stderr).toContain(`不用重新 init，运行：bin/nh import ${none} ${file}`);
      expect(await sceneCount(new Book(none))).toBe(0);

      // 照提示做
      failAt = '没有哪一块会出错';
      const resumed = await runCli(['import', half, file], { before: only(m.url) });
      expect(resumed.stderr).toContain('导入完成：4 块里前 2 块原来就在书里，这次导入了 2 块');
      expect(resumed.status).toBe(0);
      expect(await firstChars(new Book(half))).toEqual(['甲', '丙', '戊', '庚']);
    }, (seen) => seen.step === 'extract' && seen.prompt.includes(failAt));
  });

  it('提示里的那条导入命令能照着敲：路径里有空格的加上引号，读旧稿时说明过编码的也带上', async () => {
    await withModel(async (m) => {
      const dir = join(await tmp(), '我的 书稿');
      await mkdir(dir);
      const file = join(dir, '旧稿 gbk.txt');
      await writeFile(file, GBK);
      const book = join(dir, 'book');
      // 提取一直不合法：第 1 块就出错
      const r = await runCli(['init', book, '--title', '老宅', '--from', file, '--encoding', 'gb18030'], { before: only(m.url) });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`不用重新 init，运行：bin/nh import "${book}" "${file}" --encoding gb18030\n`);
      expect(await sceneCount(new Book(book))).toBe(0);
    }, (seen) => seen.step === 'extract');
  });
});

describe('nh next', () => {
  it('nh next <书> 方向（忘了写 -d）：报错并给出写法，不写，不调用模型', () => withModel(async (m) => {
    const book = await seededBook(m.url);
    const r = await runCli(['next', book.dir, '让林晚去码头找拍照的人']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('方向要写在 -d 后面：bin/nh next <书的文件夹> -d "…"');
    expect(m.seen).toEqual([]);
    expect(await sceneCount(book)).toBe(1);
  }));

  it('nh next -k 2 -d 方向：这个方向用于每一场，帮助里写明了；打印的记录路径相对运行命令时所在的目录', async () => {
    let plans = 0;
    await withModel(async (m) => {
      const book = await seededBook(m.url);
      // 像作者那样在书的上一级文件夹里运行：nh next book -k 2 -d …
      const r = await runCli(['next', 'book', '-k', '2', '-d', '让林晚去码头找拍照的人'], { env: { INIT_CWD: dirname(book.dir) } });
      expect(r.stderr).toMatch(/✓ 第 2 场已保存：.*记录：book[\\/]runs[\\/]\d{8}T\d{6}-scene-0002\n/);
      // 第 3 场的规划一直不合法：只看它的提示词，不用真的写完
      expect(r.status).toBe(1);
      const prompts = m.seen.filter((s) => s.step === 'plan').map((s) => s.prompt);
      expect(prompts.length).toBeGreaterThanOrEqual(2);
      for (const p of prompts) expect(p).toContain('让林晚去码头找拍照的人');
      expect(await sceneCount(book)).toBe(2);
      // 写进文件的也不带本机的目录
      const [run] = (await readdir(join(book.dir, 'runs'))).filter((d) => d.endsWith('-scene-0002'));
      expect(await readFile(join(book.dir, 'runs', run!, 'report.json'), 'utf8')).not.toContain(dirname(book.dir));
    }, (seen) => seen.step === 'plan' && ++plans > 1);
    expect((await runCli(['--help'])).stderr).toContain('-d 的方向用于这 k 场中的每一场');
  });

  it('nh next 提取出错：报错后面给一条能照着敲的 nh keep 命令（留底的路径相对运行命令时所在的目录），照着运行就把那一版收下了', async () => {
    let failing = true;
    await withModel(async (m) => {
      const book = await seededBook(m.url);
      // 像作者那样在书的上一级文件夹里运行
      const env = { INIT_CWD: dirname(book.dir) };
      const r = await runCli(['next', 'book', '-d', '让林晚去码头找拍照的人'], { env });
      expect(r.status).toBe(1);
      expect(await sceneCount(book)).toBe(1);
      const [dir] = (await readdir(join(book.dir, 'runs'))).filter((d) => d.endsWith('-scene-0002-failed'));
      const lines = r.stderr.trimEnd().split('\n');
      // 报错里的路径是相对书的文件夹的（也写明了）；照抄到命令行里会找不到，所以下一行给出在这儿能用的写法
      expect(lines.at(-2)).toBe(`出错：extract：连续 3 次都没有得到合法的 JSON。选中的这一版正文存在 ${join('runs', dir!, 'scene.txt')}（在书的文件夹里），书没有改动`);
      expect(lines.at(-1)).toBe(`想用这一版（收下以后算你自己交的稿子，不能再让模型重写），运行：bin/nh keep book ${join('book', 'runs', dir!, 'scene.txt')}`);
      // 照着那条命令运行（这一回提取是好的）
      failing = false;
      const kept = await runCli(lines.at(-1)!.replace('想用这一版（收下以后算你自己交的稿子，不能再让模型重写），运行：bin/nh ', '').split(' '), { env });
      expect(kept.status).toBe(0);
      expect(kept.stderr).toContain('已原样收下：第 2 场');
      expect((await book.sceneText(2)).trim()).toBe(clean);
    }, (seen) => failing && seen.step === 'extract');
  });

  it('nh chat 里重写时提取出错：最后那句报错不再劝人直接 nh keep（照做会把新稿接在旧稿后面），另给出留底在这儿的路径', async () => {
    let failing = false;
    await withModel(async (m) => {
      const book = await seededBook(m.url);
      const env = { INIT_CWD: dirname(book.dir) };
      expect((await runCli(['next', 'book', '-d', '让林晚去码头找拍照的人'], { env })).status).toBe(0);
      const before = await readFile(book.statePath, 'utf8');
      failing = true;
      const r = await runCli(['chat', 'book'], { env, input: '/rewrite\n' });
      const [dir] = (await readdir(join(book.dir, 'runs'))).filter((d) => d.endsWith('-scene-0002-failed'));
      const stash = join('runs', dir!, 'scene.txt');
      const lines = r.stderr.split('\n').filter((l) => l.trim());
      const at = lines.findIndex((l) => l.startsWith('出错：'));
      expect(lines[at - 1]).toBe(`没有写成，第 2 场已经放回去了。新写的那一版留了底（${stash}）：想改用它，要先撤回第 2 场，再把这份留底原样收下（收下以后算你自己交的稿子，不能再让模型重写）；直接收下的话它会接在第 2 场后面`);
      expect(lines[at]).toBe(`出错：extract：连续 3 次都没有得到合法的 JSON。选中的这一版正文存在 ${stash}（在书的文件夹里），书没有改动`);
      expect(lines[at + 1]).toBe(`留底的那一版从这里看是 ${join('book', stash)}`);
      expect(lines.slice(at).join('\n')).not.toMatch(/nh keep|原样收下/);
      // 旧的第 2 场放回去了，书和重写之前一样
      expect(await readFile(book.statePath, 'utf8')).toBe(before);
    }, (seen) => failing && seen.step === 'extract');
  });

  it('空书上什么都没交代的提醒：“加上 -d”只对 nh next 说，别的命令没有这个参数', async () => {
    // 让“准备模型”这一步抛出那个提醒：哪条命令走到这里都一样，这里只看最后怎么打印
    const blank = `
const { Llm } = await import('./src/llm.ts');
const { NothingToStartFrom } = await import('./src/pipeline.ts');
Llm.fromConfig = () => { throw new NothingToStartFrom('这本书还没有正文，这一场也没给方向：所以没有写。'); };`;
    const book = await seededBook(NO_MODEL);
    const next = await runCli(['next', book.dir], { before: blank });
    expect(next.status).toBe(1);
    expect(next.stderr).toContain('这本书还没有正文');
    expect(next.stderr).toContain('加上 -d "第一场写什么"');
    const other = await runCli(['genre-check', book.dir], { before: blank });
    expect(other.status).toBe(1);
    expect(other.stderr).toContain('这本书还没有正文');
    expect(other.stderr).not.toContain('加上 -d');
    // 还是提醒，不是出错
    expect(other.stderr).not.toContain('出错');
  });
});

/**
 * S 组改过以后的 Book.create：book.json 不在、state.json 里已经有场次时，留着原来的状态，只补 book.json。
 * 合并之前这里的 create 还会把状态清空，所以在子进程里先把它垫成那个样子，再跑命令行。
 */
const KEEPS_STATE = `
const { Book } = await import('./src/book.ts');
const { readFile, writeFile } = await import('node:fs/promises');
const create = Book.create;
Book.create = async (dir, ...rest) => {
  const state = await readFile(dir + '/state.json', 'utf8').catch(() => undefined);
  const book = await create.call(Book, dir, ...rest);
  if (state !== undefined && JSON.parse(state).scenes.length) await writeFile(dir + '/state.json', state);
  return book;
};`;

/** 保留原状态的 Book.create 合进来了没有 */
const createKeepsState = await (async () => {
  const book = await seededBook(NO_MODEL);
  await rm(book.configPath);
  try { await Book.create(book.dir, '雨夜来信'); } catch { return false; }
  return (await book.state()).scenes.length > 0;
})();

describe('book.json 丢了以后重新 init', () => {
  /** 一本有 1 场的书丢了 book.json，再对着它 init；patch 是子进程里先执行的代码 */
  async function reinit(patch: string) {
    await withModel(async (m) => {
      const lost = async () => {
        const book = await seededBook(m.url);
        await rm(book.configPath);
        return { book, state: await readFile(book.statePath, 'utf8') };
      };
      const a = await lost();
      const r = await runCli(['init', a.book.dir, '--title', '雨夜来信'], { before: only(m.url, patch) });
      expect(r.stderr).toContain('已补上 book.json（配置是默认值，原来改过的 sceneChars、model 等要重新设），原有的 1 场和资料都保留');
      expect(r.stderr).not.toContain('已创建');
      expect(r.status).toBe(0);
      expect(existsSync(a.book.configPath)).toBe(true);
      expect(await readFile(a.book.statePath, 'utf8')).toBe(a.state);

      // 带了 --from：会变成把旧稿接在已有的书后面，所以不导入
      const b = await lost();
      const file = join(dirname(b.book.dir), '旧稿.txt');
      await writeFile(file, manuscript);
      const from = await runCli(['init', b.book.dir, '--title', '雨夜来信', '--from', file, '--encoding', 'utf-8'], { before: only(m.url, patch) });
      expect(from.status).toBe(1);
      expect(from.stderr).toContain('已补上 book.json');
      // 给出的命令带着刚才说明的编码，照着敲就行
      expect(from.stderr).toContain(`这本书已有 1 场，没有导入；要追加用 nh import：bin/nh import ${b.book.dir} ${file} --encoding utf-8\n`);
      expect(from.stderr).not.toContain('导入完成');
      expect(m.seen).toEqual([]);
      expect(await readFile(b.book.statePath, 'utf8')).toBe(b.state);
    });
  }

  it('原来的状态留着时：说明是补上了 book.json，不说“已创建”；带 --from 不导入', () => reinit(KEEPS_STATE));

  it.skipIf(!createKeepsState)('合并了保留原状态的 Book.create 以后：真的命令行，从头到尾走一遍', () => reinit(''));

  it('全新的文件夹：还是“已创建”', async () => {
    const dir = join(await tmp(), 'book');
    const r = await runCli(['init', dir, '--title', '新书'], { before: only(NO_MODEL, KEEPS_STATE) });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain(`已创建：${dir}`);
    expect(r.stderr).not.toContain('已补上');
    expect(await sceneCount(new Book(dir))).toBe(0);
  });
});

describe('帮助', () => {
  it('nh <命令> --help：打印帮助，返回 0，不执行命令；缺参数还是返回 1', async () => {
    const book = await seededBook(NO_MODEL);
    for (const args of [['--help'], ['next', '--help'], ['import', '-h'], ['undo', book.dir, '--help']]) {
      const r = await runCli(args);
      expect(r.stderr).toContain('novel-harness：给本地小模型用的长篇写作工具');
      expect(r.status).toBe(0);
    }
    expect(await sceneCount(book)).toBe(1);
    expect((await runCli([])).status).toBe(0);
    const missing = await runCli(['next']);
    expect(missing.stderr).toContain('novel-harness：给本地小模型用的长篇写作工具');
    expect(missing.status).toBe(1);
  });
});

describe('只读的命令开始前先恢复中断的写入', () => {
  const freePort = () => new Promise<number>((done, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => done(port));
    });
  });

  it('nh status、nh chat：开始时拿一次写锁（中断的重写、改稿在这时恢复）；别的进程正在写就不等，照常显示', async () => {
    const book = await seededBook(NO_MODEL);
    const lock = join(book.dir, '.nh-write.lock');
    for (const cmd of ['status', 'chat']) {
      await rm(lock, { force: true });
      const r = await runCli([cmd, book.dir]);
      expect(r.stderr).toContain('《雨夜来信》');
      expect(r.status).toBe(0);
      expect(existsSync(lock)).toBe(true);

      const busy = await book.withWriteLock(() => runCli([cmd, book.dir]));
      expect(busy.stderr).toContain('《雨夜来信》');
      expect(busy.stderr).not.toContain('正在写入');
      expect(busy.status).toBe(0);
    }
  });

  it('重写被打断以后的 nh status、nh chat：先把那一场放回去，再读场数（打出来的是放回以后的样子）', async () => {
    for (const cmd of ['status', 'chat']) {
      const book = await seededBook(NO_MODEL);
      // 重写的第一步做完（撤回、留下标记），新稿没写出来程序就没了
      await book.undo({ rewriting: true });
      expect((await book.state()).scenes).toEqual([]);
      const r = await runCli([cmd, book.dir]);
      expect(r.stderr).toContain('上次重写没有写完，已把第 1 场原样放回');
      expect(r.stderr).toMatch(cmd === 'chat' ? /《雨夜来信》1 场。/ : /《雨夜来信》.*1 场，/);
      expect(r.stderr).not.toContain('0 场');
      expect(r.status).toBe(0);
      expect((await new Book(book.dir).state()).scenes.map((s) => s.index)).toEqual([1]);
    }
  });

  it('nh serve：一启动就把中断的改稿恢复好，不等第一次写入', async () => {
    const book = await seededBook(NO_MODEL);
    // 改稿刚开始备份就断了：留下一条没做完的记录和半个备份文件夹
    const id = randomUUID();
    await mkdir(join(book.dir, 'trash', `manuscript-${id}`), { recursive: true });
    await writeFile(join(book.dir, '.nh-manuscript.json'), `${JSON.stringify({ id, phase: 'preparing' })}\n`);
    const r = await runCli(['serve', book.dir, '--port', String(await freePort())], { until: '已打开' });
    expect(r.stderr).toContain('已打开：http://127.0.0.1:');
    // 网页还没有收到任何请求，记录已经是“做完了”
    expect(JSON.parse(await readFile(join(book.dir, '.nh-manuscript.json'), 'utf8'))).toEqual({ id, phase: 'idle' });
  });

  it('nh export：重写途中程序没了以后直接导出，先把那一场放回去，导出的是完整的全文', async () => {
    const book = await seededBook(NO_MODEL);
    const full = await book.fullText(await book.state());
    const lock = join(book.dir, '.nh-write.lock');
    // 平时的导出不拿写锁
    await rm(lock, { force: true });
    expect((await runCli(['export', book.dir])).stdout).toBe(full);
    expect(existsSync(lock)).toBe(false);
    // 重写的第一步：留下标记、撤回最后一场。重写还在进行（锁还拿着）时导出：不等，照常导出当时的样子
    const busy = await book.withWriteLock(async (locked) => {
      await locked.undo({ rewriting: true });
      return runCli(['export', book.dir]);
    });
    expect(busy.status).toBe(0);
    expect(busy.stdout).toBe('');
    expect(busy.stderr).not.toContain('正在写入');
    // 之后进程没了（锁放开，标记留着）：书停在少一场的样子
    expect(await sceneCount(book)).toBe(0);
    // 这时导出：先放回去再导出
    const r = await runCli(['export', book.dir]);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(full);
    expect(r.stderr).toContain('已把第 1 场原样放回');
    expect(await sceneCount(book)).toBe(1);
    // 对着不是书的文件夹导出：不在里面留下锁文件
    const empty = await tmp();
    expect((await runCli(['export', empty])).status).toBe(1);
    expect(await readdir(empty)).toEqual([]);
  });

  it('对着不是书的文件夹：照原来的报错，不在里面留下锁文件', async () => {
    const dir = await tmp();
    for (const cmd of ['status', 'chat', 'serve']) {
      const r = await runCli([cmd, dir]);
      expect(r.stderr).toContain('不是一本书的文件夹');
      expect(r.status).toBe(1);
    }
    expect(await readdir(dir)).toEqual([]);
  });
});
