import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { beforeEach, describe, expect, it } from 'vitest';
import { Book, type Config, type State } from '../src/book.js';
import { CHECK_RULES, LIMITS, fill, promptCap } from '../src/context.js';
import { clip } from '../src/text.js';
import { Llm } from '../src/llm.js';
import { NothingToStartFrom, applyExtract, focusForPrompt, importText, retryNoteFor, sanitizePlan, writeNextScene, type Extract, type Plan } from '../src/pipeline.js';
import { Memory } from '../src/retrieve.js';

const opening = await readFile(new URL('./fixtures/opening.txt', import.meta.url), 'utf8');
const clean = await readFile(new URL('./fixtures/clean.txt', import.meta.url), 'utf8');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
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
    { name: '林晚', aliases: [], status: '决定今晚不睡，重新回想十二年前的事', traits: '' },
    { name: '王大锤', aliases: [], status: '编出来的人物', traits: '路人' },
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
  relations: [],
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
    relations: [],
    nextHookId: 2,
  };
  await book.commit(opening, state);
  await book.setControlDoc('genre', GENRE);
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
    expect(next.hooks[0]!.status).toBe('open');
    expect(rejected.find((r) => r.text === 'H1')?.reason).toContain('没有答案');
    expect(next.facts.map((f) => f.text)).toEqual(['约定的日期是十月十七日', '林晓失踪那年十五岁']);
    expect(rejected.map((r) => r.text)).toEqual(['王大锤', '周叙其实是林晓的亲生父亲', 'H1', 'H42', '林晓失踪那年十七岁']);
  });

  it('这一场刚埋下的悬念不能在同一次提取里被标成已解决', () => {
    // 状态里只有 H1，下一个编号是 H2：模型猜中了 H2
    const ex: Extract = { ...extract, resolvedHooks: ['H2'] };
    const { next, rejected } = applyExtract(state, ex, clean, 2, 'generated');
    expect(next.hooks.find((h) => h.id === 'H2')).toMatchObject({ status: 'open', opened: 2 });
    expect(next.hooks.find((h) => h.id === 'H1')!.status).toBe('open');
    expect(rejected.filter((r) => r.kind === '已解决的悬念').map((r) => r.text)).toEqual(['H2']);
  });

  it('即使引文正确，也不把截短的数值记入事实、悬念或摘要', () => {
    const scene = '林晓失踪时二十五岁。家里欠了一千三百万。那是2017年的事。';
    const ex: Extract = {
      summary: '那是17年的事。', characters: [], relations: [], resolvedHooks: [],
      facts: [
        { text: '林晓失踪时二十岁', evidence: '林晓失踪时二十五岁' },
        { text: '林晓失踪时二十五岁', evidence: '林晓失踪时二十五岁' },
      ],
      newHooks: [{ text: '谁借给家里三百万', evidence: '家里欠了一千三百万' }],
    };
    const { next, rejected } = applyExtract(state, ex, scene, 2, 'generated');
    expect(rejected.map((entry) => entry.kind)).toEqual(['新悬念', '事实', '摘要']);
    expect(next.facts.slice(state.facts.length).map((fact) => fact.text)).toEqual(['林晓失踪时二十五岁']);
    expect(next.hooks).toEqual(state.hooks);
    expect(next.scenes.at(-1)!.summary).toContain(scene);
  });

  it('正文写“二〇一九年”，事实和摘要写成“2019年”的照收；年份真写错的不收', () => {
    const scene = '陆衡掀开竹篓上的油纸：“这批老枞水仙是你爷爷二〇一九年收的，一共四十二斤。”沈知秋有三个竹篓要看。';
    const ex: Extract = {
      summary: '陆衡说这批老枞水仙是2019年收的，共42斤。', characters: [], relations: [], resolvedHooks: [], newHooks: [],
      facts: [
        { text: '老枞水仙是2019年收购，共四十二斤。', evidence: '这批老枞水仙是你爷爷二〇一九年收的，一共四十二斤' },
        { text: '沈知秋有3个竹篓要看', evidence: '沈知秋有三个竹篓要看' },
        { text: '老枞水仙是2018年收购的', evidence: '这批老枞水仙是你爷爷二〇一九年收的' },
      ],
    };
    const { next, rejected } = applyExtract(state, ex, scene, 2, 'generated');
    expect(next.facts.slice(state.facts.length).map((fact) => fact.text)).toEqual(['老枞水仙是2019年收购，共四十二斤。', '沈知秋有3个竹篓要看']);
    expect(rejected).toEqual([{ kind: '事实', text: '老枞水仙是2018年收购的', reason: '数字或日期和正文对不上' }]);
    expect(next.scenes.at(-1)!.summary).toBe(ex.summary);
  });

  it('新记的亲属关系和已经记下的对不上的不收', () => {
    const text = '周叙是林晓的丈夫，林晚一直不知道。林晓是林晚的表妹。';
    const s: State = {
      ...state,
      characters: ['林晚', '周叙', '林晓'].map((name) => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 })),
      relations: [{ a: '林晓', b: '林晚', relation: '妹妹', since: 1 }, { a: '周叙', b: '林晚', relation: '父亲', since: 1 }],
    };
    const ex: Extract = {
      summary: '', characters: [], newHooks: [], resolvedHooks: [], facts: [],
      relations: [
        { a: '周叙', b: '林晓', relation: '丈夫', evidence: '周叙是林晓的丈夫' },
        { a: '林晓', b: '林晚', relation: '表妹', evidence: '林晓是林晚的表妹' },
      ],
    };
    const { next, rejected } = applyExtract(s, ex, text, 2, 'generated', undefined, { authored: [] });
    expect(rejected).toEqual([expect.objectContaining({ kind: '人物关系', text: '周叙是林晓的丈夫', reason: expect.stringMatching(/^和已经记下的亲属关系对不上：.*夫妻，又会是长辈和晚辈$/) })]);
    // 表妹有几种走法，不进家谱，照旧按“关系变了”记
    expect(next.relations.map((r) => `${r.a}是${r.b}的${r.relation}${r.until ? `（到第${r.until}场）` : ''}`)).toEqual([
      '林晓是林晚的妹妹（到第2场）', '周叙是林晚的父亲', '林晓是林晚的表妹',
    ]);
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

  it('情节点和结尾太长时在句末截断，不加“……”：写作会照着结尾停在半句', async () => {
    const state = await (await seededBook()).state();
    // 都超过原来的 80 字上限，又都在新的 150 字以内：原样保留
    const ending = '林晚把日记塞回抽屉，关灯以后坐在黑暗里，听着窗外的雨声一点点变小，她忽然意识到，照片背面那行铅笔字的笔迹，和日记扉页上妹妹写的名字一模一样，而那本日记明明在她自己手里锁了十二年。';
    const beat = '雨还在下。林晚翻出抽屉最底层的铁皮盒，里面是妹妹失踪前一周写的日记，她一页一页往后翻，发现最后三页被人整齐地撕掉了，撕口很新，纸屑还卡在装订线里，像是不久前才有人动过。';
    expect(ending.length).toBeGreaterThan(80);
    expect(beat.length).toBeGreaterThan(80);
    const ok = sanitizePlan({ ...plan, beats: [beat], ending }, state).plan;
    expect(ok.ending).toBe(ending);
    expect(ok.beats[0]).toBe(beat);
    // 超过 150 字：截在最后一个句号，不留“……”
    const long = `${ending}${ending}`;
    const cut = sanitizePlan({ ...plan, beats: [long], ending: long }, state).plan;
    expect(cut.ending.length).toBeLessThanOrEqual(150);
    expect(cut.ending.endsWith('。')).toBe(true);
    expect(cut.ending).not.toContain('……');
    expect(cut.beats[0]).toBe(cut.ending);
  });
});

