/** 审查后补的回归测试：文本工具（text.ts）、词条（lore.ts）和书稿搜索（manuscript-search.ts）。 */
import { mkdtemp, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Book, emptyState, type State } from '../src/book.js';
import { loreConflicts, parseLore, requestedLorePairs } from '../src/lore.js';
import { searchManuscript } from '../src/manuscript-search.js';
import { applyExtract, assistProblems, writeNextScene, type Extract } from '../src/pipeline.js';
import { serve } from '../src/server.js';
import { clip, leakedNotes, longestCopy, normalize, numbersGrounded, numbersNotIn, repetition, sliceWhole, stripFences, tailParagraphs } from '../src/text.js';
import { fastest, loneSurrogate, scripted, section } from './helpers/audit-tm.js';

// 有几条要建书、写场次、起本机的网页服务：机器上别的程序正在大量写盘时会慢几十倍，默认的 5 秒不够。
// 量耗时的那几条不靠这个上限：它们各有各的门槛（见 helpers/audit-tm.ts 的 fastest）
vi.setConfig({ testTimeout: 30_000 });

const books: Book[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const b of books.splice(0)) await rm(b.dir, { recursive: true, force: true });
});

async function tempBook(): Promise<Book> {
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-audit-text-')), '测试', { maxRetries: 0, consistencyCheck: false });
  books.push(book);
  return book;
}

describe('截断不留半个字（生僻字、emoji 在 UTF-16 里占两个位置）', () => {
  it.each(['𠮷', '😀'])('clip：上限正好落在“%s”中间，把半个字去掉', (wide) => {
    const out = clip('甲'.repeat(59) + wide + '乙'.repeat(20), 60);
    expect(loneSurrogate(out)).toBe(false);
    expect(out).toBe(`${'甲'.repeat(59)}……`);
  });

  it('clip：整个字在上限以内的留着；只有普通字的结果和以前一样', () => {
    expect(clip('甲'.repeat(58) + '𠮷' + '乙'.repeat(20), 60)).toBe(`${'甲'.repeat(58)}𠮷……`);
    expect(clip('甲'.repeat(100), 60)).toBe(`${'甲'.repeat(60)}……`);
    expect(clip(`${'甲'.repeat(50)}。${'𠮷'.repeat(10)}`, 60)).toBe(`${'甲'.repeat(50)}。……`);
    expect(clip('𠮷'.repeat(30), 60)).toBe('𠮷'.repeat(30));
  });

  it.each(['𠮷', '😀'])('tailParagraphs：末尾那一截从“%s”中间开始，把半个字去掉', (wide) => {
    const out = tailParagraphs('甲'.repeat(10) + wide + '乙'.repeat(59), 60);
    expect(loneSurrogate(out)).toBe(false);
    expect(out).toBe('乙'.repeat(59));
    // 整个字在里面的留着
    expect(tailParagraphs('甲'.repeat(10) + wide + '乙'.repeat(58), 60)).toBe(wide + '乙'.repeat(58));
  });

  it('提取结果存进 state.json 再读回来：事实、悬念、摘要都没有半个字', async () => {
    const quote = '她在码头的旧仓库里找到了那只生锈的铁皮盒，盒上写着' + '吉'.repeat(59) + '𠮷' + '野'.repeat(12);
    const scene = `${quote}，盒子里放着三封没有寄出去的信。`;
    const long = (n: number) => '吉'.repeat(n - 1) + '𠮷' + '野'.repeat(12);
    const ex: Extract = {
      summary: long(160), characters: [], relations: [], resolvedHooks: [],
      facts: [{ text: long(60), evidence: quote }],
      newHooks: [{ text: long(60), evidence: quote }],
    };
    const { next, rejected } = applyExtract(emptyState(), ex, scene, 1, 'generated');
    expect(rejected).toEqual([]);
    const book = await tempBook();
    await book.commit(scene, next);
    const saved = await book.state();
    for (const s of [saved.facts[0]!.text, saved.hooks[0]!.text, saved.scenes[0]!.summary]) {
      expect(loneSurrogate(s)).toBe(false);
      // 摘要按 160 截断，事实和悬念的短句完整保留，不能截掉句末否定。
      expect(s).toBe(s === saved.scenes[0]!.summary ? '吉'.repeat(159) + '……' : long(60));
    }
  });

  it('sliceWhole：哪一头落在一个字的中间就往外挪一个位置；本来完整的不动', () => {
    expect(sliceWhole('甲😀乙', 2)).toBe('😀乙');
    expect(sliceWhole('甲😀乙', 0, 2)).toBe('甲😀');
    expect(sliceWhole('甲😀乙', 2, 3)).toBe('😀');
    expect(sliceWhole('甲😀乙', 1, 3)).toBe('😀');
    expect(sliceWhole('甲乙丙', 1, 2)).toBe('乙');
    expect(sliceWhole('甲乙', 1, 99)).toBe('乙');
    expect(sliceWhole('', 0, 5)).toBe('');
  });

  it('漏出来的写作资料、词条冲突的片段、词条太长的提示：片段两头都是完整的字', () => {
    // 片段取前后各 8 个位置：两头正好落在 emoji 中间
    const leak = leakedNotes(`甲甲😀${'乙'.repeat(7)}H81的谜团有了着落😀丙`);
    expect(leak.map((l) => l.snippet)).toEqual([`😀${'乙'.repeat(7)}H81的谜团有了着落😀`]);

    // 片段取前后各 12 个位置
    const lore = parseLore('## 老丛水仙\n触发：水仙茶\n写法：存在干仓里。\n不能同段出现：湿仓\n');
    const hits = loreConflicts(lore.entries, `甲甲😀水仙茶被人悄悄地挪进了湿仓${'乙'.repeat(11)}😀丙`);
    expect(hits.map((h) => h.snippet)).toEqual([`😀水仙茶被人悄悄地挪进了湿仓${'乙'.repeat(11)}😀`]);

    // “只用到……为止”取末尾 10 个位置
    const tooLong = parseLore(`## 金花\n触发：金花茶\n写法：${'茶'.repeat(100)}😀${'花'.repeat(8)}。${'叶'.repeat(60)}\n`);
    expect(tooLong.problems).toEqual([`“金花”的写法有 171 字，超过 150 字，只用到“😀${'花'.repeat(8)}。”为止`]);
  });
});

