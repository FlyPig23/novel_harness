import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Book, sceneRevision, type SceneMeta, type State } from '../src/book.js';
import { acceptanceStats, recordParagraphEdit } from '../src/acceptance.js';
import { Llm } from '../src/llm.js';
import { editParagraph, rebuildMemory, removeScene, truncateScenes } from '../src/manuscript.js';
import { applyExtract, writeNextScene, type Extract } from '../src/pipeline.js';

const oldLine = '　铜钥匙藏在信封里。 ';
const newLine = '　照片夹在蓝色笔记本里。 ';
const raw = '\r\n  港口的灯亮了。🗝️\r\n\r\n' + oldLine + '\r\n\t\r\n她关上了房门。\r\n';
const after = '清早她坐船离开了港口。';
const makeExtract = (summary: string): Extract => ({
  summary, characters: [], facts: [{ text: summary, evidence: summary }], newHooks: [], resolvedHooks: [], relations: [],
});
const target = (s: SceneMeta) => ({ index: s.index, revision: sceneRevision(s) });
const p = { start: raw.indexOf(oldLine), end: raw.indexOf(oldLine) + oldLine.length, original: oldLine, replacement: newLine };

function fake(...responses: (string | object)[]) {
  const provider = fauxProvider();
  const models = createModels();
  models.setProvider(provider.provider);
  provider.setResponses(responses.map((r) => fauxAssistantMessage(typeof r === 'string' ? r : JSON.stringify(r))));
  return new Llm(models, provider.getModel(), true);
}

let book: Book;
let before: State;
beforeEach(async () => {
  book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-manuscript-')), '灯塔', { maxRetries: 0, consistencyCheck: false });
  await book.setControlDoc('genre', '写实悬疑');
  let s = await book.state();
  for (const [i, text] of ['她下了夜班的轮渡。', raw, after].entries()) {
    const fact = i === 1 ? oldLine.trim() : text;
    s = applyExtract(s, makeExtract(fact), text, i + 1, i ? 'generated' : 'imported', { attempts: 1, overlapPrev: 0, selfRepeat: 0 }).next;
    s.scenes.at(-1)!.direction = '沿着海岸走';
    await book.commit(text, s);
  }
  await writeFile(book.scenePath(2), raw);
  before = await book.state();
});
afterEach(async () => { if (book) await rm(book.dir, { recursive: true, force: true }); });

it('旧书记忆从正文重建，原稿字节、作者采纳、改稿统计和删除记录保留，之前的快照另存', async () => {
  const old = await book.updateState((s) => {
    s.scenes[0]!.acceptedAt = '采纳时间';
    s.scenes[1]!.manualEdits = { count: 1, touched: 10 };
    s.facts[0]!.text = '旧记忆中的错误结论';
    s.removed = { facts: [s.facts.pop()!], hooks: [] };
    return s;
  });
  const previous = await readFile(book.historyPath(3));
  const originals = await Promise.all([1, 2, 3].map((i) => readFile(book.scenePath(i))));
  const progress = vi.fn();
  const model = fake(makeExtract('她下了夜班的轮渡。'), makeExtract(oldLine.trim()), makeExtract(after));
  expect(await rebuildMemory(book, async () => model, progress)).toBe(3);
  expect(progress.mock.calls).toEqual([[1, 3], [2, 3], [3, 3]]);
  const saved = await book.state();
  expect(saved.facts.map((f) => f.text)).toEqual(['她下了夜班的轮渡。', oldLine.trim()]);
  expect(saved.removed?.facts.map((f) => f.text)).toEqual([after]);
  expect(saved.scenes[0]?.acceptedAt).toBe('采纳时间');
  expect(saved.scenes[1]?.manualEdits).toEqual({ count: 1, touched: 10 });
  for (const [i, scene] of saved.scenes.entries()) {
    expect(await readFile(book.scenePath(scene.index))).toEqual(originals[i]);
    expect(scene.metrics).toEqual(old.scenes[i]?.metrics);
    expect(scene.direction).toBe(old.scenes[i]?.direction);
    expect(scene.revision).not.toBe(old.scenes[i]?.revision);
  }
  expect(saved.facts[1]?.origin).toMatchObject({ scene: 2, revision: saved.scenes[1]!.revision, start: raw.indexOf(oldLine.trim()) });
  const dir = join(book.dir, 'trash');
  const backup = (await readdir(dir)).find((s) => s.startsWith('manuscript-'))!;
  expect(JSON.parse(await readFile(join(dir, backup, 'state.json'), 'utf8'))).toEqual(old);
  expect(await readFile(join(dir, backup, 'history', '0003.json'))).toEqual(previous);
  expect((await readdir(book.dir)).filter((s) => s.startsWith('.nh-rebuild-'))).toEqual([]);
  await book.undo();
  expect((await book.state()).facts).toEqual(saved.facts);
  await book.undo();
  expect((await book.state()).facts).toEqual(saved.facts.slice(0, 1));
});

