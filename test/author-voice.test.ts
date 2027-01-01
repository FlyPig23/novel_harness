import { afterEach, describe, expect, it, vi } from 'vitest';
import { symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Book } from '../src/book.js';
import { LIMITS } from '../src/context.js';
import { fakeServer, sse } from './helpers/audit-l1.js';
import { Llm } from '../src/llm.js';
import { writeNextScene } from '../src/pipeline.js';
import { editHints, previewEdit, suggestStyle } from '../src/selection.js';
import { numbersNotIn } from '../src/text.js';
import { serve } from '../src/server.js';
import { askBook, parseInput, runAction } from '../src/session.js';
import { bookWith, cleanup, fake, listing, sceneBody, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);
const post = (url: string, body: unknown, id?: string) => fetch(url, {
  method: 'POST', headers: { 'content-type': 'application/json', ...(id ? { 'x-nh-book': id } : {}) }, body: JSON.stringify(body),
});
const offline = vi.fn(async (): Promise<never> => { throw Error('Unexpected model access'); });

describe('sentence limits and surrounding dialogue', () => {
  it.each([
    ['zh', '沈婶问：“那双鞋还在吗？”', '他回答。', '“那双鞋还在吗？”他说：“在呢。”', '改成对白', ''],
    ['en', 'Rin replied, ', '“Dunno.”', '“Not yet.” “Any news?”', 'Give her an answer.', ' “Any news?” asked Jan.'],
  ] as const)('warns about duplicated speech in %s without cutting the response', async (language, left, original, revised, note, right) => {
    const book = await Book.create(await tempDir(), 'Room', { language });
    const start = left.length;
    const llm = fake(revised);
    const out = await previewEdit(book, async () => llm, left + original + right, start, start + original.length, note, language);
    expect(out.replacement).toBe(revised);
    expect(out).toMatchObject({ hints: expect.arrayContaining(['echo']) });
    expect(llm.calls).toHaveLength(1);
  });

  it.each([
    ['zh', '一句短问话，带点怀疑。', '“你看见了吗？真是她？”', true],
    ['en', 'Give him one short question.', '“She came? On foot?”', true],
    ['en', 'Ask more than one question.', '“She came? On foot?”', false],
    ['zh', '不要只问一个问题', '“她来了？走路来的？”', false],
    ['en', 'Use one question.', '“Really??”', false],
  ] as const)('keeps questions under review for %s %s', async (language, note, revised, problem) => {
    const book = await Book.create(await tempDir(), 'Ferry', { language });
    const llm = fake(revised);
    const original = '“What?”';
    const response = await previewEdit(book, async () => llm, original, 0, original.length, note, language);
    expect('hints' in response && (response.hints ?? []).includes('questions')).toBe(problem);
    expect(llm.calls).toHaveLength(1);
  });
});

