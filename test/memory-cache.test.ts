import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Book, emptyState, sceneRevision, type State } from '../src/book.js';
import { LIMITS } from '../src/context.js';
import { Llm } from '../src/llm.js';
import { editParagraph, rebuildMemory } from '../src/manuscript.js';
import { extractSceneState, keepText, writeNextScene, type Extract } from '../src/pipeline.js';
import { Memory } from '../src/retrieve.js';
import { askBook } from '../src/session.js';
import { factCatalog, selectFacts } from '../src/selector.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);
const raw = '林晚已经听清了船库口令。';
const evidence = { kind: 'knows', holder: '林晚', text: '林晚知道船库口令', evidence: raw } as const;
const ex: Extract = { summary: raw, facts: [evidence], newHooks: [], characters: [], resolvedHooks: [], relations: [] };
const ok = { checks: [{ key: 'F0', verdict: 'confirmed', evidence: raw, answer: '听清', missing: '' }] };
const seed = () => tempDir().then((d) => Book.create(d, '船库'));
const stable = (id: string, ...responses: object[]) => Object.assign(fake(...responses), { cacheIdentity: () => id });
const replay = (book: Book, llm: Llm, before = emptyState(), text = raw) =>
  extractSceneState(book, llm, before, text, 1, 'imported', { authored: [] }, undefined, [], { revision: 'new', replay: true });

describe('外部编辑器改写原文', () => {
  const old = '林晚住在紫荆街三号。', current = '林晚住在团结路八号。';
  const read = (text: string) => ({ ...ex, summary: text, facts: [{ kind: 'world', text, evidence: text }] });
  const saved = async () => {
    const book = await seed();
    const { next } = await replay(book, fake(read(old)), emptyState(), '  ' + old);
    next.scenes[0]!.acceptedAt = '作者确认旧稿';
    await book.commit('  ' + old, next);
    return book;
  };
  it('引文坐标保留文件头缩进，单改文末换行照常使用记忆', async () => {
    const book = await saved();
    const state = await book.state();
    const text = await book.sceneText(1);
    const { start, end } = state.facts[0]!.origin!;
    expect(text.slice(start, end)).toBe(old);
    await writeFile(book.scenePath(1), text.trimEnd() + '\r\n\r\n');
    expect((await Memory.load(book, state, { passages: true })).facts.items[0]!.line).toContain(old);
  });
  it('提问只引用新原文；重建后更新地址，不能沿用旧稿的采纳', async () => {
    const book = await saved();
    const text = '  ' + current + '\r\n';
    await writeFile(book.scenePath(1), text);
    const before = fake('按新原文回答。');
    const notice = await askBook(book, before, '林晚住在哪里？');
    expect(notice).toContain('rebuild-memory');
    expect(before.calls[0]!.prompt).toContain(current);
    expect(before.calls[0]!.prompt).not.toContain(old);
    await rebuildMemory(book, async () => fake(read(current)));
    expect(await book.sceneText(1)).toBe(text);
    const state = await book.state();
    expect(state.scenes[0]!.acceptedAt).toBeUndefined();
    expect(state.facts[0]!.text).toBe(current);
    const after = fake('新地址。');
    expect(await askBook(book, after, '林晚住在哪里？')).toBe('新地址。');
    expect(after.calls[0]!.prompt).toContain(current + '（第 1 场）');
    expect(after.calls[0]!.prompt).not.toContain(old);
  });
  it('旧状态不能参与续写，重建之前不启动推理、不覆盖文件', async () => {
    const book = await saved();
    const state = await book.state();
    await writeFile(book.scenePath(1), current);
    const llm = fake();
    await expect(writeNextScene(book, llm, { direction: '寄信。' })).rejects.toThrow(/第 1 场.*rebuild-memory/);
    expect(llm.calls).toHaveLength(0);
    expect(await book.state()).toEqual(state);
    expect(await book.sceneText(1)).toBe(current);
  });
});

