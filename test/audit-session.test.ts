/** 审查后补的回归测试：对话层（session.ts）。每一组对应审查清单里的一条或几条。 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Book, sceneRevision, type State } from '../src/book.js';
import { editParagraph } from '../src/manuscript.js';
import { parseInput, parseRange, runAction, statusText, type Action, type ChatEvent } from '../src/session.js';
import { captureStderr, cleanup, fake, listing, tempDir } from './helpers/audit-s.js';

const opening = await readFile(new URL('./fixtures/opening.txt', import.meta.url), 'utf8');
const clean = await readFile(new URL('./fixtures/clean.txt', import.meta.url), 'utf8');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
const MARK = '.nh-rewrite.json';

const plan = { goal: '林晚回想往事', beats: ['翻看照片', '找到日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' };
const extract = { summary: '林晚找到林晓的日记。', characters: [{ name: '林晚', status: '决定不睡', traits: '' }], newHooks: [], resolvedHooks: [], facts: [] };
const noIssues = { checks: [] };
/** 写一场需要的四次回复：规划、正文、一致性检查、提取 */
const oneScene = [plan, clean, noIssues, extract];

afterEach(cleanup);

/** 一场导入的开头，题材约定已经写好 */
async function seededBook(): Promise<Book> {
  const book = await Book.create(join(await tempDir('nh-audit-chat-'), 'book'), '雨夜来信', { sceneChars: 500 });
  const state: State = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [],
    relations: [],
    nextHookId: 2,
  };
  await book.commit(opening, state);
  await book.setControlDoc('genre', GENRE);
  return book;
}

/** 开头之后再用假模型写一场 */
async function twoScenes(): Promise<Book> {
  const book = await seededBook();
  await runAction(book, async () => fake(...oneScene), { type: 'next', direction: '翻出旧日记' }, () => {});
  return book;
}

const infos = (events: ChatEvent[]) => events.filter((e) => e.type === 'info').map((e) => (e as { text: string }).text);

describe('重写标记：只在重写进行中存在（#19、#61、#88）', () => {
  it('重写进行中根目录有标记；写成以后标记不在，trash/ 里只多了旧稿和两份备份', async () => {
    const book = await twoScenes();
    const llm = fake(...oneScene);
    const call = llm.call.bind(llm);
    let during: string[] = [];
    llm.call = async (o) => {
      if (!during.length) during = await listing(book.dir);
      return call(o);
    };
    const events: ChatEvent[] = [];
    await runAction(book, async () => llm, { type: 'rewrite', direction: '' }, (e) => events.push(e));
    expect(during).toContain(MARK);
    expect(events.find((e) => e.type === 'scene')).toMatchObject({ scene: { index: 2 } });
    expect(await listing(book.dir)).not.toContain(MARK);
    expect((await listing(join(book.dir, 'trash'))).map((f) => f.replace(/^\d{8}T\d{6}-/, ''))).toEqual(['0002.history.json', '0002.state.json', '0002.txt']);
  });

  it('重写没写成（模型出错）：旧的一场放回去，标记不在', async () => {
    const book = await twoScenes();
    const before = await readFile(book.statePath, 'utf8');
    const llm = fake();
    llm.call = async () => { throw new Error('模型调用中断'); };
    const events: ChatEvent[] = [];
    await expect(runAction(book, async () => llm, { type: 'rewrite', direction: '' }, (e) => events.push(e))).rejects.toThrow('模型调用中断');
    expect(infos(events)).toContain('没有写成，第 2 场已经放回去了');
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    expect(await listing(book.dir)).not.toContain(MARK);
    expect(await listing(join(book.dir, 'trash'))).toEqual([]);
  });

  it('对话里的 /undo 不留标记：重新打开以后那一场不会自己回来', async () => {
    const book = await twoScenes();
    await runAction(book, async () => fake(), { type: 'undo' }, () => {});
    expect(await listing(book.dir)).not.toContain(MARK);
    await new Book(book.dir).setControlDoc('focus', '接着写');
    expect((await book.state()).scenes.map((s) => s.index)).toEqual([1]);
  });

  it('新的一场已经存好、标记删不掉：不当成失败，也不会把旧的一场放回来', async () => {
    const book = await twoScenes();
    const llm = fake(...oneScene);
    const call = llm.call.bind(llm);
    let swapped = false;
    llm.call = async (o) => {
      // 重写途中把标记换成一个非空的文件夹：最后删标记那一步会失败
      if (!swapped) {
        swapped = true;
        await rm(join(book.dir, MARK));
        await mkdir(join(book.dir, MARK, 'x'), { recursive: true });
      }
      return call(o);
    };
    const events: ChatEvent[] = [];
    await runAction(book, async () => llm, { type: 'rewrite', direction: '' }, (e) => events.push(e));
    expect(events.find((e) => e.type === 'scene')).toMatchObject({ scene: { index: 2 } });
    expect(infos(events).some((t) => t.startsWith('没有写成'))).toBe(false);
    const saved = await readFile(book.statePath, 'utf8');
    // 下次拿锁：读不了这个“标记”，说明一下，书照常能用，新的一场还在
    const err = captureStderr();
    try {
      await new Book(book.dir).setControlDoc('focus', '接着写');
    } finally {
      err.restore();
    }
    expect(err.text()).toContain(MARK);
    expect(await readFile(book.statePath, 'utf8')).toBe(saved);
  });

  it('重写途中进程被杀掉：重新打开，下一个要加锁的操作把最后一场原样放回去', async () => {
    const book = await twoScenes();
    const before = {
      state: await readFile(book.statePath, 'utf8'),
      text: await readFile(book.scenePath(2), 'utf8'),
      history: await readFile(book.historyPath(2), 'utf8'),
    };
    const script = `
      import { Book } from './src/book.ts';
      import { runAction } from './src/session.ts';
      const hang = async () => {
        process.send('model');
        await new Promise(() => setInterval(() => {}, 60_000));
      };
      const llm = { calls: [], call: hang, json: hang };
      await runAction(new Book(process.argv[1]), async () => llm, { type: 'rewrite', direction: '' }, () => {});
    `;
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', script, book.dir], {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    const exit = once(child, 'exit');
    try {
      expect((await Promise.race([once(child, 'message'), exit]))[0]).toBe('model');
      // 重写进行中：书里只有第 1 场
      expect((await book.state()).scenes.map((s) => s.index)).toEqual([1]);
    } finally {
      child.kill('SIGKILL');
      await exit;
    }
    // 重新打开：只读还是少一场（读不拿写锁），要加锁的操作一来就放回去
    const reopened = new Book(book.dir);
    expect((await reopened.state()).scenes.map((s) => s.index)).toEqual([1]);
    const err = captureStderr();
    try {
      await reopened.setControlDoc('focus', '接着写');
    } finally {
      err.restore();
    }
    expect(err.text()).toContain('上次重写没有写完，已把第 2 场原样放回');
    expect(await readFile(book.statePath, 'utf8')).toBe(before.state);
    expect(await readFile(book.scenePath(2), 'utf8')).toBe(before.text);
    expect(await readFile(book.historyPath(2), 'utf8')).toBe(before.history);
    expect(await listing(join(book.dir, 'trash'))).toEqual([]);
    expect(await listing(book.dir)).not.toContain(MARK);
    expect(await reopened.orphanScenes(await reopened.state())).toEqual([]);
    // 放回去的是一场正常的场次：还能照常撤回
    await runAction(reopened, async () => fake(), { type: 'undo' }, () => {});
    expect((await reopened.state()).scenes.map((s) => s.index)).toEqual([1]);
  }, 20_000);                                               // 要起一个子进程，机器忙的时候不止默认的 5 秒
});

