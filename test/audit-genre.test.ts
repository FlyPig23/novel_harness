/** 审查后补的回归测试：题材检查的缓存文件、中途停下、没计入的条数（清单 #62、#64、#66、#86）。 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { afterAll, describe, expect, it } from 'vitest';
import { Book, type State } from '../src/book.js';
import { checkGenre, describeScene, genreCheckPath, genreCheckText, readGenreCheck, summarize, type GenreCheck } from '../src/genre-check.js';
import { Llm } from '../src/llm.js';
import type { PipelineEvent } from '../src/pipeline.js';
import { removeFact } from '../src/removed.js';
import { serve } from '../src/server.js';
import { statusText } from '../src/session.js';

const opening = await readFile(new URL('./fixtures/opening.txt', import.meta.url), 'utf8');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
const SCENE2 = '林晚把照片放回信封，坐在窗边等天亮。楼道里的声控灯亮了又灭。门外有人敲了三下，她没有动。过了很久，脚步声才慢慢走远。';
const SCENE3 = '桌上的水珠一颗颗逆着重力往天花板上爬，在灯罩旁边聚成一小片。林晚盯着那片水渍，手心全是汗。她想起妹妹走的那天也下着这样的雨。';
const SHADOW = '林晚的影子离开了身体';
const json = (x: unknown) => JSON.stringify(x);
const none = json({ items: [] });

function fake(responses: string[]): Llm {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}

/**
 * 第 n 次调用模型时抛一个普通的错（不是 LlmError，题材检查不会接住它）：
 * 这时磁盘上留下的 genre-check.json，和进程在这一次调用里被停掉（Ctrl-C、崩溃、关机）时留下的一样。
 */
function crashAt(llm: Llm, n: number): Llm {
  const call = llm.call.bind(llm);
  let seen = 0;
  llm.call = async (o) => {
    if (++seen === n) throw new Error('socket hang up');
    return call(o);
  };
  return llm;
}

const meta = (index: number) => ({ index, source: 'generated' as const, chars: 60, summary: `第 ${index} 场`, createdAt: '2026-11-25T00:00:00Z' });

/** 临时的书建在这里记下的文件夹里，这个文件的测试跑完以后一起删掉 */
const made: string[] = [];
const tmp = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nh-audit-genre-'));
  made.push(dir);
  return dir;
};
afterAll(async () => { await Promise.all(made.map((d) => rm(d, { recursive: true, force: true }))); });

/** 三场的书（和 genre-check.test.ts 里的一样）：悬念 H1、H2 未解决，事实两条；moreFacts 是另外加在第 3 场的事实 */
async function threeScenes(moreFacts: string[] = []): Promise<Book> {
  const book = await Book.create(await tmp(), '雨夜来信');
  const state: State = {
    version: 1,
    scenes: [{ ...meta(1), source: 'imported' }],
    characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [{ text: '约定的日期是十月十七日', scene: 1 }],
    relations: [],
    nextHookId: 2,
  };
  await book.commit(opening, state);
  await book.commit(SCENE2, { ...state, scenes: [...state.scenes, meta(2)] });
  await book.commit(SCENE3, {
    ...state,
    scenes: [...state.scenes, meta(2), meta(3)],
    hooks: [...state.hooks, { id: 'H2', text: '水珠为什么会逆着重力往上爬', status: 'open', opened: 3 }, { id: 'H3', text: '敲门的是谁', status: 'resolved', opened: 2, resolved: 3 }],
    facts: [...state.facts, { text: SHADOW, scene: 3 }, ...moreFacts.map((text) => ({ text, scene: 3 }))],
    nextHookId: 4,
  });
  await book.setControlDoc('genre', GENRE);
  return book;
}

const scene2Answer = json({ items: [
  { evidence: '门外有人敲了三下', kind: '存疑', reason: '深夜敲门，没说是谁' },
  { evidence: '窗外飘过一个白影', kind: '违反', reason: '编出来的引用' },        // 正文里没有这句，不算
] });
const scene3Answer = json({ items: [{ evidence: '桌上的水珠一颗颗逆着重力往天花板上爬', kind: '违反', reason: '液体违背重力' }] });
const threadsAnswer = json({ items: [{ id: 'H2', reason: '围绕违背重力的现象' }, { id: 'F2', reason: '影子离开身体不可能' }] });
const firstCheck = () => fake([none, scene2Answer, scene3Answer, threadsAnswer]);

