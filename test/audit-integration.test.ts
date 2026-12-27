/**
 * 审查后的修复分成几组做，各改各的文件。这里是组与组之间那几处接缝的回归测试：
 * 一边改了函数的参数、返回值或者报错，另一边的调用要跟上，单看哪一边的测试都发现不了。
 */
import { chmod, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Book, emptyState, type Character, type State } from '../src/book.js';
import { LlmError } from '../src/llm.js';
import { applyExtract, failedSceneOf, writeNextScene, type Extract, type Plan } from '../src/pipeline.js';
import { runAction, statusText, type ChatEvent } from '../src/session.js';
import { runCli } from './helpers/audit-p.js';
import { bookWith, cleanup, fake, tempDir } from './helpers/audit-s.js';

const draft = (await readFile(new URL('./fixtures/clean.txt', import.meta.url), 'utf8')).trim();
const opening = await readFile(new URL('./fixtures/opening.txt', import.meta.url), 'utf8');
const noIssues = { checks: [] };
const extraction = { summary: '林晚在雨夜翻出林晓的旧日记。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
const BAD = '这不是 JSON';

afterEach(cleanup);

describe('词条搭配：原稿单独交给检查，方向里的换行按分句算（#52、#53 在流水线里的那一行）', () => {
  /** 词条规定“旧日记”和“灯塔”不能写在同一段；测试用的原稿里它们在同一段的两句话里 */
  async function rainBook(): Promise<Book> {
    const book = await Book.create(join(await tempDir(), 'book'), '雨夜来信', { sceneChars: 500 });
    const state: State = {
      ...emptyState(),
      scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
      characters: [
        { name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 },
        { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 },
      ],
    };
    await book.commit(opening, state);
    await book.setControlDoc('genre', '写实的悬疑故事。');
    await book.setControlDoc('intent', '一个发生在海边小城的悬疑故事。');
    await book.setControlDoc('lore', '## 旧日记\n触发：日记\n写法：蓝色封面，第一页有一行字。\n不能同段出现：灯塔');
    return book;
  }

  it('润色：作者原稿里同一段、不同句的搭配放行，模型原样交回时一次通过', async () => {
    const book = await rainBook();
    const llm = fake(draft, noIssues, extraction);
    const steps: string[] = [];
    const r = await writeNextScene(book, llm, { assist: { mode: 'polish', draft }, onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });
    expect(llm.calls.map((c) => c.step)).toEqual(['polish-1', 'check-1', 'extract']);
    expect(r.attempts[0]!.problems).toEqual([]);
    expect(steps.some((t) => t.startsWith('原稿、要求或当前重点里把') && t.includes('这一场不查这几处词条冲突'))).toBe(true);
  });

  it('要求里明确禁止的搭配，原稿里有也照查', async () => {
    const book = await rainBook();
    const split = draft.replace('林晚翻开第一页，', '\n林晚翻开第一页，');
    const llm = fake(draft, split, noIssues, extraction);
    const r = await writeNextScene(book, llm, { assist: { mode: 'polish', draft }, direction: '不要把日记和灯塔写在同一段' });
    expect(llm.calls.map((c) => c.step)).toEqual(['polish-1', 'polish-2', 'check-2', 'extract']);
    expect(r.attempts[0]!.problems).toEqual(['和词条冲突：“旧日记”和“灯塔”写在了同一段']);
    expect(r.chosenAttempt).toBe(2);
  });

  it('扩写：框架里写给模型的禁令照样算数，这一对照查；写在一起的提示不出现', async () => {
    const book = await rainBook();
    const outline = '林晚放下手机，走到窗边，想起十二年前的事。\n注意：日记这一段不能提到灯塔，这一点不要写错。\n她翻出林晓的旧日记，合上又打开。';
    // 假模型每一版都把两个词写在同一段
    const llm = fake(draft, draft, draft, noIssues, extraction);
    const steps: string[] = [];
    const r = await writeNextScene(book, llm, { assist: { mode: 'expand', draft: outline }, onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });
    expect(llm.calls.map((c) => c.step).filter((x) => x.startsWith('expand'))).toEqual(['expand-1', 'expand-2', 'expand-3']);
    for (const a of r.attempts) expect(a.problems).toContain('和词条冲突：“旧日记”和“灯塔”写在了同一段');
    expect(steps.some((t) => t.includes('这一场不查这几处词条冲突'))).toBe(false);
    expect(steps.some((t) => t.includes('每一版都有不合词条的地方'))).toBe(true);
  });

  it('扩写：框架里用引号写好的话带“不能”，是人物的话，不当成禁令；要点里自己写在一起的照旧放行', async () => {
    const book = await rainBook();
    const outline = '林晚放下手机，走到窗边，想起十二年前的事。\n她翻出林晓的旧日记，第一页写着：“如果有一天我不见了，姐姐，千万不要去灯塔找我。”';
    const said = draft.replace('姐姐，去灯塔找我。', '姐姐，千万不要去灯塔找我。');
    expect(said).toContain('千万不要去灯塔找我');
    const llm = fake(said, said, said, noIssues, extraction);
    const steps: string[] = [];
    const r = await writeNextScene(book, llm, { assist: { mode: 'expand', draft: outline }, onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });
    expect(steps.some((t) => t.startsWith('原稿、要求或当前重点里把') && t.includes('这一场不查这几处词条冲突'))).toBe(true);
    for (const a of r.attempts) expect(a.problems).not.toContain('和词条冲突：“旧日记”和“灯塔”写在了同一段');
  });

  it('方向分三行写、没有标点：别的行里的“不要”不连累作者要的搭配，一次通过', async () => {
    const water = '武夷岩茶，焙火后干仓存放，隔一两年复焙一次，不靠受潮陈化。';
    const book = await Book.create(join(await tempDir(), 'book'), '沈家茶庄', { sceneChars: 300 });
    await book.commit('沈知秋推开茶庄后门的时候，雨刚停，青石板上还汪着水。她在门槛上站了一会儿，才把伞靠在墙角。\n“回来了？”陆衡从楼梯上探出半个身子，袖口卷到手肘，“二楼那批老丛水仙我没敢动，等你来看。”', {
      ...emptyState(),
      scenes: [{ index: 1, source: 'imported', chars: 100, summary: '沈知秋回到茶庄。', createdAt: '2026-11-28T00:00:00Z' }],
      characters: [
        { name: '沈知秋', traits: '茶庄的继承人', status: '刚回到茶庄', firstScene: 1, lastScene: 1 },
        { name: '陆衡', traits: '茶庄的伙计', status: '在等沈知秋', firstScene: 1, lastScene: 1 },
      ],
    });
    await book.setControlDoc('genre', '现代写实的家族故事。');
    await book.setControlDoc('lore', `## 老丛水仙\n触发：老枞水仙、水仙茶\n写法：${water}\n不能同段出现：湿仓、菌群\n`);
    const plan: Plan = {
      goal: '陆衡提议把老丛水仙挪进湿仓，沈知秋不同意', beats: ['陆衡提议把老丛水仙挪进湿仓', '沈知秋不同意'],
      characters: ['沈知秋', '陆衡'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '两个人都没有回头',
    };
    const scene = [
      '沈知秋上了二楼，木架上的茶箱蒙着一层薄灰。她用袖口擦了擦最外面那只，箱板上的漆已经起了皮。',
      '“我想过了，”陆衡跟在后面，声音压得很低，“这批老丛水仙不如挪进湿仓里养着，湿气重一些，转化得也快。”',
      '她回头看了他一眼。窗纸被风吹得一鼓一鼓，屋里的光跟着明明暗暗。',
      '“不行。”她把箱盖按住，“爷爷留下的规矩，谁也不许动。”',
      '“镇上收茶的老板都这么说。”他把手里的抹布拧了一把，水滴在地板的缝里，很快就看不见了。',
      '她蹲下去，把最底下那只箱子往外拖了半尺。箱底压着一张旧报纸，纸边已经发脆。',
      '楼梯那头有人咳嗽了一声，两个人都没有回头。',
    ].join('\n');
    const llm = fake(plan, scene, noIssues, { ...extraction, summary: '陆衡提议把茶挪走，沈知秋不同意。' });
    const r = await writeNextScene(book, llm, { direction: '陆衡提议把老丛水仙挪进湿仓\n沈知秋不同意\n不要写得太长' });
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'check-1', 'extract']);
    expect(r.attempts[0]!.problems).toEqual([]);
    // 存进场次记录的方向还是作者写的原文，换行没有被换掉
    expect((await book.state()).scenes.at(-1)!.direction).toBe('陆衡提议把老丛水仙挪进湿仓\n沈知秋不同意\n不要写得太长');
  });
});

