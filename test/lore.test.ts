import { mkdtemp, readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { describe, expect, it } from 'vitest';
import { Book, type Config, type State } from '../src/book.js';
import { LIMITS, promptCap } from '../src/context.js';
import { Llm } from '../src/llm.js';
import { LORE_TEXT_MAX, conflictNote, loreConflicts, loreCopied, loreLine, loreSection, matchLore, parseLore } from '../src/lore.js';
import { retryNoteFor, writeNextScene, type Plan } from '../src/pipeline.js';
import { askBook } from '../src/session.js';

const json = (x: unknown) => JSON.stringify(x);

function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}

const WATER = '武夷岩茶，焙火后干仓存放，隔一两年复焙一次，不靠受潮陈化。';
const GOLD = '茯砖茶上长的一种益生菌，只在黑茶上有；绿茶和岩茶上长出黄斑就是发霉。';
const LEDGER = '现代账本用斤和公斤记，不用石、担这些旧单位。';
const LORE = `## 老丛水仙
触发：老枞水仙、水仙茶
写法：${WATER}
不能同段出现：湿仓、菌群

## 金花
写法：${GOLD}
不能同段出现：毛峰

## 情境：看账本
触发：账本、账目
写法：${LEDGER}
`;

describe('parseLore：解析作者写的词条', () => {
  it('名称本身也是触发词；情境词条只按“触发”里写的词找', () => {
    const { entries, problems } = parseLore(LORE);
    expect(problems).toEqual([]);
    expect(entries).toEqual([
      { name: '老丛水仙', triggers: ['老丛水仙', '老枞水仙', '水仙茶'], text: WATER, avoid: ['湿仓', '菌群'] },
      { name: '金花', triggers: ['金花'], text: GOLD, avoid: ['毛峰'] },
      { name: '看账本', triggers: ['账本', '账目'], text: LEDGER, avoid: [] },
    ]);
  });

  it('写法可以分几行写；列表符号、半角冒号、“别名”“触发词”“不能同段”都认', () => {
    const { entries, problems } = parseLore('## 地契\n- 别名: 老地契，“红契”\n- 写法: 盖过官印的旧地契叫红契。\n没盖印的叫白契。\n- 不能同段: 抵押登记\n\n## 白茶\n触发词：老白茶\n写法：日晒萎凋，不炒不揉。');
    expect(problems).toEqual([]);
    expect(entries[0]).toEqual({ name: '地契', triggers: ['地契', '老地契', '红契'], text: '盖过官印的旧地契叫红契。没盖印的叫白契。', avoid: ['抵押登记'] });
    expect(entries[1]!.triggers).toEqual(['白茶', '老白茶']);
  });

  it('标题下面直接写的话当成写法', () => {
    expect(parseLore('## 金花\n茯砖茶上长的益生菌。').entries).toEqual([{ name: '金花', triggers: ['金花'], text: '茯砖茶上长的益生菌。', avoid: [] }]);
  });

  it('用不上的地方不报错，告诉作者是哪一处', () => {
    const long = '焙火要看天气，'.repeat(30);
    const { entries, problems } = parseLore([
      '这一行不在任何词条下面',
      '## 石',
      '触发：石、担、旧制单位',
      '写法：旧制的容量单位，现代账本不用。',
      '## 空的',
      '触发：空的东西',
      '## 金花',
      `写法：${GOLD}`,
      '## 金花',
      '写法：另一种说法。',
      '## 情境：对账',
      '写法：对账要两个人在场。',
      '## 焙火',
      `写法：${long}`,
      '不能同段出现：焙火间、火、烘干机',
    ].join('\n'));
    expect(entries.map((e) => e.name)).toEqual(['石', '金花', '焙火']);
    // 单字的触发词太容易误中（“石头”“担心”）：不用，但“旧制单位”还能触发这一条
    expect(entries[0]!.triggers).toEqual(['旧制单位']);
    // 写法超出上限：在句末截，不带省略号
    expect(entries[2]!.text.length).toBeLessThanOrEqual(LORE_TEXT_MAX);
    expect(entries[2]!.text.endsWith('焙火要看天气')).toBe(true);
    // 不能同段出现的词就在触发词里（“焙火间”包含“焙火”不算，“火”是单字）：留下的只有“烘干机”和“焙火间”
    expect(entries[2]!.avoid).toEqual(['焙火间', '烘干机']);
    expect(problems).toEqual([
      '第一条词条前面的文字没有用：每条词条要以“## 名称”开头',
      '“石”的触发词“石”、“担”只有一个字，太容易误中，没有用',
      '“空的”没有写法，不会用',
      '有两条“金花”，后一条没有用',
      '“对账”没有能用的触发词，不会用：情境词条要在“触发：”里写出会提到它的词',
      `“焙火”的写法有 ${long.length} 字，超过 ${LORE_TEXT_MAX} 字，只用到“${entries[2]!.text.slice(-10)}”为止`,
      '“焙火”的不能同段出现里，“火”只有一个字，太容易误中，没有用',
    ]);
  });

  it('不能同段出现的词就在触发词里面：每次都会算冲突，不用它', () => {
    const { entries, problems } = parseLore('## 老丛水仙\n写法：岩茶。\n不能同段出现：水仙、湿仓');
    expect(entries[0]!.avoid).toEqual(['湿仓']);
    expect(problems).toEqual(['“老丛水仙”的不能同段出现里，“水仙”就在触发词里，每次都会算冲突，没有用']);
  });

  it('不能同段出现的词在写法里也用了：模型照着写法写就会算冲突，不用它', () => {
    const { entries, problems } = parseLore('## 老丛水仙\n写法：岩茶，干仓存放，不进湿仓。\n不能同段出现：湿仓、菌群');
    expect(entries[0]!.avoid).toEqual(['菌群']);
    expect(problems).toEqual(['“老丛水仙”的不能同段出现里，“湿仓”在写法里也用了，模型照着写法写就会算冲突，没有用：写法里换个说法']);
  });

  it('没按格式写：一条词条也没有时说清楚该怎么写；空文件和单个 # 的标题不算问题', () => {
    expect(parseLore('老丛水仙是岩茶，要干仓存放。')).toEqual({ entries: [], problems: ['没有找到词条：每条词条要以“## 名称”开头，下面写“触发：”“写法：”'] });
    expect(parseLore('')).toEqual({ entries: [], problems: [] });
    expect(parseLore('# 茶\n## 金花\n写法：益生菌。').problems).toEqual([]);
  });
});