describe('汉字写的钟点也是数字依据', () => {
  it.each([
    ['凌晨3点', '凌晨三点，码头见'],
    ['晚上10点', '林晚看了一眼钟，才十点。'],
    ['2点半', '她在窗边坐到两点半才出门'],
    ['2点30分', '她在窗边坐到两点半才出门'],
    ['3点50分', '三点五十分'],
    ['3点59分', '三点五十九分'],
    ['3点05分', '三点零五分'],
    ['3点5分', '三点零五分'],
    ['9点钟', '九点钟'],
    ['下午4点', '下午四点'],
    ['3点15分', '三点一刻'],
    ['3点45分', '三点三刻'],
    ['10点多', '十点多了'],
    ['0点', '零点的钟声响了'],
    ['3点50分', '3点50分'],
    ['三点五十分', '三点五十分'],
    ['三点五十分', '3点50分'],
    ['十二点五十分', '12点50分'],
    ['十二点五十分', '十二点五十分'],
    ['11点', '已经十一点了'],
    // “一点”前面有时段词、后面跟着“半”“钟”：是一点钟
    ['凌晨1点', '凌晨一点才睡'], ['1点半', '一点半才睡'], ['1点钟', '一点钟的时候'],
    // 光是“几点”，后面跟着动词、“的时候”
    ['9点', '九点出门'], ['3点', '三点的时候她醒了'], ['6点', '她六点起床'], ['2点', '熬到两点才睡'],
    // 不带“分”的几点几十
    ['下午3点20', '下午三点二十，她到了码头'],
    ['3点20分', '三点二十出的门'],
    ['7点45', '七点四十五，车来了'],
    ['三点二十', '3点20'],
    // 被核对的那句话里写“三点一刻”，不读成 3.1
    ['三点一刻', '3点15分'],
    ['三点一刻', '三点一刻'],
    // “点”当量词用，数目本来也对
    ['3点', '他有三点意见'],
    // 只在原文那一边认的量词
    ['3遍', '念了三遍'], ['3声', '敲了三声'], ['3步', '退了三步'], ['3句话', '只说了三句话'], ['2趟', '跑了两趟'],
  ])('对得上：%s ← %s', (claim, source) => {
    expect(numbersNotIn(claim, source)).toEqual([]);
    expect(numbersGrounded(claim, source)).toBe(true);
  });

  it.each([
    // “一点”多半不是一点钟
    ['1点', '有一点冷'], ['1点', '他一点也不着急'], ['1点', '快一点！'], ['1点', '还差一点。'], ['1点', '多一点耐心'],
    // 偏旁、约数、小数、更大的数
    ['3点', '“沈”字的左边是三点水'], ['凌晨3点', '他的名字里有个三点水的字'],
    ['23点', '大概两三点钟的样子'], ['12点', '一二点钟的时候'],
    ['7个', '涨了七点五个百分点'], ['涨了7个百分点', '涨了七点五个百分点'],
    ['23点', '一共一百二十三点'],
    ['90点', '考了九十点五分'],
    ['20', '三点二十分钟后再来'],
    // 钟点不一样
    ['凌晨4点', '凌晨三点，码头见'],
    ['11点', '才十点'],
    ['3点40分', '三点五十分'],
    ['三点四十分', '三点五十分'],
    ['十一点五十分', '12点50分'],
    ['3点40', '三点二十出的门'],
    ['三点四十', '三点二十出的门'],
    ['3点45分', '三点一刻'],
    ['2点30分', '她在窗边坐到两点才出门'],
    // 分钟到 59 为止：“三点七十分”不是钟点，不读成 3 点 70 分
    ['3点70分', '三点七十分'], ['3点60分', '三点六十分'],
  ])('对不上：%s ← %s', (claim, source) => {
    expect(numbersGrounded(claim, source)).toBe(false);
  });

  it.each([
    // 现有测试钉住的小数读法
    ['3.5', '三点五', true],
    ['12.05', '十二点零五', true],
    ['定金是35000元', '定金是三点五万元', true],
    ['3.5', '三点零五', false],
    // “十点五分”既可能是钟点，也可能是 10.5 分：原文这一边两种读法都留着
    ['10.5分', '他得了十点五分', true],
    ['10点05分', '闹钟定在十点五分', true],
    // 被核对的那句话里写“九点八分”：原文里有 9.8，或者有 9 和 8，才算找到
    ['他得了十点五分', '他得了十点五分', true],
    ['评委打了九点八分', '评委打了9.8分', true],
    ['三点五分', '3点5分', true],
    ['评委打了九点八分', '评委打了九点五分', false],
    ['评委打了九点八分', '评委打了9.5分', false],
    ['三点八分', '3点5分', false],
  ])('小数的读法还在：%s ← %s（%s）', (claim, source, grounded) => {
    expect(numbersGrounded(claim, source)).toBe(grounded);
  });

  it('提取：正文写“凌晨三点”“十点”“两点半”，事实、悬念、摘要写成阿拉伯数字，都记得下来', () => {
    const scene = '电话是周叙打来的。“凌晨三点，码头见。”他说完就挂了。\n林晚看了一眼钟，才十点。她在窗边坐到两点半才出门。';
    const ex: Extract = {
      summary: '周叙约林晚凌晨3点在码头见面，林晚2点半出门。', characters: [], relations: [], resolvedHooks: [],
      facts: [
        { text: '周叙约林晚凌晨3点在码头见面', evidence: '凌晨三点，码头见' },
        { text: '林晚接到电话时是晚上10点', evidence: '林晚看了一眼钟，才十点' },
      ],
      newHooks: [{ text: '周叙为什么约在凌晨3点见面', evidence: '凌晨三点，码头见' }],
    };
    const { next, rejected } = applyExtract(emptyState(), ex, scene, 1, 'generated');
    expect(rejected).toEqual([]);
    expect(next.facts.map((f) => f.text)).toEqual(ex.facts.map((f) => f.text));
    expect(next.hooks.map((h) => h.text)).toEqual(['周叙为什么约在凌晨3点见面']);
    expect(next.scenes[0]!.summary).toBe(ex.summary);
    // 钟点写错了照样拦得住
    const wrong = applyExtract(emptyState(), { ...ex, facts: [{ text: '周叙约林晚凌晨4点在码头见面', evidence: '凌晨三点，码头见' }], newHooks: [] }, scene, 1, 'generated');
    expect(wrong.rejected).toEqual([{ kind: '事实', text: '周叙约林晚凌晨4点在码头见面', reason: '数字或日期和正文对不上' }]);
  });

  it('润色：只换了钟点的写法，两个方向都不算动了数字；改了钟点照样查得出', () => {
    const state = { characters: [] } as unknown as State;
    const base = '林晚放下手机，走到窗边。雨还在下，街上一个人也没有。她想起周叙在电话里说的话，心里没有底。屋里的钟滴答滴答地走着，她数着秒针，等着那个时刻的到来。';
    const arabic = `${base}\n晚上10点，她关了灯。周叙说凌晨3点50分在码头见。`;
    const chinese = `${base}\n晚上十点，她关了灯。周叙说凌晨三点五十分在码头见。`;
    expect(assistProblems('polish', arabic, chinese, state)).toEqual([]);
    expect(assistProblems('polish', chinese, arabic, state)).toEqual([]);
    expect(assistProblems('polish', arabic, chinese.replace('三点五十分', '四点五十分'), state)).toEqual(['少了原稿里的数字或日期：3']);
    expect(assistProblems('polish', arabic, chinese.replace('晚上十点', '晚上十一点'), state)).toEqual(['有原稿里没有的数字或日期：11', '少了原稿里的数字或日期：10']);
    // “3点15分”改写成“三点一刻”不算多了个 3.1
    expect(assistProblems('polish', `${base}\n周叙说3点15分在码头见。`, `${base}\n周叙说三点一刻在码头见。`, state)).toEqual([]);
    // 原稿里的分数被改了，照样查得出
    expect(assistProblems('polish', `${base}\n评委给了九点五分。`, `${base}\n评委给了九点八分。`, state))
      .toEqual(['有原稿里没有的数字或日期：9.8', '少了原稿里的数字或日期：9.5']);
    // 不放宽作者原稿这一边：俗语里的“三步”“两口子”不当成数量
    expect(assistProblems('polish', `${base}\n两口子三步并作两步赶了过来。`, `${base}\n夫妻俩快步赶了过来。`, state)).toEqual([]);
    expect(assistProblems('polish', `${base}\n他三句话不离本行，这是两回事。`, `${base}\n他开口就是本行，这不是一回事。`, state)).toEqual([]);
  });
});