describe('speech from the speaker’s point of view', () => {
  it('keeps a named bystander out of both speaking roles and preserves a date in reported dialogue', async () => {
    const book = await Book.create(await tempDir(), '问话');
    const cast = '我叫何芸，是最后一个下班的。';
    const line = '陈干事问他昨晚看见的人是不是我。';
    const out = '陈干事低声问：“昨晚看见的人，是不是何芸？”';
    const llm = fake(out, out, out, out);
    const ask = (intro: string, note: string) => previewEdit(book, async () => llm, intro + line,
      intro.length, intro.length + line.length, note, 'zh');
    await ask(cast, '写我躲着听到的原话。');
    expect(llm.calls[0]!.prompt).toContain('旁听者是何芸');
    expect(llm.calls[0]!.prompt).toContain('保留原句具体的时间');
    await ask(cast, '说话人是何芸。听话人是陈干事。这是我听到的原话。');
    await ask('我叫她回家。她站住。', '写我听到的原话。');
    await ask('我叫小陈过来。', '写我听到的原话。');
    for (const call of llm.calls.slice(1)) expect(call.prompt).not.toContain('旁听者是');
    expect(llm.calls).toHaveLength(4);
    expect((await book.state()).scenes).toHaveLength(0);
  });

  it('offers a name as a local alternative without silently replacing the speech or touching the manuscript', async () => {
    const book = await Book.create(await tempDir(), '问话');
    const prior = '我叫何芸，是最后一个下班的。值班员走过来。';
    const line = '他问马队长昨晚看见的人是不是我。';
    const take = '值班员走过来：“昨晚见到的是你何芸吗？”';
    const llm = fake(take);
    const result = await previewEdit(book, async () => llm, prior + line, prior.length, prior.length + line.length,
      '说话人是值班员。听话人是马队长。提到的是何芸。', 'zh');
    expect(result).toMatchObject({ replacement: take, bystander: '何芸', addressForms: ['你何芸'] });
    expect(llm.calls).toHaveLength(1);
    expect((await book.state()).scenes).toHaveLength(0);
  });

  it('distinguishes a yes-or-no question from a new denial', () => {
    expect(editHints('她问我去不去。', '“你去吗？”')).not.toContain('negation');
    expect(editHints('“是你吗？”', '“是不是你？”')).not.toContain('negation');
    expect(editHints('她问我有没有去。', '“你没去吗？”')).toContain('negation');
  });

  it('flags a repeated action when a reply copies a whole speech tag in front of the new line', async () => {
    const book = await Book.create(await tempDir(), '后门');
    const prior = '屋里静了下来。王叔掀开帘子叫住阿志。';
    const line = '他让阿志关门。';
    const take = '王叔掀开帘子叫住阿志：“关上后门。”';
    const result = await previewEdit(book, async () => fake(take), prior + line, prior.length, prior.length + line.length,
      '写成原话。', 'zh');
    expect(result).toMatchObject({ replacement: take, hints: expect.arrayContaining(['tag']) });
  });

  it('warns if the narrator may have turned into the speaker or listener. The author keeps the text', async () => {
    const book = await Book.create(await tempDir(), '同路');
    const source = '我爸说他只坐两站。';
    const note = '让我爸开口替我也买一张。';
    const suggestions = ['我爸说：“我也买一张。”', '我爸说：“给你也来一张。”', '我爸说：“孩子的也算我的。”'];
    const llm = fake(...suggestions);
    for (const [i, replacement] of suggestions.entries()) {
      const r = await previewEdit(book, async () => llm, source, 0, source.length, note, 'zh');
      expect(r.replacement).toBe(replacement);
      expect('hints' in r && !!r.hints?.includes('roles')).toBe(i < 2);
      expect(llm.calls[i]!.prompt).toContain('父母向第三人开口');
    }
    expect(llm.calls).toHaveLength(3);
  });

  it('keeps a reference to a third person in a locked fragment and never borrows an unrelated parent from the previous paragraph', async () => {
    const book = await Book.create(await tempDir(), '车站');
    const prefix = '我爸说他已经回家了。\n';
    const line = '司机问他要什么票。';
    const llm = fake('我也来一张');
    const previous = '老赵说：“还是老样子。”';
    const r = await previewEdit(book, async () => llm, prefix + line, prefix.length, prefix.length + line.length,
      '他要顺便替我也买票。', 'zh', undefined, { instruction: '说句口语', previous, range: { start: 5, end: 10 } });
    expect(llm.calls[0]!.prompt).not.toContain('父母向第三人开口');
    expect(r.replacement).toBe('老赵说：“我也来一张。”');
    expect('hints' in r && r.hints).toContain('roles');
  });

  it.each([
    ['“We could use a hand.”', 'Make it an excuse for me to stay.', 'the last thing they heard', 'Do not invent a gender.'],
    ['“I gave it away.”', 'Let him admit it outright.', 'say exactly what happened', ''],
    ['“I gave it away.”', 'Do not have him admit it outright.', 'the last thing they heard', ''],
    ['“I gave it away.”', 'Change this to indirect speech.', 'what the original said', ''],
    ['They left.', 'Slow this movement down.', 'what the original said', ''],
  ])('interprets a request about %s without importing a direction into narration', async (source, note, guide, constraint) => {
    const book = await Book.create(await tempDir(), 'English', { language: 'en' });
    const llm = fake('“Once.”');
    await previewEdit(book, async () => llm, source, 0, source.length, note, 'en');
    expect(llm.calls[0]!.prompt).toContain(guide);
    if (constraint) expect(llm.calls[0]!.prompt).toContain(constraint);
  });
});

