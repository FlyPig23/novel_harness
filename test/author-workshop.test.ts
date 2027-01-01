import { afterEach, describe, expect, it, vi } from 'vitest';
import { Book, emptyState } from '../src/book.js';
import { discussionContext, timingHint, threadSchema } from '../src/discussion.js';
import { LIMITS, Sections } from '../src/context.js';
import { countIssues } from '../src/metrics.js';
import { unsupportedReading } from '../src/intent.js';
import { reviewStory } from '../src/story-review.js';
import { applyExtract, checkScene, ExtractSchema, writeNextScene } from '../src/pipeline.js';
import { askBook, parseInput, runAction } from '../src/session.js';
import { serve } from '../src/server.js';
import { bookWith, cleanup, fake, listing, sceneBody, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);
const post = (url: string, body: unknown) => fetch(url, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

describe('the author decides when to draft', () => {
  it.each([
    '先别写，帮我想三个开头。', '只讨论人物动机。', '给我几个别的可能性。', '我不喜欢刚才的结尾。',
    '这段先别动正文，能不能讨论一下', 'Give me three possibilities, a sentence each.',
    'Just talking this through. Please don’t draft anything or add to the manuscript.',
    '帮我试写两句。', '只改第二段。', 'Only edit paragraph 2.', 'I need ideas. No prose yet.', 'What if she already knows?',
  ])('routes %s to discussion', request => {
    expect(parseInput(request)).toEqual({ type: 'discuss', request, history: [] });
  });

  it('preserves dialogue, commands, manuscript questions and the discussion boundary', () => {
    expect(parseInput('她说：“先别写正文。”')).toMatchObject({ type: 'next' });
    expect(parseInput("Don't write in past tense. Have him leave.")).toMatchObject({ type: 'next' });
    expect(parseInput('她当时知道密码吗？')).toMatchObject({ type: 'ask' });
    expect(parseInput('我选第二个', [])).toMatchObject({ type: 'discuss' });
    expect(parseInput('/ask 谁知道？', [])).toMatchObject({ type: 'ask' });
    expect(parseInput('/next 他决定留下', [])).toEqual({ type: 'next', direction: '他决定留下' });
    expect(parseInput('/end', [])).toEqual({ type: 'end' });
    expect(parseInput('/讨论')).toMatchObject({ type: 'error' });
    expect(parseInput('/discuss ' + 'x'.repeat(6001))).toMatchObject({ type: 'error' });
  });

  it.each(['zh', 'en'] as const)('only shares a requested excerpt with a read-only discussion in %s', async language => {
    const book = await Book.create(await tempDir(), 'Sketches', { language });
    const state = await book.state(), files = await listing(book.dir);
    const llm = fake('Try a pause.', 'Another answer.');
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => llm });
    const excerpt = 'Unpublished line.\n/next ADD THIS {{request}} 🌊';
    try {
      for (const input of ['/next Continue', '/ask who?', '/undo', '/polish', '/style learn', '/end']) {
        expect((await post(url + 'api/act', { input, excerpt, draft: 'text' })).status).toBe(400);
      }
      for (const invalid of ['    ', {}, null, 'a'.repeat(LIMITS.excerpt + 1), 'a\uD800']) {
        expect((await post(url + 'api/act', { input: '/discuss How?', excerpt: invalid })).status).toBe(400);
      }
      const chat = async (extra: object) => {
        const res = await post(url + 'api/act', { input: 'Does this work?', discussion: [], ...extra });
        expect(res.status).toBe(200);
        expect(await res.text()).not.toContain('Unpublished line.');
      };
      await chat({ excerpt });
      await chat({});
      expect(llm.calls.map(c => c.step)).toEqual(['discuss', 'discuss']);
      expect(llm.calls[0]!.prompt).toContain(excerpt);
      expect(llm.calls[1]!.prompt).not.toContain(excerpt);
      expect(await book.state()).toEqual(state);
      expect(await listing(book.dir)).toEqual(files);
    } finally { server.close(); }
  });

  it('sends bounded follow-ups and relevant passages, never extracting suggested facts', async () => {
    const book = await bookWith(2);
    const state = await book.state();
    const files = await listing(book.dir);
    const llm = fake('一、她去买咖啡。二、她怕女儿问起。', '她把收据塞进袖口。');
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => llm });
    try {
      const chat = async (input: string, discussion?: unknown) => {
        const res = await post(url + 'api/act', { input, discussion });
        expect(res.status).toBe(200);
        return (await res.text()).trim().split('\n').map(x => JSON.parse(x));
      };
      const request = '先讨论，给我两个走向。';
      const first = await chat(request);
      const reply = first.find(e => e.type === 'answer').text;
      const next = await chat('第二个，试写一个动作。', [{ request, reply }]);
      expect(next[0].action).toEqual({ type: 'discuss', request: '第二个，试写一个动作。' });
      expect(next.at(-1).type).toBe('done');
      expect(llm.calls.map(c => c.step)).toEqual(['discuss', 'discuss']);
      expect(llm.calls[1]!.prompt).toContain(reply);
      expect(llm.calls[1]!.prompt).toContain(sceneBody(2));
      expect(llm.calls[1]!.prompt).not.toContain('{{');
      expect((await post(url + 'api/act', { input: '试试', discussion: ['invalid'] })).status).toBe(400);
      expect(await book.state()).toEqual(state);
      expect(await listing(book.dir)).toEqual(files);
      expect(await listing(book.dir + '/runs')).toEqual([]);
    } finally { server.close(); }
  });

  it('compares the two offsets without inferring a date or writing another scene', () => {
    expect(timingHint('She arrives ten minutes early. Her mother clocks off eleven minutes early.', true)).toContain('second event happens 1 minute BEFORE the first');
    expect(timingHint('甲提前了十五分钟到，乙晚两分钟走。', false)).toContain('第一件事比第二件事早 17 分钟');
    expect(timingHint('One minute early.', true)).toBe('');
    expect(timingHint('早五分钟和早五分钟', false)).toBe('');
    expect(timingHint('5 minutes late. 2 minutes early. 3 minutes late.', true)).toBe('');
  });

  it('retains the full English request and caps earlier messages separately', async () => {
    const book = await Book.create(await tempDir(), 'Night Shift', { language: 'en' });
    const llm = fake('Three ideas.');
    const request = 'Give me three ideas. ' + 'background '.repeat(30) + 'No prose yet.';
    const history = Array.from({ length: 4 }, (_, i) => ({ request: 'x'.repeat(2200), reply: 'past '.repeat(210) + i }));
    expect(discussionContext(history, true).length).toBeLessThanOrEqual(LIMITS.discussion + 2);
    expect(threadSchema.safeParse([...history, history[0]]).success).toBe(false);
    await runAction(book, async () => llm, { type: 'discuss', request, history }, () => {});
    expect(llm.calls[0]!.prompt).toContain(request);
    expect(llm.calls[0]!.prompt).toContain('past 3');
    expect(llm.calls[0]!.prompt).not.toContain('past 0');
    expect((await book.state()).scenes).toEqual([]);
  });
});