describe('词条什么时候放进提示词', () => {
  const { entries } = parseLore(LORE);

  it('触发词原样出现才算，不分大小写；沾边的词不算', () => {
    expect(matchLore(entries, ['院子里的水仙花开了，桌上摆着一盆金边吊兰。'])).toEqual([]);
    expect(matchLore(entries, ['她泡了一壶水仙茶。'])).toEqual([{ name: '老丛水仙', trigger: '水仙茶', source: 0 }]);
    const en = parseLore('## Type-4 船壳\n写法：双层钢板。').entries;
    expect(matchLore(en, ['那艘船用的是 type-4 船壳'])).toHaveLength(1);
  });

  it('排在前面的文字里提到的优先，同一份文字里先提到的优先', () => {
    const hits = matchLore(entries, ['先看账本', '她想起那批老枞水仙，又想起砖茶上的金花']);
    expect(hits).toEqual([
      { name: '看账本', trigger: '账本', source: 0 },
      { name: '老丛水仙', trigger: '老枞水仙', source: 1 },
      { name: '金花', trigger: '金花', source: 1 },
    ]);
    // 两份文字里都提到的，按靠前的那一份算
    expect(matchLore(entries, ['金花', '金花和账目'])[0]).toEqual({ name: '金花', trigger: '金花', source: 0 });
  });

  it('文字里用的是别的叫法时注明，模型才知道说的是同一个东西', () => {
    expect(loreLine(entries[0]!, '老枞水仙')).toBe(`- 老丛水仙（也写作“老枞水仙”）：${WATER}`);
    expect(loreLine(entries[0]!)).toBe(`- 老丛水仙：${WATER}`);
  });

  it('合计不超过上限；一条放不下就试后面短一点的，没放进去的记下来', () => {
    const all = loreSection(entries, ['老丛水仙、金花、账本'], 600);
    expect(all.used.map((h) => h.name)).toEqual(['老丛水仙', '金花', '看账本']);
    expect(all.text.split('\n')).toHaveLength(3);
    expect(all.allChars).toBe(all.text.length);
    expect(all.cut).toEqual([]);

    // 上限正好放得下第一条和第三条：第二条长一点，放不下，跳过它接着试第三条
    const [first, second, third] = all.text.split('\n') as [string, string, string];
    expect(second.length).toBeGreaterThan(third.length);
    const max = first.length + 1 + third.length + 1;
    const tight = loreSection(entries, ['老丛水仙、金花、账本'], max);
    expect(tight.used.map((h) => h.name)).toEqual(['老丛水仙', '看账本']);
    expect(tight.cut.map((h) => h.name)).toEqual(['金花']);
    expect(tight.text.length).toBeLessThanOrEqual(max);
    expect(tight.allChars).toBe(all.text.length);

    expect(loreSection(entries, ['什么都没提到'], 600)).toEqual({ text: '', allChars: 0, used: [], cut: [] });
  });
});