describe('the author owns the notes on voice', () => {
  it('returns an editable proposal, never saving a comparison or suggestions as facts', async () => {
    const book = await bookWith(1);
    const state = await book.state();
    const files = await listing(book.dir);
    const llm = fake('写争执时让人抢话。');
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => llm });
    const pair = { previousEdit: '“借我一块钱！”', preferred: '“借我一块——”“没了。”' };
    try {
      const route = url + 'api/style/suggest';
      expect((await post(route, pair, 'wrong-book')).status).toBe(409);
      expect((await post(route, { ...pair, previousEdit: pair.preferred })).status).toBe(400);
      expect((await post(route, { ...pair, preferred: 'x'.repeat(1201) })).status).toBe(400);
      expect(await (await post(route, pair)).json()).toEqual({ suggestion: '写争执时让人抢话。' });
      expect(llm.calls.map(c => c.step)).toEqual(['style-note']);
      expect(llm.calls[0]!.prompt).toContain(pair.preferred);
      expect(await book.controlDoc('style')).toBe('');
      expect(await listing(book.dir)).toEqual(files);
      expect(await listing(join(book.dir, 'runs'))).toEqual([]);
      expect(await book.state()).toEqual(state);
    } finally { server.close(); }
  });

  it.each(['', 'There is a line break.\nNew paragraph.', 'x'.repeat(261), 'She offered him one pound, twice.'])('rejects a bad suggestion %j', async output => {
    const book = await Book.create(await tempDir(), 'Low Tide', { language: 'en' });
    await expect(suggestStyle(book, fake(output), 'She offered him one pound, twice.', '“A pound. A pound.”'))
      .rejects.toThrow(/style note/);
    expect(await book.controlDoc('style')).toBe('');
  });

  it('saves only the confirmed preference and handles stale clients, length and forgetting', async () => {
    const book = await bookWith(1);
    const { server, url } = await serve(book, { port: 0, makeLlm: offline });
    const save = (text: string, base = '') => post(url + 'api/doc', { which: 'style', base, text });
    const notes = '街坊开口问数量，用“好多”。';
    try {
      expect((await save(notes)).status).toBe(200);
      expect(await (await fetch(url + 'api/book')).json()).toMatchObject({ style: notes, limits: { style: 600 } });
      const stale = await save('Stale version');
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ conflict: true, current: notes });
      expect((await save('x'.repeat(LIMITS.style + 1), notes)).status).toBe(400);
      expect(await book.controlDoc('style')).toBe(notes);
      expect((await save('', notes)).status).toBe(200);
      expect(await book.controlDoc('style')).toBe('');
      expect((await book.state()).scenes).toHaveLength(1);
    } finally { server.close(); }
  });

  it('supports both terminal commands, deduplicates lines and scopes preferences to this book', async () => {
    const one = await bookWith(0);
    const two = await bookWith(0);
    for (const input of ['/写法 争执不用叹号。', '/style 争执不用叹号。', '/style 让对话留白。']) {
      const action = parseInput(input);
      if (action.type !== 'style') throw Error('Expected a style command');
      await runAction(one, offline, action, () => {});
    }
    expect(await one.controlDoc('style')).toBe('争执不用叹号。\n让对话留白。');
    expect(await two.controlDoc('style')).toBe('');
    await expect(runAction(one, offline, { type: 'style', text: 'a'.repeat(600) }, () => {})).rejects.toThrow(/600/);
    const entries: unknown[] = [];
    await runAction(one, offline, { type: 'style', text: '' }, e => entries.push(e));
    expect(JSON.stringify(entries)).toContain('让对话留白');
  });

  it('keeps voice separate from evidence and memory extraction', async () => {
    const book = await Book.create(await tempDir(), '冬天', { consistencyCheck: false, maxRetries: 0 });
    const voice = '对话只用当地口音，不说书面语。';
    await book.setControlDoc('style', voice);
    await book.setControlDoc('genre', '写实小说');
    const draft = '我给她搬了个板凳。她把湿毛巾从肩膀上扯下来，用两只手拧，水从手指缝里往下淌，落在我的布鞋上。她的鞋在门槛外，排得整整齐齐。';
    const llm = fake(draft, { summary: '洗头。', characters: [], newHooks: [], resolvedHooks: [], relations: [], facts: [] },
      '给她换双鞋。', '毛巾是湿的。');
    await writeNextScene(book, llm, { assist: { mode: 'polish', draft }, direction: '保留动作。' });
    await askBook(book, llm, '下一段呢？', undefined, []);
    await askBook(book, llm, '毛巾是湿的吗？');
    expect(llm.calls.filter(c => c.prompt.includes(voice)).map(c => c.step)).toEqual(['polish-1', 'discuss']);
    expect(JSON.stringify(await book.state())).not.toContain(voice);
  });

  it('does not read style notes that point outside a book', async () => {
    const book = await bookWith(0);
    const outside = join(await tempDir(), 'notes');
    await writeFile(outside, 'not for this book');
    await symlink(outside, book.docPath('style'));
    await expect(book.controlDoc('style')).rejects.toThrow();
  });
});