/** 作者改了第 2 场：只有这一场的指纹变了 */
const editScene2 = (book: Book) => writeFile(book.scenePath(2), `${SCENE2}走廊里又安静下来。\n`, 'utf8');
const onDisk = async (book: Book) => JSON.parse(await readFile(genreCheckPath(book), 'utf8')) as GenreCheck;
const ids = (r: GenreCheck) => r.threads.map((t) => t.id);
const indexes = (r: GenreCheck) => r.scenes.map((s) => s.index);
/** 两次检查的结果除了时间以外应该一模一样 */
const timeless = (r: GenreCheck) => ({ ...r, checkedAt: '' });
const steps = (into: string[]) => ({ emit: (e: PipelineEvent) => { if (e.type === 'step') into.push(e.text); } });

describe('genre-check.json 能解析但结构不对（#66、#86）', () => {
  const good = { version: 1, genre: GENRE, checkedAt: '2026-12-01T00:00:00.000Z', scenes: [], threads: [], threadsChecked: 0, threadErrors: 0 };
  const scene = { index: 1, hash: 'x', findings: [], dropped: 0 };
  const thread = { kind: 'hook', id: 'H1', scene: 1, text: '照片是谁寄来的', reason: '理由' };
  const BAD: [string, string][] = [
    ['只有 version', '{"version":1}'],
    ['空对象', '{}'],
    ['数组', '[]'],
    ['null', 'null'],
    ['一个字符串', '"x"'],
    ['一个数字', '0'],
    ['只有 version 和对象形状的 scenes', '{"version":1,"scenes":{}}'],
    ['别的都对，scenes 是对象', json({ ...good, scenes: {} })],
    ['缺 threads', json({ ...good, threads: undefined })],
    ['threads 是对象', json({ ...good, threads: {} })],
    ['threads 里是 null', json({ ...good, threads: [null] })],
    ['scenes 里混进字符串', json({ ...good, scenes: [scene, '第 2 场'] })],
    ['有一场没有 findings', json({ ...good, scenes: [{ index: 1, hash: 'x' }] })],
    ['findings 的 kind 不对', json({ ...good, scenes: [{ ...scene, findings: [{ kind: '矛盾', evidence: '原文', reason: '理由' }] }] })],
    ['悬念和事实的 kind 不对', json({ ...good, threads: [{ ...thread, kind: 'note' }] })],
    ['version 是 2', json({ ...good, version: 2 })],
    ['条数是字符串', json({ ...good, threadsChecked: '4' })],
    ['场号不是整数', json({ ...good, scenes: [{ ...scene, index: 1.5 }] })],
  ];

  it.each(BAD)('%s：当成没查过，状态照常显示，坏文件留着，再查一次能查成', async (_name, content) => {
    const book = await threeScenes();
    await writeFile(genreCheckPath(book), content, 'utf8');
    expect(await readGenreCheck(book)).toBeNull();
    const status = await statusText(book);
    expect(status).toContain('《雨夜来信》');
    expect(status).not.toContain('题材检查：');
    expect(await readFile(genreCheckPath(book), 'utf8')).toBe(content);      // 只是读不出来，不删也不改

    const r = await checkGenre(book, firstCheck());
    expect(indexes(r)).toEqual([1, 2, 3]);
    expect(await readGenreCheck(book)).toEqual(r);
  });

  it('网页照常打开：GET /api/book 返回 200，genreCheck 是 null', async () => {
    const book = await threeScenes();
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => fake([]) });
    try {
      for (const [name, content] of BAD) {
        await writeFile(genreCheckPath(book), content, 'utf8');
        const res = await fetch(`${url}api/book`);
        expect(res.status, name).toBe(200);
        const info = await res.json();
        expect(info.genreCheck, name).toBeNull();
      }
    } finally {
      server.close();
    }
  });

  it('合法的文件原样读出：可选的字段都留着，没有的不补，不认识的字段不碍事', async () => {
    const book = await threeScenes();
    const r = await checkGenre(book, firstCheck());
    // 早期的报告：没有 hookSource，也没有任何可选字段（仓库里存着的几份都是这个样子）
    const early = { ...r, threads: r.threads.map(({ hookSource: _h, ...t }) => t) };
    await writeFile(genreCheckPath(book), json(early), 'utf8');
    const read = (await readGenreCheck(book))!;
    expect(read).toEqual(early);
    expect(Object.keys(read).sort()).toEqual(['checkedAt', 'genre', 'scenes', 'threadErrors', 'threads', 'threadsChecked', 'version']);
    expect(Object.keys(read.scenes[0]!).sort()).toEqual(['dropped', 'findings', 'hash', 'index']);
    expect(Object.keys(read.threads[0]!).sort()).toEqual(['id', 'kind', 'reason', 'scene', 'text']);

    // 可选字段都写上的：一个也不能丢
    const full: GenreCheck = {
      ...r, partial: true,
      scenes: [{ ...r.scenes[0]!, truncated: true }, { ...r.scenes[1]!, error: '没查成的原因' }, r.scenes[2]!],
    };
    await writeFile(genreCheckPath(book), json(full), 'utf8');
    expect(await readGenreCheck(book)).toEqual(full);
    expect((await readGenreCheck(book))!.threads[0]!.hookSource).toBe(r.threads[0]!.hookSource);

    // 以后的版本多写了字段：照样能读，只是用不上
    await writeFile(genreCheckPath(book), json({ ...r, somethingNew: { a: 1 } }), 'utf8');
    expect(await readGenreCheck(book)).toMatchObject(r);
  });
});

