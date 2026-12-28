import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { describe, expect, it } from 'vitest';
import { LIMITS } from '../src/context.js';
import { Llm } from '../src/llm.js';
import { writeNextScene } from '../src/pipeline.js';
import { Index, Memory, buildQuery, chunkParagraphs, nameBigrams, pick, recentStart, type Candidate } from '../src/retrieve.js';
import { tailParagraphs } from '../src/text.js';
import { askBook } from '../src/session.js';
import { NEEDLES, longBook } from './helpers/longbook.js';

const clean = await readFile(new URL('./fixtures/clean.txt', import.meta.url), 'utf8');
const json = (x: unknown) => JSON.stringify(x);

function fake(responses: string[]): Llm {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}

const cand = (i: number, text: string): Candidate => ({ key: `F${i}`, line: `- ${text}`, text, order: i });

describe('作者原词、事实出处和紧接的原文', () => {
  const clue = '青瓷耳坠藏在阁楼横梁的裂缝里。';
  const turn = '她醒来时，才发现那只是一场梦。';
  const question = '青瓷耳坠藏在哪里？';
  const padding = '河面上浮着金色的波纹。'.repeat(10);
  const make = async () => {
    const book = await longBook(await mkdtemp(join(tmpdir(), 'nh-clue-')), 40);
    await writeFile(book.scenePath(7), [clue + padding, turn + padding].join('\n'), 'utf8');
    return book;
  };

  it('只标注和旧证据相交的块，同场其他段落、同文的另一处和检索权重不变', async () => {
    const book = await make();
    const state = await book.state();
    const raw = clue + padding + '\r\n  ' + clue + padding;
    await writeFile(book.scenePath(7), raw);
    const at = (scene: number, start: number, evidence: string) => {
      const meta = state.scenes[scene - 1]!;
      return { scene, revision: meta.revision ?? meta.createdAt, start, end: start + evidence.length };
    };
    const old = { text: clue, scene: 7, evidence: clue, origin: at(7, raw.lastIndexOf(clue), clue) };
    const correction = '耳坠已经移交警方。';
    await writeFile(book.scenePath(28), correction);
    const until = { ...at(28, 0, correction), evidence: correction, reason: 'replaced' as const };
    state.facts.push({ ...old, until });
    const passages = async () => (await Memory.load(book, state, { passages: true })).passages.items.filter((p) => p.key.startsWith('P7-'));
    const [a, b] = await passages();
    expect(a!.line).not.toContain('已变更');
    expect(b!.line).toContain('第28场已变更');
    expect(a!.text).toBe(b!.text);
    until.revision = '已经撤回的修订';
    expect((await passages()).some((p) => p.line.includes('已变更'))).toBe(false);
  });

  it('未被提取的细节和后文转折都进入问答、规划与写作，仍然使用原来的预算', async () => {
    const book = await make();
    const plan = { goal: question, beats: [question], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '天亮了' };
    const llm = fake(['她做了一个梦。', json(plan), clean, json({ checks: [] }),
      json({ summary: '她收好东西。', characters: [], newHooks: [], resolvedHooks: [], facts: [] })]);
    await askBook(book, llm, question);
    await writeNextScene(book, llm, { direction: question, sceneChars: 500 });
    for (const step of ['ask', 'plan', 'write-1']) {
      const prompt = llm.calls.find((c) => c.step === step)!.prompt;
      const block = prompt.split(/【较早场次里相关的原文[^】]*】\s*/)[1]!.split('【')[0]!.trim();
      expect(block).toContain(clue);
      expect(block).toContain(turn);
      expect(block.length).toBeLessThanOrEqual(LIMITS.passages);
    }
  });

  it('关闭检索时，作者原词不会让原文重新出现', async () => {
    const book = await make();
    await writeFile(book.configPath, JSON.stringify({ ...(await book.config()), retrieval: false }));
    const llm = fake(['资料里没有。']);
    await askBook(book, llm, question);
    expect(llm.calls[0]!.prompt).not.toContain(clue);
    expect(llm.calls[0]!.prompt).not.toContain(turn);
  });

  it('事实只关联同场的唯一出处，未选中、已展示、引文歧义时不强行补入', async () => {
    const book = await make();
    const s = await book.state();
    const key = 'F' + s.facts.length;
    s.facts.push({ scene: 7, text: '花纹首饰藏在高处', evidence: clue });
    const picked = [{ key, why: 'relevant' as const }];
    await writeFile(book.scenePath(17), clue);
    const mem = await Memory.load(book, s, { passages: true });
    expect(mem.passageHints('花纹首饰', [])).toEqual([]);
    expect(mem.passageHints('花纹首饰', picked)).toMatchObject([{ key: 'P7-1', why: 'evidence' }]);
    const hidden = await Memory.load(book, s, { passages: true, skipText: clue + padding });
    expect(hidden.passageHints('花纹首饰', picked)).toEqual([]);
    await writeFile(book.scenePath(7), [clue + padding, clue + padding].join('\n'));
    const ambiguous = await Memory.load(book, s, { passages: true });
    expect(ambiguous.passageHints('花纹首饰', picked)).toEqual([]);
  });

  it('相邻块不能挤掉已选的原文，不能补到下一场', () => {
    const index = new Index(['P1-1', 'P1-2', 'P2-1'].map((key, order) =>
      ({ key, line: '等长原文', text: '等长原文', order })));
    const a = { key: 'P1-1', why: 'literal' as const };
    const b = { key: 'P2-1', why: 'evidence' as const };
    expect(pick(index, { max: 10, fill: false, passageHints: [a, b] }).picks.map((p) => p.key)).toEqual(['P2-1', 'P1-1']);
    expect(pick(index, { max: 80, fill: false, passageHints: [b] }).picks).toEqual([{ ...b, recovered: true }]);
  });

  it('无引文的旧卡只回查已选且在原场唯一出现的全文，不给卡片补写证据', async () => {
    const book = await make();
    const state = await book.state();
    const key = 'F' + state.facts.length;
    const fact = { scene: 7, text: clue.slice(0, -1) };
    state.facts.push(fact);
    const chosen = [{ key, why: 'relevant' as const }];
    const read = async () => Memory.load(book, state, { passages: true });
    const initial = await read();
    expect(initial.passageHints(question, [])!.some((h) => h.why === 'legacy')).toBe(false);
    const hints = initial.passageHints(question, chosen)!;
    expect(hints).toContainEqual(expect.objectContaining({ key: 'P7-1', why: 'legacy' }));
    expect(state.facts.at(-1)).toEqual({ scene: 7, text: clue.slice(0, -1) });
    await writeFile(book.scenePath(17), clue);
    for (const text of [clue + padding + '\n' + clue, '青瓷耳坠就在她手边。']) {
      await writeFile(book.scenePath(7), text);
      expect((await read()).passageHints(question, chosen)!.some((h) => h.why === 'legacy')).toBe(false);
    }
    await writeFile(book.scenePath(7), clue);
    state.facts.at(-1)!.evidence = '旧引文已经被删掉了。';
    expect((await read()).passageHints(question, chosen)!.some((h) => h.why === 'legacy')).toBe(false);
  });

  it('旧卡不能挤掉明确出处的后一句，单独回查旧卡时也带上后一句', () => {
    const idx = new Index(['P1-1', 'P1-2', 'P2-1', 'P2-2'].map((key, order) =>
      ({ key, line: '等长原文', text: '等长原文', order })));
    const a = { key: 'P1-1', why: 'evidence' as const };
    const b = { key: 'P2-1', why: 'legacy' as const };
    expect(pick(idx, { max: 10, fill: false, passageHints: [a, b] }).picks.map((p) => p.key)).toEqual(['P1-2', 'P1-1']);
    expect(pick(idx, { max: 10, fill: false, passageHints: [b] }).picks.map((p) => p.key)).toEqual(['P2-2', 'P2-1']);
  });

  it('引文跨段落、换行或同场多次出现时按修订和区间定位，两块放不下就不单独拿前半句', async () => {
    const book = await make();
    const state = await book.state();
    const meta = state.scenes[6]!;
    const first = '那串地名是他最后说的话。';
    const second = '林晚并没有听清。';
    const evidence = first + '\r\n  ' + second;
    const raw = '  ' + padding + evidence + padding + '\n' + padding + evidence + padding;
    await writeFile(book.scenePath(7), raw);
    const start = raw.lastIndexOf(evidence);
    const origin = { scene: 7, revision: meta.revision ?? meta.createdAt, start, end: start + evidence.length };
    const key = 'F' + state.facts.length;
    const f = { text: '林晚没有听清遗言', scene: 7, evidence, origin };
    state.facts.push(f);
    const mem = await Memory.load(book, state, { passages: true });
    const pinned = [{ key, why: 'pinned' as const }];
    const hints = mem.passageHints('', pinned)!;
    expect(hints.map((h) => h.key)).toEqual(['P7-3', 'P7-4']);
    expect(pick(mem.passages, { max: 200, passageHints: hints, fill: false }).lines).toEqual([]);
    expect(pick(mem.passages, { max: 500, passageHints: hints, fill: false }).lines).toHaveLength(2);
    f.origin.revision = '已经删掉的修订';
    const stale = await Memory.load(book, state, { passages: true });
    expect(stale.passageHints('', pinned)).toEqual([]);
    expect(stale.facts.items.some((v) => v.key === key)).toBe(false);
    expect(stale.previousFacts.items.some((v) => v.key === key)).toBe(false);
  });

  it('点名人物并命中少见的字才从旧事实补一段，分不出是哪条时不猜', async () => {
    const book = await make();
    const s = await book.state();
    const fact = '沈姨养了两只鹦鹉';
    const quote = fact + '，就放在窗边。';
    await writeFile(book.scenePath(7), quote + padding);
    s.facts.push({ scene: 7, text: fact, evidence: quote });
    const get = async () => Memory.load(book, s, { passages: true });
    const mem = await get();
    expect(mem.passageHints('沈姨的小鹦哥', [])).toMatchObject([{ key: 'P7-1', why: 'evidence' }]);
    expect(mem.passageHints('周叙的小鹦哥', [])).toEqual([]);
    expect(mem.passageHints('沈姨', [])).toEqual([]);
    s.facts.push({ scene: 8, text: '沈姨喜欢牡丹鹦鹉', evidence: '沈姨喜欢牡丹鹦鹉' });
    expect((await get()).passageHints('沈姨的小鹦哥', [])).toEqual([]);
  });

  it('同一物件留下多条记录时，单个少见的特征字也能找到相关的一条', async () => {
    const book = await make();
    const s = await book.state();
    const first = '怀炉底部有一道焊痕';
    const second = '怀炉是十年前从山里带回来的';
    await writeFile(book.scenePath(7), first + '。' + padding);
    await writeFile(book.scenePath(8), second + '。' + padding);
    s.facts.push({ scene: 7, text: first, evidence: first }, { scene: 8, text: second, evidence: second });
    const mem = await Memory.load(book, s, { passages: true });
    expect(mem.passageHints('给怀炉补焊', [])).toMatchObject([{ key: 'P7-1', why: 'evidence' }]);
    expect(mem.passageHints('给铜壶补焊', [])).toEqual([]);
  });
});