it('整书重读时用户从外部改了前文，旧的引文不能发布，保留外部修改', async () => {
  const model = fake(makeExtract('她下了夜班的轮渡。'), makeExtract(oldLine.trim()), makeExtract(after));
  const replacement = '临时调班，她留下来值夜。';
  const previous = await readFile(book.historyPath(3));
  const extract = model.json.bind(model);
  let calls = 0;
  model.json = async (...args) => {
    if (++calls === 2) await writeFile(book.scenePath(1), replacement);
    return extract(...args);
  };
  await expect(rebuildMemory(book, async () => model)).rejects.toThrow('第 1 场的原文发生了变化');
  expect(await book.sceneText(1)).toBe(replacement);
  expect(await book.state()).toEqual(before);
  expect(await readFile(book.historyPath(3))).toEqual(previous);
});

it.each(['提取', '复核', '准备的快照损坏'])('旧书重建遇到%s失败，正文、记忆、撤回记录逐字保留', async (step) => {
  const paths = [book.statePath, ...[1, 2, 3].flatMap((i) => [book.historyPath(i), book.scenePath(i)])];
  const stored = () => Promise.all(paths.map((p) => readFile(p, 'utf8')));
  const original = await stored();
  const first = makeExtract('她下了夜班的轮渡。');
  const broken = ['bad JSON', 'bad JSON', 'bad JSON'];
  const model = step === '提取' ? fake(first, ...broken)
    : step === '复核' ? fake(first, { ...makeExtract(oldLine.trim()), facts: [{
        text: '信封里藏着铜钥匙', evidence: oldLine.trim(), kind: 'world',
      }] }, ...broken)
    : fake(first, makeExtract(oldLine.trim()), makeExtract(after));
  if (step === '准备的快照损坏') {
    const publish = Book.prototype.replaceManuscript;
    vi.spyOn(Book.prototype, 'replaceManuscript').mockImplementationOnce(async function(this: Book, changes) {
      const staged = (await readdir(book.dir)).find((s) => s.startsWith('.nh-rebuild-'))!;
      await writeFile(join(book.dir, staged, '2.json.gz'), '{');
      await publish.call(this, changes);
    });
  }
  try {
    await expect(rebuildMemory(book, async () => model)).rejects.toThrow(step === '复核' ? /证据核对失败/ : undefined);
  } finally {
    vi.restoreAllMocks();
  }
  expect(await stored()).toEqual(original);
  expect((await readdir(book.dir)).filter((s) => s.startsWith('.nh-rebuild-'))).toEqual([]);
});

it.each(['改段', '删场'] as const)('%s期间外部编辑器改写了目标，保留新原文和旧记忆', async (kind) => {
  const second = target(before.scenes[1]!);
  const third = target(before.scenes[2]!);
  const replacement = '作者在另一扇窗口保存了新版。';
  const model = async () => {
    await writeFile(book.scenePath(2), replacement);
    return kind === '改段' ? fake(makeExtract(newLine.trim()), makeExtract(after)) : fake(makeExtract(after));
  };
  const change = kind === '改段' ? editParagraph(book, model, second, p) : removeScene(book, model, second, third);
  await expect(change).rejects.toMatchObject({ status: 409, message: expect.stringContaining('第 2 场的原文发生了变化') });
  expect(await book.sceneText(2)).toBe(replacement);
  expect(await book.sceneText(3)).toBe(after + '\n');
  expect(await book.state()).toEqual(before);
  expect((await readdir(book.dir)).filter((s) => s.startsWith('.nh-rebuild-'))).toEqual([]);
});

