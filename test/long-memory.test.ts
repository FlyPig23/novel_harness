import { readFile, writeFile } from 'node:fs/promises';
import { afterEach, expect, it } from 'vitest';
import { LIMITS } from '../src/context.js';
import { sceneContentHash, sceneRevision, type Origin } from '../src/book.js';
import { writeNextScene } from '../src/pipeline.js';
import { chunkParagraphs, Memory } from '../src/retrieve.js';
import { askBook } from '../src/session.js';
import { replacedFacts } from '../src/world.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';
import { longBook } from './helpers/longbook.js';
import { dreamVisit, movedBook, movedQuery, moves, twinBook, twins, visitBook, visitQuery, visits } from './helpers/twins.js';

afterEach(cleanup);

it('把明确不知情与缺失资料分开，提示只给对应角色和问题，过期记录不算', async () => {
  const book = await longBook(await tempDir(), 12, []);
  const state = await book.state();
  state.characters.find((c) => c.name === '林晚')!.aliases = ['小晚'];
  const text = '林晚还不知道船库的开门口令。';
  const first = state.scenes[0]!;
  const raw = text + '\n' + await book.sceneText(1);
  await writeFile(book.scenePath(1), raw);
  first.chars = raw.trim().length;
  first.contentHash = sceneContentHash(raw);
  const origin = { scene: 1, revision: sceneRevision(first), start: 0, end: text.length };
  state.facts.unshift({ scene: 1, text, evidence: text, origin, kind: 'unaware', holder: '林晚' });
  await writeFile(book.statePath, JSON.stringify(state));
  const question = '林晚知道怎么打开船库吗？她是怎么知道的？';
  const note = '先回答人物当时知道什么';
  const llm = fake('甲', '乙', '丙', '丁', '戊', '己');
  for (const q of [question, '小晚听清开门口令了吗？', '周叙知道船库口令吗？', '林晚知道开船时间吗？', '林晚在哪个船库？']) {
    await askBook(book, llm, q);
  }
  first.revision = '新稿';
  await writeFile(book.statePath, JSON.stringify(state));
  await askBook(book, llm, question);
  expect(llm.calls.map((c) => c.prompt.includes(note))).toEqual([true, true, false, false, false, false]);
  expect(llm.calls[0]!.prompt).toContain('林晚 · 不知情');
  expect(llm.calls.at(-1)!.prompt).not.toContain('林晚 · 不知情');
});

it.each(visits)('同一次提问既要找回最新住址，也要区分现实到访和梦境 $id', async (visit) => {
  const book = await visitBook(await tempDir(), visit);
  const llm = fake('答复。', '另一问。');
  await askBook(book, llm, visitQuery);
  await askBook(book, llm, '林晚知道船库口令吗？');
  expect(llm.calls.map((c) => c.step)).toEqual(['ask', 'ask']);
  expect(llm.calls[1]!.prompt).not.toContain('这条线索只能证明');
  const prompt = llm.calls[0]!.prompt;
  const passages = prompt.split('【较早场次里相关的原文】')[1]!.split('【')[0]!.trim();
  const facts = prompt.split('【已经确立的事实】')[1]!.split('【')[0]!.trim();
  expect(passages.length).toBeLessThanOrEqual(LIMITS.passages);
  expect(facts.length).toBeLessThanOrEqual(LIMITS.facts);
  expect(facts).toContain(moves[2].text);
  expect(facts).not.toContain(dreamVisit);
  expect(passages).toContain(dreamVisit);
  expect(passages).toContain(moves[2].text);
  expect(prompt).toContain('“她在现实中去过琉璃街九号吗？”的这条线索只能证明做过这个梦');
  expect(prompt).not.toContain('住在哪里？”的这条线索');
  for (const v of visits) if (v.text) expect(passages.includes(v.text)).toBe(visit.id === v.id);
}, 15_000);

it.each(['镇卫生院为什么断药？', '洪水冲断了桥柱，后来怎样了？'])('从“%s”沿原文跨场找全因果，不挤掉最近的变化', async (direction) => {
  const book = await longBook(await tempDir(), 200, []);
  const state = await book.state();
  const chain = ['洪水冲断了桥柱', '镇上唯一的公路桥因此封闭了', '送药的卡车因此原路返回', '镇卫生院因此断药'];
  let previous: Origin | undefined;
  for (const meta of state.scenes) {
    const i = meta.index;
    // 第四场也原样提到过断药，但不是前一场那份引文。不能把它和送药车直接接起来。
    const cause = chain[i - 1] ?? '剧院第' + i + '扇窗被砸碎';
    const effect = chain[i] ?? (i === 4 ? '诊所因此停诊' : '管理员因此换了一块玻璃');
    const at = { scene: i, revision: sceneRevision(meta) };
    const causeAt: Origin = i === 2 || i === 3 ? previous! : { ...at, start: 0, end: cause.length };
    const prefix = causeAt.scene === i ? cause + '，' : '';
    const effectAt: Origin = { ...at, start: prefix.length, end: prefix.length + effect.length };
    const text = prefix + effect + '。\n' + await book.sceneText(i);
    await writeFile(book.scenePath(i), text);
    meta.changes = [{ cause, effect, causeAt, effectAt }];
    meta.contentHash = sceneContentHash(text);
    meta.chars = text.trimEnd().length;
    previous = effectAt;
  }
  await writeFile(book.statePath, JSON.stringify(state));
  const llm = fake('收到。', { goal: direction, beats: ['查清当日情况', '找到目击者'], characters: [],
    newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '天亮了。' }, await readFile('test/fixtures/clean.txt', 'utf8'),
    { checks: [] }, { characters: [], newHooks: [], resolvedHooks: [], summary: '夜深了。', facts: [], relations: [] });
  await askBook(book, llm, direction);
  await writeNextScene(book, llm, { direction, sceneChars: 500 });
  for (const step of ['ask', 'plan', 'write-1']) {
    const prompt = llm.calls.find((c) => c.step === step)!.prompt;
    if (step === 'ask') expect(prompt).not.toContain('本题仅输出 JSON');
    const lines = prompt.split('【已发生的因果和已解悬念】')[1]!.split('【')[0]!.trim();
    expect(lines.length).toBeLessThanOrEqual(LIMITS.outcomes);
    expect(lines, step).toContain('第1场：' + chain[0] + ' → ' + chain[1]);
    expect(lines, step).toContain('第1场：' + chain[1] + ' → 第2场：' + chain[2]);
    expect(lines, step).toContain('第2场：' + chain[2] + ' → 第3场：' + chain[3]);
    expect(lines, step).toContain('第200场');
  }
  state.scenes[1]!.revision = '另一版';
  const mem = await Memory.load(book, state);
  for (const index of [mem.outcomes, mem.priorChanges]) {
    expect(index.items.some((c) => c.key === 'C2-0' || c.key === 'C3-0')).toBe(false);
  }
}, 15_000);