describe('题材检查中途停下（#62）', () => {
  it('再查到一半停下：上次查好的场次、悬念和事实都还在，文件标着没查完；再查一次接着查完', async () => {
    const book = await threeScenes();
    await checkGenre(book, firstCheck());
    await editScene2(book);

    // 第 1 场沿用，查第 2 场的那次调用里程序没了
    await expect(checkGenre(book, crashAt(fake([]), 1))).rejects.toThrow('socket hang up');
    const left = await onDisk(book);
    expect(indexes(left)).toEqual([1, 3]);                                  // 第 3 场还没轮到，上次的结果还在
    expect(left.scenes[1]!.findings.map((f) => f.kind)).toEqual(['违反']);
    expect(ids(left)).toEqual(['H2', 'F2']);
    expect(left.threadsChecked).toBe(4);
    expect(left.partial).toBe(true);

    const shown = (await readGenreCheck(book))!;
    expect(indexes(shown)).toEqual([1, 3]);
    expect(ids(shown)).toEqual(['H2', 'F2']);
    expect(summarize(shown)).toContain('1 场超出约定（第 3 场）');
    expect(summarize(shown)).toContain('上次检查没有查完');
    expect(await statusText(book)).toContain('上次检查没有查完');

    // 再查一次：只有改过的第 2 场要调用模型
    const again = fake([scene2Answer, threadsAnswer]);
    const lines: string[] = [];
    const done = await checkGenre(book, again, steps(lines));
    expect(again.calls.map((c) => c.step)).toEqual(['genre-check', 'genre-threads']);
    expect(lines.filter((l) => l.includes('沿用上次的结果'))).toHaveLength(2);
    expect(done).not.toHaveProperty('partial');
    expect(await onDisk(book)).not.toHaveProperty('partial');
    expect(summarize(done)).not.toContain('没有查完');
    expect(await readGenreCheck(book)).toEqual(done);

    // 和一次查完的结果一模一样
    const other = await threeScenes();
    await editScene2(other);
    const oneGo = await checkGenre(other, firstCheck());
    expect(timeless(done)).toEqual(timeless(oneGo));
    expect(Object.keys(done)).toEqual(Object.keys(oneGo));
  });

  it('场次都查完了、查悬念和事实时停下：新查的场次存下了，悬念和事实还是上次的', async () => {
    const book = await threeScenes();
    await checkGenre(book, firstCheck());
    await editScene2(book);

    await expect(checkGenre(book, crashAt(fake([scene2Answer]), 2))).rejects.toThrow('socket hang up');
    const left = await onDisk(book);
    expect(indexes(left)).toEqual([1, 2, 3]);
    expect(left.scenes[1]!.findings.map((f) => f.evidence)).toEqual(['门外有人敲了三下']);
    expect(ids(left)).toEqual(['H2', 'F2']);
    expect(left.threadsChecked).toBe(4);
    expect(left.partial).toBe(true);

    const again = fake([threadsAnswer]);
    const done = await checkGenre(book, again);
    expect(again.calls.map((c) => c.step)).toEqual(['genre-threads']);
    expect(done).not.toHaveProperty('partial');
  });

  it('第一次检查就停在半路：查完的几场留着，再查一次从没查的那一场接着查', async () => {
    const book = await threeScenes();
    await expect(checkGenre(book, crashAt(fake([none, scene2Answer]), 3))).rejects.toThrow('socket hang up');
    const left = await onDisk(book);
    expect(indexes(left)).toEqual([1, 2]);
    expect(left.threads).toEqual([]);
    expect(left.partial).toBe(true);
    expect(summarize((await readGenreCheck(book))!)).toContain('查过 2 场');

    const again = fake([scene3Answer, threadsAnswer]);
    const done = await checkGenre(book, again);
    expect(again.calls.map((c) => c.step)).toEqual(['genre-check', 'genre-threads']);
    expect(timeless(done)).toEqual(timeless(await checkGenre(await threeScenes(), firstCheck())));
  });

  it('模型服务没开时再查：悬念和事实上次的结果留着（编号用现在的），记下有一批没查成', async () => {
    const book = await threeScenes();
    const first = await checkGenre(book, firstCheck());
    // 删掉前面的一条事实：超出约定的那条事实从 F2 变成了 F1
    await book.updateState((s) => removeFact(s, { scene: 1, text: '约定的日期是十月十七日' }));

    const down = fake([]);                                                  // 每次调用都是 LlmError
    const r = await checkGenre(book, down);
    expect(down.calls).toHaveLength(0);
    expect(r.threads.map((t) => [t.kind, t.id, t.text, t.reason])).toEqual([
      ['hook', 'H2', '水珠为什么会逆着重力往上爬', '围绕违背重力的现象'],
      ['fact', 'F1', SHADOW, '影子离开身体不可能'],
    ]);
    expect(r.threads[0]!.hookSource).toBe(first.threads[0]!.hookSource);
    expect(r.threadErrors).toBe(1);
    expect(r.threadsChecked).toBe(3);
    expect(r).not.toHaveProperty('partial');                                // 这一次是查完了的，只是有一批没查成
    expect(summarize(r)).toContain('未解决的悬念 1 条、事实 1 条超出约定（共查了 3 条，1 批没查成）');
    expect(await readGenreCheck(book)).toEqual(r);

    // 服务好了再查：按模型这一次说的换掉
    const back = await checkGenre(book, fake([json({ items: [{ id: 'H1', reason: '另一条' }] })]));
    expect(back.threads.map((t) => [t.id, t.reason])).toEqual([['H1', '另一条']]);
    expect(back.threadErrors).toBe(0);
  });

  it('同场同文的两条事实只查出过一条：没查成时也只留一条，不会变成两条', async () => {
    const book = await threeScenes([SHADOW]);                               // F2、F3 的文字一样
    const first = await checkGenre(book, fake([none, none, none, json({ items: [{ id: 'F3', reason: '影子离开身体不可能' }] })]));
    expect(ids(first)).toEqual(['F3']);
    const r = await checkGenre(book, fake([]));
    expect(r.threads.map((t) => [t.id, t.reason])).toEqual([['F3', '影子离开身体不可能']]);
    expect(ids((await readGenreCheck(book))!)).toEqual(['F3']);
  });

  it('同场同文、引用不同的两条悬念：没查成时，上次那一条的结果不会落到另一条头上', async () => {
    const book = await threeScenes();
    const twin = { text: '窗外的人是谁', status: 'open' as const, opened: 3 };
    await book.updateState((s) => ({
      ...s, nextHookId: 6,
      hooks: [...s.hooks, { ...twin, id: 'H4', evidence: '林晚盯着那片水渍' }, { ...twin, id: 'H5', evidence: '手心全是汗' }],
    }));
    const first = await checkGenre(book, fake([none, none, none, json({ items: [{ id: 'H4', reason: '来历不明的人' }] })]));
    expect(first.threads.map((t) => [t.id, t.reason])).toEqual([['H4', '来历不明的人']]);
    // 超出约定的那一条解决了，剩下的是文字一样的另一条：上次没说它有问题
    await book.updateState((s) => ({ ...s, hooks: s.hooks.map((h) => (h.id === 'H4' ? { ...h, status: 'resolved' as const, resolved: 3 } : h)) }));

    const r = await checkGenre(book, fake([]));
    expect(r.threadErrors).toBe(1);
    expect(r.threads).toEqual([]);
  });

  it('上次的报告里悬念没有来源指纹（更早的版本写的）：没查成时不沿用，事实照旧留着', async () => {
    const book = await threeScenes();
    const first = await checkGenre(book, firstCheck());
    expect(ids(first)).toEqual(['H2', 'F2']);
    const old = { ...first, threads: first.threads.map(({ hookSource: _h, ...t }) => t) };
    await writeFile(genreCheckPath(book), JSON.stringify(old, null, 2) + '\n', 'utf8');

    const r = await checkGenre(book, fake([]));
    expect(r.threadErrors).toBe(1);
    expect(r.threads.map((t) => [t.id, t.reason])).toEqual([['F2', '影子离开身体不可能']]);
  });

  it('题材约定改过：上次的悬念和事实是按旧约定查的，不带过来', async () => {
    const book = await threeScenes();
    await checkGenre(book, firstCheck());
    const changed = '写实的家庭故事，不出现任何超自然的东西。';
    await book.setControlDoc('genre', changed);

    await expect(checkGenre(book, crashAt(fake([none]), 2))).rejects.toThrow('socket hang up');
    const left = await onDisk(book);
    expect(left.genre).toBe(changed);
    expect(indexes(left)).toEqual([1]);                                     // 旧约定下查的场次都要重查
    expect(left.threads).toEqual([]);
    expect([left.threadsChecked, left.threadErrors]).toEqual([0, 0]);
    expect(left.partial).toBe(true);

    // 接着查：第 1 场沿用，悬念和事实那一批没查成，也没有旧结果可留
    const r = await checkGenre(book, fake([none, none]));
    expect(indexes(r)).toEqual([1, 2, 3]);
    expect(r.threads).toEqual([]);
    expect(r.threadErrors).toBe(1);
  });

  it('只查一段时照旧：范围以外没变的留着、失效的丢掉，范围以内没变的不重查', async () => {
    const book = await threeScenes();
    await checkGenre(book, firstCheck());
    await writeFile(book.scenePath(1), `${opening.trim()}\n雨一直下到后半夜。\n`, 'utf8');   // 第 1 场改过，不在范围里
    const llm = fake([threadsAnswer]);
    const r = await checkGenre(book, llm, { from: 3, to: 3 });
    expect(llm.calls.map((c) => c.step)).toEqual(['genre-threads']);
    expect(indexes(r)).toEqual([2, 3]);
    expect(r).not.toHaveProperty('partial');
  });
});