describe('人物合并：作者在 relations.md 里把两人写成两个人的，提取时不合成一个（#36 在流水线里的那一行）', () => {
  const ch = (name: string): Character => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 });
  const three = (): State => ({ ...emptyState(), characters: [ch('林晚'), ch('许平'), ch('周叙')] });
  const scene = [
    '第二天一早，林晚又去了茶馆。许平已经到了，面前摆着两杯凉透的茶。',
    '“你父亲的笔记，我只看过前半本。”许平把一个牛皮纸袋推过来，“后半本在周叙手里。”',
    '林晚没有接。茶馆里的周叙隔着玻璃看了她一眼，又低下头去。',
  ].join('\n');
  /** 模型把“许平”记成了林晚的另一个叫法 */
  const ex: Extract = { summary: '林晚在茶馆见到许平。', characters: [{ name: '林晚', aliases: ['许平'], status: '', traits: '' }], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
  const names = (s: State) => s.characters.map((c) => c.name);

  it('作者写了“许平是林晚父亲的学生”：两个人物都留着', () => {
    const r = applyExtract(three(), ex, scene, 2, 'generated', undefined, { authored: ['许平是林晚父亲的学生，两人十年没见'] });
    expect(r.merged).toEqual([]);
    expect(names(r.next)).toEqual(['林晚', '许平', '周叙']);
    expect(r.rejected.map((x) => x.reason)).toContain('作者在 relations.md 里把林晚和许平写在同一行（“许平是林晚父亲的学生，两人十年没见”），不当成同一个人；确实是同一个人的话，把这一行改成“林晚就是许平”');
  });

  it('作者没写过这两人：照旧合并（对照）', () => {
    const r = applyExtract(three(), ex, scene, 2, 'generated', undefined, { authored: [] });
    expect(r.merged).toEqual([{ from: '许平', into: '林晚' }]);
    expect(names(r.next)).toEqual(['林晚', '周叙']);
  });
});

