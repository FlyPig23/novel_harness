import { describe, expect, it } from 'vitest';
import { roleChecks, speechDirection } from '../src/dialogue.js';

describe('forms of address are suggestions for the author to check', () => {
  it.each([
    ['zh', '我姐跟老金说，明早她替我去。', '我姐说：“我替我弟去。”', '改成口语。', '', ['我弟']],
    ['zh', '她替我去。', '阿宁说：“我替她去。”', '让她开口替我办。', '阿宁回来，她提着伞。', ['她']],
    ['zh', '明天替我去。', '“我替她去。”', '照着上文。', '小田说：“我明天替她。”', []],
    ['zh', '我姐走了。', '我姐说：“我弟明天去。”', '对白。', '', []],
    ['zh', '我爸替我办。', '我爸说：“孩子的我也办了。”', '换成口语。', '', []],
    ['en', 'She offered to go for me.', '“I’ll take my brother’s place.”', 'Use dialogue.', '', ['my brother']],
    ['en', 'He paid for me.', '“I’ll pay for her.”', 'Use dialogue.', '', ['her']],
    ['en', 'He paid for me.', '“I’ll pay for my sister.”', 'He calls me my sister.', '', []],
  ] as const)('checks spoken words in %s, %s, %s', (lang, line, replacement, note, context, added) => {
    expect(roleChecks(lang, line, replacement, note, context).added).toEqual(added);
  });

  it('keeps the writer’s stage directions out of a question', () => {
    const line = '王姨问她是否愿意。';
    const prompt = speechDirection('', line, '让她开口问，别让小陈进来。', '', 'zh');
    expect(prompt).toContain('限制留在台词之外');
    expect(speechDirection('', line, '让她开口问。', '', 'zh')).not.toContain('限制留在台词之外');
  });

  it('anchors a public answer without voicing the private wish or overriding an explicit reversal', () => {
    const line = '阿宁嘴上说不用了，心里盼着有人来。';
    expect(speechDirection('', line, '让她回一句。', '', 'zh')).toContain('开口先答“不用了”');
    expect(speechDirection('', line, '让她改口说实话，回一句。', '', 'zh')).not.toContain('开口先答');
  });

  it('keeps people in the room separate from the listener', () => {
    const line = '爷爷对小李说，下午他替我和邻居去办。';
    expect(speechDirection('', line, '说句口语。', '', 'zh')).toContain('爷爷对小李开口');
    expect(roleChecks('zh', line, '“你们俩的我去办。”', '', '').reversed).toBe(true);
    expect(roleChecks('zh', line, '“这两位的我去办。”', '', '').reversed).toBe(false);
  });

  it('points to the actual addressee among repeated words even with an emoji before the quote', () => {
    const line = '他叫小刘替我向团长捎个话。';
    const take = '小李点了点头🙂：“他到场了，你跟他说一声。”';
    const warning = roleChecks('zh', line, take, '开口。', line);
    expect(warning).toMatchObject({ added: ['他'], starts: [take.lastIndexOf('他')] });
    expect(roleChecks('zh', line, take, '明天跟他说。', line).added).toEqual([]);
  });

  it('recognizes a mistaken person in a message without changing the text', () => {
    const prior = '我在上班。我叫齐欢，管仓库。张叔当着我的面叫了小龙。';
    const line = '张叔叫小龙替我捎句话，说货我还没收到。';
    expect(speechDirection(prior, line, '开口吩咐。', '', 'zh')).toContain('托人捎话的齐欢');
    expect(roleChecks('zh', line, '“替齐欢捎句话，货我还没收到。”', '', prior).reversed).toBe(true);
    expect(roleChecks('zh', line, '“替齐欢捎句话，货还没到。”', '', prior).reversed).toBe(false);
  });

  it('offers the bystander’s name only when a narrator is identified, allowing a change of roles', () => {
    const before = '我叫林雨，是值班员。';
    const line = '她问他昨天看见的人是不是我。';
    const take = '“昨天看见的是你林雨吗？”';
    const test = (note: string, context = before) => roleChecks('zh', line, take, note, context);
    expect(test('我听到的原话。')).toMatchObject({ name: '林雨', added: ['你林雨'] });
    expect(test('说话人是小张。听话人是小李。提到的是林雨（叙述者）。')).toHaveProperty('name', '林雨');
    expect(test('我听到的原话。说话人是小张。听话人是林雨。')).not.toHaveProperty('name');
    expect(test('我听到的原话。', '旁边有人说：“我叫林雨，是值班员。”')).not.toHaveProperty('name');
    expect(test('我听到的原话。', before + '我叫云信，是歌手。')).not.toHaveProperty('name');
  });
});