describe('loreConflicts：触发词和“不能同段出现”的词写在了同一段', () => {
  const { entries } = parseLore(LORE);

  it('同一段里分在两句也算；分在两段不算', () => {
    const same = '那箱毛峰受了潮。她掀开盖子，叶面上长出了一层金花。';
    expect(loreConflicts(entries, same)).toEqual([{ name: '金花', trigger: '金花', term: '毛峰', snippet: '那箱毛峰受了潮。她掀开盖子，叶面' }]);
    expect(loreConflicts(entries, '那箱毛峰受了潮。\n隔壁的茯砖上长出了一层金花。')).toEqual([]);
  });

  it('用别名提到的也查；同一条词条的同一个词只报一次', () => {
    const text = '陆衡想把老枞水仙挪进湿仓，靠菌群养着。\n过了一会儿他又说，水仙茶还是进湿仓好。';
    expect(loreConflicts(entries, text).map((c) => `${c.trigger}+${c.term}`)).toEqual(['老枞水仙+湿仓', '老枞水仙+菌群']);
  });

  it('没有写“不能同段出现”的词条不查', () => {
    expect(loreConflicts(entries, '账本上记着三十石谷子。')).toEqual([]);
  });

  it('重写提示点出是哪两个词，并附上作者的写法', () => {
    const cs = loreConflicts(entries, '陆衡想把老丛水仙挪进湿仓，靠菌群养着。');
    expect(conflictNote(entries, cs, 300)).toBe(`“老丛水仙”不能和“湿仓”、“菌群”写在同一段，按词条写：${WATER}`);
    expect(conflictNote(entries, cs, 30).length).toBeLessThanOrEqual(32);
  });
});

describe('loreCopied：把词条的原话搬进了正文', () => {
  const { entries } = parseLore(LORE);
  it('只和这一次给模型看过的词条比，不管标点', () => {
    const text = '“这是武夷岩茶。焙火后干仓存放，隔一两年复焙一次，不靠受潮陈化！”他说。';
    expect(loreCopied(entries, ['老丛水仙'], text)).toBe('武夷岩茶焙火后干仓存放隔一两年复焙一次不靠受潮陈化');
    expect(loreCopied(entries, ['金花'], text).length).toBeLessThan(8);
    expect(loreCopied(entries, [], text)).toBe('');
  });
});

// ---------- 写一场 ----------

const opening = [
  '沈知秋推开茶庄后门的时候，雨刚停，青石板上还汪着水。她在门槛上站了一会儿，才把伞靠在墙角。',
  '铺子里没有开灯。柜台后面那排锡罐在暗处泛着一点冷光，最末一只的标签是爷爷的字，写着年份，墨色已经淡了。',
  '“回来了？”陆衡从楼梯上探出半个身子，袖口卷到手肘，“二楼那批老丛水仙我没敢动，等你来看。”',
  '她应了一声，没有马上上去。算盘还摆在老地方，底下压着一张没写完的单子，是二叔的笔迹。',
  '“二叔呢？”',
  '“去镇上了，说是天黑前回来。”陆衡顿了顿，“他让我告诉你，这个月的流水他已经对过一遍了。”',
].join('\n');