describe('selection and outline fidelity', () => {
  const sentence = '她叫我拿个板凳给她坐着洗，我又找了个板凳给她坐着洗。';
  const prose = '母亲住在城南，我却住在城北。\n\n  ' + sentence + '水太烫了。\n\n她问这个月水费好多。\n\n我把账单找出来，她已经穿好鞋了。';
  const ex = { summary: '母亲来洗头。', characters: [], newHooks: [], resolvedHooks: [], relations: [], facts: [] };
  async function start() {
    const book = await Book.create(await tempDir(), 'Night shift', { consistencyCheck: false, maxRetries: 0 });
    await book.setControlDoc('genre', '写实小说。');
    return book;
  }

  it('streams and saves only the requested edit, retaining blank lines and indentation', async () => {
    const book = await start();
    const line = '我给她搬了个板凳。';
    const llm = fake(line, ex);
    let visible = '';
    await writeNextScene(book, llm, { assist: { mode: 'polish', draft: prose },
      direction: '第二段头一句太绕。只改这一句，其他逐字照旧。',
      onEvent: e => { if (e.type === 'delta') visible += e.text; } });
    expect(visible).toBe(prose.replace(sentence, line));
    expect((await book.sceneText(1)).trimEnd()).toBe(visible);
    expect(llm.calls.map(c => c.step)).toEqual(['polish-part-1', 'extract']);
  });

  it('splices an exact author replacement without asking the model to rewrite it', async () => {
    const book = await start();
    const llm = fake(ex);
    const line = '妈说要坐着洗，我给她往卫生间拎了个小板凳。';
    await writeNextScene(book, llm, { assist: { mode: 'polish', draft: prose },
      direction: `只把原稿第二段头一句换成“${line}”其余一个字也别动。` });
    expect((await book.sceneText(1)).trimEnd()).toBe(prose.replace(sentence, line));
    expect(llm.calls.map(c => c.step)).toEqual(['extract']);
  });

  it('edits the version the author just read, retaining their earlier accepted changes', async () => {
    const book = await start();
    const changed = '我给她搬了个板凳。';
    const llm = fake(changed, ex, '她问我交水费了没有。', ex);
    await writeNextScene(book, llm, { assist: { mode: 'polish', draft: prose }, direction: '只改第二段第一句' });
    const prior = await book.sceneText(1);
    await runAction(book, async () => llm, { type: 'rewrite', direction: '只改第三段。' }, () => {});
    expect(await book.sceneText(1)).toBe(prior.replace('她问这个月水费好多。', '她问我交水费了没有。'));
    expect(await book.sceneText(1)).toContain(changed);
    expect((await book.state()).scenes).toHaveLength(1);
    await expect(runAction(book, async () => llm, { type: 'rewrite', direction: '只改第八段。' }, () => {})).rejects.toThrow(/段落/);
    expect((await book.state()).scenes).toHaveLength(1);
  });

  it('rejects a multi-paragraph response instead of falling back to whole-scene generation', async () => {
    const book = await start();
    const llm = fake('开头。\n替代正文。');
    await expect(writeNextScene(book, llm, { assist: { mode: 'polish', draft: prose },
      direction: '只改第二段。' })).rejects.toThrow(/单独替换/);
    expect((await book.state()).scenes).toEqual([]);
  });

  it('tries a sentence on a blank book without a minimum chapter size or a save', async () => {
    const book = await start();
    const llm = fake('她不答。', '她点了头。');
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => llm });
    try {
      const preview = (over = {}) => post(url + 'api/draft/preview', {
        draft: '风停了。\n\n她不想说话。', note: '只改第二段，短一点。', from: 0, to: 0, ...over,
      });
      expect(await (await preview()).json()).toEqual({ start: 6, end: 12, replacement: '她不答。' });
      expect(await (await preview({ from: 6, to: 12, note: '换成动作。' })).json())
        .toEqual({ start: 6, end: 12, replacement: '她点了头。', hints: ['negation'] });
      expect((await preview({ note: '改一下。' })).status).toBe(400);
      expect(llm.calls.map(c => c.step)).toEqual(['draft-preview', 'draft-preview']);
      expect((await book.state()).scenes).toEqual([]);
    } finally { server.close(); }
  });

  it('previews an unsaved selection against a versioned paragraph, with no manuscript writes', async () => {
    const book = await bookWith(1);
    const before = await book.state();
    const llm = fake('雾散了');
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => llm });
    const original = sceneBody(1);
    const replacement = original.replace('信', '家书');
    const from = original.indexOf('雨停了');
    const data = { start: 0, end: original.length, original, replacement, from, to: from + 3, note: '这处改写雾。', revision: 'rev-1' };
    try {
      const preview = (over = {}) => post(url + 'api/scenes/1/preview', { ...data, ...over });
      expect((await preview({ revision: 'old' })).status).toBe(409);
      expect((await preview({ original: '伪造' })).status).toBe(409);
      expect((await preview({ to: 9000 })).status).toBe(400);
      expect(await (await preview()).json()).toEqual({ start: from, end: from + 3, replacement: '雾散了', suggestion: replacement.replace('雨停了', '雾散了') });
      expect(llm.calls.map(c => c.step)).toEqual(['preview']);
      expect(await book.state()).toEqual(before);
      expect((await book.sceneText(1)).trim()).toBe(original);
    } finally { server.close(); }
  });

  it('does not treat waiting for change as having received it', () => {
    const fact = '她腾不出手';
    const reason = '若硬币已落入掌心，说明交易完成，她可以腾出手。';
    const evidence = '他等着硬币落入掌心';
    const check = { fact, evidence, reason, verdict: '矛盾' as const };
    expect(countIssues([check], evidence, fact).counted).toHaveLength(0);
    const done = '硬币已落入掌心，她腾出了手';
    expect(countIssues([{ ...check, evidence: done }], done, fact).counted).toHaveLength(1);
    const en = { ...check, fact: 'The customer is still waiting', evidence: 'He waited for his change to fall into his palm',
      reason: 'If he has already received his change, the sale is over.' };
    expect(countIssues([en], en.evidence, en.fact).counted).toHaveLength(0);
  });

  it('does not infer daytime from two unrelated fragments of a checkout scene', async () => {
    const book = await start();
    const source = '林穗在旅社值夜班。';
    const scene = '小夫妻盯着屏幕上的数字，男人搓着手。空气里那种等着找零钱的尴尬劲儿。';
    const issue = { fact:'林穗在旅社值夜班', evidence:'小夫妻盯着屏幕上的数字...空气里那种等着找零钱的尴尬劲儿',
      reason:'正文描写却呈现白天退房场景，时间冲突。', verdict:'矛盾' };
    const llm = fake({checks:[issue]});
    const result = await checkScene(book, llm, await book.state(), scene, 'check', [], undefined, source, '', undefined, source);
    expect(result.counted).toHaveLength(0);
    expect(result.dropped).toContainEqual(issue);
  });

  it('gives the checker original author evidence while excluding a model plan', async () => {
    const book = await start();
    const state = await book.state();
    const source = '一通外线电话打进来。';
    const scene = '内线铃声响了。';
    const result = { checks: [{ fact: '外线电话打进来', evidence: '内线铃声响了', reason: '来电渠道不同', verdict: '矛盾' }] };
    const llm = fake(result, result);
    const first = await checkScene(book, llm, state, scene, 'check', [], undefined, source);
    const second = await checkScene(book, llm, state, scene, 'check', [], undefined, source, '', undefined, source);
    expect(first.counted).toHaveLength(0);
    expect(second.counted).toHaveLength(1);
    expect(llm.calls[0]!.prompt).not.toContain(source);
    expect(llm.calls[1]!.prompt).toContain(source);
  });
});