describe('/status：“作者写过这两人”按人物的全部叫法认，和写作时用的判断一样（#46 在 session.ts 里的那一行）', () => {
  it('作者那一行用的是称呼（二婶、二叔），从正文记下的关系用的是名字', async () => {
    const book = await Book.create(join(await tempDir(), 'book'), '沈家茶庄');
    await book.commit('周岚把茶端给沈立言。', {
      ...emptyState(),
      scenes: [{ index: 1, source: 'imported', chars: 10, summary: '周岚端茶。', createdAt: '2026-12-01T00:00:00Z' }],
      characters: [
        { name: '周岚', aliases: ['二婶'], traits: '', status: '', firstScene: 1, lastScene: 1 },
        { name: '沈立言', aliases: ['二叔'], traits: '', status: '', firstScene: 1, lastScene: 1 },
        { name: '陆衡', traits: '', status: '', firstScene: 1, lastScene: 1 },
      ],
      relations: [{ a: '周岚', b: '沈立言', relation: '妻子', since: 1 }, { a: '陆衡', b: '沈立言', relation: '伙计', since: 1 }],
    });
    await book.setControlDoc('relations', '二婶是二叔的老婆');
    const text = await statusText(book);
    expect(text).toContain('周岚是沈立言的妻子（第 1 场起；作者写过这两人，写作时用作者的）');
    // 作者没写过的那一对不带这句
    expect(text).toContain('陆衡是沈立言的伙计（第 1 场起）');
  });
});