it('改段重放复核失败时不丢掉原来已经核对过的事实', async () => {
  const model = fake({ ...makeExtract(newLine.trim()), facts: [{
    text: '照片夹在笔记本里', evidence: newLine.trim(), kind: 'world',
  }] }, 'bad JSON', 'bad JSON', makeExtract(after));
  await expect(editParagraph(book, async () => model, target(before.scenes[1]!), p)).rejects.toThrow('第 2 场证据核对失败');
  expect(await book.state()).toEqual(before);
  expect(await book.sceneText(2)).toBe(raw);
});

it('改稿快照逐场暂存，替换成有效但张冠李戴的快照也要回滚', async () => {
  const previous = await readFile(book.historyPath(3));
  const publish = Book.prototype.replaceManuscript;
  vi.spyOn(Book.prototype, 'replaceManuscript').mockImplementationOnce(async function(this: Book, changes) {
    expect([...changes.history.values()].every((s) => typeof s === 'function')).toBe(true);
    const name = (await readdir(book.dir)).find((s) => s.startsWith('.nh-rebuild-'))!;
    const dir = join(book.dir, name);
    await writeFile(join(dir, '3.json.gz'), await readFile(join(dir, '2.json.gz')));
    await publish.call(this, changes);
  });
  try {
    const model = fake(makeExtract(newLine.trim()), makeExtract(after));
    await expect(editParagraph(book, async () => model, target(before.scenes[1]!), p)).rejects.toThrow('临时快照');
  } finally {
    vi.restoreAllMocks();
  }
  expect(await book.sceneText(2)).toBe(raw);
  expect(await book.state()).toEqual(before);
  expect(await readFile(book.historyPath(3))).toEqual(previous);
  expect((await readdir(book.dir)).filter((s) => s.startsWith('.nh-rebuild-'))).toEqual([]);
});

it('逐字替换指定段落，按新正文重建状态、后续版本和撤回快照', async () => {
  const clue = { text: '照片是谁留下的', evidence: newLine.trim() };
  const llm = fake({ ...makeExtract(newLine.trim()), newHooks: [clue] }, { ...makeExtract(after), resolvedHooks: ['H1'] });
  const progress = vi.fn();
  await editParagraph(book, async () => llm, target(before.scenes[1]!), p, progress);
  const edited = await book.state();
  expect(await book.sceneText(2)).toBe(raw.replace(oldLine, newLine));
  expect(await book.sceneText(3)).toBe(after + '\n');
  expect(edited.facts.map((f) => f.text)).toEqual([before.facts[0]!.text, newLine.trim(), after]);
  // 第三场只写她坐船离开，没有回答是谁留下照片。模型猜中编号不能结案。
  expect(edited.hooks[0]).toMatchObject({ text: clue.text, opened: 2, status: 'open' });
  expect(edited.hooks[0]).not.toHaveProperty('resolved');
  expect(llm.calls[1]!.prompt).toContain(clue.text);
  expect(progress.mock.calls).toEqual([[2, 3], [3, 3]]);
  expect(edited.scenes[0]).toEqual(before.scenes[0]);
  for (const i of [1, 2]) {
    expect(edited.scenes[i]).toMatchObject({ createdAt: before.scenes[i]!.createdAt, direction: '沿着海岸走', source: 'generated' });
    expect(edited.scenes[i]!.revision).not.toBe(before.scenes[i]!.revision);
    expect(edited.scenes[i]!.metrics).toBeUndefined();
  }
  await book.undo();
  expect((await book.state()).facts.map((f) => f.text)).toEqual([before.facts[0]!.text, newLine.trim()]);
  await book.undo();
  expect((await book.state()).scenes).toEqual(before.scenes.slice(0, 1));
});

it('改稿时只取消被修改场次的采纳，生成计时和手改记录随原稿保留到撤回', async () => {
  await book.updateState((s) => {
    for (const meta of s.scenes.slice(1)) {
      meta.acceptedAt = '作者已读';
      meta.generationMs = 1500;
    }
    return s;
  });
  const replacement = oldLine.replace('铜', '银');
  await editParagraph(book, async () => fake(makeExtract(replacement.trim()), makeExtract(after)),
    target(before.scenes[1]!), { ...p, replacement });
  const s = await book.state();
  expect(s.scenes[1]!.acceptedAt).toBeUndefined();
  expect(s.scenes[2]!.acceptedAt).toBe('作者已读');
  expect(acceptanceStats(s.scenes)).toEqual({
    accepted: 1, generated: 2, retained: 0, measured: 2, measuredMs: 3000, revisions: 1, touched: 1,
  });
  await book.undo();
  expect(acceptanceStats((await book.state()).scenes)).toMatchObject({ accepted: 0, measuredMs: 1500, revisions: 1, touched: 1 });
  recordParagraphEdit(s.scenes[1]!, '🗝还在。', '门🗝还在。');
  recordParagraphEdit(s.scenes[1]!, '门🗝还在。', '门还在。');
  expect(s.scenes[1]!.manualEdits).toEqual({ count: 3, touched: 3 });
});