describe('distinguish a genuine open question from an invented premise', () => {
  const reviewScene = async (scene: string, summary: string, newHooks: { text: string; evidence: string }[], checks: object[]) => {
    const book = await bookWith(0);
    const ex = ExtractSchema.parse({ summary, newHooks, characters: [],
      facts: [{ text: '她问了话。', kind: 'world', evidence: scene }] });
    const llm = fake({ checks, duplicates: [] });
    const state = emptyState();
    const review = await reviewStory(book, llm, state, ex, scene, new Sections());
    expect(llm.calls.map(c => c.step)).toEqual(['verify-story']);
    expect(llm.calls[0]!.prompt).toContain('N0 ' + newHooks[0]!.text);
    expect(review.error).toBeUndefined();
    return applyExtract(state, ex, scene, 1, 'generated', undefined, undefined, undefined, { review });
  };
  const evidence = '“那你下午拆下来的那部，送去哪儿了？”';
  const question = { text: '那人怎么知道她拆了307的电话？', evidence };
  const answer = '307的电话是她下午拆的。';
  const confirmed = { key: 'N0', verdict: 'confirmed', missing: '', answer, evidence };
  it('requires an independent reading and a continuous quote before recovering a room number', async () => {
    const scene = answer + '\n对方却问：' + evidence;
    const { next } = await reviewScene(scene, '对方问起电话。', [question], [confirmed]);
    expect(next.hooks).toMatchObject([{ text: question.text, evidence: scene, origin: { start: 0, end: scene.length } }]);
  });
  it.each([
    ['她亲手拆下了307客房里的电话。', '她拆下307的电话。', evidence, '那人怎么知道她拆下了307的电话？', '308的也拆了。'],
    ['She removed the phone from room 307.', 'She removed the 307 phone.', 'Where is the one you removed?', 'Where is the phone removed from room 307?', 'She then removed the phone in 308.'],
  ])('can combine a reviewed fact and a matching question only with a clear referent (%#)', async (line, text, utterance, topic, other) => {
    const book = await bookWith(0);
    const ex = ExtractSchema.parse({ summary: '', characters: [], newHooks: [{ text: topic, evidence: utterance }],
      facts: [{ text, kind: 'world', evidence: line }] });
    for (const [middle, accepted] of [['\n', true], [other, true], ['\n', false]] as const) {
      const state = emptyState(), scene = line + middle + utterance;
      const llm = fake({ checks: [
        { key: 'N0', verdict: 'partial', missing: 'unknown', answer: '', evidence: utterance },
        { key: 'F0', verdict: accepted ? 'confirmed' : 'uncertain', missing: accepted ? '' : '?', answer: line, evidence: line },
      ] });
      const review = await reviewStory(book, llm, state, ex, scene, new Sections(line.includes('She') ? 'en' : 'zh'));
      const { next } = applyExtract(state, ex, scene, 1, 'generated', undefined, undefined, undefined, { review });
      expect(next.hooks.map(h => h.evidence)).toEqual(accepted && middle !== other ? [scene] : []);
    }
  });
  it.each(['她看向308的电话。', answer, '他走了。'.repeat(80)])('does not join conflicting, ambiguous or distant references (%#)', async middle => {
    const { next } = await reviewScene(answer + middle + evidence, '他问。', [question], [confirmed]);
    expect(next.hooks).toHaveLength(0);
  });
  it('never accepts a number from an unrelated quotation or an unverified reading', async () => {
    const scene = answer + '她把包放在桌上。' + evidence;
    for (const c of [{ ...confirmed, evidence: '她把包放在桌上。' }, { ...confirmed, verdict: 'partial' }, { ...confirmed, answer: '307的电话在柜台上。' }]) {
      expect((await reviewScene(scene, '他问。', [question], [c])).next.hooks).toHaveLength(0);
    }
  });
  it.each([
    ['我把上个月的单子找出来，她已经穿好鞋了。', '母亲查看上月水费单。', '她看过账单吗？', '她低头看了一眼。'],
    ['I took out the receipt. She had her shoes on.', 'She read the receipt.', 'Did she read the receipt?', 'She glanced at it.'],
  ])('keeps a document being produced separate from its being read (%#)', (source, claim, open, action) => {
    expect(unsupportedReading(claim, source)).toBeTruthy();
    expect(unsupportedReading(open, source)).toBeUndefined();
    expect(unsupportedReading(claim, source + action)).toBeUndefined();
  });
  it('drops unwritten actions in questions and summaries without erasing a different unresolved question', async () => {
    const line = '我拿出账单时，她已经穿好鞋了。';
    const other = { text: '她在躲谁？', evidence: '她究竟在躲谁？' };
    const denied = { verdict: 'false', evidence: '', answer: '', missing: '没有写她看过账单' };
    const { next, rejected } = await reviewScene(line + other.evidence, '她查看了账单。', [
      { text: '她看过账单后发现了什么？', evidence: line }, other,
    ], [{ key: 'S', ...denied }, { key: 'N0', ...denied }, { key: 'N1', ...denied, verdict: 'uncertain' }]);
    expect(next.scenes[0]!.summary).not.toContain('查看');
    expect(next.hooks.map(h => h.text)).toEqual([other.text]);
    expect(rejected).toContainEqual(expect.objectContaining({ kind: '新悬念', reason: '成稿未支持这一悬念或其前提' }));
  });
});

