import { describe, expect, it } from 'vitest';
import { locateEdit, previewRange } from '../src/local-edit.js';

const draft = '下夜班。\r\n \r\n　妈说：“热！”  我没吭声。 \r\n回去了';
function selected(note: string) {
  const range = locateEdit(draft, note, 'zh')!;
  return draft.slice(range.start, range.end);
}

describe('locateEdit', () => {
  it('counts nonempty lines and leaves whitespace and line endings intact', () => {
    expect(selected('只改第2段')).toBe('妈说：“热！”  我没吭声。');
    expect(selected('只改第二段头一句')).toBe('妈说：“热！”');
    expect(selected('请只润色第二段的第二句，短点。')).toBe('我没吭声。');
    expect(selected('只改第三段第一句')).toBe('回去了');
  });

  it('resolves a single explicit reference to the preceding location', () => {
    expect(selected('第二段头一句我写绕了，帮我把拿板凳这句捋顺，别重复“坐着洗”。只改这一句，其余逐字照旧，连标点也别动。'))
      .toBe('妈说：“热！”');
    expect(locateEdit(draft, '第二段头一句和第三段第一句。只改这一句。', 'zh')).toBeUndefined();
  });

  it('takes a literal replacement only at the specified location', () => {
    const note = '上版“搬”太重。只把原稿第二段头一句换成‘拎来的。’其余不动。';
    const edit = locateEdit(draft, note, 'zh')!;
    expect(draft.slice(0, edit.start) + edit.replacement + draft.slice(edit.end))
      .toBe('下夜班。\r\n \r\n　拎来的。  我没吭声。 \r\n回去了');
    expect(locateEdit(draft, '只改第二段，别用“搬”。', 'zh')).not.toHaveProperty('replacement');
  });

  it('handles English abbreviations, decimals and explicit replacements', () => {
    const original = 'A.\n\n  Dr. Lee paid $3.40.  Why?';
    const edit = locateEdit(original, 'Only edit the first sentence of paragraph two.', 'en')!;
    expect(original.slice(edit.start, edit.end)).toBe('Dr. Lee paid $3.40.');
    expect(locateEdit(original, 'Only replace paragraph 2 with "Done."', 'en')?.replacement).toBe('Done.');
  });

  it('accepts ordinal paragraphs and numbered sentences', () => {
    expect(selected('Only edit the second paragraph')).toBe('妈说：“热！”  我没吭声。');
    expect(selected('Only edit the first paragraph.')).toBe('下夜班。');
    expect(selected('Only edit the second sentence of the second paragraph.')).toBe('我没吭声。');
    expect(selected('只改第2段第2句')).toBe('我没吭声。');
    expect(selected('只改第二段的第二句话，保留停顿。')).toBe('我没吭声。');
    const prose = 'She nodded. He left.';
    const edit = locateEdit(prose, 'Only edit the second sentence of the first paragraph', 'en')!;
    expect(prose.slice(edit.start, edit.end)).toBe('He left.');
  });

  it.each(['第二段慢一点。', '别只改第二段', '只改第二段的语气', '只改第二段和第三段',
    'Only edit paragraph 2 and 3', 'Change paragraph 2', 'Keep this.'])('ignores %s', note => {
    expect(locateEdit(draft, note, 'zh')).toBeUndefined();
  });

  it('fails closed for a missing paragraph or sentence', () => {
    expect(() => locateEdit(draft, '只改第4段', 'zh')).toThrow(/段落/);
    expect(() => locateEdit(draft, '只改第2段第3句', 'zh')).toThrow(/句/);
    expect(() => locateEdit(draft, 'Only edit paragraph 0', 'en')).toThrow(/Paragraph/);
  });
});

describe('quoted edits are previewed exactly', () => {
  it.each([
    ['把“城南”改成“城北”。', '城南', '城北'],
    ['请只将「几个人」换成「好多人」', '几个人', '好多人'],
    ['Replace "two dollars" with "$2.00".', 'two dollars', '$2.00'],
    ['Please change “office” to “studio”', 'office', 'studio'],
    ['请把『胡同』换成『弄堂』，其他地方别动。', '胡同', '弄堂'],
    ["Replace 'I don't' with 'I can't' and leave the rest unchanged.", "I don't", "I can't"],
    ['Change ‘father’s’ to ‘brother’s’, keep everything else as is.', 'father’s', 'brother’s'],
  ])('%s', (note, needle, replacement) => {
    const prefix = 'A\r\n　';
    const prose = prefix + needle + '。';
    expect(previewRange(prose, 0, 0, note, 'zh')).toEqual({ start: prefix.length, end: prefix.length + needle.length, replacement });
    expect(locateEdit(prose, note, 'zh')?.replacement).toBe(replacement);
  });

  it('does not discard the rest of a mixed request after a position and a quote', () => {
    expect(locateEdit('她走了。', '只把第一段改成“她来了。”，再补个动作。', 'zh')).toEqual({start: 0, end: 4});
    expect(locateEdit('Old.', 'Only replace paragraph 1 with "New." and make it rhyme.', 'en')).toEqual({ start: 0, end: 4 });
    expect(locateEdit('Old.', 'Only replace paragraph 1 with "New." Keep the rest unchanged.', 'en')?.replacement).toBe('New.');
  });

  it('requires a unique match inside the selection and preserves line endings', () => {
    const s = '夜已深。\r\n夜已深。', note = '把“夜”换成“秋”';
    expect(() => previewRange(s, 0, 0, note, 'zh')).toThrow(/不止一次/);
    expect(previewRange(s, 6, s.length, note, 'zh')).toEqual({ start: 6, end: 7, replacement: '秋' });
    expect(() => previewRange(s, 7, s.length, note, 'en')).toThrow(/not found/);
    expect(() => previewRange('aaa', 0, 3, 'replace "aa" with "b"', 'en')).toThrow(/More than one/);
    expect(() => previewRange(s, 7, 3, note, 'en')).toThrow(/Invalid/);
  });

  it('preserves the selected padding and leaves mixed requests to the author and editor', () => {
    const prose = 'a     b  c';
    expect(previewRange(prose, 2, 9, 'Replace with “it costs $&”.', 'en')).toEqual({ start: 6, end: 7, replacement: 'it costs $&' });
    for (const note of ['把“a”改成“e”，再润色', '别把“a”改成“b”。', 'Replace “a” with “e” and shorten it.', '用“a”来个例子。']) {
      expect(previewRange(prose, 0, prose.length, note, 'zh')).not.toHaveProperty('replacement');
    }
  });
});

describe('a quoted target without proposed wording', () => {
  it.each(['只动“热”这一小截，像在求他', '仅改「热」，别的别动', 'Only change “热”, make it a plea.', 'Please only revise the word "热".'])('locks just the unique target for %s', note => {
    expect(selected(note)).toBe('热');
    const pos = draft.indexOf('热');
    expect(previewRange(draft, pos - 2, pos + 2, note, 'zh')).toEqual({ start: pos, end: pos + 1 });
  });
  it('does not mistake an example for a target', () => {
    expect(locateEdit(draft, '能不能写得像“热”这种短句？', 'zh')).toBeUndefined();
    expect(locateEdit(draft, 'Please try something like “热”.', 'en')).toBeUndefined();
    expect(() => locateEdit('热，热。', '只动“热”，改个字', 'zh')).toThrow(/不止一次/);
    expect(() => locateEdit('Warm.', 'Only edit “cold”, make it clearer.', 'en')).toThrow(/not found/);
  });
});