describe('规划部分的上限', () => {
  it('每一项都写到最长，写作提示词里规划部分合计也不超过 LIMITS.plan，整个提示词不超过 promptCap', async () => {
    const book = await seededBook();
    const st = await book.state();
    // 8 个名字很长的出场人物，加上新人物，把“出场人物”一项也撑满
    for (let i = 0; i < 8; i++) st.characters.push({ name: `欧阳长名字的人物${i}号`.padEnd(18, '甲'), traits: '', status: '', firstScene: 1, lastScene: 1 });
    await writeFile(book.statePath, JSON.stringify(st), 'utf8');
    const long = (n: number) => '她推开门走进雨里看见远处的灯塔亮着光'.repeat(30).slice(0, n);
    const huge = {
      goal: long(400), beats: Array.from({ length: 8 }, () => long(400)), characters: st.characters.slice(2).map((c) => c.name),
      newCharacter: long(100), advanceHooks: [], mustAvoid: Array.from({ length: 9 }, () => long(200)), ending: long(400),
    };
    const { llm } = fakeLlm([JSON.stringify(huge), clean, noIssues, JSON.stringify(extract)]);
    await writeNextScene(book, llm, { sceneChars: 500 });
    const tpl = await readFile(new URL('../prompts/write.md', import.meta.url), 'utf8');
    const prompt = llm.calls.find((c) => c.step === 'write-1')!.prompt;
    expect(prompt.length).toBeLessThanOrEqual(promptCap(tpl));
    // 规划部分：从“【这一场的计划】”到“写作要求：”，去掉模板自己的字
    const part = (x: string) => x.slice(x.indexOf('【这一场的计划】'), x.indexOf('写作要求：'));
    const fixed = fill(part(tpl), {}).length;
    expect(part(prompt).length - fixed).toBeLessThanOrEqual(LIMITS.plan);
    expect(part(prompt).length - fixed).toBeGreaterThan(LIMITS.plan - 150);   // 确实撑到了接近上限
  });

  it('规划里写了悬念编号：换成悬念的文字，长的悬念也不带“……”', async () => {
    const state = await (await seededBook()).state();
    state.hooks[0] = { ...state.hooks[0]!, text: '照片背面那行铅笔字到底是谁写的，又是在哪一年写下的，为什么和妹妹的笔迹一模一样' };
    const { plan: p } = sanitizePlan({ ...plan, advanceHooks: ['H1'], ending: '她终于明白了H1（推进H1/H1）', goal: '解开H1（推进H1／H1）' }, state);
    expect(p.ending).toBe(`她终于明白了“${state.hooks[0]!.text}”`);
    expect(p.goal).toBe(`解开“${state.hooks[0]!.text}”`);
  });

  it('换进去的悬念文字放不下时，缩短悬念文字，不切规划自己的话', async () => {
    const state = await (await seededBook()).state();
    state.hooks[0] = { ...state.hooks[0]!, text: '照片背面那行铅笔字到底是谁写的，又是在哪一年写下的，为什么和妹妹的笔迹一模一样' };
    const own = '林晚把照片翻过来，盯着背面那行字看了很久，终于明白了H1，她慢慢把照片放回信封，关掉了台灯，屋里只剩下雨声。'.padEnd(125, '雨');
    const { plan: p } = sanitizePlan({ ...plan, ending: own }, state);
    expect(p.ending.length).toBeLessThanOrEqual(150);
    expect(p.ending.endsWith('雨')).toBe(true);           // 规划自己的结尾一个字没丢
    expect(p.ending).toContain('“照片背面');
  });

  it('悬念文字里有引号：换成单引号，外面的引号总是配对的；缩到 12 字也放不下就不放悬念文字', async () => {
    const state = await (await seededBook()).state();
    state.hooks[0] = { ...state.hooks[0]!, text: '日记第一页写的“去灯塔找我”到底是谁写的，又是什么时候写下的' };
    const own = '林晚翻开日记，第一页的字迹已经褪色，她盯着看了很久，终于想起H1，心里一下子乱了。'.padEnd(146, '雨');
    const { plan: p } = sanitizePlan({ ...plan, ending: own, goal: '查清H1' }, state);
    expect(p.goal).toBe('查清“日记第一页写的‘去灯塔找我’到底是谁写的，又是什么时候写下的”');
    expect(p.ending.endsWith('雨')).toBe(true);
    expect(p.ending).not.toContain('H1');
    expect((p.ending.match(/“/g) ?? []).length).toBe((p.ending.match(/”/g) ?? []).length);
  });
});