const good = [
  '沈知秋把二楼的窗推开一条缝，木架上的茶箱一只只码得整齐。她掀开最上面那只的箱盖，锡纸包得严实，凑近了能闻到焙火留下的焦糖气。',
  '“这批老丛水仙，你爷爷每隔两年就要复焙一回。”陆衡站在楼梯口，手里还拎着那只炭笼，“今年该轮到了。”',
  '她没有接话，只是把箱盖重新合上，指腹在箱角那行褪色的毛笔字上停了一下。字是爷爷的，写的是年份。',
  '楼下传来铜铃的响声，有人推门进来，又很快退了出去。她听了一会儿，转身去拿挂在墙上的那串钥匙。',
  '“先把炭备上吧，”她说，“等天晴透了再开箱。”',
  '陆衡点点头，拎着炭笼下楼去了。木楼梯在他脚下一级一级地响，响到拐角处停了一停，又接着往下。',
  '她一个人在架子前站着，把钥匙一把一把数过去，数到第七把的时候，听见后院的水缸里落进了一片叶子。',
].join('\n');

/** 和词条冲突：老丛水仙和湿仓、菌群写在了同一段 */
const wet = [
  '沈知秋上了二楼，木架上的茶箱蒙着一层薄灰。她用袖口擦了擦最外面那只，箱板上的漆已经起了皮。',
  '“我想过了，”陆衡跟在后面，声音压得很低，“这批老丛水仙不如挪进湿仓里养着，湿气重一些，菌群长起来，转化得也快。”',
  '她回头看了他一眼，没有说好，也没有说不好。窗纸被风吹得一鼓一鼓，屋里的光跟着明明暗暗。',
  '“谁教你的？”',
  '“镇上收茶的老板都这么说。”他把手里的抹布拧了一把，水滴在地板的缝里，很快就看不见了。',
  '她蹲下去，把最底下那只箱子往外拖了半尺。箱底压着一张旧报纸，日期是十二年前的秋天。',
  '楼梯那头有人咳嗽了一声，两个人都没有回头。',
].join('\n');

/** 只有一处冲突：只提到湿仓 */
const damp = wet.replace('湿气重一些，菌群长起来，转化得也快', '湿气重一些，转化得也快');

/** 把词条的原话搬进了对白 */
const pasted = good.replace('你爷爷每隔两年就要复焙一回。', '说到底是武夷岩茶，焙火后干仓存放，隔一两年复焙一次，不靠受潮陈化。');

/** 代码查不出来、要靠一致性检查对照词条的写法 */
const cellar = good.replace('你爷爷每隔两年就要复焙一回。', '你爷爷一直放在地窖里受潮养着，说越潮越香。');

const plan: Plan = {
  goal: '沈知秋上二楼查看爷爷留下的老丛水仙',
  beats: ['沈知秋上二楼开箱查看', '陆衡说起今年该复焙了'],
  characters: ['沈知秋', '陆衡'],
  newCharacter: '',
  advanceHooks: [],
  mustAvoid: ['不要重复门口的对话'],
  ending: '她数着墙上的钥匙',
};
const extract = json({ summary: '沈知秋上二楼查看茶箱。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] });
const noIssues = json({ checks: [] });

async function teaBook(lore = LORE, overrides: Partial<Config> = {}): Promise<Book> {
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-lore-')), '沈家茶庄', { sceneChars: 500, ...overrides });
  const state: State = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 300, summary: '沈知秋回到茶庄，陆衡说二楼的老丛水仙等她来看。', createdAt: '2026-11-28T00:00:00Z' }],
    characters: [
      { name: '沈知秋', traits: '茶庄的继承人', status: '刚回到茶庄', firstScene: 1, lastScene: 1 },
      { name: '陆衡', traits: '茶庄的伙计', status: '在等沈知秋', firstScene: 1, lastScene: 1 },
    ],
    hooks: [],
    facts: [{ text: '二楼存着爷爷留下的一批老丛水仙', scene: 1 }],
    relations: [],
    nextHookId: 1,
  };
  await book.commit(opening, state);
  await book.setControlDoc('genre', '现代写实的家族故事，不出现超自然的东西。');
  if (lore) await book.setControlDoc('lore', lore);
  return book;
}

const section = (prompt: string, title: string) => {
  const from = prompt.indexOf(title);
  return prompt.slice(from, prompt.indexOf('\n\n', from));
};
const LORE_TITLE = '【词条（作者写定，以这里为准）】';