describe('interrupting an unsaved preview', () => {
  it.each([
    ['api/draft/preview', { draft: '她笑了。', from: 0, to: 4, note: '含蓄点', careful: true }],
    ['api/draft/assist', { draft: '她笑了。\n门外有人。', mode: 'polish', note: '含蓄点' }],
    ['api/style/suggest', { previousEdit: '她笑了。', preferred: '她侧过脸去。' }],
    ['api/act', { input: '/discuss 这个动作呢？', discussion: [] }],
  ] as const)('disconnecting %s releases the model and does not affect the next request', async (route, body) => {
    const book = await bookWith(0);
    const state = await book.state();
    const upstream = await fakeServer((call, res) => { if (call.n > 1) sse(res, '她侧过脸去。'); });
    const llm = Llm.fromConfig({ ...await book.config(), baseUrl: upstream.url });
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => llm });
    const controller = new AbortController();
    try {
      const running = fetch(url + route, { method: 'POST', headers: {
        'content-type': 'application/json', accept: 'application/x-ndjson',
      }, body: JSON.stringify(body), signal: controller.signal }).then(r => r.text()).catch(e => e.name);
      await vi.waitFor(() => expect(upstream.seen.length).toBe(1), { timeout: 3000 });
      controller.abort();
      expect(await running).toBe('AbortError');
      await vi.waitFor(async () => {
        expect(upstream.closed()).toBe(1);
        expect((await (await fetch(url + 'api/book')).json()).busy).toBeNull();
      }, { timeout: 3000 });
      const result = await post(url + 'api/draft/preview', { draft: '她笑了。', from: 0, to: 4, note: '含蓄点' });
      expect(await result.json()).toMatchObject({ replacement: '她侧过脸去。' });
      expect(upstream.seen).toHaveLength(2);
      expect(await book.state()).toEqual(state);
    } finally {
      controller.abort();
      server.closeAllConnections();
      server.close();
      await upstream.close();
    }
  }, 10_000);
});