describe('writeNextScene', () => {
  it('模型提取时，另一个 CLI 不能撤回它正在参考的前一场', async () => {
    const book = await seededBook();
    const { llm } = fakeLlm([JSON.stringify(plan), clean, noIssues, JSON.stringify(extract)]);
    let attempted = false;
    await writeNextScene(book, llm, { sceneChars: 500, onEvent(event) {
      if (event.type !== 'step' || event.text !== '提取人物、悬念和事实') return;
      attempted = true;
      const undo = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'undo', book.dir], { encoding: 'utf8' });
      expect(undo.status).toBe(1);
      expect(undo.stderr).toContain('这本书正在写入');
    } });
    expect(attempted).toBe(true);
    expect((await book.state()).scenes.map((s) => s.index)).toEqual([1, 2]);
    expect(await book.sceneText(1)).toBe(opening.trim() + '\n');
    expect(await book.sceneText(2)).toBe(clean.trim() + '\n');
    expect((await book.undo()).index).toBe(2);
  });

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

  it('普通续写遵守书里设定的严格重复率', async () => {
    const book = await seededBook({ selfRepeatMax: 0 });
    const first = clean + '\n冰箱压缩机发出的嗡嗡声消失了。';
    const { llm } = fakeLlm([JSON.stringify(plan), first, clean, noIssues, JSON.stringify(extract)]);
    const report = await writeNextScene(book, llm, { sceneChars: 500 });
    expect(report.attempts[0]!.selfRepeat).toBeGreaterThan(0);
    expect(report.attempts[0]!.selfRepeat).toBeLessThan(0.03);
    expect(report.attempts[0]!.problems.join()).toContain('内部重复');
    expect(report.chosenAttempt).toBe(2);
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

  describe('没过代码检查的版本分数最低时，保存前补查称呼和矛盾', () => {
    const copied = '那是当年负责妹妹案子的警察，也是她发誓这辈子不会再联系的人。';
    const dateIssue = { fact: '十月十七日，老地方', evidence: '十月十八日，老地方', reason: '照片上写的是十七日', verdict: '矛盾' };
    /** 三处矛盾：查过的这一版扣 1.5 分，比照抄只扣 1 分的版本还多 */
    const wrongThree = wrongBoth.replace('她转身回到客厅。', '她转身回到客厅。照片背面写着十月十八日，老地方。');

    it('补查出的问题更多，就保存查过的那一版', async () => {
      const book = await seededBook({ maxRetries: 1 });
      const copyBoth = wrongBoth.replace('她转身回到客厅。', `她转身回到客厅。${copied}`);
      const { llm, faux } = fakeLlm([
        JSON.stringify(plan),
        copyBoth,
        wrongThree, JSON.stringify({ checks: [yearsIssue, dinnerIssue, dateIssue] }),
        JSON.stringify({ checks: [yearsIssue, dinnerIssue] }),
        JSON.stringify(extract),
      ]);
      const steps: string[] = [];
      const report = await writeNextScene(book, llm, { sceneChars: 500, onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });
      expect(faux.getPendingResponseCount()).toBe(0);
      expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'write-2', 'check-2', 'check-1', 'extract']);
      expect(steps).toContain('第 1 版没过代码检查，没查称呼和矛盾，但分数最低：保存前补查');
      const [first, second] = report.attempts;
      expect(first!.checkedBeforeSave).toBe(true);
      expect(first!.issues).toHaveLength(2);
      expect(first!.problems.some((x) => x.startsWith('照抄前文连续'))).toBe(true);
      expect(first!.problems).toContain('和前文矛盾 2 处');
      expect(second!.checkedBeforeSave).toBeUndefined();
      expect(report.chosenAttempt).toBe(2);
      expect(report.issues).toHaveLength(3);
      const saved = JSON.parse(await readFile(join(report.runDir, 'check.json'), 'utf8'));
      expect(saved.map((c: { attempt: number; counted: unknown[] }) => [c.attempt, c.counted.length])).toEqual([[2, 3], [1, 2]]);
    });

    it('补查没查出问题，照样保存它，记录里有补查的结果', async () => {
      const book = await seededBook({ maxRetries: 1 });
      const copyClean = clean.replace('她转身回到客厅。', `她转身回到客厅。${copied}`);
      const { llm, faux } = fakeLlm([
        JSON.stringify(plan),
        copyClean,
        wrongThree, JSON.stringify({ checks: [yearsIssue, dinnerIssue, dateIssue] }),
        noIssues,
        JSON.stringify(extract),
      ]);
      const report = await writeNextScene(book, llm, { sceneChars: 500 });
      expect(faux.getPendingResponseCount()).toBe(0);
      expect(report.chosenAttempt).toBe(1);
      expect(report.attempts[0]!.checkedBeforeSave).toBe(true);
      expect(report.issues).toEqual([]);
      expect((await book.state()).scenes[1]!.metrics?.issues).toBe(0);
    });

    it('关掉两项检查就不补查', async () => {
      const book = await seededBook({ maxRetries: 1, consistencyCheck: false });
      const copyClean = clean.replace('她转身回到客厅。', `她转身回到客厅。${copied}`);
      const looped = Array(8).fill('她推开门，冷风灌进来，走廊尽头的灯一闪一闪，像是有人在远处眨眼。').join('\n');
      const { llm } = fakeLlm([JSON.stringify(plan), copyClean, looped, JSON.stringify(extract)]);
      const report = await writeNextScene(book, llm, { sceneChars: 500 });
      expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'write-2', 'extract']);
      expect(report.chosenAttempt).toBe(1);
      expect(report.attempts[0]!.checkedBeforeSave).toBeUndefined();
    });
  });

  describe('不能用的版本（空的、大半复读、大半照抄）', () => {
    const para = '她推开门，冷风灌进来，走廊尽头的灯一闪一闪，像是有人在远处眨眼。';
    const looped = Array(8).fill(para).join('\n');

    it('排在所有能用的版本后面：有 6 处矛盾的正常稿子也比整场照抄好', async () => {
      const book = await seededBook({ maxRetries: 1 });
      const more = ['那年林晓十五岁', '她转身回到客厅', '雨势未减', '心绪纷乱'].map((evidence) => ({ ...yearsIssue, evidence, fact: '约定的日期是十月十七日' }));
      const six = { checks: [yearsIssue, dinnerIssue, ...more] };
      const { llm } = fakeLlm([JSON.stringify(plan), wrongBoth, JSON.stringify(six), opening, JSON.stringify(extract)]);
      const report = await writeNextScene(book, llm, { sceneChars: 500 });
      expect(report.attempts[0]!.issues).toHaveLength(6);
      expect(report.attempts[1]!.overlapPrev).toBeGreaterThan(0.9);
      expect(report.chosenAttempt).toBe(1);
      expect((await book.sceneText(2)).trim()).toBe(wrongBoth.trim().split('\n').filter(Boolean).join('\n'));
    });

    it('漏了写作资料的正常稿子，也比空稿和复读稿好', async () => {
      const book = await seededBook();
      const leaked = clean.replace('她转身回到客厅。', '她转身回到客厅。H1的谜团在此刻有了着落。');
      const { llm } = fakeLlm([JSON.stringify(plan), leaked, '', looped, noIssues, JSON.stringify(extract)]);
      const report = await writeNextScene(book, llm, { sceneChars: 500 });
      expect(report.chosenAttempt).toBe(1);
      expect(await book.sceneText(2)).toContain('林晚放下手机');
    });

    it('每一版都不能用：不保存，书不变，说清每一版的问题', async () => {
      const book = await seededBook();
      const before = await readFile(book.statePath, 'utf8');
      const { llm } = fakeLlm([JSON.stringify(plan), '', looped, opening]);
      await expect(writeNextScene(book, llm, { sceneChars: 500 })).rejects.toThrow(/第 2 场写了 3 版都不能用（第 1 版只有 0 字；第 2 版内部重复 .*；第 3 版和前文重合 .*），没有保存/);
      expect(await readFile(book.statePath, 'utf8')).toBe(before);
      expect(await book.orphanScenes(await book.state())).toEqual([]);
    });
  });

  it('一致性检查连续拿不到合法 JSON：这一版当作没检查，照样保存，记录里写明', async () => {
    const book = await seededBook();
    const { llm, faux } = fakeLlm([JSON.stringify(plan), clean, '{"checks": [{"fact": "截断', '不是 JSON', '{"checks"', JSON.stringify(extract)]);
    const steps: string[] = [];
    const report = await writeNextScene(book, llm, { sceneChars: 500, onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });
    expect(faux.getPendingResponseCount()).toBe(0);
    expect(report.attempts).toHaveLength(1);
    expect(report.issues).toBeUndefined();
    expect(steps.some((t) => t.startsWith('一致性检查没有拿到合法的结果'))).toBe(true);
    expect((await book.sceneText(2)).trim()).toBe(clean.trim());
    const saved = JSON.parse(await readFile(join(report.runDir, 'check.json'), 'utf8'));
    expect(saved[0].error).toContain('连续 3 次');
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
    for (let i = 0; i < 300; i++) big.relations.push({ a: `人物${i % 200}`, b: '林晚', relation: '远房亲戚', since: 1 + i });
    await book.setControlDoc('relations', Array.from({ length: 100 }, (_, i) => `人物${i}是林晚小时候的邻居`).join('\n'));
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

describe('人物关系', () => {
  const withRelation: Extract = {
    ...extract,
    relations: [
      { a: '周叙', b: '林晚', relation: '是林晚的老同事', evidence: '周叙是林晚的老同事' },
      { a: '周叙', b: '林晚', relation: '邻居', evidence: '周叙在电话里说，明天他会过来' },
      { a: '王大锤', b: '林晚', relation: '邻居', evidence: '周叙在电话里说，明天他会过来' },
    ],
  };

  it('规划、写作、检查和提取都附上出场人物的关系；提取记下核对过的新关系', async () => {
    const book = await seededBook();
    await book.setControlDoc('relations', '- 林晓是林晚的妹妹，十二年前失踪');
    const { llm, faux } = fakeLlm([JSON.stringify(plan), clean + '\n周叙是林晚的老同事。', noIssues, JSON.stringify(withRelation)]);
    const report = await writeNextScene(book, llm, { sceneChars: 500 });
    expect(faux.getPendingResponseCount()).toBe(0);
    for (const c of llm.calls) expect(c.prompt, c.step).toContain('林晓是林晚的妹妹，十二年前失踪');
    expect(llm.calls[1]!.prompt).toMatch(/【人物关系】\n- 林晓是林晚的妹妹/);
    const s = await book.state();
    expect(s.relations).toEqual([{ a: '周叙', b: '林晚', relation: '老同事', since: 2, evidence: '周叙是林晚的老同事',
      origin: expect.objectContaining({ scene: 2, revision: report.revision }) }]);
    expect(report.rejected.some((r) => r.kind === '人物关系' && r.text === '周叙是林晚的邻居')).toBe(true);
    expect(report.rejected.some((r) => r.kind === '人物关系' && r.text === '王大锤是林晚的邻居')).toBe(true);

    // 之后的场次：记下的关系也能放进来，作者写的排在前面
    const mem = await Memory.load(book, s);
    const lines = new Map(mem.relations.items.map((i) => [i.key, i.line]));
    expect(mem.relationPins(['林晚']).map((k) => lines.get(k))).toEqual(['- 林晓是林晚的妹妹，十二年前失踪', '- 周叙是林晚的老同事']);
  });

  it('book.json 里关掉 relations：不记也不附', async () => {
    const book = await seededBook({ relations: false });
    await book.setControlDoc('relations', '林晓是林晚的妹妹');
    const { llm } = fakeLlm([JSON.stringify(plan), clean, noIssues, JSON.stringify(withRelation)]);
    await writeNextScene(book, llm, { sceneChars: 500 });
    expect(llm.calls[1]!.prompt).toContain('【人物关系】\n（暂无）');
    expect(llm.calls[1]!.prompt).not.toContain('林晓是林晚的妹妹');
    expect((await book.state()).relations).toEqual([]);
  });

  it('旧书的 state.json 没有 relations，读出来是空的', async () => {
    const book = await seededBook();
    const raw = JSON.parse(await readFile(book.statePath, 'utf8'));
    delete raw.relations;
    await writeFile(book.statePath, JSON.stringify(raw));
    expect((await book.state()).relations).toEqual([]);
  });
});

describe('长篇里规划要推进的悬念', () => {
  it('提取时固定附上规划要推进的悬念：未解决的悬念很多、检索找不回来时也能标成已解决', async () => {
    const book = await seededBook();
    const st = await book.state();
    // 70 条和这一场正文用词相近的新悬念，挤满悬念段；要推进的是一条用词完全不同的老悬念
    const target = { id: 'H2', text: '陈伯欠下的那笔赌债由谁偿还', status: 'open' as const, opened: 1 };
    const crowd = Array.from({ length: 70 }, (_, i) => ({
      id: `H${i + 3}`, text: `林晚想起林晓失踪那年的雨夜第${i + 1}件事`, status: 'open' as const, opened: 1,
    }));
    st.hooks = [st.hooks[0]!, target, ...crowd];
    st.nextHookId = 73;
    await writeFile(book.statePath, JSON.stringify(st), 'utf8');
    const p = { ...plan, characters: ['林晚'], advanceHooks: ['H2'] };
    const { llm } = fakeLlm([JSON.stringify(p), clean, noIssues, JSON.stringify(extract)]);
    await writeNextScene(book, llm, { sceneChars: 500 });
    const ex = llm.calls.find((c) => c.step === 'extract')!.prompt;
    expect(ex).toContain('陈伯欠下的那笔赌债由谁偿还');
    // 悬念段装不下全部，说明是固定附上的，不是碰巧都放进去了
    expect(crowd.filter((h) => ex.includes(h.text)).length).toBeLessThan(crowd.length);
  });
});

describe('本次方向太长', () => {
  it('超过上限时告诉作者，规划用前面的部分', async () => {
    const book = await seededBook();
    const head = '林晚去码头找老船工问那年的事。';
    const direction = head + '这一场写得慢一点，先写码头的样子，再写她怎么开口。'.repeat(25);
    expect(direction.length).toBeGreaterThan(LIMITS.direction);
    const { llm } = fakeLlm([JSON.stringify(plan), clean, noIssues, JSON.stringify(extract)]);
    const steps: string[] = [];
    await writeNextScene(book, llm, { sceneChars: 500, direction, onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });
    const warn = steps.find((t) => t.startsWith(`本次方向有 ${direction.length} 字`))!;
    expect(warn).toContain('超过 500 字');
    const stored = (await book.state()).scenes.at(-1)!.direction!;
    expect(warn).toContain(`规划只看得到前 ${stored.length} 字`);
    expect(llm.calls[0]!.prompt).toContain(head);
    expect(LIMITS.direction).toBe(500);
  });

  it('上限以内不提示，规划看得到整段（上限是 500 字）', async () => {
    const book = await seededBook();
    const tail = '最后让她在码头的灯下停住。';
    const direction = '林晚去码头找老船工问那年的事。'.repeat(30).slice(0, 460) + tail;
    expect(direction.length).toBeGreaterThan(200);
    expect(direction.length).toBeLessThanOrEqual(LIMITS.direction);
    const { llm } = fakeLlm([JSON.stringify(plan), clean, noIssues, JSON.stringify(extract)]);
    const steps: string[] = [];
    await writeNextScene(book, llm, { sceneChars: 500, direction, onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });
    expect(steps.some((t) => t.startsWith('本次方向有'))).toBe(false);
    expect(llm.calls[0]!.prompt).toContain(tail);
    expect((await book.state()).scenes.at(-1)!.direction).toBe(direction);
  });

  it('太长的方向存下来时截在句末、不带“……”，重写沿用它时不再提示', async () => {
    const book = await seededBook();
    const direction = '林晚去码头找老船工问那年的事。'.repeat(40);
    const { llm } = fakeLlm([JSON.stringify(plan), clean, noIssues, JSON.stringify(extract)]);
    await writeNextScene(book, llm, { sceneChars: 500, direction });
    const stored = (await book.state()).scenes.at(-1)!.direction!;
    expect(stored.length).toBeLessThanOrEqual(LIMITS.direction);
    expect(stored.endsWith('。')).toBe(true);
    expect(llm.calls[0]!.prompt).toContain(`【本次方向】\n${stored}\n`);
    await book.undo();
    const again = fakeLlm([JSON.stringify(plan), clean, noIssues, JSON.stringify(extract)]);
    const steps: string[] = [];
    await writeNextScene(book, again.llm, { sceneChars: 500, direction: stored, onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });
    expect(steps.some((t) => t.startsWith('本次方向有'))).toBe(false);
  });
});

describe('规划和写作提示词跟着题材约定走', () => {
  it('不把“写实”写死：只有题材约定是写实的，才要求用现实里可能发生的事推进', async () => {
    const tpl = await readFile(new URL('../prompts/plan.md', import.meta.url), 'utf8');
    expect(tpl).not.toMatch(/；题材是写实的，新的情节只能/);
    // 写实的书、还没有题材约定的书：原来那条“怪事不加码、只用现实里可能的事推进”原样保留
    expect(tpl).toContain('其他情况（题材约定是写实的；或者还没有题材约定，作者意图和本次方向也没说是别的题材）：前文里已经出现的怪事不要再加码，也不要再加新的怪事；新的情节只能用现实里可能发生的事推进');
    expect(tpl).toContain('如果题材约定明确允许超自然或别的设定：按它允许的范围写');
    const write = await readFile(new URL('../prompts/write.md', import.meta.url), 'utf8');
    expect(write).toContain('其他情况（写实的，或者还没有题材约定），前文里已经出现的怪事也不要再加码');
    for (const name of ['genre-check.md', 'genre-threads.md']) {
      const g = await readFile(new URL(`../prompts/${name}`, import.meta.url), 'utf8');
      expect(g, name).not.toContain('但还能用现实解释的事，或者');
      expect(g, name).not.toContain('题材约定允许的、能用现实解释的、只是反常的条目都不算');
    }
  });
});

describe('称呼检查', () => {
  /** 林晚是周叙的女儿，周叙在别人嘴里叫“二叔”：林晚自己不该这么叫 */
  async function familyBook(addressCheck: boolean) {
    const book = await seededBook({ addressCheck });
    const s = await book.state();
    s.characters[1]!.aliases = ['二叔'];
    await writeFile(book.statePath, JSON.stringify(s));
    await book.setControlDoc('relations', '周叙是林晚的父亲');
    return book;
  }
  const wrong = `${clean}\n“二叔，你到底瞒了我什么？”林晚问。`;
  // 开头那句“姐姐，去灯塔找我”也会问（单独的称呼，要问指的是谁），它是第 1 句
  const speakers = JSON.stringify({ lines: [{ n: 1, speaker: '不确定', refers: [{ term: '姐姐', who: '林晚' }] }, { n: 2, speaker: '林晚' }] });

  it('打开后：标出说话人，叫错了就带着这一句重写', async () => {
    const book = await familyBook(true);
    const again = JSON.stringify({ lines: [{ n: 1, speaker: '不确定', refers: [] }] });
    const { llm, faux } = fakeLlm([JSON.stringify(plan), wrong, speakers, noIssues, clean, again, noIssues, JSON.stringify(extract)]);
    const report = await writeNextScene(book, llm, { sceneChars: 500 });
    expect(faux.getPendingResponseCount()).toBe(0);
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'speakers-1', 'check-1', 'write-2', 'speakers-2', 'check-2', 'extract']);
    expect(report.attempts[0]!.problems).toContain('称呼不对 1 处');
    expect(report.attempts[0]!.issues?.[0]?.type).toBe('称呼');
    expect(llm.calls[4]!.prompt).toContain('称呼不对，每个人说到自己的亲人要用自己的叫法');
    expect(llm.calls[4]!.prompt).toContain('林晚管父亲周叙叫“二叔”，该叫“爸”');
    expect(report.chosenAttempt).toBe(2);
    const saved = JSON.parse(await readFile(join(report.runDir, 'address.json'), 'utf8'));
    expect(saved.map((r: { attempt: number; issues: unknown[] }) => [r.attempt, r.issues.length])).toEqual([[1, 1], [2, 0]]);
  });

  it('重写提示写明各人该怎么叫；后面因为别的问题重写时也带着', async () => {
    const book = await familyBook(true);
    const again = JSON.stringify({ lines: [{ n: 1, speaker: '不确定', refers: [] }] });
    const { llm, faux } = fakeLlm([
      JSON.stringify(plan), wrong, speakers, noIssues,
      wrongYears, again, JSON.stringify({ checks: [yearsIssue] }),
      clean, again, noIssues, JSON.stringify(extract),
    ]);
    await writeNextScene(book, llm, { sceneChars: 500 });
    expect(faux.getPendingResponseCount()).toBe(0);
    const write = (n: number) => llm.calls.find((c) => c.step === `write-${n}`)!.prompt;
    expect(write(2)).toContain('林晚管父亲周叙叫“二叔”，该叫“爸”。称呼各叫各的，不要跟着别人改：说到周叙，林晚叫“爸”。');
    // 第 2 版称呼没错，因为年份矛盾重写：第 1 版查出的叫法照样写上
    expect(write(3)).toContain('思绪飘回了十年前');
    expect(write(3)).toContain('称呼各叫各的，不要跟着别人改：说到周叙，林晚叫“爸”。');
    expect(write(3)).not.toContain('称呼不对');
  });

  it('默认关着：不标说话人', async () => {
    const book = await familyBook(false);
    const { llm } = fakeLlm([JSON.stringify(plan), wrong, noIssues, JSON.stringify(extract)]);
    await writeNextScene(book, llm, { sceneChars: 500 });
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'check-1', 'extract']);
  });
});