describe('写一场：提到的词条放进规划、写作和检查', () => {
  it('新书的 lore.md 只有说明，不算词条；没有词条时提示词里写“暂无”，也不写 lore.json', async () => {
    const book = await teaBook('');
    expect(await book.controlDoc('lore')).toBe('');
    const { llm } = fakeLlm([json(plan), good, noIssues, extract]);
    const report = await writeNextScene(book, llm);
    for (const step of ['plan', 'write-1', 'check-1']) {
      expect(section(llm.calls.find((c) => c.step === step)!.prompt, LORE_TITLE)).toBe(`${LORE_TITLE}\n（暂无）`);
    }
    expect(await readdir(report.runDir)).not.toContain('lore.json');
  });

  it('只放提到的词条：方向里用别名提到的排最前，没提到的不放；提取不看词条', async () => {
    const book = await teaBook();
    const { llm } = fakeLlm([json(plan), good, noIssues, extract]);
    const steps: string[] = [];
    const report = await writeNextScene(book, llm, { direction: '沈知秋先翻账目，再上楼看老枞水仙', onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });

    // 规划：方向里先提到账目，再提到老枞水仙；金花哪里都没提到
    expect(section(llm.calls[0]!.prompt, LORE_TITLE)).toBe(`${LORE_TITLE}\n- 看账本（也写作“账目”）：${LEDGER}\n- 老丛水仙（也写作“老枞水仙”）：${WATER}`);
    // 写作：计划里提到的排最前
    expect(section(llm.calls[1]!.prompt, LORE_TITLE)).toBe(`${LORE_TITLE}\n- 老丛水仙：${WATER}\n- 看账本（也写作“账目”）：${LEDGER}`);
    // 检查：只按新写的这一场和计划找，方向里的账目不算
    expect(section(llm.calls[2]!.prompt, LORE_TITLE)).toBe(`${LORE_TITLE}\n- 老丛水仙：${WATER}`);
    for (const c of llm.calls.slice(0, 3)) expect(c.prompt).not.toContain(GOLD);
    expect(llm.calls[3]!.step).toBe('extract');
    expect(llm.calls[3]!.prompt).not.toContain(WATER);
    expect(steps).toContain('用到的词条：老丛水仙、看账本');

    // 运行记录：每一步给模型看了哪几条
    const rec = JSON.parse(await readFile(join(report.runDir, 'lore.json'), 'utf8'));
    expect(rec.plan).toMatchObject({ used: [{ name: '看账本', trigger: '账目', source: 0 }, { name: '老丛水仙', trigger: '老枞水仙', source: 0 }], cut: [], conflicts: [], replanned: false });
    expect(rec.write.used.map((h: { name: string }) => h.name)).toEqual(['老丛水仙', '看账本']);
    expect(rec.attempts).toEqual([{ attempt: 1, conflicts: [], copied: '' }]);
    expect(rec.check).toEqual([{ attempt: 1, used: [{ name: '老丛水仙', trigger: '老丛水仙', source: 0 }], cut: [] }]);
    const trace = JSON.parse(await readFile(join(report.runDir, 'context.json'), 'utf8'));
    expect(trace.write.find((s: { name: string }) => s.name === 'lore')).toMatchObject({ truncated: false });
  });

  it('词条再多，每一步合计也不超过上限，提示词不超过 promptCap；放不下的记下来', async () => {
    const many = Array.from({ length: 9 }, (_, i) => `## 茶名${i}号\n写法：${`第${i}种茶的做法很讲究，`.repeat(14)}`).join('\n');
    const book = await teaBook(many);
    const { llm } = fakeLlm([json(plan), good, noIssues, extract]);
    const direction = `她把${Array.from({ length: 9 }, (_, i) => `茶名${i}号`).join('、')}都尝了一遍`;
    const report = await writeNextScene(book, llm, { direction });
    for (const c of llm.calls.slice(0, 2)) {
      const lore = section(c.prompt, LORE_TITLE).slice(LORE_TITLE.length + 1);
      expect(lore.length).toBeLessThanOrEqual(LIMITS.lore);
      expect(lore.split('\n').length).toBeGreaterThanOrEqual(3);
      const tpl = await readFile(new URL(`../prompts/${c.step.replace(/-\d+$/, '')}.md`, import.meta.url), 'utf8');
      expect(c.prompt.length).toBeLessThanOrEqual(promptCap(tpl));
    }
    const rec = JSON.parse(await readFile(join(report.runDir, 'lore.json'), 'utf8'));
    expect(rec.plan.used.length + rec.plan.cut.length).toBe(9);
    expect(rec.plan.cut.length).toBeGreaterThan(0);
    const trace = JSON.parse(await readFile(join(report.runDir, 'context.json'), 'utf8'));
    expect(trace.plan.find((s: { name: string }) => s.name === 'lore')).toMatchObject({ truncated: true });
  });

  it('书自己的提示词里没有 {{lore}}：照常写，代码把关照样做', async () => {
    const book = await teaBook();
    await mkdir(join(book.dir, 'prompts'));
    await writeFile(join(book.dir, 'prompts', 'write.md'), '接着写：\n{{recent}}\n{{retryNote}}\n', 'utf8');
    const { llm } = fakeLlm([json(plan), wet, good, noIssues, extract]);
    const report = await writeNextScene(book, llm);
    expect(llm.calls[1]!.prompt).not.toContain('词条');
    expect(report.attempts[0]!.problems.join()).toContain('和词条冲突');
    expect(llm.calls[2]!.prompt).toContain(`按词条写：${WATER}`);
    expect(report.chosenAttempt).toBe(2);
  });
});