describe('重写不让作者删掉的事实和悬念回来（#91）', () => {
  const FACT = { text: '林晓失踪时穿着蓝色校服', evidence: '失踪时身上穿的正是那件蓝色校服' };
  const HOOK = { text: '日记第一页的字是谁写的', evidence: '又是谁写上去的' };
  const withRecords = { ...extract, facts: [FACT], newHooks: [HOOK] };
  /** 第 2 场里没有“蓝色校服”那句话的另一版正文 */
  const other = clean.replace('思绪飘回了十二年前。那年林晓十五岁，失踪时身上穿的正是那件蓝色校服。\n', '');

  /** 第 2 场记下一条事实、一条悬念，作者把两条都删了 */
  async function removedInLastScene(): Promise<Book> {
    const book = await seededBook();
    await runAction(book, async () => fake(plan, clean, noIssues, withRecords), { type: 'next', direction: '翻出旧日记' }, () => {});
    await runAction(book, async () => fake(), { type: 'remove', text: '蓝色校服' }, () => {});
    await runAction(book, async () => fake(), { type: 'remove', text: 'H2' }, () => {});
    const state = await book.state();
    expect(state.facts).toEqual([]);
    expect(state.hooks.map((h) => h.id)).toEqual(['H1']);
    return book;
  }

  it('重写出同样的句子、模型又提取出同一条：不收，删除记录还在', async () => {
    const book = await removedInLastScene();
    const events: ChatEvent[] = [];
    await runAction(book, async () => fake(plan, clean, noIssues, withRecords), { type: 'rewrite', direction: '' }, (e) => events.push(e));
    const state = await book.state();
    expect(state.scenes.map((s) => s.index)).toEqual([1, 2]);
    expect(state.facts).toEqual([]);
    expect(state.hooks.map((h) => h.id)).toEqual(['H1']);
    expect(state.removed).toMatchObject({ facts: [{ scene: 2, text: FACT.text }], hooks: [{ opened: 2, text: HOOK.text }] });
    // 删掉的还能放回去
    await runAction(book, async () => fake(), { type: 'putBack', text: '蓝色校服' }, () => {});
    expect((await book.state()).facts).toMatchObject([{ scene: 2, text: FACT.text }]);
  });

  it('新正文里没有那句话了：这一场的那条删除记录清掉；别的场的、依据还在的、没有依据的都留着', async () => {
    const book = await removedInLastScene();
    expect(other).not.toContain('蓝色校服');
    await book.updateState((s) => ({
      ...s,
      removed: {
        facts: [{ text: '照片是匿名寄来的', scene: 1, evidence: '这句话只在第一场里' }, ...s.removed!.facts, { text: '没有依据的旧记录', scene: 2 }],
        hooks: s.removed!.hooks,
      },
    }));
    await runAction(book, async () => fake(plan, other, noIssues, extract), { type: 'rewrite', direction: '' }, () => {});
    const state = await book.state();
    expect(await book.sceneText(2)).not.toContain('蓝色校服');
    expect(state.removed?.facts.map((f) => f.text)).toEqual(['照片是匿名寄来的', '没有依据的旧记录']);
    expect(state.removed?.hooks.map((h) => h.text)).toEqual([HOOK.text]);
  });

  it('新正文换了说法、模型又提取出文字一样的那条事实：不收，删除记录留着（依据换成新的那一句），再提取一次还是不收', async () => {
    const book = await removedInLastScene();
    const NEW_EVIDENCE = '她望着窗外灰蒙蒙的雨幕';
    expect(other).toContain(NEW_EVIDENCE);
    const again = { ...extract, facts: [{ text: FACT.text, evidence: NEW_EVIDENCE }] };
    const events: ChatEvent[] = [];
    await runAction(book, async () => fake(plan, other, noIssues, again), { type: 'rewrite', direction: '' }, (e) => events.push(e));
    expect(await book.sceneText(2)).not.toContain('蓝色校服');
    expect(events.flatMap((e) => (e.type === 'rejected' ? [e.item] : []))).toMatchObject([{ kind: '事实', text: FACT.text, reason: '作者在这一场删掉过这一条' }]);
    let state = await book.state();
    expect(state.facts).toEqual([]);
    // 挡住过东西的那条记录还在，/putback 的清单里找得到；依据是新正文里的那一句
    expect(state.removed?.facts).toEqual([{ scene: 2, text: FACT.text, evidence: NEW_EVIDENCE, kind: 'uncertain' }]);
    // 之后同一份正文再提取一次（再重写出同样的正文）：照样不收
    await runAction(book, async () => fake(plan, other, noIssues, again), { type: 'rewrite', direction: '' }, () => {});
    state = await book.state();
    expect(state.facts).toEqual([]);
    expect(state.removed?.facts).toEqual([{ scene: 2, text: FACT.text, evidence: NEW_EVIDENCE, kind: 'uncertain' }]);
    await runAction(book, async () => fake(), { type: 'putBack', text: '蓝色校服' }, () => {});
    expect((await book.state()).facts).toEqual([{ scene: 2, text: FACT.text, evidence: NEW_EVIDENCE, kind: 'uncertain' }]);
  });

  it('新正文里那两句话都没有了：这一场的删除记录全清掉，state.json 里不留空的 removed', async () => {
    const book = await removedInLastScene();
    const bare = other.replace('又是谁写上去的？', '');
    await runAction(book, async () => fake(plan, bare, noIssues, extract), { type: 'rewrite', direction: '' }, () => {});
    expect(JSON.parse(await readFile(book.statePath, 'utf8'))).not.toHaveProperty('removed');
  });

  it('新正文换了一句话说同一件事、模型提取出文字一样的事实：挡住以后记录留着，之后改稿它也不回来', async () => {
    const book = await removedInLastScene();
    const reworded = clean.replace('那年林晓十五岁，失踪时身上穿的正是那件蓝色校服。', '那年林晓十五岁，走丢那天穿的还是学校发的蓝色校服。');
    expect(reworded).not.toContain(FACT.evidence);
    const again = { ...extract, facts: [{ text: FACT.text, evidence: '走丢那天穿的还是学校发的蓝色校服' }] };
    const events: ChatEvent[] = [];
    await runAction(book, async () => fake(plan, reworded, noIssues, again), { type: 'rewrite', direction: '' }, (e) => events.push(e));
    expect(events.filter((e) => e.type === 'rejected')).toMatchObject([{ item: { kind: '事实', text: FACT.text, reason: '作者在这一场删掉过这一条' } }]);
    let state = await book.state();
    expect(state.facts).toEqual([]);
    // 刚挡住过东西的记录不丢：旧依据不在新正文里了也一样（那条悬念的依据还在，照旧留着）
    expect(state.removed).toMatchObject({ facts: [{ scene: 2, text: FACT.text }], hooks: [{ opened: 2, text: HOOK.text }] });
    // 改这一场的一个字，这一场重新提取，模型又给出同一条：还是不收
    const first = reworded.split('\n')[0]!;
    const last = state.scenes.at(-1)!;
    await editParagraph(book, async () => fake(again), { index: 2, revision: sceneRevision(last) }, {
      start: 0, end: first.length, original: first, replacement: first.replace('沉闷', '发闷'),
    });
    state = await book.state();
    expect(await book.sceneText(2)).toContain('发闷');
    expect(state.facts).toEqual([]);
    expect(state.removed?.facts).toMatchObject([{ scene: 2, text: FACT.text }]);
    // 删掉的还能放回去
    await runAction(book, async () => fake(), { type: 'putBack', text: '蓝色校服' }, () => {});
    expect((await book.state()).facts).toMatchObject([{ scene: 2, text: FACT.text }]);
  });

  it('删掉的悬念是在最后一场解决的：重写以后记录里它是未解决（解决它的那一场没有了）', async () => {
    const book = await seededBook();
    const proof = '照片是沈姨亲手寄来的';
    const reply = { ...extract, hookUpdates: [{ id: 'H1', kind: 'answer', part: 1, text: '沈姨', evidence: proof }] };
    const verify = { checks: [{ key: 'H0', verdict: 'confirmed', answer: '沈姨', evidence: proof, missing: '' }] };
    await runAction(book, async () => fake(plan, clean + proof + '。', noIssues, reply, verify), { type: 'next', direction: '翻出旧日记' }, () => {});
    expect((await book.state()).hooks).toMatchObject([{ id: 'H1', status: 'resolved', resolved: 2 }]);
    await runAction(book, async () => fake(), { type: 'remove', text: 'H1' }, () => {});
    await runAction(book, async () => fake(...oneScene), { type: 'rewrite', direction: '' }, () => {});
    const state = await book.state();
    expect(state.hooks).toEqual([]);
    expect(state.removed?.hooks).toEqual([{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }]);
  });

  it('照作者原稿润色出来的一场也一样：删掉的事实重写后不回来', async () => {
    const book = await seededBook();
    const draft = clean.trim();
    await runAction(book, async () => fake(draft, noIssues, withRecords), { type: 'assist', mode: 'polish', draft, note: '' }, () => {});
    expect((await book.state()).scenes.at(-1)).toMatchObject({ index: 2, assist: { mode: 'polish' } });
    await runAction(book, async () => fake(), { type: 'remove', text: '蓝色校服' }, () => {});
    await runAction(book, async () => fake(draft, noIssues, withRecords), { type: 'rewrite', direction: '' }, () => {});
    const state = await book.state();
    expect(state.scenes.at(-1)).toMatchObject({ index: 2, assist: { mode: 'polish' } });
    expect(state.facts).toEqual([]);
    expect(state.removed?.facts).toMatchObject([{ scene: 2, text: FACT.text }]);
  });

  it('留着的悬念记录带着旧编号，新稿里另一条悬念用了同一个编号：互不影响，放回去时换一个号', async () => {
    const book = await removedInLastScene();
    const another = { text: '周叙说的老地方是哪里', evidence: '两人一起去“老地方”' };
    await runAction(book, async () => fake(plan, clean, noIssues, { ...extract, newHooks: [another] }), { type: 'rewrite', direction: '' }, () => {});
    let state = await book.state();
    expect(state.hooks.map((h) => `${h.id}:${h.text}`)).toEqual(['H1:照片是谁寄来的', `H2:${another.text}`]);
    expect(state.removed?.hooks.map((h) => `${h.id}:${h.text}`)).toEqual([`H2:${HOOK.text}`]);
    const events: ChatEvent[] = [];
    await runAction(book, async () => fake(), { type: 'putBack', text: '日记第一页' }, (e) => events.push(e));
    expect(infos(events).at(-1)).toContain('编号从 H2 换成了 H3');
    state = await book.state();
    expect(state.hooks.map((h) => `${h.id}:${h.text}`)).toEqual(['H1:照片是谁寄来的', `H2:${another.text}`, `H3:${HOOK.text}`]);
    expect(state.nextHookId).toBe(4);
  });

  it('重写没写成：旧的一场连同删除记录原样放回', async () => {
    const book = await removedInLastScene();
    const before = await readFile(book.statePath, 'utf8');
    const llm = fake();
    llm.call = async () => { throw new Error('模型调用中断'); };
    await expect(runAction(book, async () => llm, { type: 'rewrite', direction: '' }, () => {})).rejects.toThrow('模型调用中断');
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    expect((await book.state()).removed).toMatchObject({ facts: [{ scene: 2, text: FACT.text }], hooks: [{ opened: 2, text: HOOK.text }] });
  });

  it('清理删除记录这一步失败：新的一场已经存好，不算重写失败，也不把旧的一场放回来', async () => {
    const book = await removedInLastScene();
    const spy = vi.spyOn(Book.prototype, 'updateState').mockRejectedValue(new Error('磁盘满了'));
    const events: ChatEvent[] = [];
    try {
      await runAction(book, async () => fake(plan, other, noIssues, extract), { type: 'rewrite', direction: '' }, (e) => events.push(e));
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    expect(events.find((e) => e.type === 'scene')).toMatchObject({ scene: { index: 2 } });
    expect(infos(events).some((t) => t.startsWith('没有写成'))).toBe(false);
    expect(await book.sceneText(2)).not.toContain('蓝色校服');
    expect(await listing(book.dir)).not.toContain(MARK);
  });

  it('重写没写成、旧的一场也没能放回（正文不在 trash/ 了）：这一场的删除记录不留，和普通撤回一样', async () => {
    const book = await removedInLastScene();
    await book.updateState((s) => ({
      ...s, removed: { facts: [{ text: '照片是匿名寄来的', scene: 1 }, ...s.removed!.facts], hooks: s.removed!.hooks },
    }));
    const llm = fake();
    llm.call = async () => {
      const trash = join(book.dir, 'trash');
      for (const f of await listing(trash)) if (f.endsWith('.txt')) await rm(join(trash, f));
      throw new Error('模型调用中断');
    };
    const events: ChatEvent[] = [];
    await expect(runAction(book, async () => llm, { type: 'rewrite', direction: '' }, (e) => events.push(e))).rejects.toThrow('模型调用中断');
    expect(infos(events).at(-1)).toContain('撤回的正文已经不在 trash/ 里了');
    const state = await book.state();
    expect(state.scenes.map((s) => s.index)).toEqual([1]);
    expect(state.removed).toEqual({ facts: [{ text: '照片是匿名寄来的', scene: 1 }], hooks: [] });
  });
});

describe('最后一场的正文文件不在 scenes/ 里：撤回和重写的提示说实话（#24）', () => {
  const MISSING = '第 2 场的正文文件本来就不在 scenes/ 里，只恢复了状态；撤回前的状态备份在 trash/';

  it('/undo：说明只恢复了状态、备份在哪，不说“正文移到了”', async () => {
    const book = await twoScenes();
    await rm(book.scenePath(2));
    const events: ChatEvent[] = [];
    await runAction(book, async () => fake(), { type: 'undo' }, (e) => events.push(e));
    const text = infos(events).at(-1)!;
    expect(text).toContain('已撤回第 2 场');
    expect(text).toContain(MISSING);
    expect(text).toMatch(/trash\/\S+-0002\.state\.json/);
    expect(text).not.toContain('正文移到了');
    expect((await book.state()).scenes.map((s) => s.index)).toEqual([1]);
  });

  it('/undo 正文在的时候提示不变', async () => {
    const book = await twoScenes();
    const events: ChatEvent[] = [];
    await runAction(book, async () => fake(), { type: 'undo' }, (e) => events.push(e));
    expect(infos(events).at(-1)).toMatch(/^已撤回第 2 场，正文移到了 trash\/\S+-0002\.txt$/);
  });

  it('/rewrite：照常重写出新的一场，并说明原来的正文本来就不在', async () => {
    const book = await twoScenes();
    await rm(book.scenePath(2));
    const events: ChatEvent[] = [];
    await runAction(book, async () => fake(...oneScene), { type: 'rewrite', direction: '' }, (e) => events.push(e));
    expect(infos(events).some((t) => t.startsWith('已撤回第 2 场，开始重写'))).toBe(true);
    expect(infos(events).some((t) => t.includes(MISSING))).toBe(true);
    expect(events.find((e) => e.type === 'scene')).toMatchObject({ scene: { index: 2 } });
    expect(await book.sceneText(2)).toBe(clean.trim() + '\n');
  });

  it('/rewrite 没写成：不说“已经不在 trash/ 里了”（它从来没进过 trash/），说明书停在哪、状态备份在哪', async () => {
    const book = await twoScenes();
    await rm(book.scenePath(2));
    const llm = fake();
    llm.call = async () => { throw new Error('模型调用中断'); };
    const events: ChatEvent[] = [];
    await expect(runAction(book, async () => llm, { type: 'rewrite', direction: '' }, (e) => events.push(e))).rejects.toThrow('模型调用中断');
    const text = infos(events).at(-1)!;
    expect(text).toContain('没有写成');
    expect(text).toContain('第 2 场的正文文件本来就不在 scenes/ 里');
    expect(text).not.toContain('已经不在 trash/ 里了');
    expect(text).toMatch(/撤回前的状态在 trash\/\S+-0002\.state\.json/);
    expect((await book.state()).scenes.map((s) => s.index)).toEqual([1]);
  });
});

describe('/status 里没有查重数据的场次：导入的才标“导入”（#29、#68）', () => {
  it('写出来的场次改稿后没有查重数据：不标“导入”；导入的照旧标；有数据的照旧列', async () => {
    const book = await twoScenes();
    // 第 3 场：写出来的，但没有查重数据（改稿以后重新整理过的场次就是这样）
    const state = await book.state();
    await book.commit('第三场的正文。', {
      ...state, scenes: [...state.scenes, { index: 3, source: 'generated', chars: 7, summary: '改稿后重新整理过的一场。', createdAt: '2026-12-03T00:00:00Z' }],
    });
    const lines = (await statusText(book)).split('\n');
    expect(lines.find((l) => l.startsWith('  第 1 场'))).toBe('  第 1 场（387 字｜导入）：林晚收到失踪妹妹的照片，给周叙打电话。');
    expect(lines.find((l) => l.startsWith('  第 2 场'))).toMatch(/^  第 2 场（\d+ 字｜重复 [\d.]+%，重合 [\d.]+%，写了 1 版）：/);
    expect(lines.find((l) => l.startsWith('  第 3 场'))).toBe('  第 3 场（7 字）：改稿后重新整理过的一场。');
  });
});

describe('斜杠开头的一律当命令：“/ undo”不会被当成方向去写一整场（#63）', () => {
  it('斜杠和命令之间有空格：还是那个命令', () => {
    expect(parseInput('/ undo')).toEqual({ type: 'undo' });
    expect(parseInput('／ 撤回')).toEqual({ type: 'undo' });
    expect(parseInput('/\tstatus')).toEqual({ type: 'status' });
    expect(parseInput('/  rewrite 换个方向')).toEqual({ type: 'rewrite', direction: '换个方向' });
    expect(parseInput('/ UNDO')).toEqual({ type: 'undo' });
    expect(parseInput('/ ask 林晚现在在哪')).toEqual({ type: 'ask', question: '林晚现在在哪' });
  });

  it('只有一个斜杠、斜杠后面不是命令：报“不认识的命令”，不写正文', () => {
    for (const line of ['/', '／', '/   ', '/ 然后她走了']) {
      const r = parseInput(line);
      expect(r, line).toMatchObject({ type: 'error', message: expect.stringContaining('不认识的命令：/') });
      expect((r as { message: string }).message).toContain('输入 /help 查看可用的命令。');
    }
    expect(parseInput('/x')).toEqual({ type: 'error', message: '不认识的命令：/x。输入 /help 查看可用的命令。' });
  });

  it('走一遍执行：“/ undo”撤回最后一场，没有去调用模型', async () => {
    const book = await twoScenes();
    const llm = fake();
    let made = 0;
    await runAction(book, async () => { made++; return llm; }, parseInput('/ undo') as Action, () => {});
    expect(made).toBe(0);
    expect(llm.calls).toEqual([]);
    expect((await book.state()).scenes.map((x) => x.index)).toEqual([1]);
  });

  it('对象自带的名字不是命令：/constructor、/__proto__、/toString', () => {
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(parseInput(`/${name} 一些字`), name).toEqual({ type: 'error', message: `不认识的命令：/${name}。输入 /help 查看可用的命令。` });
    }
  });

  it('不带斜杠的照旧：方向、提问；顿号开头不算命令', () => {
    expect(parseInput('让林晚去灯塔')).toEqual({ type: 'next', direction: '让林晚去灯塔' });
    expect(parseInput('林晚现在知道哪些事？')).toEqual({ type: 'ask', question: '林晚现在知道哪些事？' });
    expect(parseInput('、undo')).toEqual({ type: 'next', direction: '、undo' });
    expect(parseInput('/next 让林晚去灯塔')).toEqual({ type: 'next', direction: '让林晚去灯塔' });
    expect(parseInput('/remove 一笔欠款')).toEqual({ type: 'remove', text: '一笔欠款' });
    expect(parseInput('/删')).toMatchObject({ type: 'error', message: expect.stringContaining('/删 后面要写悬念编号') });
  });
});

