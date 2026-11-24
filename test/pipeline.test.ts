import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { beforeEach, describe, expect, it } from 'vitest';
import { Book, type Config, type State } from '../src/book.js';
import { CHECK_RULES, promptCap } from '../src/context.js';
import { Llm } from '../src/llm.js';
import { applyExtract, sanitizePlan, writeNextScene, type Extract, type Plan } from '../src/pipeline.js';

const opening = await readFile(new URL('./fixtures/opening.txt', import.meta.url), 'utf8');
const clean = await readFile(new URL('./fixtures/clean.txt', import.meta.url), 'utf8');
/** 在正常正文里埋两处矛盾：年数（开头说十二年），和十二年没联系的周叙 */
const wrongYears = clean.replace('思绪飘回了十二年前。', '思绪飘回了十年前。');
const wrongBoth = wrongYears.replace('她转身回到客厅。', '她转身回到客厅。周叙上周还来家里吃过饭，碗还没洗。');
const noIssues = JSON.stringify({ checks: [] });
const yearsIssue = { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头说失踪了十二年', verdict: '矛盾' };
const dinnerIssue = { fact: '也是她发誓这辈子不会再联系的人', evidence: '周叙上周还来家里吃过饭', reason: '发誓不再联系却上周来吃饭', verdict: '矛盾' };

function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}

const plan: Plan = {
  goal: '林晚在雨夜重新翻看妹妹的东西',
  beats: ['林晚放下电话走到窗边', '她翻出林晓的旧日记'],
  characters: ['林晚', '不存在的人'],
  newCharacter: '',
  advanceHooks: ['H1', 'H99'],
  mustAvoid: ['不要重复电话里的对话'],
  ending: '她合上日记',
};

const extract: Extract = {
  summary: '林晚在雨夜翻出林晓的旧日记，第一页写着去灯塔找我。',
  characters: [
    { name: '林晚', status: '决定今晚不睡，重新回想十二年前的事', traits: '' },
    { name: '王大锤', status: '编出来的人物', traits: '路人' },
  ],
  newHooks: [
    { text: '日记第一页那行字是谁写的', evidence: '这行字究竟是何时写下的？又是谁写上去的？' },
    { text: '周叙其实是林晓的亲生父亲', evidence: '周叙承认自己是林晓的父亲' },
  ],
  resolvedHooks: ['H1', 'H42'],
  facts: [
    { text: '林晓失踪那年十五岁', evidence: '那年林晓十五岁' },
    { text: '林晓失踪那年十七岁', evidence: '那年林晓十五岁' },
  ],
};

async function seededBook(overrides: Partial<Config> = {}): Promise<Book> {
  const dir = await mkdtemp(join(tmpdir(), 'nh-'));
  const book = await Book.create(dir, '雨夜来信', overrides);
  const state: State = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [
      { name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 },
      { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 },
    ],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [{ text: '约定的日期是十月十七日', scene: 1 }],
    nextHookId: 2,
  };
  await book.commit(opening, state);
  return book;
}

describe('applyExtract：只记录正文里真的有的东西', () => {
  let state: State;
  beforeEach(async () => { state = await (await seededBook()).state(); });

  it('丢弃编出来的人物、悬念、事实和不存在的悬念编号', () => {
    const { next, rejected } = applyExtract(state, extract, clean, 2, 'generated');
    expect(next.characters.map((c) => c.name)).toEqual(['林晚', '周叙']);
    expect(next.characters[0]!.lastScene).toBe(2);
    expect(next.hooks.map((h) => h.text)).toEqual(['照片是谁寄来的', '日记第一页那行字是谁写的']);
    expect(next.hooks[0]!.status).toBe('resolved');
    expect(next.facts.map((f) => f.text)).toEqual(['约定的日期是十月十七日', '林晓失踪那年十五岁']);
    expect(rejected.map((r) => r.text)).toEqual(['王大锤', '周叙其实是林晓的亲生父亲', 'H42', '林晓失踪那年十七岁']);
  });

  it('不修改传进来的旧状态', () => {
    applyExtract(state, extract, clean, 2, 'generated');
    expect(state.scenes).toHaveLength(1);
    expect(state.hooks[0]!.status).toBe('open');
  });
});

describe('sanitizePlan', () => {
  it('只保留已有人物和存在的悬念编号', async () => {
    const state = await (await seededBook()).state();
    const { plan: p, rejected } = sanitizePlan(plan, state);
    expect(p.characters).toEqual(['林晚']);
    expect(p.advanceHooks).toEqual(['H1']);
    expect(rejected).toHaveLength(2);
  });
});