describe('写一场：规划和词条冲突，带着词条重新规划一次', () => {
  const moldy = { ...plan, beats: ['沈知秋发现角落那箱毛峰受潮后长出了金花', '陆衡说这是好东西'] };

  it('规划自己引入的词，第一次没给它看词条：重新规划时放在最前面，并点出哪两个词不能写在一起', async () => {
    const book = await teaBook();
    const { llm, faux } = fakeLlm([json(moldy), json(plan), good, noIssues, extract]);
    const steps: string[] = [];
    const report = await writeNextScene(book, llm, { onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });

    expect(faux.getPendingResponseCount()).toBe(0);
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'plan-2', 'write-1', 'check-1', 'extract']);
    expect(llm.calls[0]!.prompt).not.toContain(GOLD);
    expect(llm.calls[0]!.prompt).not.toContain('上一版规划的问题');
    const again = llm.calls[1]!.prompt;
    expect(section(again, LORE_TITLE)).toBe(`${LORE_TITLE}\n- 金花：${GOLD}\n- 老丛水仙：${WATER}`);
    expect(again).toContain(`【上一版规划的问题】“金花”不能和“毛峰”写在同一段，按词条写：${GOLD}。重新规划这一场，按词条的写法安排。`);
    expect(steps).toContain('规划和词条冲突（“金花”和“毛峰”写在了一起），带着词条重新规划一次');
    // 用的是第二版规划
    expect(report.plan.beats).toEqual(plan.beats);
    expect(llm.calls[2]!.prompt).not.toContain('毛峰');
    const rec = JSON.parse(await readFile(join(report.runDir, 'lore.json'), 'utf8'));
    expect(rec.plan).toMatchObject({ replanned: true, conflicts: [{ name: '金花', term: '毛峰' }], left: [] });
    expect(rec.plan.used[0]).toEqual({ name: '金花', trigger: '金花', source: 0 });
    expect(JSON.parse(await readFile(join(report.runDir, 'plan-raw.json'), 'utf8')).beats).toEqual(plan.beats);
  });

  it('只重新规划一次：第二版还有冲突也接着写，写作时带着那条词条', async () => {
    const book = await teaBook();
    const still = { ...plan, beats: ['沈知秋翻出一箱长了金花的毛峰', '她把箱子合上'] };
    const { llm } = fakeLlm([json(moldy), json(still), good, noIssues, extract]);
    const steps: string[] = [];
    const report = await writeNextScene(book, llm, { onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'plan-2', 'write-1', 'check-1', 'extract']);
    expect(steps).toContain('重新规划以后还有和词条冲突的地方（“金花”和“毛峰”），写作时带着词条，写出来再查');
    expect(report.plan.beats).toEqual(still.beats);
    expect(section(llm.calls[2]!.prompt, LORE_TITLE)).toContain(`- 金花：${GOLD}`);
  });

  it('第二版冲突更多就还用第一版；mustAvoid 里写的不算冲突', async () => {
    const book = await teaBook();
    const worse = { ...plan, beats: ['沈知秋发现毛峰上长了金花', '陆衡要把老丛水仙搬进湿仓'] };
    const { llm } = fakeLlm([json(moldy), json(worse), good, noIssues, extract]);
    const report = await writeNextScene(book, llm);
    expect(report.plan.beats).toEqual(moldy.beats);

    const avoiding = { ...plan, mustAvoid: ['不要写老丛水仙进湿仓、靠菌群陈化'] };
    const second = fakeLlm([json(avoiding), good, noIssues, extract]);
    await writeNextScene(await teaBook(), second.llm);
    expect(second.llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'check-1', 'extract']);
  });

  it('重新规划没拿到合法的结果：沿用第一版，这一场照常写完', async () => {
    const book = await teaBook();
    const { llm } = fakeLlm([json(moldy), '不是 JSON', '{"goal"', '还不是', good, noIssues, extract]);
    const steps: string[] = [];
    const report = await writeNextScene(book, llm, { onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });
    expect(report.plan.beats).toEqual(moldy.beats);
    expect(steps.some((t) => t.startsWith('重新规划没有拿到合法的结果，沿用第一版规划'))).toBe(true);
    expect((await book.state()).scenes).toHaveLength(2);
  });
});