describe('按出处追查剧情', () => {
  const event = (scene: number, text: string, start = 0, revision = 'r1') =>
    ({ text, at: { scene, revision, start, end: start + text.length } });
  const row = (key: string, a: ReturnType<typeof event>, b: ReturnType<typeof event>): Candidate => ({
    key, order: b.at.scene, text: a.text + b.text, line: key,
    change: { causeAt: a.at, cause: a.text, effectAt: b.at, effect: b.text },
  });
  const flood = event(1, '河水漫过堤坝');
  const close = event(2, '大桥封闭');
  const turn = event(3, '货车掉头');
  const stop = event(4, '诊所停诊');
  const ask = (text: string, items: Candidate[], max = 220) => pick(new Index(items), {
    max, query: buildQuery([{ text, weight: 1 }]), followChanges: true, fill: false, display: 'oldest',
  });
  it('同一词、同一场、同一位置或同一修订都不能单独串起两条因果', () => {
    const events = [event(2, close.text, 1), event(2, '隧道封闭'), event(1, close.text), event(2, close.text, 0, 'r2')];
    for (const other of events) expect(ask('停诊', [
      row('A', flood, other), row('B', close, turn), row('C', turn, stop),
    ]).lines).toEqual(['B', 'C']);
  });
  it('沿因果方向追，不把有共同原因的其他事件也带进来', () => {
    const rows = [row('C', turn, stop), row('B', close, turn), row('A', flood, close),
      row('D', close, event(5, '大巴车绕路'))];
    const back = ask('停诊', rows);
    expect(back.lines).toEqual(['A', 'B', 'C']);
    expect(back.picks.map((p) => p.why)).toEqual(['cause', 'cause', 'relevant']);
    const forward = ask('河水', rows);
    expect(forward.lines).toEqual(['A', 'B', 'C', 'D']);
    expect(forward.picks.map((p) => p.why)).toEqual(['relevant', 'effect', 'effect', 'effect']);
    expect(ask('', rows).picks).toEqual([]);
  });
  it('中间一环太长时不跨过去，同一条链最多补四条', () => {
    expect(ask('停诊', [row('A', flood, close), row('B'.repeat(30), close, turn), row('C', turn, stop)], 18).lines).toEqual(['C']);
    const chain = [flood, ...Array.from({ length: 50 }, (_, i) => event(i + 2, '后果' + i))];
    const links = chain.slice(1).map((b, i) => row(String(i), chain[i]!, b));
    expect(ask('河水', links).lines).toEqual(['0', '1', '2', '3', '4']);
  });
});