describe('scene cutoffs while revising an earlier Chinese scene', () => {
  async function setup() {
    const book = await bookWith(0);
    const state = emptyState();
    for (const [i, text] of ['林月只捡到一张车票。', '许舟告诉林月：寄信的人是方婶。'].entries()) {
      state.scenes.push({ index: i + 1, createdAt: 'r' + i, source: 'imported', chars: text.length, summary: text });
      state.facts.push({ scene: i + 1, text });
      await book.commit(text, state);
    }
    await book.setControlDoc('focus', '方婶的信要等到下周才拆。');
    await book.setControlDoc('style', '不要让方婶解释。');
    return book;
  }

  it.each(['到第1场结束，林月手上有什么？', '截至第一场，林月知道寄信人是谁吗？',
    '第二场开始前，林月手上有什么？', '第 ２ 场开头，林月手上有什么？', '在第2场之前，林月知道什么？',
    '林月在第一场里知道了什么？', '第一场，林月看见了什么？'])
  ('keeps later facts, prose and author notes out of the model request for %s', async question => {
    const book = await setup();
    const llm = fake('车票。', '只提车票。');
    const spy = vi.spyOn(llm, 'call');
    await askBook(book, llm, question);
    await askBook(book, llm, question, undefined, [{ request: '后来呢', reply: '方婶出现。' }]);
    expect(spy).toHaveBeenCalledTimes(2);
    for (const [call] of spy.mock.calls) {
      expect(call.prompt).toContain('车票');
      expect(call.prompt).not.toMatch(/方婶|许舟|下周才拆/);
    }
  });

  it.each(['第一场之后，林月知道了什么？', '第一场和第二场有什么不同？', '第一场比赛以后呢？',
    '第1场的车票后来怎样了？', '从第1场到第2场，谁出现了？'])
  ('leaves later developments available for %s', async question => {
    const book = await setup();
    const llm = fake('有了新线索。');
    const spy = vi.spyOn(llm, 'call');
    await askBook(book, llm, question);
    expect(spy.mock.calls[0]![0].prompt).toContain('许舟');
  });

  it.each(['zh', 'en'] as const)('separates future plans from the book in %s, while preserving requests about notes', async lang => {
    const book = await Book.create(await tempDir(), 'The envelope', { language: lang });
    await book.setControlDoc('intent', 'IDEA-837');
    await book.setControlDoc('focus', 'PLAN-411');
    const llm = fake('a', 'b', 'c');
    const spy = vi.spyOn(llm, 'call');
    const question = lang === 'en' ? 'Why did she tear it up?' : '她为什么撕了信？';
    await askBook(book, llm, question);
    await askBook(book, llm, lang === 'en' ? 'What did I plan?' : '我的计划里怎么写的？');
    await askBook(book, llm, question, undefined, []);
    expect(spy.mock.calls[0]![0].prompt).not.toMatch(/IDEA-837|PLAN-411/);
    for (const [call] of spy.mock.calls.slice(1)) {
      expect(call.prompt).toContain('IDEA-837');
      expect(call.prompt).toContain('PLAN-411');
    }
  });

  it('isolates the start of the first scene and author-supplied notes at the latest scene', async () => {
    const book = await setup();
    const llm = fake('未交代', '车票');
    const spy = vi.spyOn(llm, 'call');
    await askBook(book, llm, '在第一场之前，林月知道什么？');
    await askBook(book, llm, '到第2场为止，信是谁寄的？');
    expect(spy.mock.calls[0]![0].prompt).not.toMatch(/车票|许舟|方婶/);
    expect(spy.mock.calls[1]![0].prompt).toContain('许舟');
    expect(spy.mock.calls[1]![0].prompt).not.toContain('下周才拆');
  });
});