describe('写一场：正文和词条冲突就重写', () => {
  it('点出是哪两个词、附上作者的写法；没过的版本不花调用做一致性检查', async () => {
    const book = await teaBook();
    const { llm, faux } = fakeLlm([json(plan), wet, good, noIssues, extract]);
    const report = await writeNextScene(book, llm);

    expect(faux.getPendingResponseCount()).toBe(0);
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'write-2', 'check-2', 'extract']);
    expect(report.attempts[0]!.problems).toEqual(['和词条冲突：“老丛水仙”和“湿仓”、“老丛水仙”和“菌群”写在了同一段']);
    expect(report.attempts[0]!.loreConflicts).toHaveLength(2);
    expect(report.attempts[1]!.loreConflicts).toBeUndefined();
    const retry = llm.calls[2]!.prompt;
    expect(retry).toContain(`“老丛水仙”不能和“湿仓”、“菌群”写在同一段，按词条写：${WATER}`);
    // 只是和词条不符，不说“不要再出现这些句子”
    expect(retry).not.toContain('这次换一种写法');
    expect(report.chosenAttempt).toBe(2);
    expect((await book.sceneText(2)).trim()).toBe(good);
    const rec = JSON.parse(await readFile(join(report.runDir, 'lore.json'), 'utf8'));
    expect(rec.attempts.map((a: { conflicts: unknown[] }) => a.conflicts.length)).toEqual([2, 0]);
  });

  it('作者自己在方向里把两个词写在一起：是作者要的情节，这一场不查这一处，别的照查', async () => {
    const book = await teaBook();
    const proposed = { ...plan, beats: ['陆衡提议把老丛水仙挪进湿仓', '沈知秋不同意'] };
    // 正文里老丛水仙和湿仓、菌群都写在了一起：方向里只写了湿仓，菌群照样算
    const { llm } = fakeLlm([json(proposed), wet, damp, noIssues, extract]);
    const steps: string[] = [];
    const report = await writeNextScene(book, llm, { direction: '陆衡提议把老丛水仙挪进湿仓，\n沈知秋不同意', onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });
    // 规划照方向写，不重新规划
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'write-2', 'check-2', 'extract']);
    expect(steps).toContain('方向或当前重点里把“老丛水仙”和“湿仓”写在了一起：这一场不查这几处词条冲突');
    expect(report.attempts[0]!.problems).toEqual(['和词条冲突：“老丛水仙”和“菌群”写在了同一段']);
    expect(report.attempts[1]!.problems).toEqual([]);
    expect(report.chosenAttempt).toBe(2);
    const rec = JSON.parse(await readFile(join(report.runDir, 'lore.json'), 'utf8'));
    expect(rec.allowed).toEqual([expect.objectContaining({ name: '老丛水仙', term: '湿仓' })]);
  });

  it.each(['方向', '当前重点'])('%s 明确禁止的搭配仍然要重新规划、重写正文', async (source) => {
    const book = await teaBook(LORE, { maxRetries: 1 });
    const instruction = '上楼看看茶箱。绝不要把老丛水仙写成湿仓茶。';
    const direction = source === '方向' ? instruction : '上楼看看茶箱';
    if (source === '当前重点') await book.setControlDoc('focus', instruction);
    const proposed = { ...plan, goal: '把老丛水仙挪进湿仓' };
    const { llm } = fakeLlm([json(proposed), json(plan), damp, good, noIssues, extract]);
    const report = await writeNextScene(book, llm, { direction });
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'plan-2', 'write-1', 'write-2', 'check-2', 'extract']);
    expect(report.attempts[0]!.loreConflicts).toEqual([expect.objectContaining({ term: '湿仓' })]);
    expect(report.chosenAttempt).toBe(2);
    expect((await book.sceneText(2)).trim()).toBe(good);
  });

  it('每一版都冲突：保存冲突少的那一版，保存前补查矛盾，并提醒作者自己改', async () => {
    const book = await teaBook(LORE, { maxRetries: 1 });
    const { llm } = fakeLlm([json(plan), wet, damp, noIssues, extract]);
    const steps: string[] = [];
    const report = await writeNextScene(book, llm, { onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'write-2', 'check-2', 'extract']);
    expect(report.chosenAttempt).toBe(2);
    expect(report.attempts[1]!.loreConflicts).toEqual([expect.objectContaining({ name: '老丛水仙', term: '湿仓' })]);
    expect(steps).toContain('注意：每一版都有不合词条的地方，保存的这一版里“老丛水仙”和“湿仓”还写在同一段，需要自己改');
  });

  it('把词条的原话整句搬进正文也重写', async () => {
    const book = await teaBook();
    const { llm } = fakeLlm([json(plan), pasted, good, noIssues, extract]);
    const report = await writeNextScene(book, llm);
    expect(report.attempts[0]!.problems).toEqual(['照抄词条连续 25 字']);
    expect(llm.calls[2]!.prompt).toContain('照抄词条的是这一段：“武夷岩茶焙火后干仓存放隔一两年复焙一次不靠受潮陈化”，词条只是参考，换成故事里的人和事来写。');
    expect(report.chosenAttempt).toBe(2);
  });

  it('后面的版本因为别的原因重写时，前几版和词条不符的地方还带着', () => {
    const none = { selfRepeat: 0, overlapPrev: 0, snippets: [], longestCopy: '' };
    const lore = '“老丛水仙”不能和“湿仓”写在同一段，按词条写：武夷岩茶。';
    const issue = { type: '矛盾' as const, fact: '失踪了十二年', claim: '年数不对', evidence: '思绪飘回了十年前' };
    const withIssues = retryNoteFor(['和前文矛盾 1 处'], none, '', [issue], { lore });
    expect(withIssues).toContain('矛盾的地方：正文“思绪飘回了十年前”——年数不对。');
    expect(withIssues).toContain(`前几版和词条不符，这次也不要再写回去：${lore}`);
    const short = retryNoteFor(['只有 120 字'], none, '', undefined, { lore, target: 500 });
    expect(short).toContain(lore);
    expect(short).toContain('这次把每个情节点都展开写');
  });
});