it('已被推翻、修订过期、多个解释共用出处的历史都不能挂到新地址上', async () => {
  const book = await movedBook(await tempDir());
  const state = await book.state();
  const initial = state.facts.find((v) => v.text === moves[0].text)!;
  const mid = state.facts.find((v) => v.text === moves[1].text)!;
  const last = state.facts.findIndex((v) => v.text === moves[2].text);
  expect(replacedFacts(state).get(last)).toEqual([mid, initial]);
  initial.until!.reason = 'retracted';
  expect(replacedFacts(state).get(last)).toEqual([mid]);
  initial.until!.reason = 'replaced';
  initial.until!.revision = '另一版';
  expect(replacedFacts(state).get(last)).toEqual([mid]);
  initial.until!.revision = mid.origin!.revision;
  state.facts.push({ ...mid, text: '同一句的另一条记录', until: undefined });
  expect(replacedFacts(state).get(last)).toEqual([mid]);
  state.scenes[moves[1].scene - 1]!.revision = '新稿';
  expect(replacedFacts(state).get(last)).toBeUndefined();
});

it('只提最初的旧地址，问答、规划和写作都能追到两次搬家后的最新住址', async () => {
  const book = await movedBook(await tempDir());
  const clean = await readFile('test/fixtures/clean.txt', 'utf8');
  const llm = fake('收到。', { goal: movedQuery, beats: [movedQuery, '邻居指了指对面'], characters: [],
    newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '邻居关上门。' }, clean, { checks: [] },
    { characters: [], newHooks: [], resolvedHooks: [], summary: '夜深了。', facts: [], relations: [] });
  await askBook(book, llm, movedQuery);
  await writeNextScene(book, llm, { direction: movedQuery, sceneChars: 500 });
  for (const step of ['ask', 'plan', 'write-1']) {
    const prompt = llm.calls.find((c) => c.step === step)!.prompt;
    const passages = prompt.split(/【较早场次里相关的原文[^】]*】/)[1]!.split('【')[0]!.trim();
    expect(passages.length).toBeLessThanOrEqual(LIMITS.passages);
    expect(passages, step).toContain(moves[2].text);
    const facts = prompt.split('【已经确立的事实】')[1]!.split('【')[0]!;
    expect(facts, step).toContain(moves[2].text);
    expect(facts).not.toContain(moves[0].text);
    expect(facts).not.toContain(moves[1].text);
  }
}, 15_000);

it.each(twins)('第 200 场后的问答、规划和正文都能分清两版前情 $id', async (test) => {
  const clean = await readFile('test/fixtures/clean.txt', 'utf8');
  for (const version of [0, 1] as const) {
    const book = await twinBook(await tempDir(), test, version);
    const blocks = chunkParagraphs(await book.sceneText(test.scene));
    expect(blocks[0]).toContain(test.first);
    expect(blocks[0]).not.toContain(test.variants[version]);
    expect(blocks[1]).toContain(test.variants[version]);
    const llm = fake('收到。', { goal: test.direction, beats: [test.direction, '她停下来想了想'], characters: ['林晚'],
      newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '窗外的雨停了。' }, clean, { checks: [] },
      { characters: [], newHooks: [], resolvedHooks: [], summary: '林晚合上日记。', facts: [], relations: [] });
    await askBook(book, llm, test.question);
    await writeNextScene(book, llm, { direction: test.direction, sceneChars: 500 });
    for (const step of ['ask', 'plan', 'write-1']) {
      const prompt = llm.calls.find((c) => c.step === step)!.prompt;
      const passages = prompt.split(/【较早场次里相关的原文[^】]*】/)[1]!.split('【')[0]!.trim();
      expect(passages.length).toBeLessThanOrEqual(LIMITS.passages);
      expect(passages).toContain(test.first);
      expect(passages).toContain(test.variants[version]);
      expect(prompt).not.toContain(test.variants[1 - version]);
    }
  }
}, 15_000);
