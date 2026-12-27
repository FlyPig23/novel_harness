import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { afterEach, describe, expect, it } from 'vitest';
import { Book, StateSchema, sceneRevision, type SceneMeta, type State } from '../src/book.js';
import { checkGenre, readGenreCheck } from '../src/genre-check.js';
import { Llm } from '../src/llm.js';
import { editParagraph, removeScene, truncateScenes } from '../src/manuscript.js';
import { applyExtract, writeNextScene, type Extract } from '../src/pipeline.js';
import { findRecords, moveRemoved, putBackFact, putBackHook, rebase, removeFact, removeHook, removedAgain } from '../src/removed.js';
import { serve } from '../src/server.js';
import { parseInput, runAction, statusText } from '../src/session.js';

function fake(...responses: (string | object)[]) {
  const provider = fauxProvider();
  const models = createModels();
  models.setProvider(provider.provider);
  provider.setResponses(responses.map((r) => fauxAssistantMessage(typeof r === 'string' ? r : JSON.stringify(r))));
  return new Llm(models, provider.getModel(), true);
}

const S1 = '沈知秋推开茶庄的木门，账本摊在柜台上。';
const S2A = '陆衡说这批老枞水仙存了三年。';
const S2B = '她在账本里看见一笔欠款。';
const S2 = `${S2A}\n${S2B}`;
const S3 = '清早她去码头接货，船还没有到。';

const ex = (summary: string, o: Partial<Extract> = {}): Extract => ({
  summary, characters: [], facts: [], newHooks: [], resolvedHooks: [], relations: [], ...o,
});
const EX1 = ex('沈知秋到了茶庄。', {
  facts: [{ text: '沈知秋接手了茶庄', evidence: '沈知秋推开茶庄的木门' }],
  newHooks: [{ text: '账本为什么摊开着', evidence: '账本摊在柜台上' }],
});
const EX2 = ex('陆衡说起存茶，她看见欠款。', {
  facts: [{ text: '这批老枞水仙存了三年', evidence: S2A }, { text: '账上有一笔欠款', evidence: S2B }],
  newHooks: [{ text: '欠款是谁留下的', evidence: S2B }],
  resolvedHooks: ['H1'],
});
const EX3 = ex('她去码头接货。', {
  facts: [{ text: '货船还没有到', evidence: '船还没有到' }],
  newHooks: [{ text: '货船为什么迟了', evidence: '船还没有到' }],
  resolvedHooks: ['H2'],
});

const F1 = { scene: 1, text: '沈知秋接手了茶庄' };
const F2A = { scene: 2, text: '这批老枞水仙存了三年' };
const F2B = { scene: 2, text: '账上有一笔欠款' };
const F3 = { scene: 3, text: '货船还没有到' };
const H1 = { id: 'H1', opened: 1, text: '账本为什么摊开着' };
const H2 = { id: 'H2', opened: 2, text: '欠款是谁留下的' };
const H3 = { id: 'H3', opened: 3, text: '货船为什么迟了' };

const books: Book[] = [];
afterEach(async () => { for (const b of books.splice(0)) await rm(b.dir, { recursive: true, force: true }); });

/** 写到第 upTo 场的书：每一场都按提取结果记了事实和悬念，也都有撤回记录 */
async function teaBook(upTo = 3): Promise<Book> {
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-removed-')), '沈家茶庄', { maxRetries: 0, consistencyCheck: false, sceneChars: 500 });
  books.push(book);
  await book.setControlDoc('genre', '写实的家族故事。');
  for (const [i, [text, e]] of ([[S1, EX1], [S2, EX2], [S3, EX3]] as const).slice(0, upTo).entries()) await addScene(book, text, e, i ? 'generated' : 'imported');
  return book;
}

async function addScene(book: Book, text: string, e: Extract, source: 'imported' | 'generated' = 'generated'): Promise<State> {
  const state = await book.state();
  const { next } = applyExtract(state, e, text, state.scenes.length + 1, source, { attempts: 1, overlapPrev: 0, selfRepeat: 0 });
  // 旧书只有 status 和 resolved。删除/放回仍须保留它们，但新提取不能凭编号结案。
  for (const id of e.resolvedHooks) {
    const hook = next.hooks.find((h) => h.id === id);
    if (hook) Object.assign(hook, { status: 'resolved', resolved: state.scenes.length + 1 });
  }
  await book.commit(text, StateSchema.parse(next));
  return next;
}

const texts = (s: State) => s.facts.map((f) => f.text);
const ids = (s: State) => s.hooks.map((h) => h.id);
const target = (s: SceneMeta) => ({ index: s.index, revision: sceneRevision(s) });