describe('引用对不上、没有计入的发现（#64）', () => {
  it('进度和详细报告里说明模型另提了几条；一句话的总结不变', async () => {
    const book = await threeScenes();
    // 第 3 场：模型判了“违反”，但引用是转述，在正文里找不到
    const paraphrased = json({ items: [{ evidence: '水珠违反重力向上流到了天花板', kind: '违反', reason: '液体违背重力' }] });
    const lines: string[] = [];
    const r = await checkGenre(book, fake([none, scene2Answer, paraphrased, none]), steps(lines));
    expect(r.scenes.map((s) => [s.index, s.findings.length, s.dropped])).toEqual([[1, 0, 0], [2, 1, 1], [3, 0, 1]]);

    const note = '（模型另提了 1 条，引用在正文里找不到或者重复，没有计入）';
    expect(describeScene(r.scenes[0]!)).toBe('没有超出约定');
    expect(describeScene(r.scenes[1]!)).toBe(`存疑 1 处${note}`);          // 有计入的，也有没计入的
    expect(describeScene(r.scenes[2]!)).toBe(`没有超出约定${note}`);
    expect(describeScene({ ...r.scenes[2]!, dropped: 3, truncated: true })).toBe('没有超出约定（模型另提了 3 条，引用在正文里找不到或者重复，没有计入）（正文太长，只查了前面的部分）');
    expect(lines.find((l) => l.startsWith('第 3 场'))).toContain(note);
    expect(lines.find((l) => l.startsWith('第 1 场'))).not.toContain('没有计入');

    const text = genreCheckText(r, GENRE);
    expect(text).toContain(`第 3 场：没有超出约定${note}`);
    expect(text).toContain(`第 2 场：存疑 1 处${note}`);
    expect(text).not.toContain('第 1 场：');                                // 干净的场次不列
    expect(summarize(r)).toBe('题材检查：查过 3 场，没有场次超出约定；未解决的悬念 0 条、事实 0 条超出约定（共查了 4 条）。');

    // 再查：这一场沿用上次的结果（不为它多调用模型），说明还在
    const again = fake([none]);
    const lines2: string[] = [];
    await checkGenre(book, again, steps(lines2));
    expect(again.calls.map((c) => c.step)).toEqual(['genre-threads']);
    expect(lines2.find((l) => l.startsWith('第 3 场'))).toContain(`${note}（没变，沿用上次的结果）`);
  });
});
