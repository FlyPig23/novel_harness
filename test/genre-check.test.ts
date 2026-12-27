import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { describe, expect, it } from 'vitest';
import { Book, type State } from '../src/book.js';
import { promptCap } from '../src/context.js';
import { checkGenre, genreCheckPath, genreCheckText, readGenreCheck, summarize } from '../src/genre-check.js';
import { Llm } from '../src/llm.js';
import { putBackHook, removeHook } from '../src/removed.js';
import { serve } from '../src/server.js';
import { parseInput, runAction, statusText, type ChatEvent } from '../src/session.js';

const opening = await readFile(new URL('./fixtures/opening.txt', import.meta.url), 'utf8');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
const SCENE2 = '林晚把照片放回信封，坐在窗边等天亮。楼道里的声控灯亮了又灭。门外有人敲了三下，她没有动。过了很久，脚步声才慢慢走远。';
const SCENE3 = '桌上的水珠一颗颗逆着重力往天花板上爬，在灯罩旁边聚成一小片。林晚盯着那片水渍，手心全是汗。她想起妹妹走的那天也下着这样的雨。';
const SCENE4 = '天亮以后，林晚去了派出所。值班的民警翻了半天档案，只找到一张褪色的登记表。';
const json = (x: unknown) => JSON.stringify(x);
const none = json({ items: [] });

function fake(responses: string[]): Llm {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}

const meta = (index: number) => ({ index, source: 'generated' as const, chars: 60, summary: `第 ${index} 场`, createdAt: '2026-11-25T00:00:00Z' });

/** 三场的书：第 2 场有一处存疑，第 3 场有一处违背物理常识；悬念和事实里各有一条超出约定的 */
async function threeScenes(): Promise<Book> {
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-genre-')), '雨夜来信');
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
    facts: [...state.facts, { text: '林晚的影子离开了身体', scene: 3 }],
    nextHookId: 4,
  });
  await book.setControlDoc('genre', GENRE);
  return book;
}

const scene2Answer = json({ items: [
  { evidence: '门外有人敲了三下', kind: '存疑', reason: '深夜敲门，没说是谁' },
  { evidence: '窗外飘过一个白影', kind: '违反', reason: '编出来的引用' },        // 正文里没有这句，不算
] });
const scene3Answer = json({ items: [
  { evidence: '桌上的水珠一颗颗逆着重力往天花板上爬', kind: '违反', reason: '液体违背重力' },
  { evidence: '桌上的水珠一颗颗逆着重力往天花板上爬', kind: '违反', reason: '重复的一条' },
] });
const threadsAnswer = json({ items: [
  { id: 'H2', reason: '围绕违背重力的现象' },
  { id: 'F2', reason: '影子离开身体不可能' },
  { id: 'H99', reason: '不存在的编号' },
  { id: 'H2', reason: '重复' },
] });