describe('提问超过 200 字：先说明模型只看得到前面的部分（#65）', () => {
  it('超过上限：回答之前先发一条说明，引用的片段不长；发给模型的内容和以前一样', async () => {
    const book = await seededBook();
    const question = '林晚收到的照片是谁寄来的？' + '她想起了很多旧事。'.repeat(40) + '最后想问：周叙到底知道多少？';
    expect(question.length).toBeGreaterThan(200);
    const llm = fake('资料里还没有写明是谁寄的。');
    const events: ChatEvent[] = [];
    await runAction(book, async () => llm, { type: 'ask', question }, (e) => events.push(e));
    const note = infos(events)[0]!;
    expect(note).toContain(`问题有 ${question.length} 字，超过 200 字：模型只看得到前面的部分`);
    expect(note).toContain('要问的话放在最前面');
    expect(note.length).toBeLessThan(100);
    // 引的是模型看得到的那一段的末尾，不是整个问题的末尾（最后那一问模型恰恰没看到）
    const quoted = /到“(.+)”为止/.exec(note)?.[1] ?? '';
    expect(quoted.length).toBeGreaterThan(0);
    expect(question.slice(0, 200)).toContain(quoted);
    expect(note).not.toContain('周叙到底知道多少');
    expect(events.findIndex((e) => e.type === 'info')).toBeLessThan(events.findIndex((e) => e.type === 'answer'));
    expect(events.find((e) => e.type === 'answer')).toMatchObject({ text: '资料里还没有写明是谁寄的。' });
    // 模型看到的还是截断后的问题：开头在，末尾那一问不在
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]!.prompt).toContain('林晚收到的照片是谁寄来的？');
    expect(llm.calls[0]!.prompt).not.toContain('周叙到底知道多少');
  });

  it('没超过上限：不发这条说明', async () => {
    const book = await seededBook();
    const events: ChatEvent[] = [];
    await runAction(book, async () => fake('还不知道。'), { type: 'ask', question: '照片是谁寄来的？'.repeat(25) }, (e) => events.push(e));
    expect(infos(events)).toEqual([]);
    expect(events.find((e) => e.type === 'answer')).toMatchObject({ text: '还不知道。' });
  });

  it('引用的片段两头不留半个字，换行压成空格', async () => {
    const book = await seededBook();
    const events: ChatEvent[] = [];
    await runAction(book, async () => fake('还不知道。'), { type: 'ask', question: '问' + '𠮷'.repeat(150) }, (e) => events.push(e));
    const note = infos(events)[0]!;
    expect(note).toContain('问题有 301 字，超过 200 字');
    expect(note.isWellFormed()).toBe(true);
    const lines: ChatEvent[] = [];
    await runAction(book, async () => fake('还不知道。'), { type: 'ask', question: '第一行\n'.repeat(60) }, (e) => lines.push(e));
    expect(infos(lines)[0]).not.toContain('\n');
  });
});