describe('pick：在字数上限内挑选', () => {
  const items = Array.from({ length: 40 }, (_, i) => cand(i, `第${i}条普通的事情发生在码头`));
  items[2] = cand(2, '林晓左手腕上有一道月牙形的疤');
  const index = new Index(items);

  it('不给查询时，和以前一样：从新到旧放到满为止', () => {
    const r = pick(index, { max: 100, newestShare: 0.3 });
    const keys = r.picks.map((p) => p.key);
    expect(keys[0]).toBe('F39');
    expect(keys).not.toContain('F2');
    expect(r.lines.join('\n').length).toBeLessThanOrEqual(100);
  });

  it('给了查询：最新的几条照样在，和查询有关的旧条目被找回来，并标明原因', () => {
    const r = pick(index, { max: 100, newestShare: 0.3, query: buildQuery([{ text: '妹妹手腕上的疤', weight: 1 }]) });
    const scar = r.picks.find((p) => p.key === 'F2');
    expect(scar).toMatchObject({ why: 'relevant', recovered: true });
    expect(scar!.terms).toContain('手腕');
    expect(r.picks.map((p) => p.key)).toContain('F39');
    expect(r.lines.join('\n').length).toBeLessThanOrEqual(100);
  });

  it('只沾上常见片段的不算有关', () => {
    // 除了第 2 条，每条都有“码头”；只靠“码头”沾边的分数太低，不该被当成有关的放进来
    const r = pick(index, { max: 400, query: buildQuery([{ text: '在码头想起妹妹手腕上的疤', weight: 1 }]), fill: false, minRelative: 0.35 });
    expect(r.picks.map((p) => p.key)).toEqual(['F2']);
  });

  it('必须有的排最前，规划时可以另外放最早的几条', () => {
    const r = pick(index, { max: 200, pinned: ['F10'], newestShare: 0.3, oldest: 2 });
    expect(r.picks[0]).toMatchObject({ key: 'F10', why: 'pinned' });
    expect(r.picks.filter((p) => p.why === 'oldest').map((p) => p.key).sort()).toEqual(['F0', 'F1']);
  });
});