it('只累计在网页主动选择保存的编辑用时，后面撤回一场不丢计时', async () => {
  before = await book.updateState((s) => {
    s.scenes[1]!.source = 'generated';
    return s;
  });
  await editParagraph(book, async () => fake(makeExtract(newLine.trim()), makeExtract(after)),
    target(before.scenes[1]!), { ...p, focusMs: 3456 });
  await book.undo();
  const edited = await book.state();
  expect(edited.scenes[1]!.manualEdits?.timing).toEqual({ count: 1, ms: 3456 });
  recordParagraphEdit(edited.scenes[1]!, '甲', '乙');
  recordParagraphEdit(edited.scenes[1]!, '乙', '丙', 444);
  recordParagraphEdit(edited.scenes[1]!, '丙', '丙', 555);
  expect(acceptanceStats(edited.scenes)).toMatchObject({ revisions: 3, timedEdits: 2, editMs: 3900 });
});

it('超长场次的末段也参与提取，切分不拆开代理对', async () => {
  const beginning = '雨'.repeat(5999) + '🗝她走进灯塔。\r\n';
  const text = beginning + oldLine + '\r\n';
  await writeFile(book.scenePath(3), text);
  const llm = fake(makeExtract('她记起了家乡。'), makeExtract(newLine.trim()));
  await editParagraph(book, async () => llm, target(before.scenes[2]!), {
    ...p, start: beginning.length, end: beginning.length + oldLine.length,
  });
  expect(llm.calls).toHaveLength(2);
  expect(llm.calls[1]!.prompt).toContain('🗝她走进灯塔。');
  expect(llm.calls[1]!.prompt).toContain(newLine.trim());
  expect((await book.state()).facts.at(-1)).toMatchObject({ scene: 3, text: newLine.trim() });
  expect(await book.sceneText(3)).toBe(text.replace(oldLine, newLine));
});

it.each([
  ['前文。\n旧段\r\n\t\r\n后文。', '甲说。\n\r\n乙答。', '前文。\n甲说。\r\n\r\n乙答。\r\n\t\r\n后文。'],
  ['开头。\r旧段', '甲。\r\n乙。', '开头。\r甲。\r乙。'],
  ['旧段', '甲。\r乙。', '甲。\n乙。'],
  ['旧段\r\n\r\n后文。\t', '', '\r\n后文。\t'],
  ['前文。\r\n \r\n旧段\r\n\r\n后文。', ' \t', '前文。\r\n \r\n\r\n后文。'],
  ['前文。\r\n\r\n旧段', '', '前文。\r\n'],
])('分段或删段均保留其余排版（原稿 %j）', async (rawText, replacement, expected) => {
  await writeFile(book.scenePath(3), rawText);
  const start = rawText.indexOf('旧段');
  await editParagraph(book, async () => fake(makeExtract('读完这段正文。')), target(before.scenes[2]!), {
    start, end: start + '旧段'.length, original: '旧段', replacement,
  });
  expect(await book.sceneText(3)).toBe(expected);
});

it('只有一个非空段落时保留整场，提示用删除本场', async () => {
  const rawText = '\r\n \t\r\n唯一的一段。\r\n  ';
  const original = '唯一的一段。';
  const start = rawText.indexOf(original);
  await writeFile(book.scenePath(3), rawText);
  const make = vi.fn(async () => fake());
  await expect(editParagraph(book, make, target(before.scenes[2]!), {
    start, end: start + original.length, original, replacement: '',
  })).rejects.toMatchObject({ status: 400, message: expect.stringContaining('删除本场') });
  expect(make).not.toHaveBeenCalled();
  expect(await book.sceneText(3)).toBe(rawText);
});