describe('两场里文字一样的事实、悬念：/remove、/putback 前面写“第N场”来指（#67）', () => {
  const SAME = '林晚欠周叙一笔钱';
  /** 两场的书：两场各记了一条文字一样的事实、一条文字一样的悬念；另有一条本身以“第2场”开头的事实 */
  async function twins(extraFacts: { text: string; scene: number }[] = []): Promise<Book> {
    const book = await twoScenes();
    await book.updateState((st) => ({
      ...st,
      facts: [{ text: SAME, scene: 1 }, { text: '第2场比赛周叙输了', scene: 1 }, ...extraFacts.filter((f) => f.scene === 1), { text: SAME, scene: 2 }, ...extraFacts.filter((f) => f.scene === 2)],
      hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }, { id: 'H2', text: '照片是谁寄来的', status: 'open', opened: 2 }],
      nextHookId: 3,
    }));
    return book;
  }
  /** 像作者在对话里打一行字那样执行，返回最后一条提示 */
  async function say(book: Book, line: string): Promise<string> {
    const events: ChatEvent[] = [];
    await runAction(book, async () => fake(), parseInput(line) as Action, (e) => events.push(e));
    return infos(events).at(-1) ?? '';
  }
  const factsOf = async (book: Book) => (await book.state()).facts.map((f) => `${f.scene}:${f.text}`);

  it('只写文字分不开：列出两条、什么都不删，并在末尾提示可以写场次', async () => {
    const book = await twins();
    const before = await readFile(book.statePath, 'utf8');
    const text = await say(book, `/remove ${SAME}`);
    expect(text).toContain(`“${SAME}”对上了 2 条，什么都没删。写得再具体一点：这一条里别的字，或者把整条抄上；悬念可以写编号。`);
    expect(text).toContain(`  事实，第 1 场：${SAME}`);
    expect(text).toContain(`  事实，第 2 场：${SAME}`);
    expect(text.split('\n').at(-1)).toContain(`第1场 ${SAME}`);
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
  });

  it('前面写“第2场”：只删第 2 场的那一条；“第1场：”带冒号、只写几个字也行', async () => {
    const book = await twins();
    expect(await say(book, `/remove 第2场 ${SAME}`)).toContain(`已删掉事实，第 2 场：${SAME}`);
    expect(await factsOf(book)).toEqual([`1:${SAME}`, '1:第2场比赛周叙输了']);
    expect((await book.state()).removed?.facts).toEqual([{ text: SAME, scene: 2 }]);
    expect(await say(book, '/remove 第 1 场：欠周叙')).toContain(`已删掉事实，第 1 场：${SAME}`);
    expect(await factsOf(book)).toEqual(['1:第2场比赛周叙输了']);
  });

  it('/putback 也一样：删掉的两条文字相同，写场次放回指定的那一条', async () => {
    const book = await twins();
    await say(book, `/remove 第2场 ${SAME}`);
    await say(book, `/remove 第1场 ${SAME}`);
    expect(await say(book, `/putback ${SAME}`)).toContain(`“${SAME}”对上了 2 条，什么都没放回去`);
    expect(await say(book, `/putback 第2场，${SAME}`)).toContain(`已放回去：事实，第 2 场：${SAME}`);
    expect(await factsOf(book)).toEqual(['1:第2场比赛周叙输了', `2:${SAME}`]);
    expect((await book.state()).removed?.facts).toEqual([{ text: SAME, scene: 1 }]);
  });

  it('悬念按埋下的场次指：两场各埋了一条文字一样的', async () => {
    const book = await twins();
    expect(await say(book, '/remove 照片是谁寄来的')).toContain('对上了 2 条，什么都没删');
    expect(await say(book, '/remove 第2场 照片是谁寄来的')).toContain('已删掉悬念 H2（第 2 场）：照片是谁寄来的');
    expect((await book.state()).hooks.map((h) => h.id)).toEqual(['H1']);
  });

  it('场次后面只有一个字：和不带场次时一样不删、不放回；整句的读法（“第2场比”）不受影响', async () => {
    const book = await twins([{ text: '周叙的车是白色的', scene: 2 }]);
    const before = await factsOf(book);
    for (const line of ['/remove 第2场 车', '/remove 第2场：白', '/remove 第 2 场，钱']) {
      expect(await say(book, line)).toContain('什么都没删');
      expect(await factsOf(book)).toEqual(before);
    }
    await say(book, '/remove 第2场 周叙的车');
    expect(await factsOf(book)).not.toContain('2:周叙的车是白色的');
    expect(await say(book, '/putback 第2场 车')).toContain('什么都没改');
    expect(await factsOf(book)).not.toContain('2:周叙的车是白色的');
    // “第2场比”按场次读只剩一个“比”字，按整句读是记录开头的四个字：照整句找
    expect(await say(book, '/remove 第2场比')).toContain('已删掉事实，第 1 场：第2场比赛周叙输了');
  });

  it('记录本身以“第2场”开头：照原样用整句找，还能删', async () => {
    const book = await twins();
    expect(await say(book, '/remove 第2场比赛')).toContain('已删掉事实，第 1 场：第2场比赛周叙输了');
    expect(await factsOf(book)).toEqual([`1:${SAME}`, `2:${SAME}`]);
  });

  it('“第2场比赛”两种读法各对上一条：都列出来，不替作者挑', async () => {
    const book = await twins([{ text: '比赛改期了', scene: 2 }]);
    const before = await readFile(book.statePath, 'utf8');
    const text = await say(book, '/remove 第2场比赛');
    expect(text).toContain('对上了 2 条，什么都没删');
    expect(text).toContain('  事实，第 2 场：比赛改期了');
    expect(text).toContain('  事实，第 1 场：第2场比赛周叙输了');
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    // 末尾的例子不是把作者刚写的再抄一遍：照着写就能指到列出来的第一条
    const example = text.split('\n').at(-1)!.split('比如：')[1]!;
    expect(example).toBe('第2场 比赛改期了');
    expect(await say(book, `/remove ${example}`)).toContain('已删掉事实，第 2 场：比赛改期了');
    // 另一条照同样的写法：前面写它是哪一场的
    expect(await say(book, '/remove 第1场 第2场比赛')).toContain('已删掉事实，第 1 场：第2场比赛周叙输了');
  });

  it('这一场的那一条已经删过了：带场次再删一遍，回答“已经删掉了”，不是“没有找到”', async () => {
    const book = await twins();
    await say(book, `/remove 第2场 ${SAME}`);
    const before = await readFile(book.statePath, 'utf8');
    const text = await say(book, `/remove 第2场 ${SAME}`);
    expect(text).toContain(`“第2场 ${SAME}”已经删掉了，什么都没改：`);
    expect(text).toContain(`  事实，第 2 场：${SAME}`);
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
  });

  it('指定的那一场里只有带这几个字的、别的场有一字不差的：按场次里的那条算', async () => {
    const book = await twins([{ text: '欠款', scene: 1 }, { text: '欠款还清了', scene: 2 }]);
    expect(await say(book, '/remove 第2场 欠款')).toContain('已删掉事实，第 2 场：欠款还清了');
  });

  it('那一场没有这一条：照旧说没找到，什么都不删', async () => {
    const book = await twins();
    const before = await readFile(book.statePath, 'utf8');
    expect(await say(book, `/remove 第3场 ${SAME}`)).toContain(`没有找到带“第3场 ${SAME}”的事实或悬念，什么都没删`);
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
  });
});