describe('conversation about a selection', () => {
  it.each(['把“春天”改成“夏天”', 'Replace “Paris” with “Lyon”.', 'Please change “yes” to “no”'])('never starts another scene for %s', request => {
    expect(parseInput(request).type).toBe('discuss');
  });

  it.each([['Every night.', 'Most nights.', 'frequency'], ['每晚都去。', '偶尔去。', 'frequency'],
    ['I paid 300.', 'I paid 500.', 'numbers'], ['等了三年。', '等了六年。', 'numbers'],
    ['明晚摆酒。', '今晚摆酒。', 'day'], ['Call tomorrow.', 'Call tonight.', 'day'],
    ['要放宽几寸？', '要放宽多少？', 'unit'], ['How many inches?', 'How much?', 'unit'],
    ['等了两分钟。', '等了两秒。', 'unit'], ['I waited two hours.', 'I waited two minutes.', 'unit'],
    ['“I begged them.”', '“I asked them,” he said — I *begged* them.', 'dialogue'],
    ['I begged them.', 'I *begged* them.', 'markup'], ['带她来。', '**带她来。**', 'markup'],
    ['“还来吗？”', '她问他来不来。', 'dialogue'], ['Hello', 'Hello', 'unchanged']])
  ('flags a change from %s to %s without rewriting', (from, to, kind) => {
    expect(editHints(from, to)).toContain(kind);
  });

  it('allows the final words to resolve a hedge and flags a change in polarity', () => {
    expect(editHints('“Every night.”', '“Most nights—every night.”')).toEqual([]);
    expect(editHints('“Every night.”', '“Every night—well, most nights.”')).toContain('frequency');
    expect(editHints('“I never agreed.”', '“I agreed.”')).toContain('negation');
    expect(editHints('明晚摆酒。', '明天摆酒。')).toEqual([]);
    expect(editHints('她不想说话。', '她不答。')).toEqual([]);
    expect(editHints('有几个人？', '好多个人？')).toEqual([]);
    expect(editHints('几寸？', '你说好多寸？')).toEqual([]);
    expect(editHints('How many inches?', 'An inch?')).not.toContain('unit');
    expect(editHints('How many kilometres?', 'Tell me how many kilometers.')).not.toContain('unit');
    expect(editHints('He wrote *yesterday*.', 'He wrote *today*.')).not.toContain('markup');
  });

  it('gives the author the actual missing unit, even when no digits occur', async () => {
    const book = await bookWith(0);
    const llm = fake('还加多少？', 'How far?');
    const check = (text: string, en = false) => previewEdit(book, async () => llm, text, 0, text.length,
      en ? 'Make it shorter.' : '说短一点。', en ? 'en' : 'zh');
    expect(await check('还要加几寸？')).toMatchObject({ units: ['寸'], hints: ['unit'] });
    expect(await check('How many miles to go?', true)).toMatchObject({ units: ['miles'], hints: ['unit'] });
  });

  it('respects author punctuation and removes isolated spaces in a generated interruption', async () => {
    const book = await bookWith(0);
    const llm = fake('“No— yes.”', '“No — yes.”', '“No— yes.”', '她喊："到了！"', '她喊："到了！"');
    const edit = async (note: string, en = true) => {
      const source = en ? '“Yes.”' : '她说：“到了。”';
      return (await previewEdit(book, async () => llm, source, 0, source.length, note, en ? 'en' : 'zh')).replacement;
    };
    expect(await edit('Have him hesitate.')).toBe('“No—yes.”');
    expect(await edit('Have him hesitate.')).toBe('“No — yes.”');
    expect(await edit('Space only after the dash.')).toBe('“No— yes.”');
    expect(await edit('大声说。', false)).toBe('她喊：“到了！”');
    expect(await edit('保留直引号。', false)).toBe('她喊："到了！"');
  });

  it('offers a quick retry only when thinking consumed the output budget, without rerunning', async () => {
    const book = await bookWith(0);
    const llm = fake('larger', '“Wait.”');
    const call = vi.spyOn(llm, 'call');
    const first = await llm.call({ step: 'test', prompt: '' });
    call.mockClear().mockResolvedValueOnce({ ...first, output: '', stopReason: 'length' });
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => llm });
    try {
      const p = (careful: boolean) => post(url + 'api/draft/preview', { draft: '“Maybe.”', from: 0, to: 8, note: 'Try again.', careful });
      const error = await p(true);
      expect(error.status).toBe(422);
      expect(await error.json()).toMatchObject({ retryQuick: true });
      expect(call).toHaveBeenCalledTimes(1);
      expect((await (await p(false)).json()).replacement).toBe('“Wait.”');
      expect(call.mock.calls.map(([o]) => o.reasoningEffort)).toEqual(['low', undefined]);
      expect((await book.state()).scenes).toEqual([]);
    } finally { server.close(); }
  });

  it('opts into a slower edit only for the requested preview and keeps dialogue typography', async () => {
    const book = await bookWith(0);
    const llm = fake('"Yes."', '"Wait."');
    const call = vi.spyOn(llm, 'call');
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => llm });
    try {
      const p = (careful?: boolean) => post(url + 'api/draft/preview', { draft: '“Maybe.”', from: 0, to: 8, note: 'Tighten.', careful });
      expect((await (await p(true)).json()).replacement).toBe('“Yes.”');
      expect((await (await p()).json()).replacement).toBe('“Wait.”');
      expect(call.mock.calls.map(([o]) => o.reasoningEffort)).toEqual(['low', undefined]);
      expect((await book.state()).scenes).toEqual([]);
    } finally { server.close(); }
  });

  it('edits quoted text in memory, including the version typed into a prior suggestion', async () => {
    const book = await bookWith(0);
    const { server, url } = await serve(book, { port: 0, makeLlm: offline });
    const data = { draft: '信纸。\n  她说不去。  \n落雨了。', from: 6, to: 11, note: '把“不去”改成“去”' };
    try {
      const edit = (over = {}) => post(url + 'api/draft/preview', { ...data, ...over });
      expect(await (await edit()).json()).toEqual({ start: 8, end: 10, replacement: '去', direct: true });
      const another = await edit({ note: '把“明天”改成“今晚”', feedback: { previous: '她说明天去。', instruction: '时间呢？' } });
      expect(await another.json()).toEqual({ start: 6, end: 11, replacement: '她说今晚去。', direct: true });
      expect((await edit({ note: '把“未找到”改成“今晚”' })).status).toBe(400);
      expect((await edit({ feedback: { previous: '不去。\n第二段。', instruction: '换个说法。' } })).status).toBe(400);
      expect((await edit({ note: '改成“去”', draft: '夜🌛', from: 1, to: 2 })).status).toBe(400);
      expect((await book.state()).scenes).toEqual([]);
    } finally { server.close(); }
  });

  it('keeps the selected facts and current request separate from earlier and rejected wording', async () => {
    const book = await Book.create(await tempDir(), 'Low Tide', { language: 'en' });
    const note = 'Plain speech in tense situations.';
    await book.setControlDoc('style', note);
    const llm = fake('“Most nights.”', '“Sometimes—every night.”');
    const source = 'He looked down.\n“Every night.”\nShe waited.';
    const from = source.indexOf('“');
    const to = source.indexOf('”') + 1;
    const instruction = 'Give him a voice.';
    const one = await previewEdit(book, async () => llm, source, from, to, instruction, 'en');
    expect(one).toMatchObject({ start: from, end: to, hints: ['frequency'] });
    const feedback = { previous: '“Not every night.”', instruction };
    const two = await previewEdit(book, async () => llm, source, from, to, 'End on the truth.', 'en', undefined, feedback);
    expect(two).toMatchObject({ start: from, end: to, replacement: '“Sometimes—every night.”' });
    for (const word of [source.slice(from, to), note, feedback.previous, instruction, 'End on the truth.']) {
      expect(llm.calls[1]!.prompt).toContain(word);
    }
    expect(await book.controlDoc('style')).toBe(note);
    expect(await listing(join(book.dir, 'runs'))).toEqual([]);
  });

  it('protects an unsaved paragraph while correcting one word in a candidate', async () => {
    const book = await bookWith(1);
    const state = await book.state();
    const original = sceneBody(1);
    const { server, url } = await serve(book, { port: 0, makeLlm: offline });
    try {
      const from = original.indexOf('雨停了');
      const data = { start: 0, end: original.length, original, replacement: original, revision: 'rev-1', from, to: from + 3,
        note: '把“雾”换成“雪”', feedback: { previous: '雾还没散', instruction: '不要写晴天。' } };
      const edit = () => post(url + 'api/scenes/1/preview', data);
      expect(await (await edit()).json()).toEqual({ suggestion: original.replace('雨停了', '雪还没散'), direct: true,
        start: from, end: from + 3, replacement: '雪还没散' });
      expect(await book.state()).toEqual(state);
      await book.setControlDoc('style', '借景。');
      data.revision = 'stale';
      expect((await edit()).status).toBe(409);
    } finally { server.close(); }
    expect(offline).not.toHaveBeenCalled();
  });
});