describe('原文切块', () => {
  it('短段落拼在一起，块的长度在 100–200 字左右', () => {
    const chunks = chunkParagraphs(clean);
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks.slice(0, -1)) expect(c.length).toBeGreaterThanOrEqual(100);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(200);
  });

  it('每一块都不超过 200 字，原文一个字不丢：很长的一段在句末切开，结尾的短句不会被截掉', () => {
    const long = '她沿着码头一直走，走到尽头的灯塔下面才停住。'.repeat(14);                       // 一段 300 多字
    const tail = '她把那枚铜纽扣缝进了妹妹的红色雨靴。';
    const text = [long, '雨下了一整夜，街上一个人也没有，只有路灯还亮着。'.repeat(8).slice(0, 195), tail].join('\n');
    const chunks = chunkParagraphs(text);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(200);
    expect(chunks.join('').replace(/\n/g, '')).toBe(text.replace(/\n/g, ''));
    expect(chunks.some((c) => c.includes(tail))).toBe(true);
  });
});

describe('含虚字的名字', () => {
  it('“陈有才”“林一”切不出片段时找不回来；名字里的片段照样算以后能找回来', () => {
    const items = [cand(0, '码头的仓库在去年冬天失过火'), cand(1, '陈有才欠了许医生三万块钱'), cand(2, '林一把钥匙藏在灯塔的台阶下面')];
    const q = (text: string, keep?: Set<string>) => new Index(items, keep).score(buildQuery([{ text, weight: 1 }], keep)).map((x) => x.score > 0);
    expect(q('陈有才来了')).toEqual([false, false, false]);
    const keep = nameBigrams(['陈有才', '林一']);
    expect(q('陈有才来了', keep)).toEqual([false, true, false]);
    expect(q('林一来了', keep)).toEqual([false, false, true]);
  });

  it('写下一场时：方向里只有这个名字和旧事实对得上，也能把事实找回来', async () => {
    const book = await longBook(await mkdtemp(join(tmpdir(), 'nh-long-')), 60);
    const st = await book.state();
    st.characters.push({ name: '何不为', traits: '修表匠', status: '', firstScene: 2, lastScene: 2 });
    st.facts.splice(3, 0, { text: '何不为欠着一笔三年前的旧账', scene: 2 });
    await writeFile(book.statePath, JSON.stringify(st), 'utf8');
    const mem = await Memory.load(book, await book.state());
    const picked = pick(mem.facts, { max: LIMITS.facts, query: mem.query([{ text: '何不为来了', weight: 1 }]), newestShare: 0.35 });
    expect(picked.lines).toContain('- 何不为欠着一笔三年前的旧账');
  });
});

