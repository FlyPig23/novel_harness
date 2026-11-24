import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { clip, groundedness, longestCopy, normalize, numbersGrounded, quoteFound, repetition, singleSpaced, stripFences, tailParagraphs } from '../src/text.js';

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