describe('题材约定', () => {
  /** 埋一处超自然描写：开头是写实悬疑 */
  const ghost = clean.replace('无人应答。', '无人应答。录音机上的水珠逆着重力，一颗颗往上爬。');
  const ghostIssue = {
    fact: '不出现鬼魂、超能力和违背物理常识的现象', evidence: '录音机上的水珠逆着重力', reason: '写实故事里出现了超自然现象', verdict: '矛盾',
  };

  it('旧书没有题材约定：写下一场之前根据开头写一句，存进 genre.md，规划、写作和检查都用它；之后不再重写', async () => {
    // 第二场用同样的正文，查重放宽，只看会不会再写题材约定
    const book = await seededBook({ overlapPrevMax: 1, copyCharsMax: 100_000 });
    await rm(book.docPath('genre'));                      // 加这个功能以前的书没有这个文件
    const { llm, faux } = fakeLlm([`题材约定：${GENRE}`, JSON.stringify(plan), clean, noIssues, JSON.stringify(extract)]);
    const steps: string[] = [];
    await writeNextScene(book, llm, { sceneChars: 500, onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });

    expect(faux.getPendingResponseCount()).toBe(0);
    expect(llm.calls.map((c) => c.step)).toEqual(['genre', 'plan', 'write-1', 'check-1', 'extract']);
    expect(llm.calls[0]!.prompt).toContain('那是十二年前失踪的妹妹，林晓。');   // 根据开头写
    expect(await book.controlDoc('genre')).toBe(GENRE);                        // 去掉了模型自己加的“题材约定：”
    expect(steps).toContain(`题材约定：${GENRE}（可以在 genre.md 或网页右边的“意图与重点”里改）`);
    for (const step of ['plan', 'write-1', 'check-1']) expect(llm.calls.find((c) => c.step === step)!.prompt).toContain(GENRE);

    // 第二场：已经有了，不再调用
    const second = fakeLlm([JSON.stringify(plan), clean, noIssues, JSON.stringify(extract)]);
    await writeNextScene(book, second.llm, { sceneChars: 500 });
    expect(second.llm.calls.map((c) => c.step)).not.toContain('genre');
  });

  it('作者自己写的题材约定不会被改', async () => {
    const book = await seededBook();
    await book.setControlDoc('genre', '民国背景的志怪故事，允许狐仙和鬼魂，但不出现现代科技。');
    const { llm } = fakeLlm([JSON.stringify(plan), clean, noIssues, JSON.stringify(extract)]);
    await writeNextScene(book, llm, { sceneChars: 500 });
    expect(llm.calls.map((c) => c.step)).not.toContain('genre');
    expect(llm.calls[0]!.prompt).toContain('允许狐仙和鬼魂');
    expect(await book.controlDoc('genre')).toBe('民国背景的志怪故事，允许狐仙和鬼魂，但不出现现代科技。');
  });

  it('违反题材约定的描写算矛盾：检查引用题材约定，重写时点明', async () => {
    const book = await seededBook();
    const { llm } = fakeLlm([
      JSON.stringify(plan),
      ghost, JSON.stringify({ checks: [ghostIssue] }),
      clean, noIssues,
      JSON.stringify(extract),
    ]);
    const report = await writeNextScene(book, llm, { sceneChars: 500 });
    expect(report.attempts[0]!.issues).toEqual([
      { type: '超自然', fact: ghostIssue.fact, claim: ghostIssue.reason, evidence: ghostIssue.evidence },
    ]);
    expect(report.chosenAttempt).toBe(2);
    const retry = llm.calls.find((c) => c.step === 'write-2')!.prompt;
    expect(retry).toContain('以前文和题材约定为准');
    expect(retry).toContain('录音机上的水珠逆着重力');
  });

  it('导入旧稿后马上写题材约定，写第一场之前就能看、能改', async () => {
    const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-')), '雨夜来信');
    const imported: Extract = { summary: '林晚收到照片。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
    const { llm, faux } = fakeLlm([JSON.stringify(imported), GENRE]);
    await importText(book, llm, opening);
    expect(faux.getPendingResponseCount()).toBe(0);
    expect(llm.calls.map((c) => c.step)).toEqual(['extract', 'genre']);
    expect(await book.controlDoc('genre')).toBe(GENRE);
  });

  it('新书还没有作者意图和正文时不写', async () => {
    const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-')), '空书');
    const { llm } = fakeLlm([JSON.stringify(plan), clean, noIssues, JSON.stringify(extract)]);
    await writeNextScene(book, llm, { sceneChars: 500, direction: '林晚回到灯塔' });
    expect(llm.calls[0]!.step).toBe('plan');
    expect(await book.controlDoc('genre')).toBe('');
  });
});

describe('当前重点：已经做到的不再重复', () => {
  const hooks: State['hooks'] = [
    { id: 'H1', text: '照片是谁寄来的', status: 'resolved', opened: 1, resolved: 3 },
    { id: 'H2', text: '钥匙能打开哪扇门', status: 'open', opened: 2 },
  ];
  const state = { version: 1, scenes: [], characters: [], hooks, facts: [], relations: [], nextHookId: 3 } as State;

  it('包含已解决悬念原文的行标出第几场做到的；用来检索的只有还没做到的行', () => {
    const focus = '给这件旧事一个符合题材约定的解释：照片是谁寄来的\n给这件旧事一个符合题材约定的解释：钥匙能打开哪扇门\n让林晚去码头';
    const r = focusForPrompt(focus, state);
    expect(r.text).toBe([
      '给这件旧事一个符合题材约定的解释：照片是谁寄来的（第 3 场已经做到了，不要再重复）',
      '给这件旧事一个符合题材约定的解释：钥匙能打开哪扇门',
      '让林晚去码头',
    ].join('\n'));
    expect(r.query).not.toContain('照片');
    expect(r.query).toContain('钥匙能打开哪扇门');
    // 悬念重新打开（比如撤回了解决它的那一场），标记就没有了
    const reopened = { ...state, hooks: [{ ...hooks[0]!, status: 'open' as const, resolved: undefined }, hooks[1]!] };
    expect(focusForPrompt(focus, reopened).text).not.toContain('已经做到了');
  });

  it('当前重点没超上限时，加了“已经做到了”的标注也不会挤掉还没做到的行', () => {
    // 四行都做到了，只有最后一行还没做到；原文 334 字，标注以后超过 400 字
    const done = Array.from({ length: 4 }, (_, i) => ({ id: `H${i + 1}`, text: `第${i + 1}件旧事的来龙去脉`.padEnd(70, '查'), status: 'resolved' as const, opened: 1, resolved: 3 }));
    const st = { ...state, hooks: done };
    const focus = [...done.map((h) => `给这件旧事一个解释：${h.text}`), '让林晚去码头找老船工问那年的事'].join('\n');
    expect(focus.length).toBeLessThanOrEqual(LIMITS.focus);
    const marked = focus.split('\n').map((l, i) => (i < 4 ? `${l}（第 3 场已经做到了，不要再重复）` : l)).join('\n');
    expect(marked.length).toBeGreaterThan(LIMITS.focus);
    const r = focusForPrompt(focus, st);
    expect(r.text.length).toBeLessThanOrEqual(LIMITS.focus);
    expect(r.text.endsWith('让林晚去码头找老船工问那年的事')).toBe(true);
    // 去掉的是整行，留下的做到的行都带着标注：做完的事不会看起来像新要求
    for (const line of r.text.split('\n').slice(0, -1)) expect(line).toMatch(/（第 3 场已经做到了，不要再重复）$/);
    // 从前往后去掉，够了就停，顺序不变
    expect(r.text).not.toContain('第1件旧事');
    expect(r.text.split('\n')[0]).toContain('第2件旧事');
  });

  it('去掉做到的行时，它下面缩进的子条目一起去掉；还没做到的行顺序不变', () => {
    const done = { id: 'H1', text: '第一件旧事的来龙去脉'.padEnd(150, '查'), status: 'resolved' as const, opened: 1, resolved: 3 };
    const st = { ...state, hooks: [done] };
    const focus = ['先写林晚去码头', `给这件旧事一个解释：${done.text}`, '  - 解释的时候让周叙在场'.padEnd(218, '，'), '最后让她回到家'].join('\n');
    expect(focus.length).toBeLessThanOrEqual(LIMITS.focus);
    expect(focus.length + '（第 3 场已经做到了，不要再重复）'.length).toBeGreaterThan(LIMITS.focus);
    const r = focusForPrompt(focus, st);
    expect(r.text).toBe('先写林晚去码头\n最后让她回到家');
  });

  it('用全角空格缩进的段落不是子条目：第一行做到了，后面还没做到的段落照样留着', () => {
    const done = { id: 'H1', text: '第一件旧事的来龙去脉'.padEnd(60, '查'), status: 'resolved' as const, opened: 1, resolved: 3 };
    const st = { ...state, hooks: [done] };
    const para = ['\u3000\u3000先写林晚去码头'.padEnd(160, '，'), '\u3000\u3000最后让她回到家'.padEnd(160, '，')];
    const focus = [`给这件旧事一个解释：${done.text}`, ...para].join('\n');
    expect(focus.length).toBeLessThanOrEqual(LIMITS.focus);
    expect(focus.length + 18).toBeGreaterThan(LIMITS.focus);
    const r = focusForPrompt(focus, st);
    expect(r.text).toBe(para.join('\n'));
  });

  it('还没做到的上级下面、已经做到的子条目也会先被去掉', () => {
    const done = { id: 'H1', text: '第一件旧事的来龙去脉'.padEnd(80, '查'), status: 'resolved' as const, opened: 1, resolved: 3 };
    const st = { ...state, hooks: [done] };
    const focus = ['这几场要做的事：', `  - 给这件旧事一个解释：${done.text}`, '  - 让林晚去码头'.padEnd(150, '，'), '最后让她回到家'.padEnd(140, '，')].join('\n');
    expect(focus.length).toBeLessThanOrEqual(LIMITS.focus);
    expect(focus.length + 18).toBeGreaterThan(LIMITS.focus);
    const r = focusForPrompt(focus, st);
    expect(r.text).not.toContain('第一件旧事');
    expect(r.text.split('\n')).toHaveLength(3);
    expect(r.text.endsWith('，')).toBe(true);
  });

  it('运行记录里看得出当前重点去掉了做到的行', async () => {
    const book = await seededBook();
    const st = await book.state();
    const done = Array.from({ length: 4 }, (_, i) => ({ id: `H${i + 2}`, text: `第${i + 1}件旧事的来龙去脉`.padEnd(70, '查'), status: 'resolved' as const, opened: 1, resolved: 1 }));
    st.hooks.push(...done);
    st.nextHookId = 6;
    await writeFile(book.statePath, JSON.stringify(st), 'utf8');
    await book.setControlDoc('focus', [...done.map((h) => `给这件旧事一个解释：${h.text}`), '让林晚去码头找老船工问那年的事'].join('\n'));
    const { llm } = fakeLlm([JSON.stringify(plan), clean, noIssues, JSON.stringify(extract)]);
    const report = await writeNextScene(book, llm, { sceneChars: 500 });
    const trace = JSON.parse(await readFile(join(report.runDir, 'context.json'), 'utf8'));
    const f = trace.plan.find((x: { name: string }) => x.name === 'focus');
    expect(f.truncated).toBe(true);
    expect(f.originalChars).toBeGreaterThan(LIMITS.focus);
    // 规划看到了还没做到的那行，去掉的是最前面那条做到的
    const planPrompt = llm.calls.find((c) => c.step === 'plan')!.prompt;
    expect(planPrompt).toContain('让林晚去码头找老船工问那年的事');
    expect(planPrompt).not.toContain('第1件旧事');
  });

  it('第一行的缩进在保存时被去掉了：同一类列表符号的行算它的平级，不会被当成子条目去掉', () => {
    const done = { id: 'H1', text: '第一件旧事的来龙去脉'.padEnd(150, '查'), status: 'resolved' as const, opened: 1, resolved: 3 };
    const st = { ...state, hooks: [done] };
    // 原文每行都是“  - ”开头，保存时第一行的两个空格被去掉了
    const focus = [`- 给这件旧事一个解释：${done.text}`, '  - 让林晚去码头'.padEnd(110, '，'), '  - 最后让她回到家'.padEnd(110, '，')].join('\n');
    expect(focus.length).toBeLessThanOrEqual(LIMITS.focus);
    expect(focus.length + 18).toBeGreaterThan(LIMITS.focus);
    const r = focusForPrompt(focus, st);
    expect(r.text.split('\n')).toHaveLength(2);
    expect(r.text).toContain('让林晚去码头');
    expect(r.text).toContain('最后让她回到家');
  });

  it('“3.5万”这种数字不是列表符号；（1）① 一、 是', () => {
    const done = { id: 'H1', text: '第一件旧事的来龙去脉'.padEnd(120, '查'), status: 'resolved' as const, opened: 1, resolved: 3 };
    const st = { ...state, hooks: [done] };
    const keep = '\u3000\u30003.5万块钱的去向要在这几场里交代清楚'.padEnd(230, '，');
    const focus = [`给这件旧事一个解释：${done.text}`, '  （1）先让周叙在场', '  ① 再让林晚自己查出来', '  一、最后交代清楚', keep].join('\n');
    expect(focus.length).toBeLessThanOrEqual(LIMITS.focus);
    expect(focus.length + 18).toBeGreaterThan(LIMITS.focus);
    expect(focusForPrompt(focus, st).text).toBe(keep);
  });

  it('写下一场时，规划看到的是标过的当前重点（写作只照规划写，不看当前重点）', async () => {
    const book = await seededBook();
    const st = await book.state();
    st.hooks[0] = { ...st.hooks[0]!, status: 'resolved', resolved: 1 };
    await writeFile(book.statePath, JSON.stringify(st), 'utf8');
    await book.setControlDoc('focus', '给这件旧事一个符合题材约定的解释：照片是谁寄来的');
    const { llm } = fakeLlm([JSON.stringify(plan), clean, noIssues, JSON.stringify(extract)]);
    await writeNextScene(book, llm, { sceneChars: 500 });
    expect(llm.calls.find((c) => c.step === 'plan')!.prompt).toContain('照片是谁寄来的（第 1 场已经做到了，不要再重复）');
    expect(await book.controlDoc('focus')).toBe('给这件旧事一个符合题材约定的解释：照片是谁寄来的');   // 文件不改
  });
});

describe('一致性检查看得到上一场的结尾', () => {
  it('上一场最后一段原文固定放进检查的提示词，写作的“较早原文”里不重复', async () => {
    const book = await seededBook();
    let state = await book.state();
    const second = `${clean.trim()}\n周叙连夜赶回了省城，临走说这个月都不会再回来。`;
    state = { ...state, scenes: [...state.scenes, { index: 2, source: 'generated', chars: second.length, summary: '林晚翻出旧日记。', createdAt: '2026-11-23T00:00:00Z' }] };
    await book.commit(second, state);
    const draft = [
      '天快亮的时候，周叙还坐在客厅的旧沙发上，外套搭在扶手上，一整夜都没有离开过这间屋子。',
      '林晚从厨房端出两杯热茶，一杯放在他手边，一杯自己捧着，靠在窗台上看楼下的早点摊支起雨棚。',
      '“你就这么守了一夜？”她问。周叙揉了揉眼睛，说卷宗里有几页对不上，他想趁记得的时候再理一遍。',
      '茶几上摊着七八张复印件，边角都卷了起来，最上面那张用红笔圈出了一个地名，旁边打了个问号。',
      '林晚没有接话。她把窗帘拉开一半，灰白的天光落进来，照见地板上一串还没干透的泥脚印，从门口一直延伸到沙发旁边。',
      '楼道里传来邻居开门的声音，接着是钥匙串碰在铁栏杆上的轻响，新的一天就这样开始了。',
    ].join('\n');
    const { llm } = fakeLlm([JSON.stringify(plan), draft, noIssues, JSON.stringify(extract)]);
    await writeNextScene(book, llm, { sceneChars: 500 });
    const check = llm.calls.find((c) => c.step === 'check-1')!.prompt;
    expect(check).toContain('周叙连夜赶回了省城，临走说这个月都不会再回来。');
    const write = llm.calls.find((c) => c.step === 'write-1')!.prompt;
    // 写作的提示词里这句只在【最近的原文】里出现一次
    expect(write.split('周叙连夜赶回了省城').length - 1).toBe(1);
  });
});

describe('导入很长、没有换行的旧稿', () => {
  it('每一块都不超过提取看得到的字数，原文一个字不丢，每一块都有摘要', async () => {
    const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-')), '长稿');
    const text = '林晚沿着码头一直走，走到尽头的灯塔下面才停住。'.repeat(900);            // 两万多字，一个换行都没有
    const imported: Extract = { summary: '林晚在码头。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
    const { llm } = fakeLlm([...Array(12).fill(JSON.stringify(imported)), GENRE]);
    const r = await importText(book, llm, text);
    expect(r.scenes).toBeGreaterThan(3);
    const state = await book.state();
    const scenes = await Promise.all(state.scenes.map((s) => book.sceneText(s.index)));
    for (const s of scenes) expect(s.trim().length).toBeLessThanOrEqual(LIMITS.scene);
    // 超长的一段在句末切成几段，除了多出来的换行，原文一个字不丢
    expect(scenes.join('').replace(/\n/g, '')).toBe(text);
    for (const c of llm.calls.filter((x) => x.step === 'extract')) expect(c.prompt).not.toContain('……\n\n要求');
    expect(state.scenes.every((s) => s.summary === '林晚在码头。')).toBe(true);
  });
});

describe('新书的第一场', () => {
  it('提示词说清这是开篇：不让模型去接不存在的前文', async () => {
    const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-')), '空书');
    await book.setControlDoc('intent', '一个发生在海边小城的悬疑故事。');
    const first = { ...plan, characters: [], advanceHooks: [] };
    const { llm } = fakeLlm([GENRE, JSON.stringify(first), clean, noIssues, JSON.stringify({ ...extract, resolvedHooks: [] })]);
    await writeNextScene(book, llm, { sceneChars: 500 });
    const prompt = (step: string) => llm.calls.find((c) => c.step === step)!.prompt;
    for (const step of ['plan', 'write-1']) expect(prompt(step)).toContain('这是全书的第一场，还没有前文');
    expect(prompt('plan')).toContain('按作者意图开篇。');
    expect(prompt('plan')).not.toContain('根据前文合理发挥');
  });

  // 真模型：空书什么都不写直接 nh next，写出来的是一个人在没有窗户的库房里醒来、怀表倒着走
  const first = { ...plan, characters: [], advanceHooks: [] };
  const oneScene = () => fakeLlm([JSON.stringify(first), clean, noIssues, JSON.stringify({ ...extract, resolvedHooks: [] })]);
  const blank = async () => Book.create(await mkdtemp(join(tmpdir(), 'nh-')), '空书');

  it.each([
    ['什么都没写', async (_: Book) => {}, undefined],
    ['方向只有空格', async (_: Book) => {}, '  \n '],
    ['只写了题材约定：它只说不能出现什么，没说写什么', async (b: Book) => b.setControlDoc('genre', GENRE), undefined],
  ])('空书上%s：先提醒，不调用模型，什么都不存', async (_name, prepare, direction) => {
    const book = await blank();
    await prepare(book);
    const before = await readFile(join(book.dir, 'state.json'), 'utf8');
    const { llm } = oneScene();
    const error = await writeNextScene(book, llm, { sceneChars: 500, ...(direction === undefined ? {} : { direction }) }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NothingToStartFrom);
    expect((error as Error).message).toMatch(/还没有正文.*没有写。\n给第一场一个方向，或者先写几句作者意图/s);
    expect(llm.calls).toHaveLength(0);
    expect(await readFile(join(book.dir, 'state.json'), 'utf8')).toBe(before);
    expect(await readdir(join(book.dir, 'scenes'))).toEqual([]);
  });

  it.each([
    ['给了方向', async (_: Book) => {}, '林晚回到灯塔'],
    ['写了作者意图', async (b: Book) => b.setControlDoc('intent', '一个发生在海边小城的悬疑故事。'), undefined],
    ['写了当前重点', async (b: Book) => b.setControlDoc('focus', '第一场写林晚回到灯塔。'), undefined],
  ])('空书上%s：照常写第一场', async (_name, prepare, direction) => {
    const book = await blank();
    await book.setControlDoc('genre', GENRE);
    await prepare(book);
    const { llm } = oneScene();
    const r = await writeNextScene(book, llm, { sceneChars: 500, ...(direction === undefined ? {} : { direction }) });
    expect(r.index).toBe(1);
    expect((await book.state()).scenes).toHaveLength(1);
  });

  it('书里已经有正文：没写作者意图、没给方向也照常接着写', async () => {
    const book = await seededBook();
    expect(await book.controlDoc('intent')).toBe('');
    const { llm } = fakeLlm([JSON.stringify(plan), clean, noIssues, JSON.stringify(extract)]);
    expect((await writeNextScene(book, llm, { sceneChars: 500 })).index).toBe(2);
  });

  it('终端里 nh next：打出提醒和 -d 的写法，不写“出错”，退出码 1', async () => {
    const book = await blank();
    const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'next', book.dir, ...args], { encoding: 'utf8' });
    for (const args of [[], ['-k', '3']]) {
      const r = run(...args);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('这本书还没有正文');
      expect(r.stderr).toContain('加上 -d "第一场写什么"');
      expect(r.stderr).not.toContain('出错');
    }
    expect((await book.state()).scenes).toEqual([]);
  });
});