describe('writeNextScene', () => {
  it('重复太多的版本会被重写，最后保存通过检查的那一版和核对过的状态', async () => {
    const book = await seededBook();
    const para = '她推开门，冷风灌进来，走廊尽头的灯一闪一闪，像是有人在远处眨眼。';
    const looped = Array(8).fill(para).join('\n');
    const { llm, faux } = fakeLlm([JSON.stringify(plan), looped, clean, noIssues, JSON.stringify(extract)]);

    const report = await writeNextScene(book, llm, { sceneChars: 500 });

    expect(faux.getPendingResponseCount()).toBe(0);
    expect(report.index).toBe(2);
    expect(report.attempts).toHaveLength(2);
    expect(report.attempts[0]!.problems.join()).toContain('内部重复');
    // 没过代码检查的版本不花调用做一致性检查
    expect(report.attempts[0]!.issues).toBeUndefined();
    expect(report.attempts[1]!.issues).toEqual([]);
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'write-2', 'check-2', 'extract']);
    expect(report.chosenAttempt).toBe(2);
    // 第二版的提示词里带着第一版的重复片段，提醒模型换写法
    expect(llm.calls[2]!.prompt).toContain('上一版的问题');
    expect(llm.calls[2]!.prompt).toContain('走廊尽头的灯');

    expect((await book.sceneText(2)).trim()).toBe(clean.trim());
    const s = await book.state();
    expect(s.scenes.map((x) => x.index)).toEqual([1, 2]);
    expect(s.scenes[1]!.metrics?.attempts).toBe(2);
    expect(s.characters.find((c) => c.name === '王大锤')).toBeUndefined();

    const runFiles = await readdir(report.runDir);
    expect(runFiles.sort()).toEqual(['calls.json', 'check.json', 'context.json', 'extract.json', 'plan-raw.json', 'report.json']);
  });

  it('一致性检查找到矛盾就带着问题重写；编出来的、核对不上的矛盾不算', async () => {
    const book = await seededBook();
    const fakeIssue = { ...yearsIssue, fact: '林晓是周叙的女儿' };          // 资料里没有这句，不计入
    const { llm, faux } = fakeLlm([
      JSON.stringify(plan),
      wrongYears, JSON.stringify({ checks: [yearsIssue, fakeIssue] }),
      clean, noIssues,
      JSON.stringify(extract),
    ]);
    const events: string[] = [];
    const report = await writeNextScene(book, llm, { sceneChars: 500, onEvent: (e) => { if (e.type === 'check') events.push(`${e.attempt}:${e.issues.length}/${e.dropped}`); } });

    expect(faux.getPendingResponseCount()).toBe(0);
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'check-1', 'write-2', 'check-2', 'extract']);
    expect(events).toEqual(['1:1/1', '2:0/0']);
    expect(report.attempts[0]!.problems).toEqual(['和前文矛盾 1 处']);
    expect(report.chosenAttempt).toBe(2);
    expect(report.issues).toEqual([]);
    expect(report.drafts).toEqual([wrongYears.trim(), clean.trim()].map((t) => t.split('\n').filter(Boolean).join('\n')));

    // 检查时发给模型的资料里有固定规则和书的开头
    expect(llm.calls[2]!.prompt).toContain(CHECK_RULES);
    expect(llm.calls[2]!.prompt).toContain('那是十二年前失踪的妹妹，林晓。');
    // 重写的提示词里写明了矛盾在哪
    expect(llm.calls[3]!.prompt).toContain('和前文有矛盾');
    expect(llm.calls[3]!.prompt).toContain('思绪飘回了十年前');

    expect((await book.sceneText(2)).trim()).toBe(clean.trim());
    expect((await book.state()).scenes[1]!.metrics).toMatchObject({ attempts: 2, issues: 0 });
    const saved = JSON.parse(await readFile(join(report.runDir, 'check.json'), 'utf8'));
    expect(saved.map((c: { counted: unknown[]; dropped: unknown[] }) => [c.counted.length, c.dropped.length])).toEqual([[1, 1], [0, 0]]);
  });

  it('每一版都有矛盾时，保存矛盾最少的那一版，并记下还剩几处', async () => {
    const book = await seededBook();
    const { llm } = fakeLlm([
      JSON.stringify(plan),
      wrongBoth, JSON.stringify({ checks: [yearsIssue, dinnerIssue] }),
      wrongYears, JSON.stringify({ checks: [yearsIssue] }),
      wrongBoth, JSON.stringify({ checks: [yearsIssue, dinnerIssue] }),
      JSON.stringify(extract),
    ]);
    const report = await writeNextScene(book, llm, { sceneChars: 500 });
    expect(report.attempts.map((a) => a.issues?.length)).toEqual([2, 1, 2]);
    expect(report.chosenAttempt).toBe(2);
    expect(report.issues).toHaveLength(1);
    expect((await book.state()).scenes[1]!.metrics?.issues).toBe(1);
  });

  it('关掉一致性检查就不做', async () => {
    const book = await seededBook({ consistencyCheck: false });
    const { llm } = fakeLlm([JSON.stringify(plan), wrongYears, JSON.stringify(extract)]);
    const report = await writeNextScene(book, llm, { sceneChars: 500 });
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'extract']);
    expect(report.issues).toBeUndefined();
    expect(await readdir(report.runDir)).not.toContain('check.json');
  });

  it('书再长，单次调用的输入也有固定上限', async () => {
    const book = await seededBook();
    const big: State = await book.state();
    for (let i = 2; i <= 500; i++) {
      big.scenes.push({ index: i, source: 'generated', chars: 1200, summary: `第${i}场发生了很多事情，`.repeat(4), createdAt: '2026-11-23T00:00:00Z' });
      await writeFile(book.scenePath(i), opening, 'utf8');
    }
    for (let i = 0; i < 200; i++) big.characters.push({ name: `人物${i}`, traits: '性格复杂，身份成谜', status: '处境危险', firstScene: 1, lastScene: i });
    for (let i = 2; i < 300; i++) big.hooks.push({ id: `H${i}`, text: `第${i}个没解开的谜团`, status: 'open', opened: i });
    for (let i = 0; i < 1000; i++) big.facts.push({ text: `第${i}条已经确立的事实`, scene: 1 });
    big.nextHookId = 300;
    await book.commit(opening, { ...big, scenes: big.scenes.slice(0, 500) });

    const { llm } = fakeLlm([JSON.stringify({ ...plan, characters: ['林晚'] }), clean, noIssues, JSON.stringify(extract)]);
    await writeNextScene(book, llm, { sceneChars: 500 });

    const sizes = llm.calls.map((c) => c.prompt.length);
    console.log('500 场的书，各步骤输入字数：', Object.fromEntries(llm.calls.map((c) => [c.step, c.prompt.length])));
    // 整本书大约 60 万字，每次调用的输入仍然不到 1.2 万字（约 7.5K token）
    for (const n of sizes) expect(n).toBeLessThan(12000);
    // 每次调用都不超过该模板算出来的上限
    for (const c of llm.calls) {
      const tpl = await readFile(new URL(`../prompts/${c.step.replace(/-\d+$/, '')}.md`, import.meta.url), 'utf8');
      expect(c.prompt.length).toBeLessThanOrEqual(promptCap(tpl));
    }
  });

  it('照抄前文的版本会被重写', async () => {
    const book = await seededBook();
    const { llm } = fakeLlm([JSON.stringify(plan), opening, clean, noIssues, JSON.stringify(extract)]);
    const report = await writeNextScene(book, llm, { sceneChars: 500 });
    expect(report.attempts[0]!.problems.join()).toContain('和前文重合');
    expect(report.attempts[0]!.overlapPrev).toBeGreaterThan(0.9);
    expect(report.chosenAttempt).toBe(2);
  });

  it('一整句照抄前文：重合率没超阈值，也会因为长度被重写', async () => {
    const book = await seededBook();
    const copied = '那是当年负责妹妹案子的警察，也是她发誓这辈子不会再联系的人。';
    const copyDraft = clean.replace('她转身回到客厅。', `她转身回到客厅。${copied}`);
    const { llm } = fakeLlm([JSON.stringify(plan), copyDraft, clean, noIssues, JSON.stringify(extract)]);
    const events: string[] = [];
    const report = await writeNextScene(book, llm, { sceneChars: 500, onEvent: (e) => { if (e.type === 'step') events.push(e.text); } });
    const first = report.attempts[0]!;
    expect(first.overlapPrev).toBeLessThan(0.06);
    expect(first.copyChars).toBeGreaterThan(20);
    expect(first.problems.join()).toContain('照抄前文连续');
    // 有问题的版本不做一致性检查，直接重写；重写提示里点出照抄的那一段
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'write-2', 'check-2', 'extract']);
    expect(llm.calls[2]!.prompt).toContain('照抄前文的是这一段：“那是当年负责妹妹案子的警察');
    expect(report.chosenAttempt).toBe(2);
    expect((await book.state()).scenes.at(-1)!.metrics!.copyChars).toBe(0);
  });

  it('照抄长度的阈值可以在书的配置里调高', async () => {
    const book = await seededBook({ copyCharsMax: 100 });
    const copyDraft = clean.replace('她转身回到客厅。', '她转身回到客厅。那是当年负责妹妹案子的警察，也是她发誓这辈子不会再联系的人。');
    const { llm } = fakeLlm([JSON.stringify(plan), copyDraft, noIssues, JSON.stringify(extract)]);
    const report = await writeNextScene(book, llm, { sceneChars: 500 });
    expect(report.attempts).toHaveLength(1);
    expect(report.attempts[0]!.problems).toEqual([]);
  });

  it('上次中断留下的场景文件会阻止继续写，避免覆盖', async () => {
    const book = await seededBook();
    await writeFile(book.scenePath(7), '残留', 'utf8');
    const { llm } = fakeLlm([]);
    await expect(writeNextScene(book, llm)).rejects.toThrow('中断留下的文件');
  });
});