describe('/genre-check 的范围：一条很长的输入卡不住程序（#69）', () => {
  it('现有的写法结果不变', () => {
    expect(parseRange('14-22')).toEqual({ type: 'genreCheck', from: 14, to: 22 });
    expect(parseRange('23-')).toEqual({ type: 'genreCheck', from: 23 });
    expect(parseRange('23')).toEqual({ type: 'genreCheck', from: 23, to: 23 });
    expect(parseRange('第 14 场')).toEqual({ type: 'genreCheck', from: 14, to: 14 });
    expect(parseRange('14 到 22')).toEqual({ type: 'genreCheck', from: 14, to: 22 });
    expect(parseRange('14到22场')).toEqual({ type: 'genreCheck', from: 14, to: 22 });
    expect(parseRange('14–22')).toEqual({ type: 'genreCheck', from: 14, to: 22 });
    expect(parseRange('14 ~ 22 场')).toEqual({ type: 'genreCheck', from: 14, to: 22 });
    expect(parseRange('14 -')).toEqual({ type: 'genreCheck', from: 14 });
    expect(parseRange('')).toEqual({ type: 'genreCheck' });
    expect(parseRange('22-14')).toMatchObject({ type: 'error', message: '范围的开头比结尾大：22-14' });
    expect(parseRange('后面几场')).toEqual({ type: 'error', message: '看不懂范围“后面几场”。写成 14-22（第 14 到 22 场）、23-（第 23 场到最后）或者 23' });
    for (const bad of ['-5', '14-22-3', '14 22', '1 4', '14--22', '14场到22场']) expect(parseRange(bad), bad).toMatchObject({ type: 'error', message: expect.stringContaining('看不懂范围') });
  });

  it('十万个空白：立刻返回“看不懂范围”，报错里的输入是截短的', () => {
    for (const arg of ['1' + ' '.repeat(100_000) + 'x', '1 -' + '\t'.repeat(100_000) + 'x', '第' + ' '.repeat(50_000) + '1' + ' '.repeat(50_000) + '到']) {
      // 原来的写法每次都要几秒。取三次里最快的一次：机器忙的时候偶尔被打断一下不算
      let fastest = Infinity;
      let direct: ReturnType<typeof parseRange> | undefined;
      let viaInput: ReturnType<typeof parseInput> | undefined;
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        direct = parseRange(arg);
        viaInput = parseInput(`/genre-check ${arg}`);
        fastest = Math.min(fastest, performance.now() - t0);
      }
      expect(fastest).toBeLessThan(50);
      for (const r of [direct, viaInput]) {
        expect(r).toMatchObject({ type: 'error', message: expect.stringContaining('看不懂范围') });
        expect((r as { message: string }).message.length).toBeLessThan(120);
      }
    }
  });

  it('超过 40 个字符的范围不解析；40 个以内、中间空白多一点的照常', () => {
    expect(parseRange('14' + ' '.repeat(30) + '-' + ' '.repeat(5) + '22')).toEqual({ type: 'genreCheck', from: 14, to: 22 });
    const long = parseRange('14' + ' '.repeat(40) + '- 22');
    expect(long).toMatchObject({ type: 'error', message: expect.stringContaining('看不懂范围“14') });
    expect((long as { message: string }).message).toContain('写成 14-22');
  });
});