describe('最近的原文只截到一场的中间', () => {
  it('两场只有开头相同时，仍能找回前一场后半段独有的线索', async () => {
    const book = await longBook(await mkdtemp(join(tmpdir(), 'nh-long-')), 2);
    const opening = '他把账本摊在桌面上，从封皮翻到最后一页，逐行核对当年渡口每笔交割的记录。';
    const earlier = opening + '栖霞桥第三块青砖下藏着铜钥匙。';
    const recent = opening + '码头已经空了。';
    await writeFile(book.scenePath(1), earlier);
    await writeFile(book.scenePath(2), recent);
    const mem = await Memory.load(book, await book.state(), { passages: true, skipText: recent });
    expect(mem.passages.items.map((c) => c.text)).toEqual([earlier]);
  });

  it('那一场前半截的段落还能找回来，已经在最近原文里的段落不重复', async () => {
    const book = await longBook(await mkdtemp(join(tmpdir(), 'nh-long-')), 30);
    const state = await book.state();
    const from = recentStart(state, LIMITS.recent);
    // 在边界这一场的开头放一句别处没有的细节；事实里只记了“饼干盒”这个东西，没记埋在哪
    const detail = '老金把那只生锈的铁皮饼干盒埋在了灯塔后面的槐树下，谁也没有告诉。';
    const boundary = (await book.sceneText(from)).trim().split('\n');
    await writeFile(book.scenePath(from), [detail, ...boundary.slice(1)].join('\n') + '\n', 'utf8');
    state.facts.push({ text: '老金有一只生锈的铁皮饼干盒', scene: from });
    await writeFile(book.statePath, JSON.stringify(state), 'utf8');

    const recent = tailParagraphs(await book.recentText(state, LIMITS.recent * 2), LIMITS.recent);
    expect(recent.includes(detail)).toBe(false);                        // 边界这一场的开头不在最近的原文里
    const mem = await Memory.load(book, state, { passages: true, skipText: recent });
    expect(mem.passages.items.some((c) => c.key.startsWith(`P${from}-`) && c.text.includes(detail))).toBe(true);
    // 完全落在最近原文里的段落不再重复放
    const lastScene = state.scenes.at(-1)!.index;
    expect(mem.passages.items.some((c) => c.key.startsWith(`P${lastScene}-`))).toBe(false);

    // 写下一场时：方向说的就是那一段的事，写作提示词的“较早原文”里要有它
    const lead = '林晚想起老金那只生锈的铁皮饼干盒';
    const plan = json({ goal: lead, beats: [lead, '她关了灯'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她关了灯' });
    const extract = json({ summary: '林晚想起旧事。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
    const llm = fake([plan, clean, json({ checks: [] }), extract]);
    await writeNextScene(book, llm, { direction: lead, sceneChars: 500 });
    const write = llm.calls.find((c) => c.step === 'write-1')!.prompt;
    const earlier = write.slice(write.indexOf('【较早场次里相关的原文'), write.lastIndexOf('【最近的原文】'));
    expect(earlier).toContain(`第 ${from} 场：${detail}`);
    // 规划也看得到：饼干盒埋在哪只在原文里，没记成事实；规划看不到就会自己编一个地方，写作再照着写错
    const planned = llm.calls.find((c) => c.step === 'plan')!.prompt;
    expect(planned.slice(planned.indexOf('【较早场次里相关的原文（细节以这里为准）】'), planned.lastIndexOf('【最近的原文】'))).toContain(`第 ${from} 场：${detail}`);
  });
});

describe('长篇：前面埋下的细节，写到第 200 场还能找回来', () => {
  const needle = NEEDLES[0]!;   // 第 3 场：林晓左手腕上有一道月牙形的疤

  it('最近的原文已经有的场次，不再作为“相关原文”重复放进去', async () => {
    const book = await longBook(await mkdtemp(join(tmpdir(), 'nh-long-')), 30);
    const state = await book.state();
    const from = recentStart(state, LIMITS.recent);
    const mem = await Memory.load(book, state, { passages: true, passagesBefore: from });
    expect(from).toBeGreaterThan(20);
    expect(mem.passages.items.every((c) => Number(c.key.slice(1).split('-')[0]) < from)).toBe(true);
  });

  it('规划、写作和一致性检查的提示词里都有第 3 场埋下的事实和原文', async () => {
    const book = await longBook(await mkdtemp(join(tmpdir(), 'nh-long-')), 200);
    const plan = json({ goal: needle.lexical, beats: [needle.lexical, '她把照片收进抽屉'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她关了灯' });
    const extract = json({ summary: '林晚翻看照片。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
    const llm = fake([plan, clean, json({ checks: [] }), extract]);
    const events: string[] = [];
    const report = await writeNextScene(book, llm, {
      direction: needle.lexical, sceneChars: 500, onEvent: (e) => { if (e.type === 'step') events.push(e.text); },
    });
    const prompt = (step: string) => llm.calls.find((c) => c.step === step)!.prompt;
    expect(prompt('plan')).toContain(needle.fact);
    expect(prompt('plan')).toContain(needle.passage);
    expect(prompt('write-1')).toContain(needle.fact);
    expect(prompt('write-1')).toContain(needle.passage);
    expect(events.some((t) => t.startsWith('从前文找回：'))).toBe(true);

    // 运行记录里写明是检索找回来的，以及命中了哪些片段
    const trace = JSON.parse(await readFile(join(report.runDir, 'context.json'), 'utf8'));
    const facts = trace.write.find((s: { name: string }) => s.name === 'facts');
    const hit = facts.picks.find((p: { key: string }) => p.key === 'F7');   // 第 3 场的第 2 条事实
    expect(hit).toMatchObject({ why: 'relevant', recovered: true });
    // 单次输入仍然在上限以内（上限的算法见 context.ts 的 promptCap）
    for (const c of llm.calls) expect(c.prompt.length).toBeLessThan(13000);
  });

  it('关掉检索：和以前一样只按新旧挑，第 3 场的事实和原文都进不来', async () => {
    const book = await longBook(await mkdtemp(join(tmpdir(), 'nh-long-')), 200);
    const cfg = JSON.parse(await readFile(book.configPath, 'utf8'));
    await writeFile(book.configPath, JSON.stringify({ ...cfg, retrieval: false }), 'utf8');
    const plan = json({ goal: needle.lexical, beats: [needle.lexical], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她关了灯' });
    const extract = json({ summary: '林晚翻看照片。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
    const llm = fake([plan, clean, json({ checks: [] }), extract]);
    const events: string[] = [];
    await writeNextScene(book, llm, { direction: needle.lexical, sceneChars: 500, onEvent: (e) => { if (e.type === 'step') events.push(e.text); } });
    for (const c of llm.calls) {
      expect(c.prompt).not.toContain(needle.fact);
      expect(c.prompt).not.toContain(needle.passage);
    }
    expect(events.some((t) => t.startsWith('从前文找回：'))).toBe(false);
  });

  it('提取时能看到被这一场回答的老悬念，才能标成已解决', async () => {
    const book = await longBook(await mkdtemp(join(tmpdir(), 'nh-long-')), 200);
    const state = await book.state();
    state.hooks.push({ id: `H${state.nextHookId++}`, text: '灯塔守夜人老周去了哪里', status: 'open', opened: 4 });
    await book.commit((await book.sceneText(200)).trim(), state);
    const scene = clean.replace('她转身回到客厅。', '她转身回到客厅。她终于知道灯塔守夜人老周去了哪里。核对完船票，老周确实去了厦门。');
    const plan = json({ goal: '林晚回想往事', beats: ['翻看照片'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她关了灯' });
    const extract = json({ summary: '林晚想起老周的去向。', characters: [], newHooks: [], resolvedHooks: [], facts: [],
      hookUpdates: [{ id: 'H' + (state.nextHookId - 1), kind: 'answer', part: 1, text: '厦门', evidence: '老周确实去了厦门' }] });
    const review = json({ checks: [{ key: 'H0', verdict: 'confirmed', answer: '厦门', missing: '', evidence: '老周确实去了厦门' }] });
    const llm = fake([plan, scene, json({ checks: [] }), extract, review]);
    await writeNextScene(book, llm, { sceneChars: 500 });
    expect(llm.calls.find((c) => c.step === 'extract')!.prompt).toContain('灯塔守夜人老周去了哪里');
    expect((await book.state()).hooks.find((h) => h.text === '灯塔守夜人老周去了哪里')!.status).toBe('resolved');
  });

  it('提问时也按问题去找', async () => {
    const book = await longBook(await mkdtemp(join(tmpdir(), 'nh-long-')), 200);
    const llm = fake(['第 3 场写过：左手腕上有一道月牙形的疤。']);
    await askBook(book, llm, '林晓手腕上的疤是什么样的？');
    expect(llm.calls[0]!.prompt).toContain(needle.fact);
    // 事实带着是第几场确立的：提示词要求回答时注明场次
    expect(llm.calls[0]!.prompt).toContain(`- ${needle.fact}（第 ${needle.scene} 场）`);
  });
});