describe('whole-draft review', () => {
  it.each(['polish', 'expand'])('previews %s once without committing a scene, notes or extraction', async mode => {
    const book = await bookWith(1);
    const original = await book.state();
    await book.setControlDoc('style', '记住家乡说法。');
    const files = await listing(book.dir);
    const llm = fake('她不来了。\n他把多摆的碗筷收回柜子里。');
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => llm });
    try {
      const data = { mode, draft: '她不会来了。\n\n  他收碗。', note: '保留停顿。' };
      const r = await post(url + 'api/draft/assist', data);
      expect(r.status).toBe(200);
      const result = await r.json();
      expect(result.type).toBe('proposal');
      expect(result.text).toContain('她不来了。');
      expect(result.diff).not.toHaveLength(0);
      if (mode === 'polish') expect(result.text).toContain('\n\n  他');
      expect(llm.calls.map(c => c.step)).toEqual([mode + '-1']);
      expect(llm.calls[0]!.prompt).toContain('记住家乡说法。');
      expect(llm.calls[0]!.prompt).toContain('保留停顿。');
      expect(await book.state()).toEqual(original);
      expect(await listing(book.dir)).toEqual(files);
      expect(await book.controlDoc('genre')).toBe('');
      expect(await listing(join(book.dir, 'runs'))).toEqual([]);
      expect(await listing(join(book.dir, 'drafts'))).toEqual([]);
    } finally { server.close(); }
  });

  it('keeps every blank line and indentation in a structured polish, including the final newline', async () => {
    const book = await bookWith(0);
    const llm = fake({ paragraphs: ['雾散了。', '门没关。'] }, { paragraphs: ['只剩一段。'] });
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => llm });
    try {
      const data = { mode: 'polish', draft: '\n  雨停了。\r\n\r\n　门开着。 \n' };
      const go = () => post(url + 'api/draft/assist', data);
      expect((await (await go()).json()).text).toBe('\n  雾散了。\r\n\r\n　门没关。 \n');
      expect((await go()).ok).toBe(false);
      expect((await book.state()).scenes).toHaveLength(0);
    } finally { server.close(); }
  });

  it('keeps house numbers separate from days in both directions', () => {
    expect(numbersNotIn('住在 42 号。', '住在 32 号。')).toEqual(['42号']);
    expect(numbersNotIn('住在五号。', '五日出发。')).toEqual(['5号']);
    expect(numbersNotIn('五日出发。', '住在五号。')).toEqual(['5日']);
    expect(numbersNotIn('五月五号到了。', '五月五日到了。')).toEqual([]);
  });

  it('streams text, bilingual warnings, and a final proposal but never a saved scene', async () => {
    const book = await bookWith(0);
    const llm = fake('她住在 42 号。');
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => llm });
    try {
      const response = await fetch(url + 'api/draft/assist', { method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/x-ndjson', 'x-nh-ui-language': 'en' },
        body: JSON.stringify({ mode: 'polish', draft: '她住在 32 号。' }) });
      const events = (await response.text()).trim().split('\n').map(x => JSON.parse(x));
      expect(events.map(e => e.type)).not.toContain('scene');
      const final = events.at(-1);
      expect(final.type).toBe('proposal');
      expect(final.text).toBe('她住在 42 号。');
      expect(final.warnings.join(' ')).toMatch(/No\. 42/);
      expect(final.warnings.join(' ')).not.toMatch(/\p{Script=Han}/u);
      expect(final.i18n.zh.warnings.join(' ')).toContain('数字');
      expect((await book.state()).scenes).toHaveLength(0);
    } finally { server.close(); }
  });

  it('rejects invalid, stale, and incompatible requests before connecting', async () => {
    const book = await bookWith(1);
    const { server, url } = await serve(book, { port: 0, makeLlm: offline });
    const draft = { mode: 'polish', draft: '她回来了。' };
    try {
      const path = url + 'api/draft/assist';
      expect((await post(path, draft, 'old-id')).status).toBe(409);
      expect((await post(path, { ...draft, language: 'en' })).status).toBe(409);
      for (const over of [{ mode: 'keep' }, { draft: '  ' }, { draft: 'a'.repeat(6001) }, { note: 'a'.repeat(501) }]) {
        expect((await post(path, { ...draft, ...over })).status).toBe(400);
      }
      expect(offline).not.toHaveBeenCalled();
    } finally { server.close(); }
  });
});