describe('删掉和放回：只改状态里的事实和悬念', () => {
  it('删掉一条事实：从事实表里拿掉，留一份记录；放回去以后和原来一模一样', async () => {
    const base = await (await teaBook()).state();
    expect(texts(base)).toEqual([F1.text, F2A.text, F2B.text, F3.text]);
    expect(base).not.toHaveProperty('removed');

    const gone = removeFact(base, F2B);
    expect(texts(gone)).toEqual([F1.text, F2A.text, F3.text]);
    expect(gone.removed).toEqual({ facts: [expect.objectContaining({ ...F2B, evidence: S2B, kind: 'world', origin: expect.objectContaining({ scene: 2 }) })], hooks: [] });
    expect(putBackFact(gone, F2B)).toEqual(base);

    // 放回去按场次排，不排到最后
    expect(texts(putBackFact(removeFact(base, F1), F1))).toEqual(texts(base));
    expect(texts(putBackFact(removeFact(base, F2A), F2A))).toEqual([F1.text, F2B.text, F2A.text, F3.text]);
  });

  it('这一条已经不在了（页面是旧的）就不动，报 409', async () => {
    const base = await (await teaBook()).state();
    expect(() => removeFact(base, { scene: 2, text: '没有这一条' })).toThrow(expect.objectContaining({ status: 409 }));
    expect(() => removeFact(base, { ...F2B, scene: 3 })).toThrow(/已经不在了/);
    expect(() => putBackFact(base, F2B)).toThrow(expect.objectContaining({ status: 409 }));
    expect(() => removeHook(base, { ...H2, text: '别的悬念' })).toThrow(expect.objectContaining({ status: 409 }));
    expect(() => removeHook(base, { ...H2, id: 'H9' })).toThrow(/H9/);
    expect(() => putBackHook(base, H2)).toThrow(expect.objectContaining({ status: 409 }));
  });

  it('悬念：未解决的和已解决的都能删；放回去还是原来的编号和位置', async () => {
    const base = await (await teaBook()).state();
    expect(base.hooks.map((h) => [h.id, h.status])).toEqual([['H1', 'resolved'], ['H2', 'resolved'], ['H3', 'open']]);
    const gone = removeHook(removeHook(base, H3), H1);
    expect(ids(gone)).toEqual(['H2']);
    expect(gone.removed!.hooks.map((h) => [h.id, h.status, h.resolved])).toEqual([['H3', 'open', undefined], ['H1', 'resolved', 2]]);
    expect(gone.nextHookId).toBe(4);
    const back = putBackHook(putBackHook(gone, H3).state, H1);
    expect(back.id).toBe('H1');
    expect(back.state).toEqual(base);
  });

  it('放回悬念：原来的编号被别的悬念用了，或者还没发到这个号，就发一个新的', async () => {
    const base = await (await teaBook()).state();
    const gone = removeHook(base, H3);
    // 编号重新发过：现在的 H3 是另一条悬念
    const reused: State = { ...gone, hooks: [...gone.hooks, { id: 'H3', text: '谁动过茶箱', status: 'open', opened: 3 }] };
    const put = putBackHook(reused, H3);
    expect(put.id).toBe('H4');
    expect(put.state.hooks.map((h) => [h.id, h.text])).toEqual([['H1', H1.text], ['H2', H2.text], ['H3', '谁动过茶箱'], ['H4', H3.text]]);
    expect(put.state.nextHookId).toBe(5);
    // 编号往回退过（撤回以后）：下一条悬念会发 H3，不能把 H3 放回去撞上
    const rewound = putBackHook({ ...gone, nextHookId: 3 }, H3);
    expect(rewound.id).toBe('H3');
    expect(rewound.state.nextHookId).toBe(4);
  });

  it('重新提取时认出删掉过的：一字不差，或者依据出自同一句原文、说法相近', () => {
    const DEBT = '欠了八万。你爷爷走之前说过，这笔钱要拿这批茶去还';
    const scene = `陆衡把箱盖合上，过了一会儿才说：“${DEBT}。”\n“这批老枞水仙是你爷爷二〇一九年收的，一共四十二斤。”`;
    const removed = {
      facts: [{ scene: 2, text: '爷爷欠许平八万，需用这批茶偿还。', evidence: DEBT }, { scene: 2, text: '没有依据的旧事实' }],
      hooks: [{ id: 'H2', text: '欠款是谁留下的', status: 'open' as const, opened: 2, evidence: '欠了八万' }],
    };
    const again = (kind: 'fact' | 'hook', text: string, evidence: string, at = 2, sceneText = scene) => removedAgain(removed, kind, at, { text, evidence }, sceneText);
    // 真模型对同一场再提取一次时的说法：字句不一样，是同一句原文里的同一件事
    expect(again('fact', '沈家欠许平八万，计划用这批茶抵债。', `${DEBT}。`)).toBe(true);
    expect(again('fact', '沈家欠许平八万，约定用这批茶偿还。', '你爷爷走之前说过，这笔钱要拿这批茶去还')).toBe(true);
    // 一字不差（不算标点）：依据写成什么都认
    expect(again('fact', '爷爷欠许平八万，需用这批茶偿还', '别的依据')).toBe(true);
    expect(again('fact', '没有依据的旧事实。', '随便什么')).toBe(true);
    // 同一句原文里的另一件事
    expect(again('fact', '爷爷已经去世', '你爷爷走之前说过')).toBe(false);
    // 说法相近，依据是别的句子
    expect(again('fact', '沈家欠许平八万，计划用这批茶抵债。', '这批老枞水仙是你爷爷二〇一九年收的')).toBe(false);
    // 别的场次再写到，是新的事实
    expect(again('fact', '沈家欠许平八万，计划用这批茶抵债。', DEBT, 3)).toBe(false);
    // 作者把这句正文改了（八万改成六万）：旧依据不在了，改对以后提取出来的照常收
    expect(again('fact', '爷爷欠许平六万，需用这批茶偿还。', DEBT.replace('八万', '六万'), 2, scene.replace('八万', '六万'))).toBe(false);
    // 没有依据的旧记录只认一字不差
    expect(again('fact', '没有依据的旧事实了', '随便什么')).toBe(false);
    expect(again('hook', '欠款是谁留下的？', '欠了八万')).toBe(true);
    expect(again('hook', '这笔欠款是谁留下的', '欠了八万。你爷爷走之前说过')).toBe(true);
    expect(again('hook', '许平是谁', '欠了八万')).toBe(false);
    expect(again('hook', '爷爷欠许平八万，需用这批茶偿还。', DEBT)).toBe(false);    // 事实的记录不管悬念
    expect(removedAgain(undefined, 'fact', 2, { text: '爷爷欠许平八万', evidence: DEBT }, scene)).toBe(false);
    // 有意选的取舍：上次把这句原文读错了（母亲）、这次读对了（父亲），读对的也不收。少记一条，好过删掉的错事实自己回来
    const misread = { facts: [{ scene: 2, text: '林晚的母亲在十年前去世', evidence: '她父亲十年前就不在了' }], hooks: [] };
    expect(removedAgain(misread, 'fact', 2, { text: '林晚的父亲在十年前去世', evidence: '她父亲十年前就不在了' }, '林晚说，她父亲十年前就不在了。')).toBe(true);
  });

  it('场次挪了、没了以后，删除记录跟着改', () => {
    const removed = {
      facts: [{ ...F1 }, { ...F2B }, { ...F3 }],
      hooks: [
        { id: 'H1', text: H1.text, status: 'resolved' as const, opened: 1, resolved: 2 },
        { id: 'H2', text: H2.text, status: 'resolved' as const, opened: 2, resolved: 3 },
        { id: 'H3', text: H3.text, status: 'open' as const, opened: 3 },
      ],
    };
    // 删掉第 2 场，第 3 场挪成第 2 场
    expect(moveRemoved(removed, (s) => (s === 2 ? null : s > 2 ? s - 1 : s))).toEqual({
      facts: [F1, { ...F3, scene: 2 }],
      hooks: [{ id: 'H1', text: H1.text, status: 'open', opened: 1 }, { id: 'H3', text: H3.text, status: 'open', opened: 2 }],
    });
    expect(moveRemoved(undefined, (s) => s)).toEqual({ facts: [], hooks: [] });
  });
});

