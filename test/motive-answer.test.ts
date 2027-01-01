import { afterEach, describe, expect, it, vi } from 'vitest';
import { Book, sceneContentHash } from '../src/book.js';
import { asksMotive, numberedScenes } from '../src/motive-answer.js';
import { askBook } from '../src/session.js';
import { applyExtract, ExtractSchema } from '../src/pipeline.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);

const scenes = [
  '为避开楼下的烟味，段姐把床推到了阳台。她把收音机也拿了出去。',
  '“我就喜欢听着广播睡觉。”段姐说。',
];
async function setup(lines = scenes, language: 'en' | 'zh' = 'zh') {
  const book = await Book.create(await tempDir(), 'Radio', { language });
  for (const [i, line] of lines.entries()) {
    const { next } = applyExtract(await book.state(), ExtractSchema.parse({ summary: line, characters: [], facts: [], newHooks: [] }), line, i + 1, 'imported');
    next.scenes[i]!.contentHash = sceneContentHash(line);
    await book.commit(line, next);
  }
  return book;
}

describe('ask for the motive without filling in gaps', () => {
  it.each(['他是怕吵着病人吗', '她怎么突然开窗', '他买胶带打算干什么', '出站时买的花是给谁留的', '为什么搬床'])('asks one question about intent in %s', q => {
    expect(asksMotive([q], false)).toBe(true);
  });
  it.each(['What did Ava borrow the van for?', 'Do we know what May was trying to find', 'What was he trying to hide', 'Why did Lee not turn up', 'Who was she buying the flowers for', 'Did May sell the car because of the rent'])('detects %s', q => {
    expect(asksMotive([q], true)).toBe(true);
  });
  it('does not send a multi-part question or brainstorming request down the quote-only path', () => {
    for (const q of ['猜猜为什么', '你觉得会是什么原因', '为什么他来了，以及谁看见了', '他知道钥匙在哪吗']) {
      expect(asksMotive([q], false)).toBe(false);
    }
    for (const q of ['What did he ask for?', 'What did Ava look for?', 'What did Ava need for the trip?', 'What might he want it for?']) {
      expect(asksMotive([q], true)).toBe(false);
    }
    expect(asksMotive(['why', 'when'], true)).toBe(false);
    expect(asksMotive(['Why might Carl do that'], true)).toBe(false);
  });

  it('bounds the source labels and numbers only the visible part of an earlier scene', () => {
    const sources = [{ index: 10, length: 3 }, { index: 9, length: 48 }, { index: 8, length: 60 }];
    expect(numberedScenes('Old tail.\n𠮷。', sources, true)).toBe('Scene 9\nOld tail.\nScene 10\n𠮷。');
    expect(numberedScenes('𠮷。', sources, false)).toBe('第10场\n𠮷。');
    const long = numberedScenes('𠮷'.repeat(1200), [{ index: 12, length: 2500 }], true);
    expect(long.length).toBeLessThanOrEqual(2400);
    expect(long.isWellFormed()).toBe(true);
  });

  it('finds the right English action despite an unrelated open question', async () => {
    const lines = ['Leah folded her napkin.', 'Leah opened a window to hear the train.'];
    const book = await setup(lines, 'en');
    await book.updateState(s => {
      s.hooks.push({ id: 'H1', text: 'Why did Leah fold the napkin?', status: 'open', opened: 1 });
      return s;
    });
    const llm = fake({ status: 'stated', scene: 2, evidence: lines[1] });
    const answer = await askBook(book, llm, 'What did Leah need the window open for?');
    expect(answer).toContain('Scene 2');
    expect(llm.calls[0]!.prompt).toContain('Scene 1\n' + lines[0] + '\nScene 2\n' + lines[1]);
    expect(llm.calls[0]!.prompt).not.toContain('Why did Leah fold the napkin?');
  });

  it('retains an early English cause with a repeated outcome and long unrelated recent updates', async () => {
    const chain = ['Floodwater snapped the bridge supports', 'The only road bridge was closed',
      'The delivery van had to turn back', 'The town clinic ran out of medicine'];
    const changes = Array.from({ length: 9 }, (_, i) => {
      const cause = chain[i] ?? 'A branch broke the window of room ' + i;
      const effect = chain[i + 1] ?? (i === 3 ? 'The dentist cancelled an appointment' : 'The caretaker replaced the glass');
      return { cause, effect, prefix: i === 1 || i === 2 ? '' : cause + '. ' };
    });
    const lines = changes.map(c => c.prefix + c.effect + '.');
    const book = await setup(lines, 'en');
    await book.updateState(state => {
      for (const [i, meta] of state.scenes.entries()) {
        const { cause, effect, prefix } = changes[i]!;
        const origin = { scene: i + 1, revision: meta.revision ?? meta.createdAt };
        meta.changes = [{ cause, effect, causeAt: prefix ? { ...origin, start: 0, end: cause.length }
          : state.scenes[i - 1]!.changes![0]!.effectAt,
          effectAt: { ...origin, start: prefix.length, end: prefix.length + effect.length } }];
      }
      return state;
    });
    const llm = fake('The bridge was damaged.');
    await askBook(book, llm, 'Why did the town clinic run out of medicine?');
    const prompt = llm.calls[0]!.prompt;
    const links = prompt.split('## Verified causes, effects and answers')[1]!.split('##')[0]!.trim();
    expect(links.length).toBeLessThanOrEqual(440);
    for (const word of chain) expect(links).toContain(word);
    expect(links).toContain('Scene 9');
    expect(prompt).toContain('Trace the chain');
  });

  it('quotes an explicit reason and links the verified offsets', async () => {
    const book = await setup();
    const quote = '为避开楼下的烟味，段姐把床推到了阳台。';
    const llm = fake({ status: 'stated', scene: 1, evidence: quote });
    const delta = vi.fn(), cite = vi.fn();
    const answer = await askBook(book, llm, '段姐为什么搬床？', delta, undefined, undefined, cite);
    expect(answer).toBe('第1场原文“' + quote + '”');
    expect(cite).toHaveBeenCalledWith(expect.objectContaining({ quote, origin: expect.objectContaining({ scene: 1, start: 0, end: quote.length }) }));
    expect(delta.mock.calls.flat().join('')).toBe(answer);
    expect(llm.calls).toHaveLength(1);
  });

  it('does not give a rationale, speculative aside or spoiler in place of a gap', async () => {
    const book = await setup();
    await book.setControlDoc('focus', '她想收听海上电台的信号。');
    const llm = fake({ status: 'unknown', scene: 1, evidence: '她把收音机也拿了出去。', answer: '她也许怕孤独。' });
    const result = await askBook(book, llm, '第一场结束，段姐为什么拿走收音机？');
    expect(result).toContain('没有写明');
    expect(result).toContain('收音机');
    expect(result).not.toMatch(/孤独|睡觉|海上电台/);
    expect(llm.calls[0]!.prompt).not.toMatch(/睡觉|海上电台/);
  });

  it('distinguishes an explanation offered in dialogue from the narrative', async () => {
    const book = await setup();
    const result = await askBook(book, fake({ status: 'attributed', scene: 2, evidence: scenes[1] }), '段姐为何拿走收音机？');
    expect(result).toContain('人物自己的说法');
    expect(result).toContain(scenes[1]);
  });

  it.each([{ status: 'stated', scene: 2, evidence: scenes[0] }, { status: 'stated', scene: 1, evidence: '为了看见船，她打开窗子。' },
    { status: 'stated', scene: 1, evidence: '段姐把床' }, 'not JSON'])('does not stream an unverifiable explanation', async reply => {
    const book = await setup();
    const delta = vi.fn(), cite = vi.fn();
    const a = await askBook(book, fake(reply), '她为什么搬床？', delta, undefined, undefined, cite);
    expect(a).toMatch(/没能.*核对/);
    expect(delta.mock.calls.flat().join('')).toBe(a);
    expect(cite).not.toHaveBeenCalled();
  });

  it('accepts a plain abstention without passing through guesses or truncated statements', async () => {
    const book = await setup();
    for (const [text, pattern] of [['资料里没有。', /资料里没有/], ['资料里没有。也许怕冷。', /没能/]] as const) {
      const answer = await askBook(book, fake(text), '段姐为什么搬床？');
      expect(answer).toMatch(pattern);
      expect(answer).not.toContain('怕冷');
    }
  });

  it('leaves an English motive open with a short, traceable quote', async () => {
    const line = 'Eve put two coins under the mat.';
    const book = await setup([line], 'en');
    const result = await askBook(book, fake({ status: 'unknown', scene: 1, evidence: line }), 'Why did Eve hide those coins?');
    expect(result).toContain('leave that open');
    expect(result).toContain(line);
  });
});