describe('查重也看写作提示词里给过的旧原文', () => {
  it('书长了以后，照抄开头片段照样查得出', async () => {
    const book = await seededBook({ maxRetries: 0 });
    // 再加 10 场各约 1000 字、互不相同的正文，开头早就不在最近 8000 字里了
    let seed = 11;
    const rand = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0);
    let state = await book.state();
    for (let i = 2; i <= 11; i++) {
      let text = '';
      while (text.length < 1000) text += String.fromCharCode(0x4e00 + (rand() % 3000)) + (text.length % 37 === 36 ? '。' : '');
      state = { ...state, scenes: [...state.scenes, { index: i, source: 'imported', chars: text.length, summary: `第${i}段`, createdAt: '2026-11-23T00:00:00Z' }] };
      await book.commit(text, state);
    }
    expect((await book.recentText(state, 8000)).includes(opening.trim().slice(0, 40))).toBe(false);
    const { llm } = fakeLlm([JSON.stringify(plan), opening]);
    await expect(writeNextScene(book, llm, { sceneChars: 500 })).rejects.toThrow(/都不能用（第 1 版和前文重合/);
    expect(llm.calls.find((c) => c.step === 'write-1')!.prompt).toContain(opening.trim().slice(0, 40));
  });
});

describe('重写提示', () => {
  const rep = { selfRepeat: 0, overlapPrev: 0, snippets: [], longestCopy: '' };
  const addr = (evidence: string) => ({ type: '称呼' as const, fact: '周叙是林晚的父亲', claim: '林晚管父亲周叙叫“二叔”，该叫“爸”', evidence });
  const contra = [
    { type: '矛盾' as const, fact: '那是十二年前失踪的妹妹', claim: '开头说失踪了十二年', evidence: '思绪飘回了十年前' },
    { type: '矛盾' as const, fact: '约定的日期是十月十七日', claim: '约定的是十七日', evidence: '约定的日期是十月十九日' },
  ];

  it('叫错的地方再多，后面的矛盾也列得出来；同一种叫错只列一次', () => {
    const many = Array.from({ length: 7 }, (_, i) => addr(`二叔，第${i + 1}句话你到底瞒了我什么`));
    const note = retryNoteFor(['称呼不对 7 处', '和前文矛盾 2 处'], rep, '', [...many, ...contra], { guide: '说到周叙，林晚叫“爸”' });
    expect(note.length).toBeLessThanOrEqual(LIMITS.retryNote + 2);
    expect(note.match(/林晚管父亲周叙叫“二叔”/g)).toHaveLength(1);
    expect(note).toContain('称呼各叫各的，不要跟着别人改：说到周叙，林晚叫“爸”');
    expect(note).toContain('思绪飘回了十年前');
    expect(note).toContain('约定的日期是十月十九日');
  });

  it('前几版查出的矛盾，后面没过代码检查的版本重写时也带着', () => {
    const note = retryNoteFor(['这一场内部重复 87.0%'], rep, '', undefined, { earlier: contra });
    expect(note).toContain('前几版出过的矛盾，这次也不要再写回去');
    expect(note).toContain('思绪飘回了十年前');
    expect(note).toContain('计划里的情节点如果和前文或题材约定冲突，以前文和题材约定为准');
    // 这一版自己又查出来的，不重复列
    const again = retryNoteFor(['和前文矛盾 1 处'], rep, '', [contra[0]!], { earlier: contra });
    expect(again.match(/思绪飘回了十年前/g)).toHaveLength(1);
    expect(again).toContain('约定的日期是十月十九日');
  });

  it('只是太短或被截断：说该怎么改，不说“不要再出现这些句子”', () => {
    const short = retryNoteFor(['只有 118 字'], rep, '', undefined, { target: 500 });
    expect(short).toContain('这次把每个情节点都展开写，篇幅要到 500 字左右');
    expect(short).not.toContain('不要再出现这些句子');
    const cut = retryNoteFor(['写到长度上限被截断'], rep, '', undefined, { target: 500 });
    expect(cut).toContain('写到“结尾停在”的位置就收住');
    expect(cut).not.toContain('不要再出现这些句子');
    expect(retryNoteFor(['这一场内部重复 87.0%'], rep, '', undefined)).toContain('这次换一种写法，不要再出现这些句子');
  });

  it('写作时：第 1 版查出矛盾，第 2 版复读，第 3 版的提示里还有那处矛盾', async () => {
    const book = await seededBook();
    const looped = Array(8).fill('她推开门，冷风灌进来，走廊尽头的灯一闪一闪，像是有人在远处眨眼。').join('\n');
    const { llm } = fakeLlm([JSON.stringify(plan), wrongYears, JSON.stringify({ checks: [yearsIssue] }), looped, clean, noIssues, JSON.stringify(extract)]);
    await writeNextScene(book, llm, { sceneChars: 500 });
    const third = llm.calls.find((c) => c.step === 'write-3')!.prompt;
    expect(third).toContain('内部重复');
    expect(third).toContain('前几版出过的矛盾，这次也不要再写回去');
    expect(third).toContain('思绪飘回了十年前');
  });
});

