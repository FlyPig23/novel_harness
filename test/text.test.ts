import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { clip, clipWhole, groundedness, longestCopy, normalize, numbersGrounded, quoteFound, repetition, singleSpaced, splitAtSentences, stripFences, tailParagraphs, leakedNotes } from '../src/text.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

describe('repetition', () => {
  it('正常文本没有重复', () => {
    const r = repetition(fixture('clean.txt'), fixture('opening.txt'));
    expect(r.selfRepeat).toBe(0);
    expect(r.overlapPrev).toBe(0);
  });

  it('同一段反复出现（小模型打转）会被抓到，并报告重复的句子', () => {
    const para = '她推开门，冷风灌进来，走廊尽头的灯一闪一闪，像是有人在远处眨眼。';
    const looped = ['雨夜很长。', para, '她停了一下。', para, para].join('\n');
    const r = repetition(looped);
    expect(r.selfRepeat).toBeGreaterThan(0.3);
    expect(r.snippets[0]).toContain('走廊尽头的灯');
  });

  it('照抄前文时和前文的重合率是 100%', () => {
    const t = fixture('clean.txt');
    expect(repetition(t, t).overlapPrev).toBe(1);
  });

  it('句子级的原样重复能报出来', () => {
    expect(repetition(fixture('repetitive.txt')).snippets).toContain('林晓失踪那年才十五岁');
  });

  it('标点和空白不影响判断', () => {
    expect(repetition('林晚，看着窗外的雨。', '林晚看着窗外的雨').overlapPrev).toBe(1);
  });

  it('一整句照抄前文：占比不高，但最长相同的一段能报出来', () => {
    const copied = '那是当年负责妹妹案子的警察，也是她发誓这辈子不会再联系的人。';
    const scene = fixture('clean.txt').replace('她转身回到客厅。', `她转身回到客厅。${copied}`);
    const r = repetition(scene, fixture('opening.txt'));
    expect(r.overlapPrev).toBeLessThan(0.06);
    expect(r.longestCopy).toContain(normalize(copied));
  });

  it('和前文没有 8 个字以上相同时，最长照抄记为空', () => {
    expect(repetition(fixture('clean.txt'), fixture('opening.txt')).longestCopy).toBe('');
  });
});

describe('longestCopy', () => {
  it('找到能在前文里原样找到的最长一段，不管标点', () => {
    expect(longestCopy('她说：“雨停了吗？”他没回答。', '我问他雨停了吗，你摇头')).toBe('雨停了吗');
    expect(longestCopy('完全不同', '毫无关系')).toBe('');
  });

  it('和逐个子串暴力比较的结果一样长', () => {
    // 小字母表的随机串，容易出现多处部分相同，能测到边界情况
    let seed = 7;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const str = (n: number) => Array.from({ length: n }, () => 'abc'[Math.floor(rand() * 3)]).join('');
    for (let round = 0; round < 200; round++) {
      const a = str(1 + Math.floor(rand() * 30));
      const b = str(Math.floor(rand() * 30));
      let brute = 0;
      for (let i = 0; i < a.length; i++) for (let j = i + 1; j <= a.length; j++) if (b.includes(a.slice(i, j))) brute = Math.max(brute, j - i);
      const got = longestCopy(a, b);
      expect(got.length).toBe(brute);
      expect(b.includes(got)).toBe(true);
    }
  });
});