describe('改稿只复用输入未改变的提取和核对，不跳过入库', () => {
  it('重放原因选择时重新定位，删除解释后不能从缓存结案，单改原因提示只重做这一步', async () => {
    const book = await seed();
    const state = emptyState();
    state.scenes.push({ index: 1, source: 'imported', chars: 8, summary: '运河封航', createdAt: 'r1' });
    state.hooks.push({ id: 'H1', text: '运河为何封航？', opened: 1, status: 'open' });
    state.nextHookId = 2;
    await book.commit('运河封航了。', state);
    const claim = '“船闸坏了。”船主说。';
    const cause = '连日暴雨导致运河封航。';
    const proposal: Extract = { ...ex, summary: '船主猜了原因',
      hookUpdates: [{ id: 'H1', kind: 'answer', part: 1, text: '船闸坏了', evidence: claim }],
      facts: [{ kind: 'world', text: '运河因连日暴雨封航', evidence: cause }],
    };
    const review = { checks: [
      { key: 'H0', verdict: 'confirmed', evidence: claim, answer: '船闸坏了', missing: '' },
      { key: 'F0', verdict: 'confirmed', evidence: cause, answer: '连日暴雨', missing: '' },
    ] };
    const run = async (llm: Llm, before = state, prefix = '') => (await extractSceneState(book, llm, before,
      prefix + claim + cause, 2, 'imported', { authored: [] }, undefined, [], { revision: 'r2' + prefix.length, replay: true })).next;
    const original = await run(stable('m', proposal, review, { matches: [{ question: 'Q0', evidence: 'E0' }] }));
    expect(original.hooks[0]!.status).toBe('resolved');
    const cached = stable('m');
    expect((await run(cached, state, '  ')).hooks[0]!.events![0]!.origin).toMatchObject({ start: 2 + claim.length, revision: 'r22' });
    const removed = await run(cached, { ...state, removed: { facts: original.facts, hooks: [] } });
    expect(removed.facts).toHaveLength(0);
    expect(removed.hooks[0]!.status).toBe('open');
    expect(cached.calls).toHaveLength(0);
    await mkdir(join(book.dir, 'prompts'), { recursive: true });
    await writeFile(join(book.dir, 'prompts/verify-reason.md'), '重读 {{scene}} {{questions}} {{evidence}}');
    const changed = stable('m', { matches: [] });
    expect((await run(changed)).hooks[0]!.status).toBe('open');
    expect(changed.calls.map((c) => c.step)).toEqual(['verify-reason']);
  });

  it('改动第一场的排版后重新定位两条跨场因果；删除前因后，旧缓存和旧编号都不能把它接回来', async () => {
    const book = await seed();
    const cause = '洪水冲毁了桥墩';
    const effects = ['公路桥因此封闭', '送药车因此折返', '镇卫生院因此缺药'];
    const lines = [cause + '，' + effects[0] + '。', effects[1] + '。', effects[2] + '。'];
    const proposal = (i: number): Extract => ({
      ...ex, facts: [], summary: lines[i]!, changes: [{ cause: i ? 'C' + i + '-0' : cause, effect: effects[i]! }],
    });
    const review = (i: number) => ({ checks: [{ key: 'C0', verdict: 'confirmed', missing: '',
      evidence: lines[i]!, answer: i ? effects[i - 1] : cause,
    }] });
    let state = emptyState();
    for (const [i, text] of lines.entries()) {
      state = (await extractSceneState(book, stable('m', proposal(i), review(i)), state,
        text, i + 1, 'imported', { authored: [] })).next;
      await book.commit(text, state);
    }
    const old = state.scenes[0]!;
    expect(state.scenes[2]!.changes?.[0]?.causeAt).toEqual(state.scenes[1]!.changes![0]!.effectAt);
    const shifted = '🧷 昨夜，' + lines[0];
    const first = stable('m', proposal(0), review(0));
    await editParagraph(book, async () => first, { index: 1, revision: sceneRevision(old) },
      { start: 0, end: lines[0]!.length, original: lines[0]!, replacement: shifted });
    expect(first.calls.map((c) => c.step)).toEqual(['extract', 'verify-story']);
    const { scenes } = await book.state();
    expect(scenes[0]!.revision).not.toBe(old.revision);
    expect(scenes[0]!.changes![0]!.causeAt.start).toBe(shifted.indexOf(cause));
    for (const i of [1, 2]) {
      const link = scenes[i]!.changes![0]!;
      expect(link.causeAt).toEqual(scenes[i - 1]!.changes![0]!.effectAt);
      expect(link.causeAt.revision).toBe(scenes[i - 1]!.revision);
      expect(link.effectAt.revision).toBe(scenes[i]!.revision);
    }
    const other = '桥头的茶铺已经打烊。';
    const second = stable('m', { ...proposal(0), summary: other, changes: [] }, proposal(1), proposal(2));
    await editParagraph(book, async () => second, { index: 1, revision: sceneRevision(scenes[0]!) },
      { start: 0, end: shifted.length, original: shifted, replacement: other });
    expect((await book.state()).scenes.flatMap((s) => s.changes ?? [])).toEqual([]);
    await book.undo();
    expect((await book.state()).scenes.flatMap((s) => s.changes ?? [])).toEqual([]);
    expect((await book.sceneText(1)).trim()).toBe(other);
  });

  it('resumes an interrupted keep from its last complete extraction, without publishing partial scenes', async () => {
    const book = await seed();
    await book.setControlDoc('genre', '悬疑');
    const failed = stable('first', ex, ok);
    const call = failed.call.bind(failed);
    failed.call = async options => {
      if (options.step.startsWith('verify-story')) throw new Error('offline');
      return call(options);
    };
    await expect(keepText(book, failed, raw)).rejects.toThrow('offline');
    expect((await book.state()).scenes).toHaveLength(0);
    const retry = stable('first', ok);
    await keepText(book, retry, '  ' + raw);
    expect(retry.calls.map(c => c.step)).toEqual(['verify-story']);
    const saved = await book.state();
    expect(saved.scenes).toHaveLength(1);
    expect(saved.facts[0]?.origin).toMatchObject({ start: 2, revision: sceneRevision(saved.scenes[0]!) });
    expect((await book.sceneText(1)).trimEnd()).toBe('  ' + raw);
  });

  it('recomputes changed text even after an interrupted keep', async () => {
    const book = await seed();
    await book.setControlDoc('genre', '悬疑');
    await replay(book, stable('same', ex, ok));
    const changed = stable('same', { ...ex, summary: '船库一片漆黑。', facts: [] });
    await keepText(book, changed, '船库一片漆黑。');
    expect(changed.calls.map(c => c.step)).toEqual(['extract']);
    expect((await book.state()).facts).toEqual([]);
  });

  it('复用后重新定位、更新修订号，作者删过的记录不能复活', async () => {
    const book = await seed();
    await extractSceneState(book, stable('same', ex, ok), emptyState(), raw, 1, 'imported', { authored: [] });
    const llm = stable('same');
    const next = (await replay(book, llm, emptyState(), '  ' + raw)).next;
    expect(next.facts[0]!.origin).toMatchObject({ revision: 'new', start: 2 });
    const before = { ...emptyState(), removed: { facts: next.facts, hooks: [] } };
    expect((await replay(book, llm, before)).next.facts).toEqual([]);
    expect(llm.calls).toHaveLength(0);
  });

  it('改动模型、提示词、正文、前情，或缓存内容损坏时按需要重算', async () => {
    const book = await seed();
    await replay(book, stable('old', ex, ok));
    const fresh = stable('new', ex, ok);
    await replay(book, fresh);
    expect(fresh.calls).toHaveLength(2);
    await mkdir(join(book.dir, 'prompts'), { recursive: true });
    await writeFile(join(book.dir, 'prompts/verify-story.md'), '另一个提示词 {{scene}} {{candidates}}');
    const verify = stable('new', ok);
    await replay(book, verify);
    expect(verify.calls.map((c) => c.step)).toEqual(['verify-story']);
    const file = join(book.dir, '.nh-cache/1.0.extract.json');
    const content = JSON.parse(await readFile(file, 'utf8'));
    content.value.facts = [];
    await writeFile(file, JSON.stringify(content));
    const recover = stable('new', ex);
    await replay(book, recover);
    expect(recover.calls.map((c) => c.step)).toEqual(['extract']);
    const previous: State = { ...emptyState(), facts: [{ text: '旧口令已废止', scene: 1 }] };
    const changed = stable('new', ex, ex, ok);
    await replay(book, changed, previous);
    await replay(book, changed, previous, raw + '她指了指门。');
    expect(changed.calls.map((c) => c.step)).toEqual(['extract', 'extract', 'verify-story']);
  });

  it('可关闭，同名模型不同服务不能混用，缓存目录不能指向书外', async () => {
    const book = await seed();
    const cfg = await book.config();
    expect(Llm.fromConfig({ ...cfg, extractionCache: false }).cacheIdentity()).toBeUndefined();
    expect(Llm.fromConfig({ ...cfg, baseUrl: 'http://127.0.0.1:15411/v1' }).cacheIdentity()).not.toBe(Llm.fromConfig(cfg).cacheIdentity());
    const other = await tempDir();
    await symlink(other, join(book.dir, '.nh-cache'));
    await replay(book, stable('same', ex, ok));
    expect(await readdir(other)).toEqual([]);
  });

  it('修改开篇副词只需重算第一场，撤回快照仍然可用', async () => {
    const book = await seed();
    const first = '她慢慢推开木门。';
    const answer = { ...ex, facts: [], summary: '进屋。' };
    let state = emptyState();
    for (let i = 1; i <= 8; i++) {
      const text = i === 1 ? first : '来信编号' + i + '。';
      state = (await extractSceneState(book, stable('model', answer), state, text, i, 'imported', { authored: [] })).next;
      await book.commit(text, state);
    }
    const llm = stable('model', answer);
    const replacement = '她缓缓推开木门。';
    await editParagraph(book, async () => llm, { index: 1, revision: sceneRevision(state.scenes[0]!) },
      { start: 0, end: first.length, original: first, replacement });
    expect(llm.calls).toHaveLength(1);
    await book.undo();
    expect((await book.state()).scenes).toHaveLength(7);
    expect((await book.sceneText(1)).trim()).toBe(replacement);
  });
});