describe('重写时提取这一步出错：新写的那一版留了底，要先撤回旧的一场才能改用它', () => {
  const plan = { goal: '林晚回想往事', beats: ['翻看照片', '找到日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' };

  it('旧的一场放回去；提示里写了留底在哪、要先撤回，不让作者照“原样收下”把新稿接在旧稿后面', async () => {
    const book = await bookWith(2);
    await book.setControlDoc('genre', '写实的悬疑故事。');
    const before = await readFile(book.statePath, 'utf8');
    const events: ChatEvent[] = [];
    const run = runAction(book, async () => fake(plan, draft, BAD, BAD, BAD), { type: 'rewrite', direction: '翻出旧日记' }, (e) => events.push(e));
    await expect(run).rejects.toThrow(LlmError);
    const error = await run.catch((e: Error) => e);
    // 流水线的报错只说留底在哪。作者最后读到的是它：里面不能有按“写下一场”说的那句“可以用 nh keep 把它原样收下”
    expect((error as Error).message).toContain('选中的这一版正文存在 ');
    expect((error as Error).message).not.toMatch(/nh keep|原样收下/);
    const [dir] = (await readdir(join(book.dir, 'runs'))).filter((d) => d.endsWith('-scene-0002-failed'));
    expect(dir).toBeDefined();
    const stash = join('runs', dir!, 'scene.txt');
    expect((error as { failedScene?: string }).failedScene).toBe(stash);
    expect(await readFile(join(book.dir, stash), 'utf8')).toBe(`${draft}\n`);
    // 旧的第 2 场已经放回去，书和重写之前一样
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    const infos = events.filter((e) => e.type === 'info').map((e) => (e as { text: string }).text);
    expect(infos).toContain(`没有写成，第 2 场已经放回去了。新写的那一版留了底（${stash}）：想改用它，要先撤回第 2 场，再把这份留底原样收下（收下以后算你自己交的稿子，不能再让模型重写）；直接收下的话它会接在第 2 场后面`);
  });

  it('重写时提取出错、旧的一场又没能放回去（正文文件本来就不在）：书里没有第 2 场，留底的那一版直接收下就行', async () => {
    const book = await bookWith(2);
    await book.setControlDoc('genre', '写实的悬疑故事。');
    await rm(book.scenePath(2));
    const events: ChatEvent[] = [];
    await expect(runAction(book, async () => fake(plan, draft, BAD, BAD, BAD), { type: 'rewrite', direction: '翻出旧日记' }, (e) => events.push(e))).rejects.toThrow(LlmError);
    const [dir] = (await readdir(join(book.dir, 'runs'))).filter((d) => d.endsWith('-scene-0002-failed'));
    const stash = join('runs', dir!, 'scene.txt');
    const text = events.filter((e) => e.type === 'info').map((e) => (e as { text: string }).text).find((t) => t.startsWith('没有写成'))!;
    expect(text).toContain('第 2 场没有自动放回去');
    expect(text.endsWith(`\n新写的那一版留了底（${stash}）：想用它，可以用 nh keep 把它原样收下（收下以后算你自己交的稿子，不能再让模型重写）；不想用就再写一次`)).toBe(true);
    expect(text).not.toContain('要先撤回');
    expect((await book.state()).scenes.map((s) => s.index)).toEqual([1]);
  });

  it('写下一场、润色（都不是重写）时提取出错：书里没有要让位的旧场，提示把留底原样收下；报错里只说留底在哪', async () => {
    for (const [action, replies] of [
      [{ type: 'next', direction: '翻出旧日记' }, [plan, draft, BAD, BAD, BAD]],
      [{ type: 'assist', mode: 'polish', draft, note: '' }, [draft, BAD, BAD, BAD]],
    ] as const) {
      const book = await bookWith(2);
      await book.setControlDoc('genre', '写实的悬疑故事。');
      const before = await readFile(book.statePath, 'utf8');
      const events: ChatEvent[] = [];
      const error = await runAction(book, async () => fake(...replies), action, (e) => events.push(e)).then(() => undefined, (e: Error) => e);
      expect(error, action.type).toBeInstanceOf(LlmError);
      const [dir] = (await readdir(join(book.dir, 'runs'))).filter((d) => d.endsWith('-scene-0003-failed'));
      const stash = join('runs', dir!, 'scene.txt');
      expect(failedSceneOf(error)).toBe(stash);
      expect(error!.message.endsWith(`选中的这一版正文存在 ${stash}（在书的文件夹里），书没有改动`)).toBe(true);
      const infos = events.filter((e) => e.type === 'info').map((e) => (e as { text: string }).text);
      expect(infos.at(-1)).toBe(`新写的那一版留了底（${stash}）：想用它，可以用 nh keep 把它原样收下（收下以后算你自己交的稿子，不能再让模型重写）；不想用就再写一次`);
      expect(await readFile(book.statePath, 'utf8')).toBe(before);
    }
  });

  it('不是提取出的错（规划就失败了）：没有留底，也不多说那句话', async () => {
    const book = await bookWith(2);
    await book.setControlDoc('genre', '写实的悬疑故事。');
    const events: ChatEvent[] = [];
    await expect(runAction(book, async () => fake(BAD, BAD, BAD), { type: 'rewrite', direction: '翻出旧日记' }, (e) => events.push(e))).rejects.toThrow(LlmError);
    const infos = events.filter((e) => e.type === 'info').map((e) => (e as { text: string }).text);
    expect(infos).toContain('没有写成，第 2 场已经放回去了');
    expect(infos.some((t) => t.includes('留了底'))).toBe(false);
  });
});

describe('命令行：撤回时正文文件不在、启动时恢复出错，都如实说（cli.ts 和 book.ts 之间）', { timeout: 30_000 }, () => {
  it('nh undo：最后一场的正文文件本来就不在时照常撤回，但不说“正文移到了”', async () => {
    const book = await bookWith(2);
    await rm(book.scenePath(2));
    // 路径写成相对运行命令时所在的目录（和“记录：”一样），不带出本机的完整路径
    const r = await runCli(['undo', 'book'], { env: { INIT_CWD: dirname(book.dir) } });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain('已撤回第 2 场。第 2 场的正文文件本来就不在 scenes/ 里，只恢复了状态；撤回前的状态备份在 ');
    expect(r.stderr).not.toContain('正文移到了');
    expect((await book.state()).scenes.map((s) => s.index)).toEqual([1]);
    // 提到的那份备份真的在
    const backup = /撤回前的状态备份在 (\S+)/.exec(r.stderr)![1]!;
    expect(backup).toMatch(/^book[\\/]trash[\\/]\S+-0002\.state\.json$/);
    expect(JSON.parse(await readFile(join(dirname(book.dir), backup), 'utf8')).scenes).toHaveLength(2);
  });

  it('nh undo：正文在的时候和以前一样（路径也写成相对的）', async () => {
    const book = await bookWith(2);
    const r = await runCli(['undo', 'book'], { env: { INIT_CWD: dirname(book.dir) } });
    expect(r.status).toBe(0);
    const trashed = /已撤回第 2 场，正文移到了 (\S+)/.exec(r.stderr)![1]!;
    expect(trashed).toMatch(/^book[\\/]trash[\\/]\S+-0002\.txt$/);
    expect(await readFile(join(dirname(book.dir), trashed), 'utf8')).not.toBe('');
  });

  it('nh status：改稿日志读不出来时报这一个错（只说一遍），不改任何文件', async () => {
    const book = await bookWith(2);
    await writeFile(join(book.dir, '.nh-manuscript.json'), '{"id":');
    const r = await runCli(['status', book.dir]);
    expect(r.status).toBe(1);
    expect(r.stderr.split('改稿日志 .nh-manuscript.json 读不出来')).toHaveLength(2);
    expect(r.stderr).toContain('出错：改稿日志 .nh-manuscript.json 读不出来（不是合法的 JSON，可能只写了一半）');
    expect(r.stderr).not.toContain('提醒');
    expect(await readFile(join(book.dir, '.nh-manuscript.json'), 'utf8')).toBe('{"id":');
  });

  it('nh status：书的文件夹不能写（拿不到写锁）时提醒一句，状态照样显示', async () => {
    const book = await bookWith(2);
    // 锁文件不在、文件夹又不能写：连锁文件都建不出来（比如从只读的备份盘上直接看一本书）
    await rm(join(book.dir, '.nh-write.lock'));
    await chmod(book.dir, 0o555);
    try {
      const r = await runCli(['status', book.dir]);
      expect(r.stderr).toContain('提醒：拿不到这本书的写锁（');
      expect(r.stderr).toContain('《审查用的书》');
      expect(r.stderr).toContain('2 场');
      expect(r.status).toBe(0);
    } finally {
      await chmod(book.dir, 0o755);
    }
  });

  it('nh status：没有中断的改动时不多说话', async () => {
    const book = await bookWith(1);
    const r = await runCli(['status', book.dir]);
    expect(r.status).toBe(0);
    expect(r.stderr).not.toContain('提醒');
  });
});

describe('网页自己抄的一份规则，要和后端的是同一条', () => {
  it('relations.md 里一行开头的列表符号怎么去掉：页面和 relations.ts 用同一条正则', async () => {
    const pick = (source: string) => /l\.replace\((\/\^.*?\/), ''\)\.trim\(\)/.exec(source)?.[1];
    const page = pick(await readFile(new URL('../web/index.html', import.meta.url), 'utf8'));
    const backend = pick(await readFile(new URL('../src/relations.ts', import.meta.url), 'utf8'));
    expect(backend).toBeDefined();
    expect(page).toBe(backend);
  });
});

describe('书目录以外的目录不会被当成书的一部分', () => {
  it('建书时新建的文件夹里没有多余的东西（接缝各组各加了文件，合起来还是这几样）', async () => {
    const dir = join(await tempDir(), 'book');
    await mkdir(dir, { recursive: true });
    await Book.create(dir, '清单');
    expect((await readdir(dir)).sort()).toEqual(['.nh-write.lock', 'book.json', 'focus.md', 'genre.md', 'intent.md', 'lore.md', 'relations.md', 'runs', 'scenes', 'state.json']);
  });
});