describe('题材检查', () => {
  it.each([true, false])('同场同名的伏笔分别显示和删除，有可区分的原文依据：%s', async (distinct) => {
    const book = await threeScenes();
    const first = { id: 'H1', opened: 3, status: 'open' as const, text: '门后是谁', evidence: '她听见了敲门声' };
    const second = { ...first, id: 'H2', evidence: distinct ? '门缝里透出一束光' : first.evidence };
    await book.updateState((s) => ({ ...s, hooks: [first, second], nextHookId: 3 }));
    const flagged = json({ items: [{ id: 'H1', reason: '第一条的原因' }, { id: 'H2', reason: '第二条的原因' }] });
    await checkGenre(book, fake([none, none, none, flagged]));
    const visible = async () => (await readGenreCheck(book))!.threads.map((t) => [t.id, t.reason]);
    expect(await visible()).toEqual([['H1', '第一条的原因'], ['H2', '第二条的原因']]);
    await book.updateState((s) => removeHook(s, first));
    expect(await visible()).toEqual([['H2', '第二条的原因']]);
    expect((await readGenreCheck(book))!.outdated).toBeUndefined();

    // H1 已经发给另一条同名伏笔；从回收站放回的原件只能使用 H3。
    await book.updateState((s) => ({ ...s, hooks: [...s.hooks, { ...first, evidence: distinct ? '玻璃窗上有一片倒影' : first.evidence }] }));
    await book.updateState((s) => putBackHook(s, first).state);
    expect(await visible()).toEqual(distinct ? [['H3', '第一条的原因'], ['H2', '第二条的原因']] : []);
    if (!distinct) expect((await readGenreCheck(book))!.outdated).toBe(true);
  });

  it('旧报告没有伏笔来源指纹，同场同名时失效，回收站里的同名项也参与核对', async () => {
    const book = await threeScenes();
    const first = { id: 'H1', opened: 3, status: 'open' as const, text: '影子去了哪里', evidence: '墙上的影子消失了' };
    const second = { ...first, id: 'H2', evidence: '灯下有一串模糊的脚印' };
    const unique = { ...first, id: 'H3', text: '灯为什么熄灭' };
    await book.updateState((s) => ({ ...s, hooks: [first, second, unique], nextHookId: 4 }));
    const flagged = json({ items: [first, unique].map((h) => ({ id: h.id, reason: '检查结果' })) });
    const cached = await checkGenre(book, fake([none, none, none, flagged]));
    for (const t of cached.threads) delete t.hookSource;
    await writeFile(genreCheckPath(book), JSON.stringify(cached));
    expect((await readGenreCheck(book))!.threads.map((t) => t.id)).toEqual(['H3']);
    await book.updateState((s) => removeHook(s, first));
    const current = (await readGenreCheck(book))!;
    expect(current.threads.map((t) => t.id)).toEqual(['H3']);
    expect(current.outdated).toBe(true);
  });

  it('逐场找超出约定的描写，引用核对不上的不算；悬念和事实按编号对，结果存进书里', async () => {
    const book = await threeScenes();
    const llm = fake([none, scene2Answer, scene3Answer, threadsAnswer]);
    const steps: string[] = [];
    const r = await checkGenre(book, llm, { emit: (e) => { if (e.type === 'step') steps.push(e.text); } });

    expect(llm.calls.map((c) => c.step)).toEqual(['genre-check', 'genre-check', 'genre-check', 'genre-threads']);
    // 检查用的是书自己的题材约定，只发约定和这一场，不发别的资料
    expect(llm.calls[2]!.prompt).toContain(GENRE);
    expect(llm.calls[2]!.prompt).toContain(SCENE3);
    expect(llm.calls[2]!.prompt).not.toContain(SCENE2);
    expect(r.scenes.map((s) => [s.index, s.findings.map((f) => f.kind), s.dropped])).toEqual([
      [1, [], 0], [2, ['存疑'], 1], [3, ['违反'], 1],
    ]);
    // 只查未解决的悬念；已解决的 H3 不发给模型
    const threadPrompt = llm.calls[3]!.prompt;
    expect(threadPrompt).toContain('H2（悬念，第 3 场）：水珠为什么会逆着重力往上爬');
    expect(threadPrompt).toContain('F2（事实，第 3 场）：林晚的影子离开了身体');
    expect(threadPrompt).not.toContain('敲门的是谁');
    expect(r.threads.map((t) => [t.kind, t.id, t.text])).toEqual([
      ['hook', 'H2', '水珠为什么会逆着重力往上爬'], ['fact', 'F2', '林晚的影子离开了身体'],
    ]);
    expect(r.threadsChecked).toBe(4);                                     // H1、H2 和两条事实

    expect(await readGenreCheck(book)).toEqual(r);
    expect(summarize(r)).toContain('1 场超出约定（第 3 场）');
    expect(steps.at(-1)).toContain('未解决的悬念 1 条、事实 1 条超出约定');
    const text = genreCheckText(r, GENRE);
    expect(text).toContain('✗ “桌上的水珠一颗颗逆着重力往天花板上爬”——液体违背重力');
    expect(text).toContain('H2（第 3 场）：水珠为什么会逆着重力往上爬');
    expect(text).not.toContain('过时');
    expect(genreCheckText(r, '东方奇幻')).toContain('题材约定改过');
  });

  it('题材约定比上限长：检查用的是前面一截，查完不会一直提示“改过”', async () => {
    const book = await threeScenes();
    const long = `${GENRE}${'另外，故事里的每一件怪事都要在后面给出现实的解释，不能留到结尾还说不清。'.repeat(8)}`;
    expect(long.length).toBeGreaterThan(200);
    await book.setControlDoc('genre', long);
    const r = await checkGenre(book, fake([none, none, none, JSON.stringify({ items: [] })]));
    expect(r.genre.length).toBeLessThan(long.length);
    expect(genreCheckText(r, long)).not.toContain('题材约定改过');
    expect(await statusText(book)).not.toContain('题材约定改过');
    expect(genreCheckText(r, `改了开头。${long}`)).toContain('题材约定改过');
  });

  it('再查时没变的场次沿用上次的结果：新写的场次和改过约定之后才重新查', async () => {
    const book = await threeScenes();
    await checkGenre(book, fake([none, scene2Answer, scene3Answer, threadsAnswer]));

    // 什么都没变：只重新查悬念和事实
    const again = fake([threadsAnswer]);
    const steps: string[] = [];
    const r2 = await checkGenre(book, again, { emit: (e) => { if (e.type === 'step') steps.push(e.text); } });
    expect(again.calls.map((c) => c.step)).toEqual(['genre-threads']);
    expect(r2.scenes.find((s) => s.index === 3)!.findings).toHaveLength(1);
    expect(steps.some((s) => s.includes('沿用上次的结果'))).toBe(true);

    // 写了第 4 场：只查第 4 场
    const state = await book.state();
    await book.commit(SCENE4, { ...state, scenes: [...state.scenes, meta(4)] });
    const third = fake([none, threadsAnswer]);
    const r3 = await checkGenre(book, third);
    expect(third.calls.map((c) => c.step)).toEqual(['genre-check', 'genre-threads']);
    expect(third.calls[0]!.prompt).toContain(SCENE4);
    expect(r3.scenes.map((s) => s.index)).toEqual([1, 2, 3, 4]);

    // 约定改了：每一场都要重新查
    await book.setControlDoc('genre', '写实的家庭故事，不出现任何超自然的东西。');
    const fourth = fake([none, none, none, none, none]);
    await checkGenre(book, fourth);
    expect(fourth.calls.map((c) => c.step)).toEqual(['genre-check', 'genre-check', 'genre-check', 'genre-check', 'genre-threads']);
  });

  it('只查一段：范围以外上次查过、没变的结果留着', async () => {
    const book = await threeScenes();
    const first = fake([scene3Answer, threadsAnswer]);
    const r = await checkGenre(book, first, { from: 3, to: 3 });
    expect(first.calls.map((c) => c.step)).toEqual(['genre-check', 'genre-threads']);
    expect(r.scenes.map((s) => s.index)).toEqual([3]);

    const second = fake([none, scene2Answer, threadsAnswer]);
    const r2 = await checkGenre(book, second, { from: 1, to: 2 });
    expect(second.calls.map((c) => c.step)).toEqual(['genre-check', 'genre-check', 'genre-threads']);
    expect(r2.scenes.map((s) => s.index)).toEqual([1, 2, 3]);              // 第 3 场是上次的结果

    await expect(checkGenre(book, fake([]), { from: 7, to: 9 })).rejects.toThrow('第 7–9 场不存在');
  });

  it('有一场没拿到合法的结果：记下来接着查下一场，再查时重新查这一场', async () => {
    const book = await threeScenes();
    // 第 2 场连续三次都不是 JSON
    const r = await checkGenre(book, fake([none, '不是 JSON', '还不是', '也不是', scene3Answer, threadsAnswer]));
    expect(r.scenes[1]!.error).toContain('合法的 JSON');
    expect(r.scenes[2]!.findings).toHaveLength(1);                         // 接着查完了第 3 场
    expect(summarize(r)).toContain('1 场没查成');
    expect(genreCheckText(r, GENRE)).toContain('第 2 场：没查成');

    const again = fake([scene2Answer, threadsAnswer]);
    const r2 = await checkGenre(book, again);
    expect(again.calls.map((c) => c.step)).toEqual(['genre-check', 'genre-threads']);
    expect(r2.scenes[1]!.error).toBeUndefined();
  });

  it('没写题材约定的书先根据开头写一句；空书不查', async () => {
    const book = await threeScenes();
    await rm(book.docPath('genre'));
    const llm = fake([GENRE, none, none, none, none]);
    await checkGenre(book, llm);
    expect(llm.calls.map((c) => c.step)).toEqual(['genre', 'genre-check', 'genre-check', 'genre-check', 'genre-threads']);
    expect(await book.controlDoc('genre')).toBe(GENRE);

    const empty = await Book.create(await mkdtemp(join(tmpdir(), 'nh-genre-')), '空书');
    await expect(checkGenre(empty, fake([]))).rejects.toThrow('还没有任何一场');
  });

  it('单次输入有上限：很长的一场逐段查到底，很多事实分批查', async () => {
    const book = await threeScenes();
    const state = await book.state();
    const end = '她用意念抬起整座大楼，悬停在云层上方。';
    const long = '林晚在雨里走了很久，一直走到码头。'.repeat(500) + end;              // 约 8,500 字
    const facts = Array.from({ length: 300 }, (_, i) => ({ text: `第${i}条已经确立的事实，和别的事实都不一样`, scene: 4 }));
    facts[0]!.text = '她的影子穿过了雨幕。'.repeat(150);
    await book.commit(long, { ...state, scenes: [...state.scenes, meta(4)], facts: [...state.facts, ...facts] });
    const threadAnswer = json({ items: [{ id: 'F3', reason: '影子违背了物理常识' }] });
    const llm = fake([...Array(4).fill(none), json({ items: [{ kind: '违反', evidence: end, reason: '超自然能力' }] }), ...Array(15).fill(threadAnswer)]);
    const r = await checkGenre(book, llm);
    expect(r.scenes[3]!.truncated).toBeUndefined();
    expect(llm.calls[4]!.prompt).toContain(end);
    expect(r.scenes[3]!.findings).toMatchObject([{ kind: '违反', evidence: end }]);
    const truncated = { ...r, scenes: [{ ...r.scenes[3]!, findings: [], truncated: true }] };
    expect(summarize(truncated)).not.toContain('没有场次超出约定');
    expect(r.threadsChecked).toBe(2 + 2 + 300);                          // 两条未解决的悬念、原有的两条事实
    expect((await readGenreCheck(book))?.threads).toEqual([{ kind: 'fact', id: 'F3', text: facts[0]!.text, scene: 4, reason: '影子违背了物理常识' }]);
    const threadCalls = llm.calls.filter((c) => c.step === 'genre-threads');
    expect(threadCalls.length).toBeGreaterThan(1);
    for (const c of llm.calls) {
      const tpl = await readFile(new URL(`../prompts/${c.step}.md`, import.meta.url), 'utf8');
      expect(c.prompt.length).toBeLessThanOrEqual(promptCap(tpl));
    }
  });
});