describe('写作资料不能漏进正文', () => {
  it('发给写作的规划里，悬念编号换成悬念的文字，场次编号换成“前面”', async () => {
    const state = await (await seededBook()).state();
    const { plan: p } = sanitizePlan({
      ...plan,
      goal: '推进H1的线索',
      beats: ['林晚想起照片（呼应H1）', '她回想第3场里周叙说的话', 'H99的事先不提'],
      mustAvoid: ['避免重复第31-32场的内容'],
      advanceHooks: ['H1'],
    }, state);
    expect(p.goal).toBe('推进“照片是谁寄来的”的线索');
    expect(p.beats).toEqual(['林晚想起照片', '她回想前面里周叙说的话', '的事先不提']);
    expect(p.mustAvoid).toEqual(['避免重复前面的内容']);
    expect(p.advanceHooks).toEqual(['H1']);                       // 编号本身还留着，用来挑悬念
  });

  it('每一版都有问题时，漏了写作资料的版本排在有矛盾的版本后面', async () => {
    const book = await seededBook({ maxRetries: 1 });
    const leaked = clean.replace('她转身回到客厅。', '她转身回到客厅。前文已确立周叙是当年的警察。');
    const { llm } = fakeLlm([JSON.stringify(plan), leaked, wrongBoth, JSON.stringify({ checks: [yearsIssue, dinnerIssue] }), JSON.stringify(extract)]);
    const report = await writeNextScene(book, llm, { sceneChars: 500 });
    expect(report.attempts.map((a) => a.problems.length > 0)).toEqual([true, true]);
    expect(report.chosenAttempt).toBe(2);                         // 两处矛盾也比漏出“前文已确立”好
    expect(await book.sceneText(2)).not.toContain('前文');
  });

  it('正文里出现悬念编号就重写，重写提示里点出那一句', async () => {
    const book = await seededBook();
    const leaked = clean.replace('她转身回到客厅。', '她转身回到客厅。H1的谜团在此刻有了着落。');
    const { llm } = fakeLlm([JSON.stringify(plan), leaked, clean, noIssues, JSON.stringify(extract)]);
    const report = await writeNextScene(book, llm, { sceneChars: 500 });
    expect(report.attempts[0]!.problems.join()).toContain('正文里出现了写作资料的说法：“');
    expect(report.attempts[0]!.problems.join()).toContain('H1的谜团');
    // 有问题的版本不做一致性检查，直接重写
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'write-2', 'check-2', 'extract']);
    const note = llm.calls.find((c) => c.step === 'write-2')!.prompt;
    expect(note).toContain('H1的谜团');
    expect(note).toContain('小说正文里不能出现悬念编号');
    expect(report.chosenAttempt).toBe(2);
    expect(await book.sceneText(2)).not.toContain('H1');
  });
});