describe('走一遍写作：书里指到书外的符号链接不进提示词（#22、#82）；scenes/、runs/ 不在也能写（#23）', () => {
  it('lore.md 是指向书外文件的符号链接：写下一场、提问都报错，模型一个字也没收到', async () => {
    const book = await seededBook();
    const secret = join(book.dir, '..', 'id_ed25519');
    await writeFile(secret, 'SECRET-书外面的机密-7f3a', 'utf8');
    await rm(book.docPath('lore'));
    await symlink(join('..', 'id_ed25519'), book.docPath('lore'));      // 相对路径的链接也一样
    const llm = fake(...oneScene, '回答');
    const refused = 'lore.md 指向书的文件夹以外，没有读取。要用这份内容，把它复制进书的文件夹';
    await expect(runAction(book, async () => llm, { type: 'next', direction: '翻出旧日记' }, () => {})).rejects.toThrow(refused);
    await expect(runAction(book, async () => llm, { type: 'ask', question: '照片是谁寄来的？' }, () => {})).rejects.toThrow(refused);
    expect(llm.calls.filter((c) => c.prompt.includes('机密') || c.prompt.includes('SECRET'))).toEqual([]);
    expect((await book.state()).scenes.map((x) => x.index)).toEqual([1]);
    expect(await listing(join(book.dir, 'scenes'))).toEqual(['0001.txt']);
  });

  it('空书的 scenes/ 和 runs/ 文件夹都不在（空文件夹没跟着复制过来）：第一场照常写出来、存好', async () => {
    const book = await Book.create(join(await tempDir('nh-audit-chat-'), 'book'), '雨夜来信', { sceneChars: 500 });
    await book.setControlDoc('genre', GENRE);
    await book.setControlDoc('intent', '写一个姐姐找失踪妹妹的故事。');
    await rm(join(book.dir, 'scenes'), { recursive: true });
    await rm(join(book.dir, 'runs'), { recursive: true });
    const events: ChatEvent[] = [];
    await runAction(book, async () => fake(...oneScene), { type: 'next', direction: '林晚在雨夜翻出林晓的旧日记' }, (e) => events.push(e));
    expect(events.find((e) => e.type === 'scene')).toMatchObject({ scene: { index: 1 } });
    expect(await book.sceneText(1)).toBe(clean.trim() + '\n');
    expect(await listing(join(book.dir, 'history'))).toEqual(['0001.json']);
    expect(await book.orphanScenes(await book.state())).toEqual([]);
  });
});