describe('事实核对', () => {
  it.each([
    ['分机号：六、零、四、二。', '6042'],
    ['“我告诉你一个号码。”她停了一下，“六，幺，四，二。”', '6142'],
    ['房号是６, ０, ４, ２。', '6042'],
  ])('单个编号可按逐位报号的原文核对 %s', (line, digits) => {
    expect(numbersGrounded('编号' + digits, line)).toBe(true);
    expect(numbersGrounded(line, '编号' + digits)).toBe(true);
    expect(numbersGrounded('编号' + digits.slice(0, -1), line)).toBe(false);
    expect(numbersGrounded('编号6024', line)).toBe(false);
  });

  it.each(['多个号码是六、零、四、二。', '几个号码分别是六、零、四、二。', '分机号123。\n“六、零、四、二。”',
    '号码写在这里。六、零、四、二。', '编号是六、零、四、二、一。', '编号是六、零。四、二。', '他们排在六、零、四、二。',
    '“告诉你一个号码。”她停了一下，他打断了她，“六、零、四、二。”'])(
    '不从多项、无标记或跨句数字拼出一个编号 %s', (line) => {
      expect(numbersGrounded('编号6042', line)).toBe(false);
    });

  const source = '照片背面有一行铅笔字：“她还在等你。十月十七日，老地方。”今天是十月十五日。';

  it('日期写错会被发现（实测模型把十月写成过十一月）', () => {
    expect(numbersGrounded('约定在十一月十七日见面', source)).toBe(false);
    expect(numbersGrounded('约定在十月十七日见面', source)).toBe(true);
  });

  it('“一直”这种普通词里的数字不算', () => {
    expect(numbersGrounded('她一直在等', source)).toBe(true);
  });

  it.each([
    ['二十岁', '她二十五岁，等了二十分钟。'],
    ['欠了三百万', '他欠了一千三百万。'],
    ['17年', '那是2017年的事。'],
    ['编号１２', '编号３１２。'],
    ['欠款500元', '欠款12,500元。'],
    ['净重3.5', '净重13.50。'],
    ['十月十七日', '十一月十七日见过，十月十五日也见过。'],
    ['2024-02-01', '落款是2024-01-02。'],
    ['三月', '她五月回来。'],
  ])('数值和日期须能完整对应原文：%s', (claim, original) => {
    expect(numbersGrounded(claim, original)).toBe(false);
    expect(numbersGrounded(claim, original + claim)).toBe(true);
  });

  it('完整日期可只引用其中的月份或月日', () => {
    const original = '她在二〇一七年十月十七日回来。';
    expect(numbersGrounded('那年十月', original)).toBe(true);
    expect(numbersGrounded('十月十七号', original)).toBe(true);
  });

  it('核对金额时允许原文写“块”或省略“元”', () => {
    expect(numbersGrounded('五万元采购款', '五万块的采购款')).toBe(true);
    expect(numbersGrounded('借款五万元', '他昨天想借我五万。')).toBe(true);
    expect(numbersGrounded('欠了五元', '欠了五块钱')).toBe(true);
    expect(numbersGrounded('五万元采购款', '十五万块的采购款')).toBe(false);
  });

  // 真模型：正文是“你爷爷二〇一九年收的，一共四十二斤”，两次试跑共提取 8 次，这条事实 8 次都写成“2019年”，其中 4 次还写成“42斤”
  it.each([
    ['老枞水仙是2019年收购，共四十二斤。', '这批老枞水仙是你爷爷二〇一九年收的，一共四十二斤'],
    ['二〇一九年收的茶', '这批茶是2019年收的'],
    ['２０１９年', '二〇一九年'],
    ['2019年10月17日回来', '她在二〇一九年十月十七日回来。'],
    ['10月17号', '她在二〇一九年十月十七日回来。'],
    ['共42斤', '一共四十二斤'],
    ['欠了5万元', '欠了五万块'],
    ['欠了50000元', '欠了五万'],
    ['欠了50,000元', '欠了5万'],
    ['3.5万', '三万五'],
    ['35000', '3.5万'],
    ['2000万', '两千万'],
    ['1200', '一千二'],
    ['1005', '一千零五'],
    ['105', '一百零五'],
    ['115', '一百十五'],
    ['12', '十二'],
    ['20', '二十'],
    ['130000000', '一亿三千万'],
    ['1000000000000', '一万亿'],
    ['3.5', '三点五'],
    ['定金是35000元', '定金是三点五万元'],
    ['花了三点五万元', '花了3.5万元'],
    ['欠款300500000元', '欠款三点零零五亿元'],
    ['3公里', '她又走了三公里'],
    ['编号35', '编号三五'],
    ['编号为78', '编号为七八'],
    ['12.05', '十二点零五'],
    ['3个孩子', '她有三个孩子'],
    ['2人', '只来了两人'],
    ['10两银子', '十两银子'],
    ['三百两', '300两'],
    ['一五一十地说了', '她一五一十地说了'],
  ])('同一个数，汉字和阿拉伯数字写法不同也对得上：%s ← %s', (claim, original) => {
    expect(numbersGrounded(claim, original)).toBe(true);
  });

  it.each([
    ['2018年', '二〇一九年'],
    ['二〇一八年', '2019年'],
    ['2019年11月', '二〇一九年十月'],
    ['20岁', '她二十五岁'],
    ['7年', '那是〇七年的事'],
    ['50000元', '十五万块'],
    ['30005', '三万五'],
    ['35000', '三万零五'],
    ['12两', '十两银子'],
    ['4个孩子', '她有三个孩子'],
    ['11000', '万一他不来'],
    ['10000000', '千万别去'],
    ['2024.1', '2024.10'],
    ['3.5', '三点零五'],
    ['定金是3.5元', '定金是三点五万元'],
    ['有1把钥匙', '她一直没有钥匙'],
    ['医院有3名病人', '三甲医院收治了病人'],
    ['78', '七八十个'],
    ['75', '七八十个'],
    ['七八十个', '来了八十个'],
    ['三两银子', '她有三个孩子，欠了五两银子'],
  ])('数不一样的，换了写法照样对不上：%s ← %s', (claim, original) => {
    expect(numbersGrounded(claim, original)).toBe(false);
  });

  it.each([
    ['2019-10-17', '她在二〇一九年十月十七日回来。'],
    ['2019年10月17日', '落款是2019-10-17。'],
    ['二〇一九年十月十七日', '落款是2019/10/17。'],
    ['2019.10.17', '落款是2019-10-17。'],
    ['２０１９－１０－１７', '落款是2019年10月17号。'],
    ['2024-02-01', '二〇二四年二月一日'],
    ['2024-02-01', '落款为2024年02月01日'],
    ['2024年02月01号', '落款为2024-02-01'],
    ['10月17日', '落款是2019-10-17。'],
    ['2019年10月', '落款是2019-10-17。'],
  ])('同一天，写法不同也对得上：%s ← %s', (claim, original) => {
    expect(numbersGrounded(claim, original)).toBe(true);
  });

  it.each([
    ['2019-10-18', '她在二〇一九年十月十七日回来。'],
    ['2019-11-17', '她在二〇一九年十月十七日回来。'],
    ['2018-10-17', '她在二〇一九年十月十七日回来。'],
    ['2019年10月18日', '落款是2019-10-17。'],
    ['2024-02-01', '二〇二四年一月二日'],
    ['2024年2月1日', '落款是2024-01-02。'],
    ['2019-13-40', '编号2019-13-41'],
    ['40日', '编号2019-13-40'],
  ])('不是同一天的照样对不上：%s ← %s', (claim, original) => {
    expect(numbersGrounded(claim, original)).toBe(false);
  });

  it.each([
    ['来了2-3个人', '来了两三个人'],
    ['来了两三个人', '来了2-3个人'],
    ['过了2到3年', '过了两三年'],
    ['过了2年到3年', '过了两三年'],
    ['过了两三年', '过了2~3年'],
    ['70到80个', '来了七八十个'],
    ['七八十个', '大约70-80个'],
    ['小院里有两三个人', '小院里有两三个人'],
    ['80个', '来了七八十个'],
    ['十七八岁', '看着17、18岁'],
    ['17-18岁', '十七八岁的样子'],
    ['120到130斤', '一百二三十斤'],
    ['两三万', '2万到3万'],
    ['1-2天', '过一两天再说'],
    ['一两天', '过1-2天再说'],
    ['1两银子', '给了一两银子'],
    ['三五天', '过3-5天'],
    ['七八年', '那是78年的事'],
  ])('约数按两头比，写法不同也对得上：%s ← %s', (claim, original) => {
    expect(numbersGrounded(claim, original)).toBe(true);
  });

  it.each([
    ['来了4-5个人', '来了两三个人'],
    ['来了两三个人', '来了4-5个人'],
    ['来了两三个人', '只有三个人'],
    ['过了两三年', '过了2个月，又过了3天'],
    ['九十个', '来了七八十个'],
    ['来了23个人', '来了两三个人'],
    ['来了两三个人', '来了23个人'],
    ['等了35天', '只等了三五天'],
    ['花了78元', '花了七八元'],
    ['等了35年', '等了三五年'],
    ['编号为7', '编号为七八'],
    ['一九年', '一个人等了九年'],
    ['二〇一九年', '一共等了19年'],
    ['一九八四年', '一个人，九年，八月，四天'],
  ])('约数两头对不上的、年份不当约数：%s ← %s', (claim, original) => {
    expect(numbersGrounded(claim, original)).toBe(false);
  });

  it('原文依据：原样、只差标点、改了个别字都算找到，编出来的找不到', () => {
    const text = fixture('clean.txt');
    expect(quoteFound('那年林晓十五岁', text)).toBe(true);
    expect(quoteFound('“如果有一天我不见了姐姐，去灯塔找我”', text)).toBe(true);
    expect(quoteFound('她一直以为第一页都是空白的', text)).toBe(true);
    expect(quoteFound('周叙承认自己是林晓的父亲', text)).toBe(false);
    // 用省略号拼起来的两段原文
    expect(quoteFound('蓝色的封面早已褪色……一行字赫然映入眼帘', text)).toBe(true);
    expect(quoteFound('蓝色的封面早已褪色……周叙承认自己是林晓的父亲', text)).toBe(false);
    expect(quoteFound('林晓', text)).toBe(false);
  });

  it('出自原文的说法分数高，编出来的分数低', () => {
    expect(groundedness('照片背面写着十月十七日老地方', source)).toBeGreaterThan(0.6);
    expect(groundedness('周叙其实是林晓的亲生父亲', source)).toBeLessThan(0.2);
  });
});