describe('rebase：从旧快照出发时，删掉的不回来，放回去的不丢', () => {
  const snap = (o: Partial<State> = {}): State => ({
    version: 1, scenes: [], characters: [], relations: [], nextHookId: 3,
    facts: [{ ...F1 }, { ...F2A }, { ...F2B }],
    hooks: [{ id: 'H1', text: H1.text, status: 'resolved', opened: 1, resolved: 2 }, { id: 'H2', text: H2.text, status: 'open', opened: 2 }],
    ...o,
  });

  it('两边都没删过：原样返回', () => {
    const s = snap();
    expect(rebase(s, undefined, 3)).toBe(s);
  });

  it('现在删着的从快照里拿掉；悬念用快照里的那一份（后来才解决的，改回未解决）', () => {
    const now = { facts: [{ ...F2B }, { ...F3 }], hooks: [{ id: 'H2', text: H2.text, status: 'resolved' as const, opened: 2, resolved: 3 }, { id: 'H3', text: H3.text, status: 'open' as const, opened: 3 }] };
    const out = rebase(snap(), now, 3);
    expect(texts(out)).toEqual([F1.text, F2A.text]);
    expect(ids(out)).toEqual(['H1']);
    // 第 3 场的记录不留：那一场撤回了
    expect(out.removed).toEqual({ facts: [F2B], hooks: [{ id: 'H2', text: H2.text, status: 'open', opened: 2 }] });
    // 改稿重新提取时留着，用来认一字不差再提取出来的那一条；解决它的那一场还在，记录里的“已解决”不动
    expect(rebase(snap(), now, 3, true).removed).toEqual({ facts: [F2B, F3], hooks: [now.hooks[0], now.hooks[1]] });
  });

  it('快照里删着、后来放回去了的，放回来', () => {
    const then = snap({ facts: [{ ...F2A }], hooks: [{ id: 'H2', text: H2.text, status: 'open', opened: 2 }], removed: { facts: [{ ...F1 }, { ...F2B }], hooks: [{ id: 'H1', text: H1.text, status: 'resolved', opened: 1, resolved: 2 }] } });
    const out = rebase(then, { facts: [{ ...F2B }], hooks: [] }, 3);
    expect(texts(out)).toEqual([F1.text, F2A.text]);
    expect(ids(out)).toEqual(['H1', 'H2']);
    expect(out.removed).toEqual({ facts: [F2B], hooks: [] });
    // 全都放回去了：不留空的 removed
    expect(rebase(then, undefined, 3)).toEqual(snap());
  });

  it('快照的删除记录里有第 cut 场以后的（上一次改稿留下的），不能当成这份快照的事实', () => {
    const then = snap({ removed: { facts: [{ ...F3 }], hooks: [{ id: 'H3', text: H3.text, status: 'open', opened: 3 }] } });
    const out = rebase(then, undefined, 3);
    expect(out).toEqual(snap());
  });

  it('放回快照的悬念撞了编号：发一个新的，编号不重复', () => {
    // 快照里 H2 已经是另一条悬念，删除记录里还有一条旧的 H2
    const then = snap({ hooks: [{ id: 'H2', text: '谁动过茶箱', status: 'open', opened: 2 }], removed: { facts: [], hooks: [{ id: 'H2', text: H2.text, status: 'open', opened: 2 }] } });
    const out = rebase(then, undefined, 3);
    expect(out.hooks.map((h) => [h.id, h.text])).toEqual([['H2', '谁动过茶箱'], ['H3', H2.text]]);
    expect(out.nextHookId).toBe(4);
  });
});

