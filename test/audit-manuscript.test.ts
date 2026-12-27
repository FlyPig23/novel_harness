/** 审查后补的回归测试：改稿、删场重建（manuscript.ts）和删除记录（removed.ts）。 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Book, type Config, type State } from '../src/book.js';
import { LIMITS } from '../src/context.js';
import { editParagraph, removeScene, truncateScenes } from '../src/manuscript.js';
import { applyExtract, writeNextScene, type Extract } from '../src/pipeline.js';
import { putBackHook, rebase, removeHook, reopenRemoved } from '../src/removed.js';
import { hookLine } from '../src/retrieve.js';
import { fake, scripted, section, target } from './helpers/audit-tm.js';

// 这里的书一场一场地写、再整本重建，要写几百个小文件：平时每条一百毫秒上下，
// 机器上别的程序正在大量写盘时会慢几十倍，默认的 5 秒不够
vi.setConfig({ testTimeout: 30_000 });

const books: Book[] = [];
afterEach(async () => { for (const b of books.splice(0)) await rm(b.dir, { recursive: true, force: true }); });

async function tempBook(title: string, overrides: Partial<Config> = {}): Promise<Book> {
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-audit-ms-')), title, { maxRetries: 0, consistencyCheck: false, ...overrides });
  books.push(book);
  await book.setControlDoc('genre', '写实的家族悬疑。');
  return book;
}

describe('改稿、删场重建：原来在这一场解决的悬念固定放进提取提示词', () => {
  const KEY = { text: '老宅地窖里的铁箱装着什么', evidence: '地窖角落里放着一只上了锁的铁箱' };
  // 39 条别的悬念，和真书一样大多带着人物的名字：未解决的悬念合起来放不进提示词的悬念段
  const OTHERS: [string, string][] = [
    ['陆衡为什么不肯交出仓库的钥匙', '陆衡把仓库的钥匙攥在手心里不肯松开'],
    ['许平和沈家的旧债到底有多少', '许平说沈家欠他的远不止账面上这些'],
    ['沈知秋的父亲当年为什么离开茶庄', '父亲走的那天没有带走任何行李'],
    ['码头上那批货被谁调了包', '码头上卸下来的茶箱分量明显不对'],
    ['陆衡深夜去见的人是谁', '陆衡半夜披着雨衣出了后门'],
    ['账本缺的那几页去了哪里', '账本中间被人齐齐撕掉了几页'],
    ['许平手里的借据是真是假', '许平掏出一张按着红手印的借据'],
    // 这一条和那条悬念说法相近，埋在别的场次：不能跟着被固定
    ['老宅地窖里的茶瓮装着什么', '地窖里那几只茶瓮的封泥没有人动过'],
    ['沈知秋收到的匿名信是谁写的', '信封上没有落款也没有邮戳'],
    ['祖母临终前想说的话是什么', '祖母张了张嘴最后只吐出半个字'],
    ['陆衡的左手是怎么伤的', '陆衡的左手缠着一圈发黄的纱布'],
    ['镇上的银行为什么冻结沈家的户头', '银行的人说沈家的户头暂时动不了'],
    ['许平为什么突然撤了诉状', '许平第二天一早就去撤了诉状'],
    ['老掌柜留下的暗语指的是哪里', '老掌柜只留下一句三更灯下第七格'],
    ['船老大为什么不敢靠岸', '船老大把船停在江心不肯靠岸'],
    ['沈知秋的表姐为什么改了口供', '表姐在巡捕房里把话全改了'],
    ['茶样里混进去的东西是什么', '茶样里有一撮颜色发灰的碎末'],
    ['陆衡抽屉里的照片上是谁', '抽屉最底下压着一张两个人的合影'],
    ['许平的弟弟是不是还活着', '有人说在省城见过许平的弟弟'],
    ['夜里敲门的人想要什么', '敲门声响了三下就再没有动静'],
    ['沈家祠堂的牌位为什么少了一块', '祠堂的供桌上空着一个位置'],
    ['新来的伙计到底是谁派来的', '新来的伙计总在柜台后面记着什么'],
    ['陆衡为什么要烧掉那封电报', '陆衡看完电报就把它凑到了灯上'],
    ['茶山上的界碑被谁挪了位置', '茶山的界碑比去年往东挪了一丈'],
    ['许平和县长之间有什么交易', '许平从县长的后门出来时满脸是笑'],
    ['沈知秋梦里的女人是谁', '梦里那个女人始终背对着她'],
    ['当铺里那只怀表是谁当掉的', '当铺的柜台里摆着一只刻着沈字的怀表'],
    ['陆衡答应过祖父的事是什么', '陆衡说这是他答应过老爷子的'],
    ['河对岸的茶行为什么突然压价', '对岸的茶行一夜之间把价压了三成'],
    ['仓库的火是不是有人故意放的', '起火的地方偏偏是最里面那一垛'],
    ['许平的账房先生为什么失踪', '许平的账房先生三天没有露面'],
    ['沈知秋的未婚夫为什么退婚', '退婚的帖子是托媒人送来的'],
    ['码头巡警收了谁的钱', '巡警把那只信封塞进了制服里'],
    ['陆衡每个月寄钱给谁', '陆衡每月初五都要去一趟邮局'],
    ['茶庄的招牌是谁砸的', '招牌碎成两半躺在门槛外面'],
    ['许平要的到底是钱还是茶庄', '许平说他要的从来不是钱'],
    ['祖父留下的遗嘱为什么有两份', '律师又从包里取出了第二份遗嘱'],
    ['沈知秋在省城见到的人是不是父亲', '那个背影像极了离家多年的父亲'],
    ['陆衡知不知道密道的事', '陆衡听到密道两个字时手抖了一下'],
  ];
  const OPENING = '雨下了一整夜，沈知秋在老宅里找到了通往地下的木梯。';
  const FIRST = `${OPENING}\n梯子的横档朽了大半，她扶着潮湿的砖墙一级一级往下挪，手里的马灯被风吹得忽明忽暗。\n底下比她想的要宽，靠墙码着几排早就空了的茶瓮，瓮口结满了蛛网，地上的积水没过了鞋面。`;
  // 中间 13 场各不相同（每场开头、结尾各一句不一样的话），每场埋 3 条别的悬念
  const LEADS = [
    '天刚亮，茶庄的门板还没有卸完，麻烦就一桩接一桩地找上门来', '晌午的日头晒得石板路发白，街上却比往常冷清得多', '傍晚收了秤，伙计们三三两两地散了，后堂只剩下一盏油灯',
    '连着三天的大雾把江面盖得严严实实，对岸的吊脚楼一栋也看不见', '清明前后的头一茬新芽刚刚下山，烘房里的炭火昼夜不敢熄', '入了梅雨季，库房的墙角开始往外渗水，樟木箱子都垫高了两寸',
    '中秋那天镇上照例要唱三天大戏，锣鼓声隔着两条巷子都听得到', '霜降一过，山路上的挑夫明显少了，脚行的价钱跟着涨了一成', '腊月里的风从河谷灌上来，檐下的灯笼被吹得东倒西歪',
    '正月十五的灯会刚散，满街都是踩扁了的纸屑和瓜子壳', '开春的第一场雷把后山劈倒了一棵老樟树，全镇的人都跑去看', '端午的龙舟还没有下水，江边已经挤满了卖粽叶和雄黄酒的摊子',
    '大暑那几日热得狗都不肯出门，柜上的算盘珠子摸着都烫手',
  ];
  const TAILS = [
    '沈知秋把这几件事一笔一笔记在了随身的小本子上，谁也没有告诉', '她站在柜台后面想了很久，最后只是让人把大门提早关了', '这一夜她翻来覆去睡不踏实，天不亮就起来去了烘房',
    '回去的路上她一句话也没有说，轿夫的脚步声显得格外响', '她让厨房多备了两桌饭，自己却一口也没有吃下去', '沈知秋吩咐管事把这个月的流水重新誊一遍，不许别人经手',
    '她在祖母的旧屋里坐到了后半夜，蜡烛换了两回', '第二天一早，她照常去茶山看了采青，脸上瞧不出半点异样', '她把写了一半的回信揉成一团，丢进了脚边的炭盆',
    '沈知秋谢过了报信的人，转身就让人去雇了一条快船', '她数了数剩下的银票，又把抽屉重新锁好', '临睡前她把院门里外检查了两遍，才熄了廊下的灯',
    '她望着窗外的雨想，这些事情迟早要有一个了断',
  ];
  const filler = (i: number) => `${LEADS[i]}。\n${OTHERS.slice(i * 3, i * 3 + 3).map(([, e]) => `${e}。`).join('\n')}\n${TAILS[i]}。`;
  // 揭晓场：按规划（advanceHooks 里有那条悬念）写出来，正文没有复述悬念的原词，检索找不回它
  const REVEAL = '沈知秋终于撬开了那把锈死的锁。\n箱子里没有金条，也没有银元，只有一沓用油纸包好的地契，最上面一张写着祖父的名字，纸边已经脆得一碰就掉渣。\n她蹲在原地看了很久，把每一张都对着灯翻过去，终于明白祖父至死都不肯卖掉茶山的缘故。';

  /**
   * 15 场都走真正的 writeNextScene（规划 → 写作 → 提取）。那条悬念埋在第 plantAt 场，最后一场揭晓。
   * 假模型和真模型一样，只能从提示词给的编号里选：【还没解决的悬念】里看得到那一条，才把它标成已解决。
   * again：重新提取埋下它的那一场时，模型换一种说法（真模型对同一场提取两次，字句几乎每次都不一样）。
   */
  async function longBook(plantAt: number, again?: { text: string; evidence: string }) {
    const book = await tempBook('沈家茶庄', { sceneChars: 200 });
    const prose = [FIRST, ...Array.from({ length: 13 }, (_, i) => filler(i)), REVEAL];
    prose[plantAt - 1] = `${prose[plantAt - 1]}\n${KEY.evidence}。`;
    const texts = [KEY.text, ...(again ? [again.text] : [])];
    /** 每次提取揭晓场时，提示词里有没有那条悬念 */
    const seen: boolean[] = [];
    let planted = 0;
    let writing = { prose: '', advance: [] as string[] };
    const llm = scripted((prompt) => {
      if (prompt.includes('【待核对的项目】')) {
        return { checks: [{ key: 'H0', verdict: 'confirmed', answer: '地契', missing: '', evidence: '只有一沓用油纸包好的地契' }] };
      }
      if (prompt.includes('【这段正文】')) {
        const scene = section(prompt, '这段正文');
        const line = section(prompt, '还没解决的悬念').split('\n').find((l) => texts.some((t) => l.endsWith(`：${t}`)));
        const id = line ? /^- (H\d+)/.exec(line)![1]! : undefined;
        const reveal = scene.includes('一沓用油纸包好的地契');
        if (reveal) seen.push(id !== undefined);
        const key = scene.includes(KEY.evidence) ? [++planted > 1 && again ? again : KEY] : [];
        return {
          summary: scene.split('\n')[0]!.slice(0, 40), characters: [], facts: [], relations: [],
          newHooks: [...key, ...OTHERS.filter(([, e]) => scene.includes(e)).map(([text, evidence]) => ({ text, evidence }))],
          resolvedHooks: [],
          hookUpdates: reveal && id ? [{ id, part: 1, kind: 'answer', text: '地契', evidence: '只有一沓用油纸包好的地契' }] : [],
        };
      }
      if (prompt.includes('advanceHooks')) {
        return { goal: '把这一场写出来', beats: ['照方向写'], characters: [], newCharacter: '', advanceHooks: writing.advance, mustAvoid: [], ending: '停在这里' };
      }
      return writing.prose;
    });
    for (const [i, text] of prose.entries()) {
      const key = (await book.state()).hooks.find((h) => h.text === KEY.text);
      writing = { prose: text, advance: i === prose.length - 1 ? [key!.id] : [] };
      await writeNextScene(book, llm, { direction: i ? '接着写' : '沈知秋回到老宅' });
    }
    const state = await book.state();
    // 前提：写作时靠规划的 advanceHooks 固定放进提示词才标成已解决；未解决的悬念全放进去超过悬念段的上限
    expect(seen).toEqual([true]);
    expect(state.hooks.find((h) => h.text === KEY.text)).toMatchObject({ status: 'resolved', opened: plantAt, resolved: 15 });
    const open = state.hooks.filter((h) => h.status === 'open');
    expect(open).toHaveLength(39);
    expect(open.map(hookLine).join('\n').length).toBeGreaterThan(LIMITS.hooks);
    const keyHook = async () => (await book.state()).hooks.find((h) => texts.includes(h.text));
    /** 最后一次提取（重放揭晓场）的提示词里，悬念段的各行；固定的条目排在最前面，后面从最新的排起 */
    const hookLines = () => section(llm.calls.filter((c) => c.step === 'extract').at(-1)!.prompt, '还没解决的悬念').split('\n');
    const firstHookLine = () => hookLines()[0];
    return { book, llm, state, seen, keyHook, firstHookLine, hookLines };
  }
  const openCount = async (book: Book) => (await book.state()).hooks.filter((h) => h.status === 'open').length;
  const fixTypo = { start: 0, end: OPENING.length, original: OPENING, replacement: OPENING.replace('一整夜', '一整晚') };

  it('改第 1 场的一个字：后面那一场解决的悬念重建后仍是已解决', async () => {
    const { book, llm, state, seen, keyHook, firstHookLine, hookLines } = await longBook(1);
    await editParagraph(book, async () => llm, target(state.scenes[0]!), fixTypo);
    // 重放揭晓场的那次提取，提示词里也有那条悬念
    expect(seen).toEqual([true, true]);
    expect(await keyHook()).toMatchObject({ text: KEY.text, status: 'resolved', opened: 1, resolved: 15 });
    expect(await openCount(book)).toBe(39);
    expect((await book.sceneText(15)).trim()).toBe(REVEAL);
    // 固定的那一条排在悬念段最前面
    expect(firstHookLine()).toBe(hookLine((await keyHook())!));
    // 只固定这一条：第二行起照旧从最新的排，别的场次里说法相近的那一条（第 4 场埋下）没有跟着排到前面
    expect(hookLines()[1]).toMatch(/^- H\d+（第 14 场埋下）/);
  });

  it('删掉中间一场：解决它的那一场往前挪了一个场号，悬念仍是已解决', async () => {
    const { book, llm, state, seen, keyHook } = await longBook(1);
    await removeScene(book, async () => llm, target(state.scenes[1]!), target(state.scenes.at(-1)!));
    expect(seen).toEqual([true, true]);
    expect(await keyHook()).toMatchObject({ status: 'resolved', opened: 1, resolved: 14 });
    expect(await openCount(book)).toBe(36);
  });

  it('悬念埋在被删那一场的后面：埋下的场次跟着换号以后照样认得出', async () => {
    const { book, llm, state, seen, keyHook } = await longBook(3);
    await removeScene(book, async () => llm, target(state.scenes[1]!), target(state.scenes.at(-1)!));
    expect(seen).toEqual([true, true]);
    expect(await keyHook()).toMatchObject({ status: 'resolved', opened: 2, resolved: 14 });
  });

  it('悬念就埋在被删的那一场：它跟着那一场没了，重放时不固定别的悬念', async () => {
    const { book, llm, state, seen, keyHook, firstHookLine } = await longBook(2);
    await removeScene(book, async () => llm, target(state.scenes[1]!), target(state.scenes.at(-1)!));
    expect(seen).toEqual([true, false]);
    expect(await keyHook()).toBeUndefined();
    // 没有固定的条目：悬念段照旧从最新的排起
    expect(firstHookLine()).toMatch(/^- H\d+（第 13 场埋下）/);
  });

  it('重新提取时悬念换了说法，依据还是同一句原文：照样认得出', async () => {
    const again = { text: '祖父在地下藏了什么东西', evidence: '角落里放着一只上了锁的铁箱' };
    const { book, llm, state, seen, keyHook, firstHookLine } = await longBook(1, again);
    await editParagraph(book, async () => llm, target(state.scenes[0]!), fixTypo);
    expect(seen).toEqual([true, true]);
    expect(await keyHook()).toMatchObject({ text: again.text, status: 'resolved', opened: 1, resolved: 15 });
    expect(firstHookLine()).toBe(hookLine((await keyHook())!));
    expect(await openCount(book)).toBe(39);
  });

  it('重新提取时依据换了一句，说法相近：照样认得出', async () => {
    const again = { text: '老宅地窖的铁箱里到底装着什么', evidence: '梯子的横档朽了大半' };
    const { book, llm, state, seen, keyHook } = await longBook(1, again);
    await editParagraph(book, async () => llm, target(state.scenes[0]!), fixTypo);
    expect(seen).toEqual([true, true]);
    expect(await keyHook()).toMatchObject({ text: again.text, status: 'resolved', opened: 1, resolved: 15 });
  });
});