describe('题材检查：命令、对话和网页', () => {
  it('命令可以带范围', () => {
    expect(parseInput('/genre-check')).toEqual({ type: 'genreCheck' });
    expect(parseInput('/题材检查 14-22')).toEqual({ type: 'genreCheck', from: 14, to: 22 });
    expect(parseInput('/genre-check 23-')).toEqual({ type: 'genreCheck', from: 23 });
    expect(parseInput('/genre-check 第5场')).toEqual({ type: 'genreCheck', from: 5, to: 5 });
    expect(parseInput('/genre-check 后面几场')).toMatchObject({ type: 'error' });
    expect(parseInput('/genre-check 22-14')).toMatchObject({ type: 'error', message: expect.stringContaining('开头比结尾大') });
  });

  it('对话里执行：进度按步骤发出，最后是详细结果；status 里有一句总结', async () => {
    const book = await threeScenes();
    const events: ChatEvent[] = [];
    await runAction(book, async () => fake([none, scene2Answer, scene3Answer, threadsAnswer]), { type: 'genreCheck' }, (e) => events.push(e));
    expect(events.filter((e) => e.type === 'step').length).toBeGreaterThanOrEqual(5);
    const info = events.find((e) => e.type === 'info');
    expect(info && 'text' in info && info.text).toContain('超出约定的未解决悬念');
    expect(events.at(-1)).toEqual({ type: 'state' });
    expect(await statusText(book)).toContain('题材检查：查过 3 场，1 场超出约定（第 3 场）');
  });

  it('网页和状态只显示书稿仍然适用的检查结果，即使重写后复用了场次和悬念编号', async () => {
    const book = await threeScenes();
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => fake([]) });
    try {
      expect((await (await fetch(`${url}api/book`)).json()).genreCheck).toBeNull();
      await checkGenre(book, fake([none, scene2Answer, scene3Answer, threadsAnswer]));
      const info = await (await fetch(`${url}api/book`)).json();
      expect(info.genreCheck.scenes).toHaveLength(3);
      expect(info.genreCheck.threads.map((t: { id: string }) => t.id)).toEqual(['H2', 'F2']);
      expect(await readFile(genreCheckPath(book), 'utf8')).toContain('"genre"');

      await book.undo();
      const afterUndo = (await (await fetch(`${url}api/book`)).json()).genreCheck;
      expect(afterUndo.scenes.map((s: {index: number}) => s.index)).toEqual([1, 2]);
      expect(afterUndo.threads).toEqual([]);

      const state = await book.state();
      await book.commit(SCENE4, {
        ...state, scenes: [...state.scenes, meta(3)],
        hooks: [...state.hooks, { id: 'H2', text: '谁拿走了档案', status: 'open', opened: 3 }],
        facts: [...state.facts, { text: '派出所留有登记表', scene: 3 }], nextHookId: 3,
      });
      const afterRewrite = (await (await fetch(`${url}api/book`)).json()).genreCheck;
      expect(afterRewrite).toEqual(afterUndo);
      expect(afterRewrite.outdated).toBe(true);
      expect(afterRewrite.scenes[1].findings[0].evidence).toBe('门外有人敲了三下');
      const status = await statusText(book);
      expect(status).toContain('书稿改过');
      expect(status).not.toContain('1 场超出约定（第 3 场）');
      const again = fake([none, none]);
      const checked = await checkGenre(book, again);
      expect(again.calls.map((c) => c.step)).toEqual(['genre-check', 'genre-threads']);
      expect(await readGenreCheck(book)).toEqual(checked);
    } finally {
      server.close();
    }
  });
});