describe('删掉以后接着用这本书', () => {
  it('写下一场：删掉的事实和悬念不再进提示词，记录原样留着', async () => {
    const book = await teaBook();
    const plan = { goal: '等货船', beats: ['她在码头等到中午'], characters: [], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '船还是没有来' };
    const prose = await readFile(new URL('./fixtures/clean.txt', import.meta.url), 'utf8');
    const before = fake(plan, prose, ex('她等了一上午。'));
    await writeNextScene(book, before, { direction: '她在码头等船' });
    expect(before.calls[0]!.prompt).toContain(F2B.text);
    expect(before.calls[0]!.prompt).toContain(H3.text);
    await book.undo();

    await book.updateState((s) => removeHook(removeFact(s, F2B), H3));
    const llm = fake(plan, prose, ex('她等了一上午。'));
    await writeNextScene(book, llm, { direction: '她在码头等船' });
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'extract']);
    for (const c of llm.calls) {
      expect(c.prompt).not.toContain(F2B.text);
      expect(c.prompt).not.toContain(H3.text);
    }
    expect(llm.calls[0]!.prompt).toContain(F2A.text);
    const state = await book.state();
    expect(state.removed).toEqual({ facts: [expect.objectContaining({ ...F2B, evidence: S2B, kind: 'world', origin: expect.objectContaining({ scene: 2 }) })], hooks: [expect.objectContaining({ id: 'H3', text: H3.text })] });
    expect(await statusText(book)).toContain('删掉的：事实 1 条，悬念 1 条');
  });

  it('撤回最后一场：之前删掉的不回来；被撤回那一场的删除记录不留；后来才解决的悬念改回未解决', async () => {
    const book = await teaBook();
    await book.updateState((s) => removeHook(removeFact(removeFact(s, F1), F3), H2));
    expect((await book.state()).removed!.hooks[0]).toMatchObject({ id: 'H2', status: 'resolved', resolved: 3 });

    await book.undo();
    const state = await book.state();
    expect(state.scenes.map((s) => s.index)).toEqual([1, 2]);
    expect(texts(state)).toEqual([F2A.text, F2B.text]);
    expect(ids(state)).toEqual(['H1']);
    expect(state.removed).toEqual({
      facts: [expect.objectContaining(F1)],
      hooks: [{ id: 'H2', text: H2.text, status: 'open', opened: 2, evidence: S2B, origin: expect.objectContaining({ scene: 2 }) }],
    });
    // 放回去：还是 H2，未解决
    const put = await book.updateState((s) => putBackHook(putBackFact(s, F1), H2).state);
    expect(texts(put)).toEqual([F1.text, F2A.text, F2B.text]);
    expect(put.hooks.map((h) => [h.id, h.status])).toEqual([['H1', 'resolved'], ['H2', 'open']]);
    expect(put).not.toHaveProperty('removed');
  });

  it('删掉以后又写了一场、再放回去、再撤回：放回去的还在', async () => {
    const book = await teaBook(2);
    await book.updateState((s) => removeFact(s, F1));
    await addScene(book, S3, EX3);                       // 第 3 场的撤回记录里，F1 还是删着的
    await book.updateState((s) => putBackFact(s, F1));
    await book.undo();
    const state = await book.state();
    expect(texts(state)).toEqual([F1.text, F2A.text, F2B.text]);
    expect(state).not.toHaveProperty('removed');
  });

  it('重写没写成、把撤回的那一场放回去：事实、悬念和删除记录都和重写前一样', async () => {
    const book = await teaBook();
    const before = await book.updateState((s) => removeHook(removeFact(s, F3), H2));
    const undone = await book.undo();
    // 第 3 场的事实的记录不留；H2 是第 2 场埋下的，记录留着，改回未解决
    expect((await book.state()).removed).toEqual({ facts: [], hooks: [expect.objectContaining({ id: 'H2', status: 'open' })] });
    expect(await book.restore(undone)).toEqual({ restored: true });
    expect(await book.state()).toEqual(before);
  });

  it('没删过的书：撤回以后的 state.json 和以前一样，没有 removed', async () => {
    const book = await teaBook();
    const snapshot = await readFile(book.historyPath(3), 'utf8');
    await book.undo();
    expect(await readFile(book.statePath, 'utf8')).toBe(snapshot);
  });
});