describe('工具函数', () => {
  it('硬切长段时保留生僻字和 emoji，分块单独写成 UTF-8 也能还原', () => {
    for (const glyph of ['𠮷', '😀']) {
      const source = '甲'.repeat(499) + glyph + '田收到了回信。';
      const chunks = splitAtSentences(source, 500);
      expect(chunks.every((s) => s.length <= 500)).toBe(true);
      expect(chunks.map((s) => Buffer.from(s).toString()).join('')).toBe(source);
    }
    expect(splitAtSentences('她说：“好。”林晚点头。', 7)).toEqual(['她说：“好。”', '林晚点头。']);
  });
  it('tailParagraphs 从完整的一段开始', () => {
    const t = '第一段很长很长。\n第二段。\n第三段。';
    expect(tailParagraphs(t, 8)).toBe('第三段。');
  });
  it('clip 尽量在句末断开', () => {
    expect(clip('第一句话写完了。第二句话还没写完就被截断', 10)).toBe('第一句话写完了。……');
    expect(clip('短句。后面是一大段没有标点的很长很长的文字', 14)).toBe('短句。后面是一大段没有标点的……');
  });
  it('singleSpaced 去掉段落之间的空行', () => {
    expect(singleSpaced('甲\n\n\n乙\n \n丙\n')).toBe('甲\n乙\n丙');
  });
  it('stripFences 去掉代码块包裹', () => {
    expect(stripFences('```json\n{"a":1}\n```')).toBe('{"a":1}');
  });
});