describe('a smaller change within an unaccepted suggestion', () => {
  it('addresses the candidate, then returns the full replacement at the original offsets', async () => {
    const book = await Book.create(await tempDir(), 'Supper');
    const llm = fake('大约会去');
    const draft = '她回头。\n“我去。”\n关门。';
    const prev = '她压低声音：“我会去，明天。”';
    const start = draft.indexOf('“');
    const result = await previewEdit(book, async () => llm, draft, start, start + 5, '只动“会去”，表示她拿不准', 'zh',
      undefined, { instruction: '低声说', previous: prev });
    expect(result).toMatchObject({ start, end: start + 5, replacement: '她压低声音：“我大约会去，明天。”' });
    expect(llm.calls[0]!.prompt).toContain('【选区】\n会去\n');
    expect(llm.calls[0]!.prompt).toContain('，明天。”');
  });
  it.each([
    ['zh', '那滴墨涨得溜圆，才没落下去。', '才没落下去。', '还挂在笔尖', '收住一点', '那滴墨涨得溜圆，还挂在笔尖。'],
    ['en', 'He said “Come back.”', 'Come back.', 'Bring the key', 'Make this practical', 'He said “Bring the key.”'],
    ['en', 'A knock. Another knock.', 'Another knock.', 'Who’s there?', 'Make him speak', 'A knock. Who’s there?'],
    ['en', 'Another knock.', 'knock.', 'voice', 'Lose the period', 'Another voice'],
    ['zh', '她说：“你来吗？”', '你来吗？', '你来', '去掉问号', '她说：“你来”'],
    ['zh', '她说：“你来吗？”', '你来吗', '你去吗', '换个动词', '她说：“你去吗？”'],
  ] as const)('revises %s fragment %s in the context of the preceding request', async (lang, previous, part, output, note, expected) => {
    const book = await Book.create(await tempDir(), 'Fragments', { language: lang });
    const llm = fake(output);
    const start = previous.indexOf(part);
    const instruction = lang === 'zh' ? '不要说破她为什么等' : 'Let her speak for herself';
    const out = await previewEdit(book, async () => llm, 'Original.', 0, 9, note, lang,
      undefined, { instruction, previous, range: { start, end: start + part.length } });
    expect(out).toMatchObject({ start: 0, end: 9, replacement: expected });
    const prompt = llm.calls[0]!.prompt;
    expect(prompt).toContain(instruction);
    expect(prompt.indexOf(instruction)).toBeLessThan(prompt.lastIndexOf(note));
    expect(llm.calls).toHaveLength(1);
  });

  it('handles a repeated target, manual whitespace and a local replacement without calling a model', async () => {
    const book = await Book.create(await tempDir(), 'Notes');
    const make = vi.fn(async () => fake());
    const previous = '  wait, wait.  ';
    const edit = (start: number, end: number) => previewEdit(book, make, 'Stop.', 0, 5, 'Replace "wait" with "stay".', 'en',
      undefined, { instruction: 'Softer.', previous, range: { start, end } });
    expect(await edit(8, 12)).toMatchObject({ start: 0, end: 5, direct: true, replacement: '  wait, stay.  ' });
    await expect(edit(1, 1)).rejects.toThrow(/Select text/);
    await expect(edit(0, 1000)).rejects.toThrow(/Invalid/);
    await expect(edit(0, 12)).rejects.toThrow(/More than one/);
    expect(make).not.toHaveBeenCalled();
  });
});