describe('词条搭配的放行：作者的原稿', () => {
  const gold = parseLore('## 金花\n写法：茯砖茶上长的一种益生菌。\n不能同段出现：毛峰').entries;
  const pairs = (directions: string, authored?: string) => requestedLorePairs(gold, directions, authored).map((c) => `${c.name}+${c.term}`);

  it.each([
    ['同一段、不同的句子', '那箱毛峰受了潮。她掀开盖子，叶面上长出了一层金花。'],
    ['对白里带“不能”', '“这箱毛峰不能要了，”她说，“都长金花了。”'],
    ['叙述里带“不要”', '她说毛峰上长的东西不要叫金花，那只是霉。'],
    ['好几段里的一段', '雨停了。\n那箱毛峰受了潮。她掀开盖子，叶面上长出了一层金花。\n她没有说话。'],
  ])('原稿按段看，里面的“不要”“不能”不当成禁令：%s', (_name, draft) => {
    expect(pairs('\n', draft)).toEqual(['金花+毛峰']);
    // 原稿片段带着，页面和记录里看得到是哪一段
    expect(requestedLorePairs(gold, '\n', draft)[0]!.snippet).toContain('毛峰');
  });

  it('原稿里没写在同一段的不放行；不给原稿时和以前一样', () => {
    expect(pairs('\n', '那箱毛峰受了潮。\n叶面上长出了一层金花。')).toEqual([]);
    expect(pairs('\n')).toEqual([]);
    expect(pairs('\n', '')).toEqual([]);
    // 原稿不再当成方向逐句看：以前把原稿接在方向后面传进来，同段不同句的不放行
    expect(pairs('\n\n那箱毛峰受了潮。她掀开盖子，叶面上长出了一层金花。')).toEqual([]);
  });

  it('方向或当前重点里明确禁止的搭配，原稿里有也照查', () => {
    const draft = '那箱毛峰受了潮。她掀开盖子，叶面上长出了一层金花。';
    expect(pairs('绝不要让毛峰长金花\n', draft)).toEqual([]);
    expect(pairs('写她开箱验茶\n不要把金花和毛峰写在同一段', draft)).toEqual([]);
    // 方向里要的和原稿里写的是同一对：只算一处，用方向里的那一处
    const both = requestedLorePairs(gold, '她发现毛峰上长了金花\n', draft);
    expect(both).toHaveLength(1);
    expect(both[0]!.snippet).toBe('她发现毛峰上长了金花');
  });
});