describe('leakedNotes：正文里漏进来的写作资料', () => {
  it('评测里真的出现过的几种', () => {
    const kinds = (t: string) => leakedNotes(t).map((l) => l.kind);
    expect(kinds('H81的谜团在此刻有了着落。')).toEqual(['悬念编号']);
    expect(kinds('那枚自第28场起便停止搏动的蓝扣。')).toEqual(['场次编号']);
    expect(kinds('避免重复第31-32场的内容。')).toEqual(['场次编号']);
    expect(kinds('就在冰冷的（尽管资料称发烫，但此处触感因环境低温而呈现冷意）纽扣表面。')).toEqual(['“资料”', '括号里的说明']);
    expect(kinds('她感到一阵眩晕：前文已确立周叙即“蓝衣”。')).toEqual(['“前文”']);
    expect(kinds('这与之前确立的“接触才显现光环”的事实相悖？')).toEqual(['“确立的事实”']);
    expect(kinds('【最近的原文】她推开门。')).toEqual(['提示词的段落名']);
    for (const title of ['人物认知与未确认的线索', '已发生的因果和已解悬念', '计划中的选择与后果', '前文，不能照抄']) {
      expect(kinds('【' + title + '】她推开门。')).toEqual(['提示词的段落名']);
      expect(kinds(title)).toEqual([]);
    }
    expect(leakedNotes('H81的谜团')[0]!.snippet).toContain('H81的谜团');
  });

  it('正常的叙述不算', () => {
    for (const t of [
      '第三场雨下完，码头上的人都散了。',
      '档案资料显示，他在 1998 年入职，警号 4027。',
      '她翻出一根 HB 铅笔，又找到一块 H 型钢。',
      '他笑了笑（其实一点也不好笑），转身走了。',
      '【寻人启事】的纸被雨打湿了。',
      '前面的人停了下来。',
      '信纸上文字已经模糊。',
      '桌上文件堆得很高，之前文件袋里的那张也在。',
      '目前文物局还没有答复。',
      '晚上文静来过一趟，皇上文武双全的戏她没看完。',
      '瓶子上写着 H2O，新闻里在说 H7N9。',
    ]) expect(leakedNotes(t), t).toEqual([]);
  });

  it('“词条”只在写作资料的用法里算；带括号说明的段落名也认', () => {
    for (const t of ['按词条的写法，这茶要干仓存放。', '词条里写定了不靠受潮陈化。', '据词条，金花只长在黑茶上。']) {
      expect(leakedNotes(t).map((l) => l.kind), t).toEqual(['“词条”']);
    }
    expect(leakedNotes('【词条（作者写定，以这里为准）】老丛水仙').map((l) => l.kind)).toEqual(['提示词的段落名']);
    expect(leakedNotes('【较早场次里相关的原文（细节以这里为准）】第 3 场').map((l) => l.kind)).toContain('提示词的段落名');
    for (const t of ['他在手机上搜了一下，把那个词条念给她听。', '百科上的词条写得很简单。', '她给这个词条加了一行注释。']) {
      expect(leakedNotes(t), t).toEqual([]);
    }
  });

  it('“前文”“上文”只在写作资料的用法里算', () => {
    for (const t of ['前文已确立周叙即“蓝衣”。', '如前文所述，她并没有去。', '上文提到的那把钥匙。', '这和前文的说法不一样。', '根据上文，他不在场。']) {
      expect(leakedNotes(t).map((l) => l.kind), t).toEqual(['“前文”']);
    }
  });
});