describe('删掉的“已解决”悬念：改前面的稿子、删前面的场次以后，删除记录仍是已解决', () => {
  const HOOK = { text: '柜台上的账本是谁摊开的', evidence: '柜台上的账本摊开着' };
  const S1 = '沈知秋推开茶庄的木门，柜台上的账本摊开着。';
  const S2A = '陆衡说这批老枞水仙存了三年。';
  const S2 = `${S2A}\n她在账本里看见一笔欠款。`;
  const S3 = '伙计低着头承认，是他夜里翻了账本。';
  const S4 = '清早她去码头接货，船还没有到。';
  const ex = (summary: string, o: Partial<Extract> = {}): Extract => ({
    summary, characters: [], facts: [], newHooks: [], resolvedHooks: [], relations: [], ...o,
  });
  const EX2 = ex('陆衡说起存茶，她看见欠款。', { facts: [{ text: '账上有一笔欠款', evidence: '她在账本里看见一笔欠款' }] });
  // 重放解决它的那一场：那条悬念删着，不在提示词里，模型不会再写它的编号
  const EX3 = ex('伙计承认翻过账本。');
  const EX4 = ex('她去码头接货。', { facts: [{ text: '货船还没有到', evidence: '船还没有到' }] });

  /** 四场：悬念第 1 场埋下、第 3 场解决，然后作者把它删掉 */
  async function ledgerBook() {
    const book = await tempBook('沈家茶庄');
    const scenes: [string, Extract][] = [
      [S1, ex('沈知秋到了茶庄。', { newHooks: [HOOK] })], [S2, EX2], [S3, ex('伙计承认翻过账本。', { resolvedHooks: ['H1'] })], [S4, EX4],
    ];
    for (const [text, e] of scenes) {
      const state = await book.state();
      // 这里验证没有答案记录的旧书。直接建旧版快照，不再让只有编号的提取结果结案。
      const { next } = applyExtract(state, e, text, state.scenes.length + 1, 'generated', { attempts: 1, overlapPrev: 0, selfRepeat: 0 });
      if (text === S3) Object.assign(next.hooks[0]!, { status: 'resolved', resolved: 3 });
      await book.commit(text, next);
    }
    const written = await book.state();
    const hook = written.hooks[0]!;
    expect(hook).toMatchObject({ id: 'H1', status: 'resolved', opened: 1, resolved: 3 });
    const state = await book.updateState((s) => removeHook(s, hook));
    expect(state.hooks).toEqual([]);
    expect(state.removed?.hooks).toEqual([hook]);
    return { book, state, hook };
  }
  const record = async (book: Book) => (await book.state()).removed?.hooks ?? [];
  const live = async (book: Book) => (await book.state()).hooks.filter((h) => h.text === HOOK.text);
  const editSecond = (book: Book, state: State) => editParagraph(book, async () => fake(EX2, EX3, EX4), target(state.scenes[1]!), {
    start: 0, end: S2A.length, original: S2A, replacement: '陆衡说这批老枞水仙存了五年。',
  });

  it('改它埋下和解决之间的一场：记录保持已解决，放回去不会多出一条假的待解悬念', async () => {
    const { book, state, hook } = await ledgerBook();
    await editSecond(book, state);
    expect(await record(book)).toEqual([hook]);
    await book.updateState((s) => putBackHook(s, hook).state);
    expect(await live(book)).toEqual([hook]);
    // 再逐场撤回：撤回第 4 场它还是已解决，撤回解决它的第 3 场才变回待解
    await book.undo();
    expect(await live(book)).toEqual([hook]);
    await book.undo();
    const [reopened] = await live(book);
    expect(reopened).toMatchObject({ status: 'open', opened: 1 });
    expect(reopened).not.toHaveProperty('resolved');
  });

  it.each(['edit', 'remove'] as const)('后面一场的正文文件不在（%s 第 1 场）：说是哪一场，不带书在本机的路径，书没有被动过', async (kind) => {
    const { book, state } = await ledgerBook();
    await rm(book.scenePath(3));
    const before = await readFile(book.statePath, 'utf8');
    const llm = async () => fake(ex('沈知秋到了茶庄。', { newHooks: [HOOK] }), EX2, EX3, EX4);
    const run = kind === 'edit'
      ? editParagraph(book, llm, target(state.scenes[0]!), { start: 0, end: S1.length, original: S1, replacement: S1.replace('木门', '后门') })
      : removeScene(book, llm, target(state.scenes[0]!), target(state.scenes.at(-1)!));
    const error = await run.then(() => null, (e: Error & { status?: number }) => e);
    expect(error).toMatchObject({ status: 409 });
    expect(error!.message).toContain('第 3 场的正文文件不见了（scenes/0003.txt）');
    expect(error!.message).not.toContain(book.dir);
    expect(error!.message).not.toContain('ENOENT');
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    expect(await book.sceneText(1)).toContain('木门');
  });

  it('要改的这一场自己的正文文件不在：同样的说法', async () => {
    const { book, state } = await ledgerBook();
    await rm(book.scenePath(1));
    const run = editParagraph(book, async () => fake(), target(state.scenes[0]!), { start: 0, end: S1.length, original: S1, replacement: '改过的一段。' });
    await expect(run).rejects.toMatchObject({ status: 409, message: expect.stringContaining('第 1 场的正文文件不见了（scenes/0001.txt）') });
  });

  it('删掉中间的一场：记录里解决它的场次跟着往前挪', async () => {
    const { book, state, hook } = await ledgerBook();
    await removeScene(book, async () => fake(EX3, EX4), target(state.scenes[1]!), target(state.scenes.at(-1)!));
    expect((await book.state()).scenes.map((s) => s.index)).toEqual([1, 2, 3]);
    expect(await record(book)).toEqual([{ ...hook, resolved: 2 }]);
    await book.updateState((s) => putBackHook(s, hook).state);
    expect(await live(book)).toEqual([{ ...hook, resolved: 2 }]);
    await book.undo();
    expect(await live(book)).toEqual([{ ...hook, resolved: 2 }]);
    await book.undo();
    const [reopened] = await live(book);
    expect(reopened).toMatchObject({ status: 'open', opened: 1 });
    expect(reopened).not.toHaveProperty('resolved');
  });

  it('不放回去直接撤回：撤回解决它的那一场以后，记录变回未解决', async () => {
    const { book, state, hook } = await ledgerBook();
    await editSecond(book, state);
    await book.undo();
    expect(await record(book)).toEqual([hook]);
    await book.undo();
    const [left] = await record(book);
    expect(left).toMatchObject({ status: 'open', opened: 1 });
    expect(left).not.toHaveProperty('resolved');
  });

  it('解决它的那一场被删掉或者截掉：记录照旧改回未解决', async () => {
    for (const cut of ['remove', 'truncate'] as const) {
      const { book, state } = await ledgerBook();
      if (cut === 'remove') await removeScene(book, async () => fake(EX4), target(state.scenes[2]!), target(state.scenes.at(-1)!));
      else await truncateScenes(book, async () => fake(), target(state.scenes[2]!), target(state.scenes.at(-1)!));
      const [left] = await record(book);
      expect(left).toMatchObject({ status: 'open', opened: 1 });
      expect(left).not.toHaveProperty('resolved');
    }
  });

  it('rebase：改稿（keepLater）不动解决状态，撤回照旧改回未解决', () => {
    const snapshot: State = {
      version: 1, scenes: [], characters: [], relations: [], facts: [], nextHookId: 2,
      hooks: [{ id: 'H1', text: HOOK.text, status: 'open', opened: 1, evidence: HOOK.evidence }],
    };
    const resolved = { id: 'H1', text: HOOK.text, status: 'resolved' as const, opened: 1, resolved: 3, evidence: HOOK.evidence };
    const now = { facts: [{ text: '账上有一笔欠款', scene: 1 }, { text: '货船还没有到', scene: 4 }], hooks: [resolved] };
    const rebuilt = rebase(snapshot, now, 2, true);
    expect(rebuilt.hooks).toEqual([]);
    expect(rebuilt.removed).toEqual({ facts: now.facts, hooks: [resolved] });
    const undone = rebase(snapshot, now, 2);
    expect(undone.hooks).toEqual([]);
    expect(undone.removed).toEqual({ facts: [now.facts[0]], hooks: [{ id: 'H1', text: HOOK.text, status: 'open', opened: 1, evidence: HOOK.evidence }] });
  });

  it('rebase：解决它的那一场要整场重写（重写最后一场）时，调用的地方先用 reopenRemoved 改回未解决，这一场自己的删除记录照样留着', () => {
    const open = { id: 'H1', text: HOOK.text, status: 'open' as const, opened: 1, evidence: HOOK.evidence };
    const snapshot: State = { version: 1, scenes: [], characters: [], relations: [], facts: [], nextHookId: 2, hooks: [open] };
    const cut = 3;
    // H3 在第 2 场就解决了，和要重写的第 3 场没有关系；H2 是第 3 场自己埋下的
    const earlier = { id: 'H3', text: '欠款是谁的', status: 'resolved' as const, opened: 1, resolved: 2 };
    const own = { id: 'H2', text: '货船为什么迟了', status: 'open' as const, opened: 3 };
    const now = {
      facts: [{ text: '账上有一笔欠款', scene: 1 }, { text: '货船还没有到', scene: 3 }],
      hooks: [{ ...open, status: 'resolved' as const, resolved: 3 }, earlier, own],
    };
    // 不先处理：记录原样留着，仍写着“第 3 场解决”
    expect(rebase(snapshot, now, cut, true).removed).toEqual(now);
    const prepared = reopenRemoved(now, cut);
    expect(prepared).toEqual({ facts: now.facts, hooks: [open, earlier, own] });
    const out = rebase(snapshot, prepared, cut, true);
    expect(out.hooks).toEqual([]);
    expect(out.removed).toEqual({ facts: now.facts, hooks: [open, earlier, own] });
    // 没有要改的：原样返回，不另造一份；没有删除记录的书也一样
    expect(reopenRemoved(now, 4)).toBe(now);
    expect(reopenRemoved(prepared, cut)).toBe(prepared);
    expect(reopenRemoved(undefined, cut)).toBeUndefined();
  });
});