describe('辅助检索只补选已有的有效事实', () => {
  it('默认关闭，忽略未提供、重复、失效和虚构的编号，不向检索模型提供私下认知', async () => {
    const book = await seed();
    const cfg = await book.config();
    const state = emptyState();
    state.facts = [
      { text: '林晚不知道旧口令', scene: 3, kind: 'unaware', holder: '林晚' },
      { text: '周叙的警号是4027', scene: 5, kind: 'world' },
      { text: '原地址是春巷', scene: 2, until: { scene: 4, start: 1, end: 10, revision: 'r', evidence: '搬去西街' } },
    ];
    const mem = await Memory.load(book, state);
    const llm = fake({ ids: ['F1', 'F0', 'F1'] }, { ids: ['F2', 'F100'] });
    const question = '周叙亮出当年的证件';
    expect(await selectFacts(book, cfg, mem, question, llm)).toEqual([]);
    expect(llm.calls).toHaveLength(0);
    const enabled = { ...cfg, retrievalModel: cfg.model };
    expect(await selectFacts(book, enabled, mem, question, llm)).toEqual(['F1']);
    expect(await selectFacts(book, enabled, mem, question, llm)).toEqual([]);
    expect(llm.calls[0]!.prompt).not.toContain('旧口令');
    expect(llm.calls[0]!.prompt).not.toContain('春巷');
    expect(await selectFacts(book, enabled, mem, question, fake('坏了'))).toEqual([]);
  });

  it('目录长度与全书规模无关，ID 仍指向原来的记录', async () => {
    const book = await seed();
    const state = emptyState();
    state.facts = Array.from({ length: 1200 }, (_, i) => ({ scene: i + 1, text: '周叙的档案' + i + '记录了' + '冒险'.repeat(30) }));
    const mem = await Memory.load(book, state);
    const catalog = factCatalog(mem, '周叙的档案');
    expect(catalog.size).toBeGreaterThan(0);
    expect([...catalog.values()].join('\n').length).toBeLessThanOrEqual(LIMITS.catalog);
    for (const [key, line] of catalog) expect(line).toContain(state.facts[Number(key.slice(1))]!.text);
  });
});