describe('改稿重新整理资料时', () => {
  const hookText = '是谁锁住了门';
  const firstEvidence = '仓库门上挂着一把锁';
  const otherEvidence = '医院的门从里面锁住了';

  it('撤回下一场只隐藏选中的伏笔，保留同名伏笔及其原文依据', async () => {
    const book = await teaBook(0);
    const newHooks = [firstEvidence, otherEvidence].map((evidence) => ({ text: hookText, evidence }));
    const before = await addScene(book, firstEvidence + '。' + otherEvidence + '。', ex('门锁。', { newHooks }));
    await addScene(book, S3, ex('出门。'));
    await book.updateState((s) => removeHook(s, before.hooks[0]!));
    await book.undo();
    const undone = await book.state();
    expect(undone.hooks).toEqual([before.hooks[1]]);
    expect(undone.removed?.hooks).toEqual([before.hooks[0]]);
    const restored = await book.updateState((s) => putBackHook(s, before.hooks[0]!).state);
    expect(restored.hooks).toEqual(before.hooks);
  });

  it.each([firstEvidence, otherEvidence])('重放的两条同名伏笔只有一条曾被删除，另一条引用“%s”', async (secondEvidence) => {
    const book = await teaBook(0);
    const evidence = [firstEvidence, secondEvidence];
    const newHooks = evidence.map((e) => ({ text: hookText, evidence: e }));
    const raw = '清晨。\n' + evidence.join('。') + '。';
    const before = await addScene(book, raw, ex('门锁。', { newHooks }));
    await book.updateState((s) => removeHook(s, before.hooks[0]!));
    await editParagraph(book, async () => fake(ex('天黑。', { newHooks: [...newHooks].reverse() })), target(before.scenes[0]!), {
      start: 0, end: 3, original: '清晨。', replacement: '天黑。',
    });
    const replayed = await book.state();
    expect(replayed.hooks.map((h) => h.evidence)).toEqual([secondEvidence]);
    expect(replayed.removed?.hooks.map((h) => h.evidence)).toEqual([firstEvidence]);
    // 重放后两个记录还可能同号。作者可以分别删掉、再从删除列表放回。
    const deleted = await book.updateState((s) => removeHook(s, replayed.hooks[0]!));
    expect(deleted.removed?.hooks).toHaveLength(2);
    for (const h of deleted.removed!.hooks) await book.updateState((s) => putBackHook(s, h).state);
    const restored = await book.state();
    expect(restored.hooks.map((h) => h.evidence).sort()).toEqual([...evidence].sort());
    expect(new Set(ids(restored)).size).toBe(2);
  });

  it('改稿后放回已解决的伏笔，再撤回解决它的那场，就重新待解', async () => {
    const book = await teaBook();
    const before = await book.updateState((s) => removeHook(s, H2));
    await editParagraph(book, async () => fake(EX2, ex('她去码头。')), target(before.scenes[1]!), {
      start: 0, end: S2A.length, original: S2A, replacement: '仓库门前站着陆衡。',
    });
    await book.updateState((s) => putBackHook(s, H2).state);
    await book.undo();
    const undone = await book.state();
    expect(undone.scenes.map((s) => s.index)).toEqual([1, 2]);
    expect(undone.hooks.find((h) => h.text === H2.text)).toMatchObject({ opened: 2, status: 'open' });
    expect(undone.hooks.find((h) => h.text === H2.text)).not.toHaveProperty('resolved');
  });

  it('旧版快照的活动伏笔错误地指向将来场次，撤回时纠正，其他已解决伏笔保持原样', async () => {
    const book = await teaBook();
    const saved: State = JSON.parse(await readFile(book.historyPath(3), 'utf8'));
    const affected = saved.hooks.find((h) => h.id === 'H2')!;
    affected.status = 'resolved';
    affected.resolved = 3;
    await writeFile(book.historyPath(3), JSON.stringify(saved));
    await book.undo();
    const undone = await book.state();
    expect(undone.hooks[0]).toEqual(saved.hooks[0]);
    expect(undone.hooks[1]?.status).toBe('open');
    expect(undone.hooks[1]).not.toHaveProperty('resolved');
    expect(undone).not.toHaveProperty('removed');
  });

  it('改一段：更早场次里删掉的不回来；重新提取的场次里，从同一句原文再记下的不收，别的照常收', async () => {
    const book = await teaBook();
    await book.updateState((s) => removeHook([F1, F2A, F2B, F3].reduce(removeFact, s), H2));
    const before = await book.state();
    const llm = fake(
      ex('陆衡说起存茶，她看见欠款。', {
        facts: [
          { text: '这批老枞水仙存了五年', evidence: '这批老枞水仙存了五年' },     // 作者改过的那一句：旧依据不在了，照常收
          { text: '账本上记着一笔欠款', evidence: S2B },                           // 没改的那一句，换了说法：不收
          { text: '她看了账本', evidence: '她在账本里看见' },                      // 同一句原文里的另一件事：收
        ],
        newHooks: [{ text: '欠款是谁留下的？', evidence: S2B }, { text: '欠的是哪一家', evidence: S2B }],
      }),
      ex('她去码头接货。', { facts: [{ text: '货船迟迟没有到', evidence: '船还没有到' }, { text: '她一早去了码头', evidence: '清早她去码头接货' }] }),
    );
    const raw = await book.sceneText(2);
    await editParagraph(book, async () => llm, target(before.scenes[1]!), {
      start: raw.indexOf(S2A), end: raw.indexOf(S2A) + S2A.length, original: S2A, replacement: '陆衡说这批老枞水仙存了五年。',
    });
    const state = await book.state();
    expect(state.facts.map((f) => [f.scene, f.text])).toEqual([[2, '这批老枞水仙存了五年'], [2, '她看了账本'], [3, '她一早去了码头']]);
    // 第 2 场重新提取出的两条悬念：删掉过的那条不收，另一条是新的，编号接着发
    expect(state.hooks.map((h) => [h.id, h.opened, h.text])).toEqual([['H1', 1, H1.text], ['H2', 2, '欠的是哪一家']]);
    expect(state.removed!.facts.map((f) => [f.scene, f.text])).toEqual([[1, F1.text], [2, F2A.text], [2, F2B.text], [3, F3.text]]);
    expect(state.removed!.hooks.map((h) => [h.id, h.opened, h.text])).toEqual([['H2', 2, H2.text]]);

    // 放回去：H2 这个号已经给了新悬念，换一个
    const put = putBackHook(putBackFact(state, F2B), H2);
    expect(put.id).toBe('H3');
    expect(put.state.facts.map((f) => [f.scene, f.text])).toEqual([[2, '这批老枞水仙存了五年'], [2, '她看了账本'], [2, F2B.text], [3, '她一早去了码头']]);
    expect(ids(put.state)).toEqual(['H1', 'H2', 'H3']);

    // 改稿写下的撤回记录也认这些删除：再撤回一场，删掉的还是不回来
    await book.undo();
    const undone = await book.state();
    expect(undone.facts.map((f) => [f.scene, f.text])).toEqual([[2, '这批老枞水仙存了五年'], [2, '她看了账本']]);
    expect(undone.removed!.facts.map((f) => f.text)).toEqual([F1.text, F2A.text, F2B.text]);
  });

  it('只删中间一场：后面场次的删除记录跟着往前挪，被删那一场的记录不留', async () => {
    const book = await teaBook();
    await book.updateState((s) => removeHook(removeFact(removeFact(removeFact(s, F1), F2B), F3), H3));
    const before = await book.state();
    // 原来的第 3 场挪成第 2 场，重新提取出一字不差的事实和悬念
    const llm = fake(ex('她去码头接货。', { facts: [{ text: F3.text, evidence: '船还没有到' }, { text: '她一早去了码头', evidence: '清早她去码头接货' }], newHooks: [{ text: H3.text, evidence: '船还没有到' }] }));
    await removeScene(book, async () => llm, target(before.scenes[1]!), target(before.scenes[2]!));
    const state = await book.state();
    expect(state.scenes.map((s) => s.index)).toEqual([1, 2]);
    expect(state.facts.map((f) => [f.scene, f.text])).toEqual([[2, '她一早去了码头']]);
    expect(state.hooks.map((h) => [h.id, h.text])).toEqual([['H1', H1.text]]);
    expect(state.removed!.facts.map((f) => [f.scene, f.text])).toEqual([[1, F1.text], [2, F3.text]]);
    expect(state.removed!.hooks.map((h) => [h.id, h.opened, h.text])).toEqual([['H3', 2, H3.text]]);
  });

  it('从一场删到书末：留下的场次里删掉的不回来，删掉的场次的记录不留', async () => {
    const book = await teaBook();
    await book.updateState((s) => removeHook(removeFact(removeFact(s, F1), F3), H2));
    const before = await book.state();
    await truncateScenes(book, async () => fake(), target(before.scenes[1]!), target(before.scenes[2]!));
    const state = await book.state();
    expect(state.scenes.map((s) => s.index)).toEqual([1]);
    expect(state.facts).toEqual([]);
    expect(state.removed).toEqual({ facts: [expect.objectContaining(F1)], hooks: [] });
  });
});