describe('clipWhole：尽量在句末截断，不加省略号', () => {
  it('不超过上限原样返回（去掉首尾空白）；空的还是空的', () => {
    expect(clipWhole('  她合上日记。 ', 20)).toBe('她合上日记。');
    expect(clipWhole('', 10)).toBe('');
    expect(clipWhole('   ', 10)).toBe('');
  });
  it('超过上限：截在引号外的最后一个句末，带上后面的引号', () => {
    const s = '他说：“灯塔在北边。”她点了点头，转身走进雨里，再也没有回头看那座亮着灯的楼。';
    expect(clipWhole(s, 30)).toBe('他说：“灯塔在北边。”');
  });
  it('换行也算句末', () => {
    expect(clipWhole('林晚去码头。\n问老船工那年的事\n让她别急着说出照片的事，先听老船工怎么讲', 30)).toBe('林晚去码头。\n问老船工那年的事');
  });
  it('句末太靠前就退到最后一个逗号，逗号不留；数字里的逗号不算', () => {
    const s = '好。她推开门，走进雨里，沿着码头一直走到尽头的灯塔下面，抬头看着那盏灯慢慢熄灭';
    expect(clipWhole(s, 30)).toBe('好。她推开门，走进雨里，沿着码头一直走到尽头的灯塔下面');
    expect(clipWhole('赎金一共是12,500元，他说明天之前必须凑齐，否则就再也见不到她了', 14)).toBe('赎金一共是12,500元');
  });
  it('只有很靠前的句末、也没有逗号：硬截，不会只剩开头几个字', () => {
    const s = '好。她推开门走进雨里沿着码头一直走到尽头的灯塔下面抬头看着那盏灯';
    expect(clipWhole(s, 30)).toBe(s.slice(0, 30));
    const direction = '好。\n' + '这一场写得慢一点先写码头再写她怎么开口'.repeat(30);
    expect(clipWhole(direction, 500)).toHaveLength(500);
  });
  it('硬截不切断数字', () => {
    expect(clipWhole('她数了一遍一共是123456元钱整整齐齐地码在箱子里', 9)).toBe('她数了一遍一共是');
  });
  it('有一个没配对的引号：不会因此整段硬截，照样截在句末', () => {
    const s = '他说“我不去“。她愣了一下，没再说话。屋里很安静，只有钟表的声音。林晚站起来走到窗边看着外面的雨一直下个不停';
    expect(clipWhole(s, 45)).toBe('他说“我不去“。她愣了一下，没再说话。屋里很安静，只有钟表的声音。');
  });
  it('截断点正好在数字的千分位或小数点上：不切开数字', () => {
    expect(clipWhole('赎金一共是十二万五千块也就是125,000元整', 19)).toBe('赎金一共是十二万五千块也就是');
    expect(clipWhole('他欠下的钱一共是三点五万也就是3.5万块钱', 17)).toBe('他欠下的钱一共是三点五万也就是');
    expect(clipWhole('他欠下的钱一共是三点五万也就是１２３４５元', 18)).toBe('他欠下的钱一共是三点五万也就是');
  });
  it('直引号不当成上一句的收尾；emoji 不会被切开', () => {
    expect(clipWhole('他说完了。"下一句话从这里开始，后面还有很多很多很多字', 14)).toBe('他说完了。');
    const e = '她看着手机上的消息一直没有回复😀😀😀😀😀😀😀😀😀😀';
    const r = clipWhole(e, 20);
    expect(r.length).toBeLessThanOrEqual(20);
    expect(/[\uD800-\uDBFF]$/.test(r)).toBe(false);
  });
  it('随便什么输入：不超过上限，非空输入得到非空结果，是原文开头的一段（所以不会另外加“……”）', () => {
    const pieces = ['她', '推开门', '，', '。', '！', '”', '“', '走进雨里', '；', ' ', '\n', '…', ',', '12'];
    let x = 2463534242;
    const rand = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x; };
    const seen = new Set<string>();
    for (let k = 0; k < 3000; k++) {
      let s = '';
      const n = rand() % 60;
      for (let i = 0; i < n; i++) s += pieces[rand() % pieces.length];
      const max = 5 + (k % 40);
      const r = clipWhole(s, max);
      const t = s.trim();
      expect(r.length).toBeLessThanOrEqual(max);
      if (t) expect(r.length).toBeGreaterThan(0);
      expect(t.startsWith(r)).toBe(true);
      for (const p of pieces) if (s.includes(p)) seen.add(p);
    }
    expect(seen.size).toBe(pieces.length);   // 随机数真的用到了每一种片段
  });
});
