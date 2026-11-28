import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { clip, clipWhole, groundedness, longestCopy, normalize, numbersGrounded, quoteFound, repetition, singleSpaced, stripFences, tailParagraphs, leakedNotes } from '../src/text.js';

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
    ]) expect(leakedNotes(t)).toEqual([]);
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