describe('对话里的 /find、/remove、/putback（终端和网页的对话框共用）', () => {
  /** 在对话里输入一行，返回程序说的话；changed 是界面有没有被通知“书变了” */
  async function say(book: Book, line: string): Promise<{ text: string; changed: boolean }> {
    const action = parseInput(line);
    if (action.type === 'error') return { text: `没有执行：${action.message}`, changed: false };
    const out: string[] = [];
    let changed = false;
    await runAction(book, async () => { throw new Error('这几个命令不该用到模型'); }, action, (e) => {
      if (e.type === 'info') out.push(e.text);
      if (e.type === 'state') changed = true;
    });
    return { text: out.join('\n'), changed };
  }
  const stateFile = (book: Book) => readFile(join(book.dir, 'state.json'), 'utf8');

  it('命令和中文别名；不带字、只写一个字的不执行', () => {
    expect(parseInput('/remove 一笔欠款')).toEqual({ type: 'remove', text: '一笔欠款' });
    expect(parseInput('/删掉 H3')).toEqual({ type: 'remove', text: 'H3' });
    expect(parseInput('/putback h3')).toEqual({ type: 'putBack', text: 'h3' });
    expect(parseInput('/放回去 一笔欠款')).toEqual({ type: 'putBack', text: '一笔欠款' });
    expect(parseInput('/putback')).toEqual({ type: 'putBack', text: '' });
    expect(parseInput('/find 第2场')).toEqual({ type: 'find', text: '第2场' });
    expect(parseInput('/找 欠款')).toEqual({ type: 'find', text: '欠款' });
    expect(parseInput('/remove')).toMatchObject({ type: 'error' });
    expect(parseInput('/remove 茶')).toMatchObject({ type: 'error', message: expect.stringContaining('至少两个字') });
    expect(parseInput('/putback 。茶，')).toMatchObject({ type: 'error' });
    expect(parseInput('/find')).toMatchObject({ type: 'error' });
  });

  it('findRecords：编号只找悬念；整条一样的优先；标点不算；重复的事实只算一条', () => {
    const facts = [{ scene: 2, text: '账上有一笔欠款' }, { scene: 2, text: '账上有一笔欠款' }, { scene: 3, text: '账上有一笔欠款，是欠许平的' }];
    const hooks = [{ id: 'H2', text: '欠款是谁留下的', status: 'open' as const, opened: 2 }, { id: 'H12', text: 'H2 是什么', status: 'open' as const, opened: 3 }];
    expect(findRecords({ facts, hooks }, 'h2')).toEqual([{ kind: 'hook', item: hooks[0] }]);
    expect(findRecords({ facts, hooks }, '账上有一笔欠款。')).toEqual([{ kind: 'fact', item: facts[0] }]);
    expect(findRecords({ facts, hooks }, '欠款').map((x) => x.item.text)).toEqual(['账上有一笔欠款', '账上有一笔欠款，是欠许平的', '欠款是谁留下的']);
    expect(findRecords({ facts, hooks }, 'H9')).toEqual([]);
    expect(findRecords({ facts, hooks }, '，。')).toEqual([]);
  });

  it('对上几条就列出来、什么都不删；对上一条才删；放回去以后 state.json 和没删过一样（删的是那一场的最后一条事实）', async () => {
    const book = await teaBook();
    const before = await stateFile(book);

    const many = await say(book, '/remove 欠款');
    expect(many.text).toContain('“欠款”对上了 2 条，什么都没删');
    expect(many.text).toContain('  事实，第 2 场：账上有一笔欠款');
    expect(many.text).toContain('  悬念 H2（第 2 场，第 3 场已解决）：欠款是谁留下的');
    expect(many.changed).toBe(false);
    expect((await say(book, '/remove 码头')).text).toContain('没有找到带“码头”的事实或悬念，什么都没删');
    expect(await stateFile(book)).toBe(before);

    const fact = await say(book, '/remove 一笔欠款');
    expect(fact.text).toContain('已删掉事实，第 2 场：账上有一笔欠款');
    expect(fact.changed).toBe(true);
    expect((await say(book, '/删 h3')).text).toContain('已删掉悬念 H3（第 3 场）：货船为什么迟了');
    let state = await book.state();
    expect(texts(state)).toEqual([F1.text, F2A.text, F3.text]);
    expect(ids(state)).toEqual(['H1', 'H2']);
    expect(state.removed).toEqual({ facts: [expect.objectContaining({ ...F2B, evidence: S2B, kind: 'world', origin: expect.objectContaining({ scene: 2 }) })], hooks: [expect.objectContaining(H3)] });

    // 再删一次：说它已经删掉了，不报“没找到”
    const again = await say(book, '/remove 一笔欠款');
    expect(again.text).toContain('“一笔欠款”已经删掉了，什么都没改');
    expect(again.changed).toBe(false);

    const list = await say(book, '/putback');
    expect(list.text).toContain('删掉的有 2 条');
    expect(list.text).toContain('  事实，第 2 场：账上有一笔欠款');
    expect(list.text).toContain('  悬念 H3（第 3 场）：货船为什么迟了');
    expect((await say(book, '/putback 码头')).text).toContain('删掉的里面没有带“码头”的事实或悬念');

    // 写着的里面“欠款”对得上两条，删掉的里面只有一条：放回去只看删掉的
    expect((await say(book, '/putback 欠款')).text).toBe('已放回去：事实，第 2 场：账上有一笔欠款');
    expect((await say(book, '/放回 H3')).text).toBe('已放回去：悬念 H3（第 3 场）：货船为什么迟了');
    expect(await stateFile(book)).toBe(before);
    expect((await say(book, '/putback')).text).toBe('没有删掉的事实和悬念。');
    state = await book.state();
    expect(state.removed).toBeUndefined();
  });

  it('放回去的事实排在它那一场的事实末尾，不一定是原来的次序', async () => {
    const book = await teaBook();
    await say(book, '/remove 存了三年');
    await say(book, '/putback 存了三年');
    expect(texts(await book.state())).toEqual([F1.text, F2B.text, F2A.text, F3.text]);
  });

  it('删掉以后写下一场：提示词里没有这一条', async () => {
    const book = await teaBook();
    await say(book, '/remove 一笔欠款');
    const plan = { goal: '等船', beats: ['她在码头等'], characters: [], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '船来了' };
    const prose = await readFile(new URL('./fixtures/clean.txt', import.meta.url), 'utf8');
    const llm = fake(plan, prose, ex('她等了一上午。'));
    await writeNextScene(book, llm, { direction: '她在码头等船' });
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'extract']);
    for (const c of llm.calls) expect(c.prompt).not.toContain(F2B.text);
    expect(llm.calls[0]!.prompt).toContain(F2A.text);
  });

  it('/find：写着的和删掉的分开列；可以按场次找', async () => {
    const book = await teaBook();
    await say(book, '/remove 一笔欠款');
    const before = await stateFile(book);
    const found = await say(book, '/find 欠款');
    expect(found.text).toBe([
      '带“欠款”的事实或悬念，1 条：',
      '  悬念 H2（第 2 场，第 3 场已解决）：欠款是谁留下的',
      '删掉的里面有 1 条：',
      '  事实，第 2 场：账上有一笔欠款',
      '删掉用 /remove，放回去用 /putback，后面写悬念编号或者这一条里的几个字。',
    ].join('\n'));
    const scene = await say(book, '/find 第 2 场');
    expect(scene.text).toContain('第 2 场记下的事实和悬念，2 条：\n  事实，第 2 场：这批老枞水仙存了三年\n  悬念 H2');
    expect(scene.text).toContain('删掉的里面有 1 条：\n  事实，第 2 场：账上有一笔欠款');
    expect((await say(book, '/find 一笔欠款')).text).toContain('带“一笔欠款”的事实或悬念，删掉的里面有 1 条：');
    expect((await say(book, '/find 码头')).text).toBe('没有找到带“码头”的事实或悬念。');
    expect((await say(book, '/find 第9场')).text).toBe('没有找到第 9 场记下的事实和悬念。');
    expect(found.changed).toBe(false);
    expect(await stateFile(book)).toBe(before);
  });

  it('悬念放回去时原来的编号给了别的悬念：换一个新编号，并说出来', async () => {
    const book = await teaBook();
    await book.updateState((st) => ({ ...st, removed: { facts: [], hooks: [{ id: 'H2', text: '账是谁记的', status: 'open', opened: 2 }] } }));
    const r = await say(book, '/putback 账是谁记的');
    expect(r.text).toBe('已放回去：悬念 H4（第 2 场）：账是谁记的\n编号从 H2 换成了 H4：撤回或改稿以后编号重新发过，原来的编号不能再用。');
    const state = await book.state();
    expect(ids(state)).toEqual(['H1', 'H2', 'H3', 'H4']);
    expect(state.nextHookId).toBe(5);
  });

  it('/status 里说怎么放回去；/help 里有这三个命令', async () => {
    const book = await teaBook();
    await say(book, '/remove H3');
    expect((await say(book, '/status')).text).toContain('删掉的：事实 0 条，悬念 1 条（写作和检查不再用；/putback 可以看、可以放回去');
    const help = (await say(book, '/help')).text;
    for (const cmd of ['/find', '/remove', '/putback']) expect(help).toContain(cmd);
  });

  it('网页的对话框里输入 /remove 也一样', async () => {
    const book = await teaBook();
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => fake() });
    try {
      const res = await fetch(`${url}api/act`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input: '/remove 一笔欠款' }) });
      const events = (await res.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));
      expect(events.map((e) => e.type)).toEqual(['action', 'info', 'state', 'done']);
      expect(events[1].text).toContain('已删掉事实，第 2 场：账上有一笔欠款');
      expect(texts(await book.state())).toEqual([F1.text, F2A.text, F3.text]);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe('网页接口 /api/removed', () => {
  async function start(book: Book, gate?: Promise<void>, responses: (string | object)[] = []) {
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => { await gate; return fake(...responses); } });
    return { url, close: () => new Promise<void>((r) => server.close(() => r())) };
  }
  const post = (url: string, body: unknown) =>
    fetch(`${url}api/removed`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('删掉、放回事实和悬念；页面读到的状态里有删掉的记录', async () => {
    const book = await teaBook();
    const initial = await book.updateState((s) => { delete s.scenes[1]!.revision; return s; });
    const fact = { ...F2B, revision: initial.scenes[1]!.createdAt };  // 旧书的场次未记 revision
    const hook = { ...H3, revision: sceneRevision(initial.scenes[2]!) };
    const { url, close } = await start(book);
    try {
      expect(await (await post(url, { op: 'remove', kind: 'fact', ...fact })).json()).toEqual({ ok: true });
      expect(await (await post(url, { op: 'remove', kind: 'hook', ...hook })).json()).toEqual({ ok: true });
      const info = await (await fetch(`${url}api/book`)).json();
      expect(info.state.facts.map((f: { text: string }) => f.text)).toEqual([F1.text, F2A.text, F3.text]);
      expect(info.state.hooks.map((h: { id: string }) => h.id)).toEqual(['H1', 'H2']);
      expect(info.state.removed.facts).toEqual([expect.objectContaining({ ...F2B, evidence: S2B, kind: 'world', origin: expect.objectContaining({ scene: 2 }) })]);
      expect(info.state.removed.hooks).toMatchObject([H3]);

      // 再删一次：已经不在了
      const again = await post(url, { op: 'remove', kind: 'fact', ...fact });
      expect(again.status).toBe(409);
      expect((await again.json()).error).toContain('已经不在了');

      expect(await (await post(url, { op: 'putBack', kind: 'fact', ...fact })).json()).toEqual({ ok: true });
      expect(await (await post(url, { op: 'putBack', kind: 'hook', ...hook })).json()).toEqual({ ok: true, id: 'H3' });
      const state = await book.state();
      expect(texts(state)).toEqual([F1.text, F2A.text, F2B.text, F3.text]);
      expect(ids(state)).toEqual(['H1', 'H2', 'H3']);
      expect(state).not.toHaveProperty('removed');
    } finally { await close(); }
  });

  it('单删中间场后，新场的同文事实、同号同文伏笔都拒绝旧页面的删除与放回', async () => {
    const book = await teaBook(0);
    const ref = { text: '门锁上了', evidence: '门锁上了' };
    const extraction = ex('门锁。', { newHooks: [ref], facts: [ref] });
    await addScene(book, '仓库的门锁上了。', extraction);
    const before = await addScene(book, '医院的门锁上了。', extraction);
    const oldRevision = sceneRevision(before.scenes[0]!);
    const refs = [{ kind: 'fact', scene: 1, text: ref.text }, { kind: 'hook', id: 'H1', opened: 1, ...ref }];
    const { url, close } = await start(book);
    try {
      await removeScene(book, async () => fake(extraction), target(before.scenes[0]!), target(before.scenes[1]!));
      const current = sceneRevision((await book.state()).scenes[0]!);
      expect(current).not.toBe(oldRevision);
      for (const op of ['remove', 'putBack']) {
        const original = await readFile(book.statePath, 'utf8');
        for (const r of refs) expect((await post(url, { op, ...r, revision: oldRevision })).status).toBe(409);
        expect(await readFile(book.statePath, 'utf8')).toBe(original);
        for (const r of refs) expect((await post(url, { op, ...r, revision: current })).status).toBe(200);
      }
    } finally { await close(); }
  });

  it('请求不完整就不动', async () => {
    const book = await teaBook();
    const { url, close } = await start(book);
    try {
      const before = await readFile(book.statePath, 'utf8');
      for (const body of [{}, { op: 'remove', kind: 'fact', ...F1 }, { op: 'remove', kind: 'fact', text: F1.text }, { op: 'erase', kind: 'fact', ...F1 }, { op: 'remove', kind: 'hook', id: 'H3', text: H3.text }, { op: 'remove', kind: 'fact', scene: 1, text: '' }]) {
        expect((await post(url, body)).status).toBe(400);
      }
      expect(await readFile(book.statePath, 'utf8')).toBe(before);
    } finally { await close(); }
  });

  it('正在写的时候不能删，写完再删', async () => {
    const book = await teaBook();
    const record = { op: 'remove', kind: 'fact', ...F1, revision: sceneRevision((await book.state()).scenes[0]!) };
    let release!: () => void;
    const plan = { goal: '等货船', beats: ['她在码头等到中午'], characters: [], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '船还是没有来' };
    const prose = await readFile(new URL('./fixtures/clean.txt', import.meta.url), 'utf8');
    const { url, close } = await start(book, new Promise<void>((r) => { release = r; }), [plan, prose, ex('她等了一上午。')]);
    try {
      const writing = await fetch(`${url}api/act`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input: '她在码头等船' }) });
      const blocked = await post(url, record);
      expect(blocked.status).toBe(409);
      expect((await blocked.json()).error).toContain('处理完再改');
      release();
      await writing.text();
      expect(texts(await book.state())).toContain(F1.text);
      expect((await post(url, record)).status).toBe(200);
    } finally { await close(); }
  });
});