describe('词条搭配的放行：方向分几行写（换行已经换成“，”）', () => {
  const { entries } = parseLore('## 老丛水仙\n触发：老枞水仙、水仙茶\n写法：武夷岩茶，焙火后干仓存放，隔一两年复焙一次，不靠受潮陈化。\n不能同段出现：湿仓、菌群\n');
  // 主持人合并时 pipeline.ts 的拼法：方向里的换行换成“，”，每一行是一个分句
  const asPipeline = (direction: string, focus = '') => requestedLorePairs(entries, `${direction.replace(/\s*\n\s*/g, '，')}\n${focus}`).map((c) => c.term);

  it.each([
    '陆衡提议把老丛水仙挪进湿仓\n沈知秋不同意\n不要写得太长',
    '1. 陆衡提议把老丛水仙挪进湿仓\n2. 结尾不要写到天亮',
    '- 陆衡提议把老丛水仙挪进湿仓\n- 别让二叔出场',
    '陆衡提议把老丛水仙\n挪进湿仓',
    '陆衡提议把老丛水仙挪进湿仓，\n沈知秋不同意',
    '陆衡提议把老丛水仙挪进湿仓。沈知秋不同意。不要写得太长。',
    '陆衡提议把老丛水仙挪进湿仓\n不要太长',
    '陆衡提议把老丛水仙挪进湿仓\n避免大段心理描写\n别让二叔出场',
    '这一场不要太长\n陆衡提议把老丛水仙挪进湿仓',
    // 同一行里人物的话带“这个”“下面”“不要”，不是作者的禁令
    '陆衡提议把老丛水仙挪进湿仓，沈知秋说这个不能动',
    '陆衡提议把老丛水仙挪进湿仓，沈知秋说不能放在楼梯下面',
    '陆衡提议把老丛水仙挪进湿仓，沈知秋说：“不要。”',
    '陆衡提议把老丛水仙挪进湿仓，沈知秋说不要',
    // 指着后面说的禁令（冒号结尾、以下、下列、下面）不管前面已经写完的那件事
    '陆衡提议把老丛水仙挪进湿仓，沈知秋不同意\n这一场不要写：\n- 二叔\n- 分家',
    '陆衡提议把老丛水仙挪进湿仓\n沈知秋拒绝\n另外不要出现：\n二叔、分家的事',
    '陆衡提议把老丛水仙挪进湿仓，沈知秋不同意\n以下几点不要漏\n- 交代仓库的位置\n- 结尾停在两人对峙',
    '陆衡提议把老丛水仙挪进湿仓，沈知秋说下列账目对不上之前不准动',
    '陆衡提议把老丛水仙挪进湿仓，沈知秋说不能用下面那间',
    // “以下”前面是数目、量词：是“不到”的意思，前后都不管
    '陆衡提议把老丛水仙挪进湿仓，沈知秋说气温十度以下不能开仓',
    '陆衡提议把老丛水仙挪进湿仓，沈知秋说三成以下的损耗不能算在她头上',
    '气温十度以下不能开仓\n陆衡还是把老丛水仙挪进了湿仓',
    // 开头是禁令、但后面还有别的话：说的是这一场怎么写，不是指着别的行说“不要”
    '陆衡提议把老丛水仙挪进湿仓\n不要这么快就答应',
    '陆衡提议把老丛水仙挪进湿仓\n这一场不要写到天亮',
    '陆衡提议把老丛水仙挪进湿仓\n别让这件事被二叔知道',
    '陆衡提议把老丛水仙挪进湿仓，沈知秋说千万别这么写',
    '陆衡提议把老丛水仙挪进湿仓，沈知秋说上一条不要写',
    '这一场有三件事\n陆衡提议把老丛水仙挪进湿仓\n沈知秋不同意\n二叔回来',
  ])('别的行里的“不要”不连累作者要的搭配：%s', (direction) => {
    expect(asPipeline(direction)).toEqual(['湿仓']);
  });

  it.each([
    '不要把老丛水仙\n挪进湿仓',
    '绝不要这样写：\n老丛水仙挪进湿仓',
    '以下情节不要出现：\n老丛水仙挪进湿仓',
    '下列情节不能有\n老丛水仙挪进湿仓',
    '如下情节不要写\n老丛水仙挪进湿仓',
    '上楼看看茶箱。绝不要把老丛水仙写成湿仓茶。',
    '上楼看看茶箱\n绝不要把老丛水仙写成湿仓茶',
    '老丛水仙挪进湿仓\n这样写是不行的，不要这样写',
    '这一场别写下面这些\n老丛水仙挪进湿仓',
    '下面的不能写\n- 老丛水仙挪进湿仓\n- 二叔回来',
    '不要出现：\n- 老丛水仙挪进湿仓',
    '老丛水仙挪进湿仓\n这个绝对不要',
    '老丛水仙挪进湿仓\n绝对不要',
    '- 老丛水仙挪进湿仓\n- 千万别',
    '老丛水仙挪进湿仓\n以上都不要写',
    '老丛水仙挪进湿仓\n这些不要出现',
    // 指着后面说的禁令，后面还有这两个词的照样管：前面也写过一遍的不例外
    '沈知秋上楼\n这一场不要写：\n- 老丛水仙挪进湿仓\n- 二叔',
    '陆衡提过老丛水仙\n以下情节不要出现：\n茶挪进湿仓',
    '老丛水仙挪进湿仓是上一场的事\n这一场不要出现：\n老丛水仙挪进湿仓',
    // 整行从头到尾只是一句指着别的行的禁令
    '不要出现这样的情节\n陆衡把老丛水仙挪进湿仓',
    '陆衡把老丛水仙挪进湿仓\n上一条不要写',
    '陆衡把老丛水仙挪进湿仓\n（这段不要）',
    '这一场有几件事不能写\n陆衡把老丛水仙挪进湿仓\n沈知秋摔门',
    '这一场有 3 件事不能写\n陆衡把老丛水仙挪进湿仓\n沈知秋摔门',
    '别让下面的事发生\n老丛水仙进了湿仓',
    '陆衡把老丛水仙挪进湿仓\n千万别这么写',
    '陆衡把老丛水仙挪进湿仓\r\n千万别这么写',
    '陆衡把老丛水仙挪进湿仓\n这种情节不要再出现了',
  ])('写在两行里的禁令仍然算数：%s', (direction) => {
    expect(asPipeline(direction)).toEqual([]);
  });

  it('当前重点里的禁令照旧；方向里要的搭配不受当前重点里别的“不要”连累', () => {
    expect(asPipeline('上楼看看茶箱', '上楼看看茶箱。绝不要把老丛水仙写成湿仓茶。')).toEqual([]);
    expect(asPipeline('陆衡提议把老丛水仙挪进湿仓\n沈知秋不同意', '- 这一卷不要写到分家\n- 二叔先不要出场')).toEqual(['湿仓']);
  });

  it('很长的方向不会卡住：几万个空白、几万个“的”', () => {
    const n = 60_000;
    const cases = [
      `老丛水仙挪进湿仓，不要${'的'.repeat(n)}写`,
      `老丛水仙挪进湿仓，${' '.repeat(n)}不要${' '.repeat(n)}写得太长`,
      `老丛水仙挪进湿仓，${'的'.repeat(n)}不要${'的'.repeat(n)}写得太长`,
      `老丛水仙挪进湿仓，不要这样：${' '.repeat(n)}写`,
      `老丛水仙挪进湿仓，不要${'： '.repeat(n / 2)}写`,
      `老丛水仙挪进湿仓，${'这个'.repeat(n / 2)}不要${'了'.repeat(n)}写`,
      `老丛水仙挪进湿仓，${'- '.repeat(n / 2)}${'绝对'.repeat(n / 2)}不要写${'啊'.repeat(n)}长`,
      `老丛水仙挪进湿仓${'，不要太长'.repeat(n / 5)}`,
      `老丛水仙挪进湿仓，${'1'.repeat(n)}不要写`,
      `老丛水仙挪进湿仓，${'1 '.repeat(n / 2)}有${'9'.repeat(n)}件事不能写长`,
      `老丛水仙挪进湿仓，${'上一条'.repeat(n / 3)}不要这样的${'情节'.repeat(n / 2)}`,
      `老丛水仙挪进湿仓，这一场${'这几条'.repeat(n / 3)}别让下面的事${'）'.repeat(n)}写`,
      `老丛水仙挪进湿仓${'，以下不要：'.repeat(n / 5)}`,
      `老丛水仙挪进湿仓，不要${'十'.repeat(n)}以下${'十'.repeat(n)}`,
    ];
    const start = performance.now();
    for (const direction of cases) requestedLorePairs(entries, `${direction}\n`);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('tailParagraphs：超长的段落后面只跟着一两句短句', () => {
  it('普通分段和以前一样：从完整的一段开始', () => {
    expect(tailParagraphs('第一段很长很长。\n第二段。\n第三段。', 8)).toBe('第三段。');
    const paras = Array.from({ length: 30 }, (_, i) => `第${i}段${'字'.repeat(196)}。`).join('\n');
    const out = tailParagraphs(paras, 2400);
    expect(out.length).toBeGreaterThan(2000);
    expect(out.startsWith('第')).toBe(true);
    expect(paras.endsWith(out)).toBe(true);
    // 换行后面正好剩一半：还是从那一段开始（上一段末尾没有句号时，靠的就是“不少于一半”里的“等于”）
    expect(tailParagraphs(`${'甲'.repeat(30)}。\n${'乙'.repeat(9)}。`, 20)).toBe(`${'乙'.repeat(9)}。`);
    expect(tailParagraphs(`${'甲'.repeat(30)}\n${'乙'.repeat(10)}`, 20)).toBe('乙'.repeat(10));
  });

  it('不再只剩最后一句：从长段里一句完整的话开始', () => {
    const out = tailParagraphs(`${'长句。'.repeat(1000)}\n她没有回头。`, 2400);
    expect(out.length).toBeGreaterThan(2300);
    expect(out.length).toBeLessThanOrEqual(2400);
    expect(out.startsWith('长句。')).toBe(true);
    expect(out.endsWith('\n她没有回头。')).toBe(true);
  });

  it('长段后面跟着几个短段，加起来还不到一半：也从长段里的句首开始', () => {
    const long = `${'她'.repeat(49)}。`.repeat(40);
    const shorts = Array.from({ length: 5 }, (_, i) => `第${i}段${'字'.repeat(95)}。`).join('\n');
    const out = tailParagraphs(`${long}\n${shorts}`, 2400);
    expect(out.length).toBeGreaterThanOrEqual(1200);
    expect(out.startsWith(`${'她'.repeat(49)}。`)).toBe(true);
    expect(out.endsWith(shorts)).toBe(true);
  });

  it('句末带着右引号、句末正好是段末：都从下一句的开头起', () => {
    const quoted = tailParagraphs(`${'甲'.repeat(650)}，他说：“${'乙'.repeat(40)}。”${'丙'.repeat(500)}。\n“走吧。”她说。`, 600);
    expect(quoted).toBe(`${'丙'.repeat(500)}。\n“走吧。”她说。`);
    // 末尾这一截的第一个换行后面还有一大半：从那一段的开头起
    const atBreak = tailParagraphs(`${'甲'.repeat(100)}。\n${'乙'.repeat(8)}\n${'丙'.repeat(9)}`, 20);
    expect(atBreak).toBe(`${'乙'.repeat(8)}\n${'丙'.repeat(9)}`);
    // 换行后面差一个字不到一半，换行前面正好是句末：从句末后面起，那个换行不留（不然开头是一个空行）
    expect(tailParagraphs(`${'甲'.repeat(100)}。\n${'丙'.repeat(9)}`, 20)).toBe('丙'.repeat(9));
  });

  it('长段里没有句末标点，或者第一个句末已经过了一半：和没有换行时一样硬截', () => {
    expect(tailParagraphs(`${'长'.repeat(3000)}\n短句。`, 2400)).toBe(`${'长'.repeat(2396)}\n短句。`);
    expect(tailParagraphs('长'.repeat(3000), 2400)).toBe('长'.repeat(2400));
    const late = tailParagraphs(`${'长'.repeat(3000)}。${'短'.repeat(100)}\n完。`, 2400);
    expect(late.length).toBe(2400);
  });

  it('写下一场：上一场是一段到底再加一句短句，【最近的原文】里还有一千多字', async () => {
    const book = await tempBook();
    await book.setControlDoc('genre', '写实的家族故事。');
    const long = Array.from({ length: 70 }, (_, i) => `远处传来轮船的汽笛声，一声接着一声，像是有人在很远的地方喊她的名字，这是第${i}回。`).join('');
    const first = `${long}\n她没有回头。`;
    expect(long.length).toBeGreaterThan(2800);
    const ex: Extract = { summary: '她站在码头听汽笛。', characters: [], facts: [], newHooks: [], resolvedHooks: [], relations: [] };
    await book.commit(first, applyExtract(emptyState(), ex, first, 1, 'imported').next);
    const next = '她沿着栈桥慢慢往回走，潮水已经漫过了最低的那一级石阶。\n卖鱼的摊子正在收网，木盆里的水泼了一地，腥气被风一吹就散了。\n“还等吗？”摆渡的老人把缆绳绕在桩上，头也不抬地问了一句。\n她摇了摇头，把围巾往上拉了拉，踩着湿滑的木板上了岸，再没有往江心看一眼。';
    const llm = scripted((prompt) => {
      if (prompt.includes('【这段正文】')) return { ...ex, summary: '她往回走。' };
      if (prompt.includes('advanceHooks')) return { goal: '她往回走', beats: ['走回栈桥'], characters: [], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '停在石阶上' };
      return next;
    });
    await writeNextScene(book, llm, { direction: '她往回走', sceneChars: 200 });
    for (const step of ['plan', 'write-1']) {
      const recent = section(llm.calls.find((c) => c.step === step)!.prompt, '最近的原文');
      expect(recent.length).toBeGreaterThan(2300);
      expect(recent.startsWith('远处传来轮船的汽笛声')).toBe(true);
      expect(recent.endsWith('她没有回头。')).toBe(true);
    }
  });
});

describe('parseLore：标题不用会回溯的正则，一行里的词不当成参数展开', () => {
  const names = (doc: string) => parseLore(doc).entries.map((e) => e.name);

  it('标题的认法和以前一样', () => {
    expect(names('## 金花\n写法：甲。')).toEqual(['金花']);
    expect(names('##金花\n写法：甲。')).toEqual(['金花']);
    expect(names('##金花 ##\n写法：甲。')).toEqual(['金花']);
    expect(names('### 金花   ###\n写法：甲。')).toEqual(['金花']);
    expect(names('### 金花 ##\n写法：甲。')).toEqual(['金花']);
    expect(names('  ## 金花  \n写法：甲。')).toEqual(['金花']);
    expect(names('##\u3000金花\u3000##\n写法：甲。')).toEqual(['金花']);
    expect(names('## 情境：看账本\n触发：账本\n写法：甲。')).toEqual(['看账本']);
    // 名称中间的 # 和空白是名称的一部分，只去掉两头的
    expect(names('## C# 入门\n写法：甲。')).toEqual(['C# 入门']);
    expect(names('## 金花 # 茯砖 ##\n写法：甲。')).toEqual(['金花 # 茯砖']);
    expect(names('## 金花##茯砖##\n写法：甲。')).toEqual(['金花##茯砖']);
    expect(names('## 金 花\n写法：甲。')).toEqual(['金 花']);
  });

  it('单个 # 开头的行仍然跳过，不打断上面的词条', () => {
    expect(parseLore('# 词条\n## 金花\n写法：甲。\n# 下面是禁忌\n不能同段出现：毛峰')).toEqual({
      entries: [{ name: '金花', triggers: ['金花'], text: '甲。', avoid: ['毛峰'] }], problems: [],
    });
  });

  it('一行只有 #：是一条没有名称的词条，不再拼进上一条的写法里', () => {
    for (const bare of ['##', '###', '## #', '####  ##']) {
      expect(parseLore(`## 金花\n写法：甲。\n${bare}\n写法：乙。`)).toEqual({
        entries: [{ name: '金花', triggers: ['金花'], text: '甲。', avoid: [] }], problems: ['有一条词条没有名称，没有用'],
      });
    }
  });

  it('一行中间夹着单独的回车符：和以前一样不当成标题', () => {
    expect(parseLore('## 金花\r写法：甲。')).toEqual({ entries: [], problems: ['没有找到词条：每条词条要以“## 名称”开头，下面写“触发：”“写法：”'] });
    expect(names('## 金花\n写法：甲。\n## 茯砖\r写法：乙。')).toEqual(['金花']);
  });

  it.each([['2028', '\u2028'], ['2029', '\u2029']])('标题名称中间夹着行分隔符（U+%s）：一样不当成标题', (_code, sep) => {
    expect(parseLore(`## 金${sep}花\n写法：甲。`)).toEqual({ entries: [], problems: ['没有找到词条：每条词条要以“## 名称”开头，下面写“触发：”“写法：”'] });
    expect(names(`## 金花\n写法：甲。\n## 茯${sep}砖\n写法：乙。`)).toEqual(['金花']);
  });

  it.each([
    ['一长串空白', ' '],
    ['一长串全角空格', '\u3000'],
    ['一长串 #', '#'],
    ['空白和 # 交替', ' #'],
  ])('标题中间有%s：十万个字也不卡', (_name, filler) => {
    const doc = (n: number) => `## 金花${filler.repeat(n / filler.length)}茯砖\n写法：益生菌。`;
    // 以前的正则每多看一个字都要把这一串重扫一遍：三万多个字要零点几秒到一秒多，十万个要十几秒。
    // 先用三万两千个试：没改好时在这里就失败，不用等十万个的算完
    expect(fastest(() => parseLore(doc(32_000)), 1)).toBeLessThan(100);
    expect(parseLore(doc(100_000)).entries).toHaveLength(1);
    expect(fastest(() => parseLore(doc(100_000)))).toBeLessThan(100);
  });

  it('一行十万个 #：不卡', () => {
    const doc = `## 金花\n写法：益生菌。\n${'#'.repeat(100_000)}`;
    expect(parseLore(doc).problems).toEqual(['有一条词条没有名称，没有用']);
    expect(fastest(() => parseLore(doc))).toBeLessThan(100);
  });

  it.each([
    ['触发', 'triggers'],
    ['不能同段出现', 'avoid'],
  ] as const)('“%s：”一行里有二十万个词：照常解析，不会栈溢出', (label, field) => {
    const words = Array.from({ length: 200_000 }, (_, i) => `词${i}`);
    const doc = `## 金花\n${label}：${words.join('、')}\n写法：益生菌。`;
    const { entries, problems } = parseLore(doc);
    expect(problems).toEqual([]);
    expect(entries).toHaveLength(1);
    expect(entries[0]![field]).toEqual(field === 'triggers' ? ['金花', ...words] : words);
  });

  it('“触发：”一行里有十万个词：不卡', () => {
    const doc = `## 金花\n触发：${Array.from({ length: 100_000 }, (_, i) => `词${i}`).join('、')}\n写法：益生菌。`;
    expect(parseLore(doc).entries[0]!.triggers).toHaveLength(100_001);
    expect(fastest(() => parseLore(doc))).toBeLessThan(100);
  });
});

describe('parseLore：同名的词条', () => {
  it('前一条没有写法：后面写全的那一条照常用', () => {
    expect(parseLore('## 金花\n\n## 金花\n写法：茯砖茶上的益生菌。')).toEqual({
      entries: [{ name: '金花', triggers: ['金花'], text: '茯砖茶上的益生菌。', avoid: [] }], problems: ['“金花”没有写法，不会用'],
    });
  });

  it('前一条没有能用的触发词：后面写全的那一条照常用', () => {
    const situation = parseLore('## 情境：对账\n写法：两个人在场。\n## 对账\n写法：对账要两个人在场。\n不能同段出现：独自');
    expect(situation.entries).toEqual([{ name: '对账', triggers: ['对账'], text: '对账要两个人在场。', avoid: ['独自'] }]);
    expect(situation.problems).toEqual(['“对账”没有能用的触发词，不会用：情境词条要在“触发：”里写出会提到它的词']);
    const single = parseLore('## 石\n写法：旧制的容量单位。\n## 石\n触发：旧制单位\n写法：现代账本不用。');
    expect(single.entries).toEqual([{ name: '石', triggers: ['旧制单位'], text: '现代账本不用。', avoid: [] }]);
    expect(single.problems).toEqual([
      '“石”没有能用的触发词（“石”只有一个字，太容易误中），不会用：在“触发：”里写两个字以上的叫法',
      '“石”的触发词“石”只有一个字，太容易误中，没有用',
    ]);
  });

  it('两条都能用：和以前一样用前一条，提示后一条没有用', () => {
    expect(parseLore('## 金花\n写法：甲。\n## 金花\n写法：乙。')).toEqual({
      entries: [{ name: '金花', triggers: ['金花'], text: '甲。', avoid: [] }], problems: ['有两条“金花”，后一条没有用'],
    });
    // 前一条能用、后一条不全：也是前一条，提示不变
    expect(parseLore('## 金花\n写法：甲。\n## 金花')).toEqual({
      entries: [{ name: '金花', triggers: ['金花'], text: '甲。', avoid: [] }], problems: ['有两条“金花”，后一条没有用'],
    });
  });

  it('前一条用不上，后面有两条写全的：用其中的第一条', () => {
    expect(parseLore('## 金花\n## 金花\n写法：甲。\n## 金花\n写法：乙。')).toEqual({
      entries: [{ name: '金花', triggers: ['金花'], text: '甲。', avoid: [] }], problems: ['“金花”没有写法，不会用', '有两条“金花”，后一条没有用'],
    });
  });

  it('两条都用不上：各报各的问题', () => {
    expect(parseLore('## 金花\n## 金花\n触发：茯砖')).toEqual({ entries: [], problems: ['“金花”没有写法，不会用', '“金花”没有写法，不会用'] });
  });

  it('名称太长截断以后再比，和以前一样', () => {
    const long = '很长很长的名称'.repeat(4);
    const r = parseLore(`## ${long}甲\n写法：甲。\n## ${long}乙\n写法：乙。`);
    expect(r.entries.map((e) => e.text)).toEqual(['甲。']);
    expect(r.problems).toEqual([`有两条“${long.slice(0, 20)}”，后一条没有用`]);
  });
});

describe('搜索原稿：读到一半最后一场被撤回', () => {
  async function scenesBook(...texts: string[]): Promise<Book> {
    const book = await tempBook();
    for (const text of texts) {
      const state = await book.state();
      state.scenes.push({ index: state.scenes.length + 1, source: 'imported', chars: text.length, summary: '', createdAt: '2026-11-28T00:00:00Z' });
      await book.commit(text, state);
    }
    return book;
  }

  /** 搜索读完状态以后、读最后一场正文之前，另一处撤回了最后一场；一共撤回 times 次，每一遍搜索碰上一次 */
  function undoWhileSearching(book: Book, times: number) {
    const read = book.sceneText.bind(book);
    let left = times;
    let last = 0;
    vi.spyOn(book, 'sceneText').mockImplementation(async (i: number) => {
      // 这一遍搜索开始时书有几场，读第 1 场时记下来
      if (i === 1) last = (await book.state()).scenes.length;
      if (i === last && left > 0) { left--; await book.undo(); }
      return read(i);
    });
  }

  it('重读一遍，按撤回以后的书给结果，不报 ENOENT', async () => {
    const book = await scenesBook('第一场：她推开门。', '第二场：门后没有人。', '第三场：她又推开门。');
    expect((await searchManuscript(book, '推开门')).matches.map((m) => m.index)).toEqual([1, 3]);
    undoWhileSearching(book, 1);
    const state = vi.spyOn(book, 'state');
    const found = await searchManuscript(book, '推开门');
    expect(found.matches.map((m) => m.index)).toEqual([1]);
    expect(found.truncated).toBe(false);
    expect((await book.state()).scenes).toHaveLength(2);
    // 重读是连状态一起重读：只重读那一场的文件，读到的还是不存在
    expect(state.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('连着碰上两次撤回：第三遍读到的是完整的', async () => {
    const book = await scenesBook('第一场：她推开门。', '第二场：门后没有人。', '第三场：她又推开门。', '第四场：推开门的是另一个人。');
    undoWhileSearching(book, 2);
    expect((await searchManuscript(book, '推开门')).matches.map((m) => m.index)).toEqual([1]);
    expect((await book.state()).scenes).toHaveLength(2);
  });

  it('正文文件真的不见了：读三遍为止，报是第几场，不带书在本机的路径', async () => {
    const book = await scenesBook('第一场：她推开门。', '第二场：门后没有人。', '第三场：她又推开门。');
    await unlink(book.scenePath(2));
    const state = vi.spyOn(book, 'state');
    const failure = await searchManuscript(book, '推开门').then(() => null, (e: Error) => e);
    expect(failure).toBeInstanceOf(Error);
    expect(failure!.message).toContain('第 2 场的正文文件不见了');
    expect(failure!.message).toContain('scenes/0002.txt');
    expect(failure!.message).not.toContain(book.dir);
    expect(failure!.message).not.toContain('ENOENT');
    expect(state).toHaveBeenCalledTimes(3);
  });

  it('不是“文件不在”的错不重读，原样抛出', async () => {
    const book = await scenesBook('第一场：她推开门。', '第二场：门后没有人。');
    const denied = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    vi.spyOn(book, 'sceneText').mockRejectedValue(denied);
    const state = vi.spyOn(book, 'state');
    await expect(searchManuscript(book, '推开门')).rejects.toBe(denied);
    expect(state).toHaveBeenCalledTimes(1);
  });

  it('网页的搜索接口：正文文件不见了时，返回的错误里没有本机的绝对路径', async () => {
    const book = await scenesBook('第一场：她推开门。', '第二场：门后没有人。');
    await unlink(book.scenePath(2));
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => { throw new Error('不应调用模型'); } });
    try {
      const res = await fetch(`${url}api/scenes/search?q=${encodeURIComponent('推开门')}`);
      expect(res.status).toBe(500);
      const body = await res.json() as { error: string };
      expect(body.error).toContain('第 2 场的正文文件不见了');
      expect(body.error).not.toContain(book.dir);
      expect(body.error).not.toContain(tmpdir());
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe('stripFences：模型给 JSON 包的代码块', () => {
  it.each([
    ['小写 json（以前就认）', '```json\n{"a":1}\n```'],
    ['没有语言标记（以前就认）', '```\n{"a":1}\n```'],
    ['标记和内容写在同一行（以前就认）', '```json {"a":1} ```'],
    ['一行写完（以前就认）', '```{"a":1}```'],
    ['大写 JSON', '```JSON\n{"a":1}\n```'],
    ['别的语言标记', '```jsonc\n{"a":1}\n```'],
    ['前面带一句话', '好的，结果如下：\n```json\n{"a":1}\n```'],
    ['后面带一句话', '```json\n{"a":1}\n```\n以上是提取结果。'],
    ['前后各带一句话', '好的，结果如下：\n```json\n{"a":1}\n```\n以上是提取结果。'],
    ['没有收尾（输出被截断）', '```json\n{"a":1}'],
    ['前面带一句话，没有收尾', '结果：\n```JSON\n{"a":1}\n'],
    ['回车换行', '```json\r\n{"a":1}\r\n```'],
  ])('%s', (_name, output) => {
    expect(stripFences(output)).toBe('{"a":1}');
  });

  it('本来就是 JSON 的不动：字符串值里的 ``` 是内容', () => {
    for (const json of ['{"a":"他写下 ``` 三个反引号"}', '[{"a":"```json"},{"b":"```"}]', '{"summary":"```\\n{}\\n```"}']) {
      expect(stripFences(json)).toBe(json);
      expect(stripFences(`\n  ${json}\n`)).toBe(json);
    }
  });

  it('代码块里的 JSON，字符串值里又有 ```：收尾取最后一个', () => {
    expect(stripFences('```json\n{"a":"他写下 ``` 三个反引号"}\n```')).toBe('{"a":"他写下 ``` 三个反引号"}');
    expect(stripFences('好的：\n```json\n{"a":"```","b":"```"}\n```\n以上。')).toBe('{"a":"```","b":"```"}');
  });

  it('没有代码块：只去掉两头的空白，不去猜哪一段是 JSON', () => {
    expect(stripFences('  {"a":1}\n')).toBe('{"a":1}');
    expect(stripFences('\n她推开门。\n')).toBe('她推开门。');
    expect(stripFences('提取结果如下：\n{"a":1}')).toBe('提取结果如下：\n{"a":1}');
    expect(stripFences('')).toBe('');
  });

  it('只有代码块的记号、没有内容：得到空串，不出错', () => {
    for (const empty of ['```', '```json', '```json```', '``````', '```\n```', '```json\n```', '```JSON\n']) expect(stripFences(empty)).toBe('');
  });

  it('一长串空白不会卡住：20 万个空白也在 100 毫秒内', () => {
    const unclosed = (n: number) => `\`\`\`json${'\n'.repeat(n)}{"a":1}`;
    // 以前的正则碰到“``` 开头、跟着一长串空白、结尾不是 ```”的输出，两千个换行就要一两秒，二十万个等于卡死。
    // 先用两千个试：没改好时在这里就失败，不会真的去算二十万个
    expect(fastest(() => stripFences(unclosed(2000)), 1)).toBeLessThan(100);
    const n = 200_000;
    const cases: [string, string][] = [
      [unclosed(n), '{"a":1}'],
      [`\`\`\`json${' '.repeat(n)}{"a":1}`, '{"a":1}'],
      [`\`\`\`json${'\n'.repeat(n)}{"a":1}\n\`\`\`\n以上是提取结果。`, '{"a":1}'],
      [`\`\`\`json\n{"a":${' '.repeat(n)}1}\n\`\`\`\n以上。`, `{"a":${' '.repeat(n)}1}`],
      [`\`\`\`${' '.repeat(n)}`, ''],
      [`\`\`\`${' '.repeat(n)}\`\`\``, ''],
      // ``` 后面这一行全是字母：是语言标记，跳过；后面还跟着别的字：不是标记，这一行留着
      [`\`\`\`${'j'.repeat(n)}\n{"a":1}\n\`\`\``, '{"a":1}'],
      [`\`\`\`${'j'.repeat(n)}：\n{"a":1}\n\`\`\``, `${'j'.repeat(n)}：\n{"a":1}`],
      [`好的：${'\n'.repeat(n)}\`\`\`JSON${'\n'.repeat(n)}{"a":1}${'\n'.repeat(n)}\`\`\`${'\n'.repeat(n)}以上。`, '{"a":1}'],
    ];
    for (const [output, expected] of cases) {
      const got = stripFences(output);
      // 先比长度：对不上时不用把二十万字的差别打出来
      expect(got.length).toBe(expected.length);
      expect(got).toBe(expected);
      expect(fastest(() => stripFences(output))).toBeLessThan(100);
    }
  });
});

describe('repetition：和前文相同的最长一段，只在和前文重合的那几截里找', () => {
  /** 暴力算：t 的每一段都去 p 里找，取最长的；一样长的取最先出现的 */
  const brute = (t: string, p: string): string => {
    let best = '';
    for (let i = 0; i < t.length; i++) {
      for (let j = t.length; j - i > best.length; j--) {
        if (p.includes(t.slice(i, j))) { best = t.slice(i, j); break; }
      }
    }
    return best;
  };
  /** 固定种子的随机数（mulberry32）：全程是 32 位整数运算，取几十万个也不会绕回来重复 */
  const seeded = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it('和暴力算法逐字一致，一样长的取最先出现的一段', () => {
    const rand = seeded(20261223);
    const str = (n: number, alphabet: string) => Array.from({ length: n }, () => alphabet[Math.floor(rand() * alphabet.length)]).join('');
    let withCopy = 0;
    for (let round = 0; round < 400; round++) {
      // 只有三个字：两边常有好几处一样长的重合。一半的文本夹着标点和空白：比的是去掉它们以后的文字
      const alphabet = round % 2 ? '甲乙丙' : '甲乙丙甲乙丙，。 \n';
      const a = str(20 + Math.floor(rand() * 81), alphabet);
      const b = str(Math.floor(rand() * 121), alphabet);
      const longest = brute(normalize(a), normalize(b));
      // 导出的 longestCopy 没有变
      expect(longestCopy(a, b)).toBe(longest);
      for (const n of [3, 5, 8]) {
        const r = repetition(a, b, n);
        if (r.overlapPrev > 0) withCopy++;
        // 没有 n 个字以上相同的记为空，和以前一样
        else expect(longest.length).toBeLessThan(n);
        expect(r.longestCopy).toBe(r.overlapPrev > 0 ? longest : '');
      }
    }
    // 这批随机文本里确实大多有重合，不是都走了“没有重合”那一边
    expect(withCopy).toBeGreaterThan(600);
  });

  it('两处一样长：取先出现的那一处；后面有更长的：取更长的', () => {
    const previous = '甲乙丙丁戊己庚辛壬……一二三四五六七八九。子丑寅卯辰巳午未申酉';
    expect(repetition('一二三四五六七八九，甲乙丙丁戊己庚辛壬。', previous).longestCopy).toBe('一二三四五六七八九');
    expect(repetition('一二三四五六七八九，甲乙丙丁戊己庚辛壬。子丑寅卯辰巳午未申酉！', previous).longestCopy).toBe('子丑寅卯辰巳午未申酉');
    // 连着的几个 8 字片段都在前文里，却出自前文的不同地方：最长的一段只有 8 个字
    expect(repetition('一二三四五六七八九十', '一二三四五六七八。二三四五六七八九。三四五六七八九十').longestCopy).toBe('一二三四五六七八');
    // 后面那一截更长（10 个字），可它是前文两处拼起来的，里面最长的一段也只有 9 个字：一样长，还是取先出现的
    const pieced = '一二三四五六七八九。天地玄黄。子丑寅卯辰巳午未申。丑寅卯辰巳午未申酉';
    const scene = '一二三四五六七八九，宇宙洪荒，子丑寅卯辰巳午未申酉。';
    expect(repetition(scene, pieced).longestCopy).toBe('一二三四五六七八九');
    expect(longestCopy(scene, pieced)).toBe('一二三四五六七八九');
  });

  it('两份各十万字、只有一句相同：不按两边字数相乘变慢', () => {
    const rand = seeded(59);
    // 两千个生僻字随机排：两份文字之间碰巧有 8 个字连着相同的可能可以不计，也不会和那句相同的话接上
    const filler = (n: number) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(0x3400 + Math.floor(rand() * 2000)); return s; };
    const shared = '那是当年负责妹妹案子的警察也是她发誓不再联系的人';
    const a = `${filler(60_000)}，${shared}。${filler(40_000)}`;
    const b = `${filler(30_000)}“${shared}”${filler(70_000)}`;
    let r = repetition('', '');
    // 以前每一遍要两三秒
    expect(fastest(() => { r = repetition(a, b); }, 2)).toBeLessThan(1000);
    expect(r.longestCopy.length).toBe(shared.length);
    expect(r.longestCopy).toBe(shared);
    expect(r.overlapPrev).toBeGreaterThan(0);
    expect(r.overlapPrev).toBeLessThan(0.001);
  }, 60_000);
});