it('中间单删后文前移，可在新场次上续写和撤回', async () => {
  const progress = vi.fn();
  await removeScene(book, async () => fake(makeExtract(after)), target(before.scenes[1]!), target(before.scenes[2]!), progress);
  expect(progress.mock.calls).toEqual([[2, 2]]);
  const shifted = await book.state();
  expect(shifted.scenes.map((s) => s.index)).toEqual([1, 2]);
  expect(sceneRevision(shifted.scenes[1]!)).not.toBe(sceneRevision(before.scenes[1]!));
  expect(await book.sceneText(2)).toBe(after + '\n');
  await expect(book.sceneText(3)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(shifted.facts.map((f) => [f.scene, f.text])).toEqual([[1, before.facts[0]!.text], [2, after]]);
  const prose = await readFile(new URL('./fixtures/clean.txt', import.meta.url), 'utf8');
  const plan = { goal: '找出日记', beats: ['翻开日记'], characters: [], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' };
  const written = await writeNextScene(book, fake(plan, prose, makeExtract(after)));
  expect(written.index).toBe(3);
  await book.undo();
  expect(await book.state()).toEqual(shifted);
  await book.undo();
  expect((await book.state()).scenes).toEqual(before.scenes.slice(0, 1));
});

it('删尾直接恢复起点快照；旧书没有快照时重放保留的前缀', async () => {
  const make = vi.fn(async () => fake(makeExtract(before.facts[0]!.text)));
  await truncateScenes(book, make, target(before.scenes[2]!), target(before.scenes[2]!));
  expect(make).not.toHaveBeenCalled();
  expect((await book.state()).facts).toEqual(before.facts.slice(0, 2));
  await rm(book.historyPath(2));
  await rm(book.historyPath(1));
  await truncateScenes(book, make, target(before.scenes[1]!), target(before.scenes[1]!));
  expect(make).toHaveBeenCalledOnce();
  expect((await book.state()).scenes).toEqual(before.scenes.slice(0, 1));
  await book.undo();
  expect((await book.state()).scenes).toEqual([]);
});

it('同一场号上另一版稿子的快照不能恢复，改从更早的有效快照开始', async () => {
  const path = book.historyPath(3);
  const other: State = JSON.parse(await readFile(path, 'utf8'));
  other.scenes[1]!.summary = '她把相机送到了钟表店。';
  other.facts[1]!.text = '相机留在钟表店';
  await writeFile(path, JSON.stringify(other));
  const progress = vi.fn();
  const last = target(before.scenes[2]!);
  await truncateScenes(book, async () => fake(makeExtract(oldLine.trim())), last, last, progress);
  expect(progress.mock.calls).toEqual([[2, 2]]);
  expect((await book.state()).facts).toEqual(before.facts.slice(0, 2));
});

it('版本、范围或原文有误时拒绝操作；重建中模型出错不改原书', async () => {
  const make = vi.fn(async () => fake());
  const t = target(before.scenes[1]!);
  await expect(editParagraph(book, make, { ...t, index: 99 }, p)).rejects.toMatchObject({ status: 404 });
  await expect(editParagraph(book, make, { ...t, revision: 'old' }, p)).rejects.toMatchObject({ status: 409 });
  await expect(editParagraph(book, make, t, { ...p, original: '过期的文字' })).rejects.toMatchObject({ status: 409 });
  await expect(editParagraph(book, make, t, { ...p, start: p.start + 1 })).rejects.toMatchObject({ status: 400 });
  await expect(editParagraph(book, make, t, { ...p, end: raw.length, original: raw.slice(p.start) })).rejects.toMatchObject({ status: 400 });
  await expect(truncateScenes(book, make, t, t)).rejects.toMatchObject({ status: 409 });
  await expect(removeScene(book, make, t, t)).rejects.toMatchObject({ status: 409 });
  expect(make).not.toHaveBeenCalled();
  const snapshot = await readFile(book.historyPath(3), 'utf8');
  const llm = fake(makeExtract(newLine.trim()), 'bad JSON', 'bad JSON', 'bad JSON');
  await expect(editParagraph(book, async () => llm, t, p)).rejects.toThrow();
  expect(await book.sceneText(2)).toBe(raw);
  expect(await book.state()).toEqual(before);
  expect(await readFile(book.historyPath(3), 'utf8')).toBe(snapshot);
});