describe('题材检查的结果', () => {
  const none = { items: [] };
  it('删掉一条事实，后面事实的检查结果还在（编号换成现在的位置）；作者删掉的那条不算“书稿改过”，放回去又能看到', async () => {
    const book = await teaBook();
    // 查出 F3（账上有一笔欠款）、F4（货船还没有到）和悬念 H3 超出约定
    await checkGenre(book, fake(none, none, none, { items: [{ id: 'F3', reason: '欠款不合约定' }, { id: 'F4', reason: '货船不合约定' }, { id: 'H3', reason: '悬念不合约定' }] }));
    const first = (await readGenreCheck(book))!;
    expect(first.threads.map((t) => [t.id, t.text])).toEqual([['F3', F2B.text], ['F4', F3.text], ['H3', H3.text]]);
    expect(first.outdated).toBeUndefined();

    await book.updateState((s) => removeFact(s, F1));
    const shifted = (await readGenreCheck(book))!;
    expect(shifted.threads.map((t) => [t.id, t.text])).toEqual([['F2', F2B.text], ['F3', F3.text], ['H3', H3.text]]);
    expect(shifted.outdated).toBeUndefined();

    await book.updateState((s) => removeHook(removeFact(s, F2B), H3));
    const gone = (await readGenreCheck(book))!;
    expect(gone.threads.map((t) => [t.id, t.text])).toEqual([['F2', F3.text]]);
    expect(gone.outdated).toBeUndefined();

    await book.updateState((s) => putBackHook(putBackFact(putBackFact(s, F2B), F1), H3).state);
    expect(await readGenreCheck(book)).toEqual(first);
  });
});