describe('一致性检查对照词条', () => {
  it('正文违反了词条的写法，引用的是词条原句：算矛盾，带着它重写', async () => {
    const book = await teaBook();
    const issue = { fact: '武夷岩茶，焙火后干仓存放', evidence: '你爷爷一直放在地窖里受潮养着', reason: '词条写定干仓存放，正文写成受潮养着', verdict: '矛盾' };
    const { llm } = fakeLlm([json(plan), cellar, json({ checks: [issue] }), good, noIssues, extract]);
    const report = await writeNextScene(book, llm);
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'check-1', 'write-2', 'check-2', 'extract']);
    expect(report.attempts[0]!.issues).toEqual([{ type: '矛盾', fact: issue.fact, claim: issue.reason, evidence: issue.evidence }]);
    expect(report.chosenAttempt).toBe(2);
  });
});

describe('向书提问', () => {
  it('问到的词条也是回答的依据；没问到的不放', async () => {
    const book = await teaBook();
    const { llm } = fakeLlm(['只在黑茶上有。', '资料里没有。']);
    await askBook(book, llm, '金花是什么？');
    expect(section(llm.calls[0]!.prompt, '【词条（作者写定）】')).toBe(`【词条（作者写定）】\n- 金花：${GOLD}`);
    await askBook(book, llm, '沈知秋现在在哪？');
    expect(section(llm.calls[1]!.prompt, '【词条（作者写定）】')).toBe('【词条（作者写定）】\n（暂无）');
  });
});
