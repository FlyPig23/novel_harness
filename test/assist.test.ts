/**
 * 辅助创作：作者自己写下一场（或者只写框架），模型照着润色或扩写；也可以原样收下。
 * 假模型按顺序回复；辅助创作不规划，所以回复里没有规划那一条。
 */
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { describe, expect, it } from 'vitest';
import { Book, sceneRevision, type Config, type State } from '../src/book.js';
import { LIMITS, promptCap } from '../src/context.js';
import { Llm } from '../src/llm.js';
import { editParagraph } from '../src/manuscript.js';
import {
  assistProblems, assistRetryNote, draftProblem, keptShare, writeNextScene, writtenPastEnd, type Extract, type PipelineEvent,
} from '../src/pipeline.js';
import { serve } from '../src/server.js';
import { CHAT_HELP, describeAction, parseInput, runAction, withDraft, type Action, type ChatEvent } from '../src/session.js';
import { countChars, diffText, numbersNotIn, repetition } from '../src/text.js';

const opening = await readFile(new URL('./fixtures/opening.txt', import.meta.url), 'utf8');
/** 作者自己写的一场（约 480 字） */
const draft = (await readFile(new URL('./fixtures/clean.txt', import.meta.url), 'utf8')).trim();
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
const noIssues = JSON.stringify({ checks: [] });
const issues = (...xs: object[]) => JSON.stringify({ checks: xs });
const yearsIssue = { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头说失踪了十二年', verdict: '矛盾' };
const dinnerIssue = { fact: '也是她发誓这辈子不会再联系的人', evidence: '周叙上周还来家里吃过饭', reason: '发誓不再联系却上周来吃饭', verdict: '矛盾' };
const extract: Extract = {
  summary: '林晚在雨夜翻出林晓的旧日记。',
  characters: [{ name: '林晚', aliases: [], status: '决定今晚不睡', traits: '' }],
  newHooks: [], resolvedHooks: [], facts: [{ text: '林晓失踪那年十五岁', evidence: '那年林晓十五岁' }], relations: [],
};
const ex = JSON.stringify(extract);

/** 只改了几个词的润色稿 */
const polished = draft.replace('心绪纷乱', '心里很乱').replace('发出沉闷的声响', '声音发闷').replace('显得格外刺耳', '格外刺耳');
/** 模型自己加了一句和前文矛盾的话 */
const addedDinner = draft.replace('她转身回到客厅。', '她转身回到客厅。周叙上周还来家里吃过饭，碗还没洗。');
/** 把原稿的“十二年前”改成了“十年前” */
const wrongYears = draft.replace('思绪飘回了十二年前。', '思绪飘回了十年前。');

/** 作者写的框架：要点，加上一句已经写好的话 */
const skeleton = [
  '林晚放下手机，走到窗边，想起十二年前的事。',
  '周叙说明天过来，两人一起去“老地方”。',
  '她翻出林晓的旧日记，第一页写着：“如果有一天我不见了，姐姐，去灯塔找我。”',
].join('\n');
/** 把作者写好的那句话换成了别的 */
const lostQuote = draft.replace('如果有一天我不见了，姐姐，去灯塔找我。', '别来找我，这件事和你没有关系了。');
/** 框架写完以后又往下写了一段 */
const pastEnd = `${draft}\n第二天一早，她把日记装进包里，锁好门，坐上了去海边的第一班车。车窗外的田野一片接一片往后退，她靠着椅背睡着了，梦里有人在喊她的名字，声音很远，一直到终点站也没有停下来，司机回头叫了她两遍她才醒。`;

function fake(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}

async function seededBook(overrides: Partial<Config> = {}): Promise<Book> {
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-assist-')), '雨夜来信', { sceneChars: 500, ...overrides });
  const state: State = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [
      { name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 },
      { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 },
    ],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [{ text: '约定的日期是十月十七日', scene: 1 }],
    relations: [],
    nextHookId: 2,
  };
  await book.commit(opening, state);
  await book.setControlDoc('genre', GENRE);
  await book.setControlDoc('intent', '一个发生在海边小城的悬疑故事。');
  return book;
}
const steps = (llm: Llm) => llm.calls.map((c) => c.step);
const prompt = (llm: Llm, step: string) => llm.calls.find((c) => c.step === step)!.prompt;
const drafts = async (book: Book) => readdir(join(book.dir, 'drafts')).catch(() => [] as string[]);

describe('对照原稿的几项核对（不调用模型）', () => {
  const state = { characters: [{ name: '林晚' }, { name: '周叙' }] } as unknown as State;

  it('有多少字和原稿一样：润色按这一版算，扩写按框架算', () => {
    expect(keptShare('polish', draft, draft)).toBe(1);
    expect(keptShare('polish', polished, draft)).toBeGreaterThan(0.95);
    expect(keptShare('polish', '完全是另外一段话，一个字也对不上。', '林晚放下手机走到窗边')).toBeLessThan(0.2);
    // 标点和空白不算
    expect(keptShare('polish', '林晚，放下 手机。', '林晚放下手机')).toBe(1);
    // 扩写：框架 6 个字都用上了，正文再长也是 100%
    expect(keptShare('expand', '林晚慢慢放下了手机，又看了一眼窗外', '林晚放下手机')).toBe(1);
    expect(keptShare('polish', '林晚慢慢放下了手机，又看了一眼窗外', '林晚放下手机')).toBeCloseTo(6 / 16);
    // 零零碎碎只对上一个字的不算
    expect(keptShare('polish', '她把窗关上了', '他把门关上了')).toBeCloseTo(3 / 6);
    expect(keptShare('polish', '', draft)).toBe(0);
  });

  it('润色：只改了几个词的通过', () => {
    expect(assistProblems('polish', draft, polished, state)).toEqual([]);
  });

  it('润色核对有量词的单字数字：三把钥匙的数量不能丢，四周和周围可以互改', () => {
    const original = draft + '\n她朝四周看了一眼，把三把钥匙放回衣袋。';
    const revised = draft + '\n她朝周围看了一眼，把钥匙放回衣袋。';
    expect(assistProblems('polish', original, revised, state)).toEqual(['少了原稿里的数字或日期：3']);
    expect(assistProblems('polish', original, revised.replace('钥匙', '3把钥匙'), state)).toEqual([]);
  });

  it.each([
    ['删掉一半', draft.slice(0, Math.floor(draft.length * 0.5)), /^比原稿少了 \d+\.\d%（原稿 \d+ 字，这一版 \d+ 字）/],
    ['加了一半', `${draft}\n${draft.slice(0, Math.floor(draft.length * 0.6))}`, /^比原稿多了 \d+\.\d%/],
    ['改了年数', wrongYears, /^有原稿里没有的数字或日期：10年$/],
    ['把周叙写没了', draft.replaceAll('周叙', '他'), /^少了原稿里的人物：周叙$/],
  ])('润色：%s的不通过', (_name, text, expected) => {
    const problems = assistProblems('polish', draft, text, state);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(expected);
  });

  it('润色：多了原稿里没有的人物、大半重写的不通过', () => {
    const noZhou = draft.replaceAll('周叙', '他');
    expect(assistProblems('polish', noZhou, draft, state)).toEqual(['多了原稿里没有的人物：周叙']);
    // 篇幅差不多，但只有不到一半的字是原稿的
    const rewritten = draft.slice(0, 200) + '窗外的街上没有人走动，路灯一盏接一盏亮起来，远处传来轮船的汽笛声，她把外套裹紧了一点，在椅子上坐了很久，什么也没有想。'.repeat(5);
    expect(keptShare('polish', rewritten, draft)).toBeLessThan(0.5);
    const problems = assistProblems('polish', draft, rewritten, state);
    expect(problems.some((p) => /^改动太大：这一版只有 \d+\.\d% 的字是原稿的$/.test(p))).toBe(true);
  });

  it('扩写：框架里的人物、数字和写好的话都在，写到框架结尾就停的通过', () => {
    expect(assistProblems('expand', skeleton, draft, state)).toEqual([]);
  });

  it('扩写跳过提纲序号，行内的年数和行首的小数仍须写进正文', () => {
    const numbered = skeleton.split('\n').map((line, i) => ['1. ', '  2)', '（3）'][i] + line).join('\r\n');
    expect(assistProblems('expand', numbered, draft, state)).toEqual([]);
    const fullWidth = skeleton.split('\n').map((line, i) => ['１１．', '（十二）', '十三、'][i] + line).join('\n');
    expect(assistProblems('expand', fullWidth, draft, state)).toEqual([]);
    const addedFacts = '1. 借了350元。\n3.14米是水位上限。\n' + numbered;
    const missing = assistProblems('expand', addedFacts, draft, state);
    expect(missing).toEqual(['框架里的数字或日期没写进去：350、3.14']);
  });

  it.each([
    ['没有写开', `${skeleton}她看了很久。`, /^没有写开（框架 \d+ 字，这一版 \d+ 字）$/],
    ['把年数写丢了', draft.replace('思绪飘回了十二年前。', '思绪飘回了很多年以前。').replaceAll('十二年前', '当年'), /^框架里的数字或日期没写进去：12年$/],
    ['把周叙写丢了', draft.replaceAll('周叙', '那个人'), /^框架里的人物没写进去：周叙$/],
    ['把写好的话换掉了', lostQuote, /^框架里写好的话没用上：“如果有一天我不见了，姐姐，去灯塔找我。”$/],
    ['框架结束以后又往下写', pastEnd, /^框架的最后一点之后又写了 \d+ 字（从“/],
  ])('扩写：%s的不通过', (_name, text, expected) => {
    const problems = assistProblems('expand', skeleton, text, state);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(expected);
  });

  it('框架结束以后多写了多少：认不出框架结尾的不算', () => {
    expect(writtenPastEnd('她说要想一想。', '她说：“我要想一想。”然后走了。')).toBe('然后走了');
    expect(writtenPastEnd('她说要想一想。', '完全是别的内容，没有一处对得上。')).toBe('');
    // 只看框架的最后一行：前面几行里的话后来又出现，不算框架的结尾
    expect(writtenPastEnd('第一行在这里。\n最后停在这里。', '第一行在这里。中间很多字。最后停在这里。完')).toBe('完');
    expect(writtenPastEnd('甲乙丙丁戊。\n最后停在这里。', '最后停在这里。然后又提了一次甲乙丙丁戊')).toBe('然后又提了一次甲乙丙丁戊');
  });

  it('原稿中写好的话须保留原字，短称呼和排版空白除外', () => {
    const typo = draft.replace('如果有一天我不见了，姐姐，去灯塔找我。', '如果有一天我不见了，姐，去灯塔找我。');
    expect(assistProblems('expand', skeleton, typo, state).join()).toContain('框架里写好的话没用上');
    expect(assistProblems('expand', skeleton, draft.replace('去灯塔找我', '去灯塔 找我'), state)).toEqual([]);
    // “老地方”只有 3 个字，换掉了也不报
    expect(assistProblems('expand', skeleton, draft.replaceAll('老地方', '那个地方'), state)).toEqual([]);
  });

  it('原稿能不能用', () => {
    expect(draftProblem('polish', '  \n ')).toContain('没有收到原稿');
    expect(draftProblem('expand', '')).toContain('没有收到框架');
    expect(draftProblem('polish', '她走了。')).toContain('只有 4 字');
    expect(draftProblem('expand', '她走了。')).toBe('');
    expect(draftProblem('polish', '字'.repeat(LIMITS.draft))).toBe('');
    expect(draftProblem('polish', '字'.repeat(LIMITS.draft + 1))).toContain(`超过 ${LIMITS.draft} 字`);
    expect(draftProblem('expand', '字'.repeat(LIMITS.draft + 1))).toContain('框架有');
  });

  it('再来一版时附带的话：说清上一版哪里动了作者的内容，不超过上限', () => {
    const polish = assistRetryNote('polish', ['有原稿里没有的数字或日期：10年'], []);
    expect(polish).toContain('【上一版的问题】有原稿里没有的数字或日期：10年。');
    expect(polish).toContain('这一次只改文字');
    const expand = assistRetryNote('expand', ['框架里写好的话没用上：“去灯塔找我”'], [{ type: '矛盾', fact: '发誓不再联系', claim: '却上周来吃饭', evidence: '周叙上周还来家里吃过饭' }], { copied: '她在玄关站了很久' });
    expect(expand).toContain('框架里用引号写好的话一个字不改地用上');
    expect(expand).toContain('这几处是上一版自己加出来的');
    expect(expand).toContain('周叙上周还来家里吃过饭');
    expect(expand).toContain('照抄前文的是这一段：“她在玄关站了很久”');
    expect(assistRetryNote('polish', Array.from({ length: 40 }, () => '比原稿少了很多很多很多很多字'), []).length).toBeLessThanOrEqual(LIMITS.retryNote + 2);
  });

  it('对照原稿：一字不差的句子算一样，改过的句子逐字比；拼起来还是原来的两段话', () => {
    const before = '她推开门。雨刚停，地上还汪着水。\n“回来了？”他问。';
    const after = '她推开了门。雨刚停，地上还汪着水。\n“回来啦？”他问道。新加的一句。';
    const ops = diffText(before, after);
    expect(ops.filter((o) => o.type !== 'del').map((o) => o.text).join('')).toBe(after);
    expect(ops.filter((o) => o.type !== 'ins').map((o) => o.text).join('')).toBe(before);
    // 没改的句子连着前后没改的字，是一整段
    expect(ops).toContainEqual({ type: 'same', text: '门。雨刚停，地上还汪着水。\n“回来' });
    expect(ops.at(-1)).toEqual({ type: 'ins', text: '道。新加的一句。' });
    expect(ops.find((o) => o.type === 'ins')).toEqual({ type: 'ins', text: '了' });
    // 一处改动里先列原来的、再列现在的
    const at = ops.findIndex((o) => o.type === 'del' && o.text === '了');
    expect(ops[at + 1]).toEqual({ type: 'ins', text: '啦' });
    expect(diffText('一样的话。', '一样的话。')).toEqual([{ type: 'same', text: '一样的话。' }]);
    expect(diffText('', '只有后面有。')).toEqual([{ type: 'ins', text: '只有后面有。' }]);
    expect(diffText('只有前面有。', '')).toEqual([{ type: 'del', text: '只有前面有。' }]);
    // 零零碎碎只对上一个字的不单独标
    expect(diffText('他把门关上了', '她把窗关上了')).toEqual([{ type: 'del', text: '他把门' }, { type: 'ins', text: '她把窗' }, { type: 'same', text: '关上了' }]);
  });

  it('对照原稿：很长、每一句都改过的两段话，按句子配上再逐字比，不会整段算成全删全加', () => {
    // 两边各 3000 多字，每句只改了一个词：整段逐字比的表格放不下
    const line = (i: number, verb: string) => `第${i}天的傍晚她沿着海堤${verb}了很久，一直走到灯塔下面那块刻着名字的石头旁边才停下来。`;
    const before = Array.from({ length: 80 }, (_, i) => line(i, '走')).join('');
    const after = Array.from({ length: 80 }, (_, i) => line(i, '慢慢走')).join('');
    expect(before.length * after.length).toBeGreaterThan(4_000_000);
    const ops = diffText(before, after);
    expect(ops.filter((o) => o.type !== 'del').map((o) => o.text).join('')).toBe(after);
    expect(ops.filter((o) => o.type !== 'ins').map((o) => o.text).join('')).toBe(before);
    expect(ops.filter((o) => o.type === 'ins').map((o) => o.text)).toEqual(Array.from({ length: 80 }, () => '慢慢'));
    expect(keptShare('polish', after, before)).toBeGreaterThan(0.9);
  });

  it('原稿里没有的数字列得出来', () => {
    expect(numbersNotIn('十年前，她十五岁', '十二年前，她十五岁')).toEqual(['10年']);
    expect(numbersNotIn('2019年收的，共42斤', '二〇一九年收的，一共四十二斤')).toEqual([]);
    expect(numbersNotIn('没有数字', '十二年前')).toEqual([]);
  });
});

describe('润色：照作者写好的一场改文字', () => {
  it('不规划；提示词里是作者的原稿；存下润色稿，原稿另存一份', async () => {
    const book = await seededBook();
    const llm = fake([polished, noIssues, ex]);
    const events: PipelineEvent[] = [];
    const original = `\t　${draft.replace('\n', '\r\n\r\n')}\n\n  `;
    const r = await writeNextScene(book, llm, { assist: { mode: 'polish', draft: original }, onEvent: (e) => events.push(e) });
    expect(steps(llm)).toEqual(['polish-1', 'check-1', 'extract']);
    const p = prompt(llm, 'polish-1');
    expect(p).toContain('【作者写的这一场（原稿）】');
    expect(p).toContain(draft.split('\n')[0]);
    expect(p).toContain('只改文字');
    expect(p).toContain(`原稿 ${countChars(draft)} 字`);
    expect(p).toContain('林晚把伞靠在门边的时候');          // 最近的原文
    expect(p).toContain('一个发生在海边小城的悬疑故事。');  // 作者意图
    expect(p).not.toContain('【这一场的计划】');
    expect(p).not.toContain('【作者对这一次');
    expect(p).not.toContain('{{');
    expect(p.length).toBeLessThanOrEqual(promptCap(await readFile(new URL('../prompts/polish.md', import.meta.url), 'utf8')));

    // The author's extra pause and indentation survive even when the model omits them.
    expect(events.find(e => e.type === 'attempt')?.revisedText).toBe((await book.sceneText(2)).trimEnd());
    expect((await book.sceneText(2)).trimEnd()).toBe(`\t　${polished.replace('\n', '\r\n\r\n')}`);
    const meta = (await book.state()).scenes.at(-1)!;
    expect(meta).toMatchObject({ index: 2, source: 'generated', assist: { mode: 'polish' } });
    expect(meta.direction).toBeUndefined();
    expect(await drafts(book)).toEqual([meta.assist!.draft]);
    expect(await book.readDraft(meta.assist!.draft)).toBe(original);
    expect(await readFile(join(book.dir, 'drafts', meta.assist!.draft))).toEqual(Buffer.from(original));
    expect(r.assist).toMatchObject({ mode: 'polish', draft: meta.assist!.draft, draftChars: countChars(draft) });
    expect(r.assist!.kept).toBeGreaterThan(0.95);
    expect(r.attempts).toHaveLength(1);
    expect(events.find((e) => e.type === 'attempt')).toMatchObject({ kept: r.assist!.kept, mode: 'polish', problems: [] });
    expect(events.filter((e) => e.type === 'step').map((e) => (e as { text: string }).text).slice(0, 2)).toEqual([`润色第 2 场：原稿 ${countChars(draft)} 字`, '润色']);
    // 运行记录里没有规划
    const run = await readdir(r.runDir);
    expect(run).not.toContain('plan-raw.json');
    expect(JSON.parse(await readFile(join(r.runDir, 'context.json'), 'utf8'))).not.toHaveProperty('plan');
  });

  it('对这一次的要求写进提示词，也存下来', async () => {
    const book = await seededBook();
    const llm = fake([polished, noIssues, ex]);
    await writeNextScene(book, llm, { assist: { mode: 'polish', draft }, direction: '对话再短一点' });
    expect(prompt(llm, 'polish-1')).toContain('【作者对这一次润色的要求】\n对话再短一点\n');
    expect((await book.state()).scenes.at(-1)!.direction).toBe('对话再短一点');
  });

  it('模型改了原稿的数字：带着问题再来一版，保存没改的那一版', async () => {
    const book = await seededBook();
    const llm = fake([wrongYears, polished, noIssues, ex]);
    const r = await writeNextScene(book, llm, { assist: { mode: 'polish', draft } });
    expect(steps(llm)).toEqual(['polish-1', 'polish-2', 'check-2', 'extract']);
    expect(r.attempts[0]!.problems).toEqual(['有原稿里没有的数字或日期：10年']);
    expect(prompt(llm, 'polish-2')).toContain('【上一版的问题】有原稿里没有的数字或日期：10年。这一次只改文字');
    expect(r.chosenAttempt).toBe(2);
    expect((await book.sceneText(2)).trim()).toBe(polished);
  });

  it('润色把明确日期改成了“那年”：要求重试，每版都漏掉就告诉作者', async () => {
    const book = await seededBook({ maxRetries: 1 });
    const submitted = draft + '\n她抄下二〇一九年十月十七日的借条。';
    const withoutDate = polished + '\n她抄下那年的借条。';
    const llm = fake([withoutDate, withoutDate, noIssues, ex]);
    const messages: string[] = [];
    const r = await writeNextScene(book, llm, { assist: { mode: 'polish', draft: submitted }, onEvent: (e) => { if (e.type === 'step') messages.push(e.text); } });
    expect(steps(llm)).toEqual(['polish-1', 'polish-2', 'check-1', 'extract']);
    expect(r.attempts[0]!.problems[0]).toMatch(/^少了原稿里的数字或日期：.*2019年10月17日/);
    expect(prompt(llm, 'polish-2')).toContain('2019年10月17日');
    expect(messages.find((t) => t.startsWith('注意：每一版都没完全照原稿来'))).toContain('2019年10月17日');
  });

  it.each(['周叙上周还来家里吃过饭', '来家里吃过饭'])('核对证据“%s”时认出模型改掉了作者的否定词', async (evidence) => {
    const book = await seededBook();
    const submitted = draft + '\n周叙上周没来家里吃过饭。';
    const reversed = submitted.replace('上周没来', '上周还来');
    const llm = fake([reversed, issues({ ...dinnerIssue, evidence }), submitted, noIssues, ex]);
    const r = await writeNextScene(book, llm, { assist: { mode: 'polish', draft: submitted } });
    expect(r.attempts[0]!.problems).toEqual(['和前文矛盾 1 处']);
    expect(prompt(llm, 'polish-2')).toContain(evidence);
    expect(r.chosenAttempt).toBe(2);
    expect((await book.sceneText(2)).trim()).toBe(submitted);
  });

  it('每一版都动了原稿：保存最好的一版，并明说哪里没照原稿', async () => {
    const book = await seededBook({ maxRetries: 1 });
    const llm = fake([wrongYears, wrongYears, issues(yearsIssue), issues(yearsIssue), ex]);
    const texts: string[] = [];
    const r = await writeNextScene(book, llm, { assist: { mode: 'polish', draft }, onEvent: (e) => { if (e.type === 'step') texts.push(e.text); } });
    expect(r.attempts).toHaveLength(2);
    expect(texts).toContain('重新润色（第 2 版）');
    const warning = texts.find((t) => t.startsWith('注意：每一版都没完全照原稿来'));
    expect(warning).toContain('有原稿里没有的数字或日期：10年');
    expect(warning).toContain('与前文可能有冲突：“思绪飘回了十年前”');
    // 原稿还在，一个字没动
    expect(await book.readDraft((await book.state()).scenes.at(-1)!.assist!.draft)).toBe(draft);
  });

  it('模型自己加出来的矛盾算问题，要重来；原稿里就有的不算，照原稿留着', async () => {
    // 模型加了一句“周叙上周还来家里吃过饭”
    const a = await seededBook();
    const llmA = fake([addedDinner, issues(dinnerIssue), polished, noIssues, ex]);
    const ra = await writeNextScene(a, llmA, { assist: { mode: 'polish', draft } });
    expect(ra.attempts[0]!.problems).toEqual(['和前文矛盾 1 处']);
    expect(prompt(llmA, 'polish-2')).toContain('这几处是上一版自己加出来的，和前文对不上，原稿里没有，这次不要写：“周叙上周还来家里吃过饭”');
    expect(ra.chosenAttempt).toBe(2);

    // 作者自己的原稿里写的就是“十年前”
    const b = await seededBook();
    const llmB = fake([wrongYears, issues(yearsIssue), ex]);
    const texts: string[] = [];
    const rb = await writeNextScene(b, llmB, { assist: { mode: 'polish', draft: wrongYears }, onEvent: (e) => { if (e.type === 'step') texts.push(e.text); } });
    expect(steps(llmB)).toEqual(['polish-1', 'check-1', 'extract']);
    expect(rb.attempts[0]!.problems).toEqual([]);
    expect(rb.issues).toHaveLength(1);                       // 还是告诉作者
    expect(texts).toContain('有 1 处可能的矛盾是原稿里就有的句子，照原稿留着，没有让模型改');
    expect((await b.state()).scenes.at(-1)!.metrics!.issues).toBe(1);
  });

  it('原稿自己和前文重合、原稿里引了前文的一句：不算模型照抄', async () => {
    const book = await seededBook();
    const quoting = `${draft}\n她又想起周叙。那是当年负责妹妹案子的警察，也是她发誓这辈子不会再联系的人。电话响了很久，久到她几乎要挂断。`;
    const llm = fake([quoting, noIssues, ex]);
    const r = await writeNextScene(book, llm, { assist: { mode: 'polish', draft: quoting } });
    expect(r.attempts).toHaveLength(1);
    expect(r.attempts[0]!.problems).toEqual([]);
    expect(r.attempts[0]!.copyChars).toBeGreaterThan(20);
    // 同样的一版，如果是模型自己写的下一场，就是照抄前文
    const other = await seededBook({ maxRetries: 0 });
    const plan = JSON.stringify({ goal: '回想', beats: ['回想'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' });
    const normal = await writeNextScene(other, fake([plan, quoting, noIssues, ex]), {});
    expect(normal.attempts[0]!.problems.some((p) => p.startsWith('照抄前文'))).toBe(true);
  });

  it('很短的原稿也能润色：篇幅跟着原稿，不按书的每场字数要求', async () => {
    const book = await seededBook();
    const short = '她把日记合上，放回抽屉里。抽屉推到一半卡住了，她用膝盖顶了一下，才听见咔哒一声。窗外的雨没有停，她站着听了一会儿。';
    const llm = fake([short.replace('才听见咔哒一声', '听见咔哒一声'), noIssues, ex]);
    const r = await writeNextScene(book, llm, { assist: { mode: 'polish', draft: short } });
    expect(r.chars).toBeLessThan(70);
    expect(r.attempts[0]!.problems).toEqual([]);
  });

  it('每一版都只有几个字：不保存，告诉作者原稿没有动', async () => {
    const book = await seededBook();
    const before = await readFile(book.statePath, 'utf8');
    await expect(writeNextScene(book, fake(['好的。', '好的。', '好的。']), { assist: { mode: 'polish', draft } }))
      .rejects.toThrow(/写了 3 版都不能用.*没有保存。你的原稿没有动，可以再试一次，或者原样收下/s);
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    const other = await seededBook();
    await expect(writeNextScene(other, fake(['好的。', '好的。', '好的。']), { assist: { mode: 'expand', draft: skeleton } })).rejects.toThrow('你的框架没有动');
  });

  it('原稿自己有反复出现的句子、引了前文好几句：不算模型重复', async () => {
    const book = await seededBook();
    const refrain = '雨还在下，她数着窗外一盏接一盏亮起来的路灯，数到第七盏的时候又从头数起。';
    const own = [draft, refrain, '信箱里塞着一个牛皮纸信封，边角已经被雨水泡软了。她在玄关站了很久，才把信封拆开。里面只有一张泛黄的照片：一座老旧的灯塔，塔下站着一个穿蓝色校服的女孩，正对着镜头笑。', refrain, '电话响了很久，久到她几乎要挂断。', refrain].join('\n');
    const base = repetition(own, opening);
    expect(base.selfRepeat).toBeGreaterThan(0.05);      // 超过了默认的阈值
    expect(base.overlapPrev).toBeGreaterThan(0.06);
    const r = await writeNextScene(book, fake([own, noIssues, ex]), { assist: { mode: 'polish', draft: own } });
    expect(r.attempts).toHaveLength(1);
    expect(r.attempts[0]!.problems).toEqual([]);
  });

  it('原稿大半引自前文时仍可润色并保存', async () => {
    const book = await seededBook();
    const own = opening.trim() + '\n她重新读了一遍那封信，把它叠好收回口袋。';
    const polishedQuote = own.replace('重新读了一遍', '又读了一遍');
    const report = await writeNextScene(book, fake([polishedQuote, noIssues, ex]), { assist: { mode: 'polish', draft: own } });
    expect(report.attempts[0]!.overlapPrev).toBeGreaterThan(0.5);
    expect(report.attempts[0]!.problems).toEqual([]);
    expect((await book.sceneText(report.index)).trim()).toContain('又读了一遍那封信');
  });

  it('原稿不能用：先说清楚，不调用模型，什么都不存', async () => {
    const book = await seededBook();
    const before = await readFile(book.statePath, 'utf8');
    for (const [bad, message] of [['', '没有收到原稿'], ['她走了。', '只有 4 字'], ['字'.repeat(LIMITS.draft + 1), '超过 6000 字']] as const) {
      const llm = fake([polished, noIssues, ex]);
      await expect(writeNextScene(book, llm, { assist: { mode: 'polish', draft: bad } })).rejects.toThrow(message);
      expect(llm.calls).toHaveLength(0);
    }
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    expect(await drafts(book)).toEqual([]);
  });

  it('空书上作者自己写第一场：不算什么都没交代', async () => {
    const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-assist-')), '空书', { sceneChars: 500 });
    const llm = fake([polished, noIssues, JSON.stringify({ ...extract, characters: [] })]);
    const r = await writeNextScene(book, llm, { assist: { mode: 'polish', draft } });
    expect(r.index).toBe(1);
    expect(prompt(llm, 'polish-1')).toContain('这是全书的第一场，还没有前文');
  });
});

describe('扩写：把作者写的框架写成一场', () => {
  it('超过单次上下文的正文仍保存为一场，末段也检查矛盾并记入状态', async () => {
    const book = await seededBook({ maxRetries: 0, selfRepeatMax: 1 });
    const rule = '那把铜钥匙只能交给周叙';
    const before = await book.updateState((state) => ({ ...state, facts: [...state.facts, { scene: 1, text: rule }] }));
    const first = '林晚看见大门上挂了一把铜锁';
    const last = '她把唯一的铜钥匙交给了阿岚';
    const outline = first + '。' + '雨水打在屋檐上。'.repeat(600);
    const text = outline + '灯影落在她的鞋尖。'.repeat(300) + last + '。';
    const memory = (line: string) => JSON.stringify({
      summary: line, characters: [], newHooks: [], resolvedHooks: [], facts: [{ text: line, evidence: line }],
    });
    const tailCheck = issues({ fact: rule, evidence: last, reason: '把铜钥匙交给了别人', verdict: '矛盾' });
    const llm = fake([text, noIssues, tailCheck, memory(first), memory(last)]);
    const report = await writeNextScene(book, llm, { assist: { mode: 'expand', draft: outline } });
    expect(text.length).toBeGreaterThan(LIMITS.scene);
    expect(steps(llm)).toEqual(['expand-1', 'check-1', 'check-1-part-2', 'extract', 'extract']);
    expect(prompt(llm, 'check-1-part-2')).toContain(last);
    expect(llm.calls.filter((c) => c.step === 'extract')[1]!.prompt).toContain(last);
    expect(report.issues?.map((item) => item.evidence)).toContain(last);
    const state = await book.state();
    expect(state.scenes).toHaveLength(before.scenes.length + 1);
    expect(state.scenes.at(-1)!.chars).toBe(countChars(text));
    expect(state.facts.slice(-2).map((f) => [f.scene, f.text])).toEqual([[report.index, first], [report.index, last]]);
    expect((await book.sceneText(report.index)).trim()).toBe(text);
    await book.undo();
    expect(await book.state()).toEqual(before);
  });

  it('长稿只有部分段落查完时，保留错误记录并避免把整场显示为通过', async () => {
    const book = await seededBook({ maxRetries: 0, selfRepeatMax: 1 });
    const outline = '她沿着河岸看雨。'.repeat(550);
    const text = outline + '她把伞递给了坐在石阶上的人。'.repeat(200);
    const llm = fake([text, noIssues, '缺少结果', '缺少结果', '缺少结果', ex, ex]);
    const events: PipelineEvent[] = [];
    const report = await writeNextScene(book, llm, { assist: { mode: 'expand', draft: outline }, onEvent: (e) => events.push(e) });
    expect(report.issues).toBeUndefined();
    expect((await book.state()).scenes.at(-1)!.metrics?.issues).toBeUndefined();
    expect(events.some((e) => e.type === 'check')).toBe(false);
    expect(events.some((e) => e.type === 'step' && e.text.includes('部分正文没有完成'))).toBe(true);
    expect(JSON.parse(await readFile(join(report.runDir, 'check.json'), 'utf8'))[0].error).toContain('第 2/2 段');
  });

  it('不规划；提示词里是框架和前文资料；按书的每场字数写', async () => {
    const book = await seededBook();
    const llm = fake([draft, noIssues, ex]);
    const texts: string[] = [];
    const r = await writeNextScene(book, llm, { assist: { mode: 'expand', draft: skeleton }, direction: '节奏慢一点', onEvent: (e) => { if (e.type === 'step') texts.push(e.text); } });
    expect(steps(llm)).toEqual(['expand-1', 'check-1', 'extract']);
    const p = prompt(llm, 'expand-1');
    expect(p).toContain(`【作者写的框架】\n${skeleton}\n`);
    expect(p).toContain('【作者对这一次扩写的要求】\n节奏慢一点\n');
    expect(p).toContain('篇幅约 500 字');
    expect(p).toContain('约定的日期是十月十七日');     // 已经确立的事实
    expect(p).toContain('照片是谁寄来的');             // 还没解决的悬念
    expect(p).not.toContain('{{');
    expect(p.length).toBeLessThanOrEqual(promptCap(await readFile(new URL('../prompts/expand.md', import.meta.url), 'utf8')));
    expect(texts[0]).toBe(`扩写第 2 场：框架 ${countChars(skeleton)} 字，写到约 500 字`);
    expect((await book.state()).scenes.at(-1)).toMatchObject({ assist: { mode: 'expand' }, direction: '节奏慢一点' });
    expect(r.assist).toMatchObject({ mode: 'expand', draftChars: countChars(skeleton) });
    expect(r.assist!.kept).toBeGreaterThan(0.8);       // 框架里的字用上了多少
  });

  it('框架本身就不短：至少写到框架的一倍半；-n 给得更大就按 -n', async () => {
    const long = `${draft}\n${draft.replaceAll('林晚', '她')}`;      // 约 950 字的“框架”
    const book = await seededBook();
    const llm = fake([`${long}\n${draft}`, noIssues, ex]);
    await writeNextScene(book, llm, { assist: { mode: 'expand', draft: long } }).catch(() => {});
    const want = Math.ceil((countChars(long) * 1.5) / 50) * 50;
    expect(prompt(llm, 'expand-1')).toContain(`篇幅约 ${want} 字`);
    const other = await seededBook();
    const llm2 = fake([draft, noIssues, ex]);
    await writeNextScene(other, llm2, { assist: { mode: 'expand', draft: skeleton }, sceneChars: 900 }).catch(() => {});
    expect(prompt(llm2, 'expand-1')).toContain('篇幅约 900 字');
  });

  it.each([skeleton, skeleton.replace(/[“”]/g, '"')])('把作者写好的话换掉了、写过了头：中文和半角引号都要带着问题再来一版', async (outline) => {
    const book = await seededBook();
    const llm = fake([lostQuote, pastEnd, draft, noIssues, ex]);
    const r = await writeNextScene(book, llm, { assist: { mode: 'expand', draft: outline } });
    expect(steps(llm)).toEqual(['expand-1', 'expand-2', 'expand-3', 'check-3', 'extract']);
    expect(r.attempts[0]!.problems).toEqual(['框架里写好的话没用上：“如果有一天我不见了，姐姐，去灯塔找我。”']);
    expect(r.attempts[1]!.problems[0]).toMatch(/^框架的最后一点之后又写了 \d+ 字/);
    expect(prompt(llm, 'expand-2')).toContain('框架里用引号写好的话一个字不改地用上');
    expect(prompt(llm, 'expand-3')).toContain('框架停在哪里，这一场就停在哪里');
    expect(r.chosenAttempt).toBe(3);
    expect((await book.sceneText(2)).trim()).toBe(draft);
  });

  it('作者在框架里自己写在一起的词条冲突不查', async () => {
    const book = await seededBook();
    await book.setControlDoc('lore', '## 旧日记\n触发：日记\n写法：蓝色封面，第一页有一行字。\n不能同段出现：灯塔');
    const llm = fake([draft, noIssues, ex]);
    const texts: string[] = [];
    const r = await writeNextScene(book, llm, { assist: { mode: 'expand', draft: skeleton }, onEvent: (e) => { if (e.type === 'step') texts.push(e.text); } });
    expect(texts.some((t) => t.startsWith('原稿、要求或当前重点里把') && t.includes('这一场不查这几处词条冲突'))).toBe(true);
    expect(r.attempts[0]!.problems).toEqual([]);
    // 词条是按框架里提到的词找的：最近的原文里没有“日记”
    expect(prompt(llm, 'expand-1')).toContain('蓝色封面，第一页有一行字。');
  });
});

describe('对话里的 /polish、/expand、/keep（终端和网页共用）', () => {
  async function say(book: Book, action: Action, responses: string[]) {
    const events: ChatEvent[] = [];
    const llm = fake(responses);
    let made = 0;
    await runAction(book, async () => { made++; return llm; }, action, (e) => events.push(e));
    return { events, llm, made, info: events.filter((e) => e.type === 'info').map((e) => (e as { text: string }).text).join('\n') };
  }
  const assist = (mode: 'polish' | 'expand' | 'keep', text: string, note = ''): Action => ({ type: 'assist', mode, draft: text, note });

  it('命令和别名；命令后面的字先放着，原稿由终端或网页补上', () => {
    expect(parseInput('/polish 第八场.txt 对话短一点')).toEqual({ type: 'assist', mode: 'polish', draft: '', note: '第八场.txt 对话短一点' });
    expect(parseInput('/润色')).toEqual({ type: 'assist', mode: 'polish', draft: '', note: '' });
    expect(parseInput('/expand a.txt')).toMatchObject({ mode: 'expand' });
    expect(parseInput('／扩写 a.txt')).toMatchObject({ mode: 'expand' });
    for (const cmd of ['/keep a.txt', '/收下 a.txt', '/原样收下 a.txt']) expect(parseInput(cmd)).toMatchObject({ type: 'assist', mode: 'keep' });
    const withText = withDraft(parseInput('/polish 对话短一点') as Action, draft);
    expect(withText).toEqual({ type: 'assist', mode: 'polish', draft, note: '对话短一点' });
    expect(withDraft(parseInput('/polish a.txt 要求') as Action, draft, '要求')).toMatchObject({ draft, note: '要求' });
    expect(withDraft({ type: 'undo' }, draft)).toEqual({ type: 'undo' });
    expect(describeAction(withText)).toBe(`润色我写的这一场：${countChars(draft)} 字，要求：对话短一点`);
    expect(describeAction(assist('expand', skeleton))).toBe(`扩写我写的框架：${countChars(skeleton)} 字`);
    expect(describeAction(assist('keep', draft))).toBe(`原样收下我写的这一场：${countChars(draft)} 字`);
    for (const word of ['/polish', '/expand', '/keep', '我来写这一场']) expect(CHAT_HELP).toContain(word);
  });

  it('润色：结果里带着原稿存在哪、有多少字是原稿的', async () => {
    const book = await seededBook();
    const r = await say(book, assist('polish', draft, '对话再短一点'), [polished, noIssues, ex]);
    const scene = (r.events.find((e) => e.type === 'scene') as { scene: { index: number; assist: { mode: string; draft: string; kept: number } } }).scene;
    expect(scene).toMatchObject({ index: 2, assist: { mode: 'polish', draftChars: countChars(draft) } });
    expect(r.events.at(-1)).toEqual({ type: 'state' });
    expect(prompt(r.llm, 'polish-1')).toContain('对话再短一点');
  });

  it('扩写指定的篇幅和原始框架在重写时沿用', async () => {
    const book = await seededBook();
    const raw = '\t' + skeleton.replaceAll('\n', '\r\n\r\n') + '\t';
    const r = await say(book, { ...assist('expand', raw), sceneChars: 700 } as Action, [draft, noIssues, ex]);
    expect(prompt(r.llm, 'expand-1')).toContain('篇幅约 700 字');
    const again = await say(book, { type: 'rewrite', direction: '' }, [draft, noIssues, ex]);
    expect(prompt(again.llm, 'expand-1')).toContain('篇幅约 700 字');
    const meta = (await book.state()).scenes.at(-1)!.assist!;
    expect(meta.sceneChars).toBe(700);
    expect(await book.readDraft(meta.draft)).toBe(raw);
  });

  it('原稿不能用：报错，不去准备模型', async () => {
    const book = await seededBook();
    const made = { n: 0 };
    await expect(runAction(book, async () => { made.n++; return fake([]); }, assist('polish', ''), () => {})).rejects.toThrow('没有收到原稿');
    await expect(runAction(book, async () => { made.n++; return fake([]); }, assist('keep', '  '), () => {})).rejects.toThrow('没有收到原稿');
    expect(made.n).toBe(0);
  });

  it('重写润色出来的一场：还是照原稿来，不是让模型自己另写', async () => {
    const book = await seededBook();
    await say(book, assist('polish', draft, '对话再短一点'), [polished, noIssues, ex]);
    const first = (await book.state()).scenes.at(-1)!;
    // 不带要求：沿用原来的要求
    const again = await say(book, { type: 'rewrite', direction: '' }, [draft, noIssues, ex]);
    expect(steps(again.llm)).toEqual(['polish-1', 'check-1', 'extract']);
    expect(prompt(again.llm, 'polish-1')).toContain(`【作者写的这一场（原稿）】\n${draft}\n`);
    expect(prompt(again.llm, 'polish-1')).toContain('对话再短一点');
    expect(again.info).toContain('已撤回第 2 场，照你的原稿重新润色，要求：对话再短一点');
    const second = (await book.state()).scenes.at(-1)!;
    expect(second.assist!.mode).toBe('polish');
    expect(await book.readDraft(second.assist!.draft)).toBe(draft);
    expect(await book.readDraft(first.assist!.draft)).toBe(draft);     // 前一次存的原稿也还在
    // 带新的要求
    const third = await say(book, { type: 'rewrite', direction: '少用成语' }, [polished, noIssues, ex]);
    expect(prompt(third.llm, 'polish-1')).toContain('【作者对这一次润色的要求】\n少用成语\n');
    expect(prompt(third.llm, 'polish-1')).not.toContain('对话再短一点');
  });

  it('空书上润色出来的第一场也能重写：有原稿，不算什么都没交代', async () => {
    const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-assist-')), '空书', { sceneChars: 500 });
    const first = JSON.stringify({ ...extract, characters: [] });
    await say(book, assist('polish', draft), [polished, noIssues, first]);
    const again = await say(book, { type: 'rewrite', direction: '' }, [draft, noIssues, first]);
    expect(steps(again.llm)).toEqual(['polish-1', 'check-1', 'extract']);
    expect(again.events.find((e) => e.type === 'scene')).toMatchObject({ scene: { index: 1 } });
  });

  it('重写时原稿找不到了：说清楚，这一场不撤回、不准备模型', async () => {
    const book = await seededBook();
    await say(book, assist('expand', skeleton), [draft, noIssues, ex]);
    const meta = (await book.state()).scenes.at(-1)!;
    await rm(join(book.dir, 'drafts', meta.assist!.draft));
    const before = await readFile(book.statePath, 'utf8');
    let made = 0;
    await expect(runAction(book, async () => { made++; return fake([]); }, { type: 'rewrite', direction: '' }, () => {}))
      .rejects.toThrow(`第 2 场是照你的原稿扩写出来的，但原稿（drafts/${meta.assist!.draft}）找不到了`);
    expect(made).toBe(0);
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    expect((await book.sceneText(2)).trim()).toBe(draft);
  });

  it('重写没写成：照原稿润色的那一场放回去，原稿标记还在', async () => {
    const book = await seededBook();
    await say(book, assist('polish', draft), [polished, noIssues, ex]);
    const before = (await book.state()).scenes.at(-1)!;
    // 模型什么都没回
    await expect(runAction(book, async () => fake([]), { type: 'rewrite', direction: '' }, () => {})).rejects.toThrow();
    expect((await book.state()).scenes.at(-1)).toEqual(before);
    expect((await book.sceneText(2)).trim()).toBe(polished);
  });

  it('原样收下：正文一个字不改，记成作者写的一场，不能重写', async () => {
    const book = await seededBook();
    const r = await say(book, assist('keep', `${draft}\n`), [ex]);
    expect(steps(r.llm)).toEqual(['extract']);
    expect((await book.sceneText(2)).trim()).toBe(draft);
    const meta = (await book.state()).scenes.at(-1)!;
    expect(meta).toMatchObject({ index: 2, source: 'imported', chars: countChars(draft) });
    expect(meta.assist).toBeUndefined();
    expect(r.info).toContain(`已原样收下：第 2 场，共 ${countChars(draft)} 字，正文一个字没改`);
    expect(r.events.at(-1)).toEqual({ type: 'state' });
    expect((await book.state()).facts.at(-1)).toMatchObject({ text: '林晓失踪那年十五岁', scene: 2 });
    await expect(runAction(book, async () => fake([]), { type: 'rewrite', direction: '' }, () => {})).rejects.toThrow('最后一场不是写出来的');
  });

  it('原样收下很长的一段：分成几场，说清楚分了几场', async () => {
    const book = await seededBook({ importChunk: 500 });
    const long = [draft, draft.replaceAll('林晚', '她'), draft.replaceAll('雨', '雪')].join('\n');
    const r = await say(book, assist('keep', long), [ex, ex, ex, ex]);
    const added = (await book.state()).scenes.slice(1);
    expect(added.length).toBeGreaterThan(1);
    expect(r.info).toContain(`第 2–${added.at(-1)!.index} 场（太长，分成了 ${added.length} 场）`);
  });

  it('长稿的后半提取失败后不会提交前半，重试只入书一次；导出保留缩进、CRLF 和段末空格', async () => {
    const book = await seededBook({ importChunk: 500 });
    const raw = '\t　' + '甲'.repeat(497) + '🗝️\r\n\r\n  \r\n' + '乙'.repeat(500) + ' 。\t ';
    const original = await readFile(book.statePath, 'utf8');
    const prefix = await book.fullText(await book.state());
    await expect(say(book, assist('keep', raw), [ex])).rejects.toThrow();
    expect(await readFile(book.statePath, 'utf8')).toBe(original);
    expect(await readdir(join(book.dir, 'scenes'))).toEqual(['0001.txt']);
    expect(await readdir(join(book.dir, 'history'))).toEqual(['0001.json']);
    await say(book, assist('keep', raw), Array(8).fill(ex));
    const state = await book.state();
    const chunks = await Promise.all(state.scenes.slice(1).map((s) => book.sceneText(s.index)));
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.trim() && c.isWellFormed())).toBe(true);
    expect(chunks.join('')).toBe(raw);
    expect(await book.fullText(state)).toBe(prefix + raw);
    await book.undo();
    expect(await book.fullText(await book.state())).toBe(prefix + chunks.slice(0, -1).join(''));
  });

  it('原样收下会拒绝覆盖上次中断留下的未登记正文', async () => {
    const book = await seededBook();
    const original = await readFile(book.statePath, 'utf8');
    await writeFile(book.scenePath(2), '尚未登记的原稿。');
    await expect(say(book, assist('keep', draft), [])).rejects.toThrow('中断留下的文件');
    expect(await book.sceneText(2)).toBe('尚未登记的原稿。');
    expect(await readFile(book.statePath, 'utf8')).toBe(original);
  });

  it('新书在保存后未能自动写出题材约定，仍明确告知正文已收下', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nh-keep-genre-'));
    try {
      const book = await Book.create(dir, '临时书');
      const result = await say(book, assist('keep', '开头。'), [ex]);
      expect(result.info).toContain('已原样收下：第 1 场');
      expect(result.events).toContainEqual({ type: 'step', text: expect.stringContaining('正文已经保存，后续整理出错') });
      expect(await book.sceneText(1)).toBe('开头。');
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('准备模型时另一个进程撤回上一场，结果显示实际提交的场号', async () => {
    const book = await seededBook();
    const started = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    const events: ChatEvent[] = [];
    const saving = runAction(book, async () => { started.resolve(); await ready.promise; return fake([ex]); },
      assist('keep', ' 新的第一场。 '), (e) => events.push(e));
    try { await started.promise; await new Book(book.dir).undo(); } finally { ready.resolve(); }
    await saving;
    expect(events).toContainEqual({ type: 'info', text: expect.stringContaining('已原样收下：第 1 场') });
    expect(await book.sceneText(1)).toBe(' 新的第一场。 ');
  });
});

describe('网页的接口', () => {
  async function start(responses: string[]) {
    const book = await seededBook();
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => fake(responses) });
    return { book, url, close: () => server.close() };
  }
  const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const lines = async (r: Response) => (await r.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));

  it('原稿放在请求的 draft 里，命令后面的字是要求；读这一场时带着原稿', async () => {
    const { book, url, close } = await start([polished, noIssues, ex]);
    try {
      const events = await lines(await post(`${url}api/act`, { input: '/polish 对话再短一点', draft }));
      expect(events[0]).toMatchObject({ type: 'action', label: `润色我写的这一场：${countChars(draft)} 字，要求：对话再短一点` });
      expect(events.find((e) => e.type === 'attempt').kept).toBeGreaterThan(0.95);
      const scene = events.find((e) => e.type === 'scene').scene;
      expect(scene.assist).toMatchObject({ mode: 'polish', draftChars: countChars(draft) });
      expect(events.at(-1)).toEqual({ type: 'done' });
      const read = await (await fetch(`${url}api/scenes/2`)).json();
      expect(read.text).toBe(polished);
      expect(read.draft).toBe(draft);
      // 原稿和现在的差别也给了，页面照着标颜色
      expect(read.diff.filter((o: { type: string }) => o.type !== 'del').map((o: { text: string }) => o.text).join('')).toBe(polished);
      expect(read.diff.filter((o: { type: string }) => o.type !== 'ins').map((o: { text: string }) => o.text).join('')).toBe(draft);
      expect(read.diff).toContainEqual({ type: 'del', text: '绪纷' });
      expect(read.meta.assist).toEqual({ mode: 'polish', draft: scene.assist.draft });
      // 不是辅助创作的场次没有 draft
      expect(await (await fetch(`${url}api/scenes/1`)).json()).not.toHaveProperty('draft');
      expect((await (await fetch(`${url}api/book`)).json()).limits.draft).toBe(LIMITS.draft);
      expect((await book.state()).scenes).toHaveLength(2);
    } finally { close(); }
  });

  it('只在对话框里打 /polish、没带原稿：不执行，告诉作者去哪里贴', async () => {
    const { book, url, close } = await start([]);
    try {
      for (const input of ['/polish', '/expand 写长一点', '/keep']) {
        const r = await post(`${url}api/act`, { input });
        expect(r.status).toBe(400);
        expect((await r.json()).error).toContain('我来写这一场');
      }
      expect((await book.state()).scenes).toHaveLength(1);
    } finally { close(); }
  });

  it('一整场的原稿比普通请求大：也收得下', async () => {
    const { url, close } = await start(Array.from({ length: 40 }, () => ex));
    try {
      const long = Array.from({ length: 60 }, () => draft).join('\n');      // 约 3 万字，UTF-8 下超过 64 KiB
      expect(Buffer.byteLength(long)).toBeGreaterThan(64 * 1024);
      const r = await post(`${url}api/act`, { input: '/keep', draft: long });
      expect(r.status).toBe(200);
      expect((await lines(r)).at(-1)).toEqual({ type: 'done' });
    } finally { close(); }
  });

  it('页面上有“我来写这一场”，三个按钮和对照原稿都在', async () => {
    const { url, close } = await start([]);
    try {
      const page = await (await fetch(url)).text();
      for (const piece of ['id="assistToggle"', 'data-assist="polish"', 'data-assist="expand"', 'data-assist="keep"', 'id="draft"', 'const diffNodes', 'function compareButton']) {
        expect(page).toContain(piece);
      }
    } finally { close(); }
  });
});

describe('原稿存在 drafts/ 里', () => {
  it('同一秒里存两份也不会互相盖掉；只读 drafts/ 里的文件', async () => {
    const book = await seededBook();
    const a = await book.saveDraft(2, '第一份\n');
    const b = await book.saveDraft(2, '  第二份');
    expect(a).not.toBe(b);
    expect(await book.readDraft(a)).toBe('第一份\n');
    expect(await book.readDraft(b)).toBe('  第二份');
    expect((await drafts(book)).sort()).toEqual([a, b].sort());
    for (const bad of ['../state.json', 'a/b.txt', '..', 'state.json']) await expect(book.readDraft(bad)).rejects.toThrow('原稿的文件名不对');
  });

  it('撤回润色出来的一场：原稿留着', async () => {
    const book = await seededBook();
    await writeNextScene(book, fake([polished, noIssues, ex]), { assist: { mode: 'polish', draft } });
    const name = (await book.state()).scenes.at(-1)!.assist!.draft;
    await book.undo();
    expect((await book.state()).scenes).toHaveLength(1);
    expect(await book.readDraft(name)).toBe(draft);
  });
});

describe('改稿以后', () => {
  it('照原稿润色出来的一场，改了其中一段，还记得原稿是哪一份；重写还是照原稿', async () => {
    const book = await seededBook();
    await writeNextScene(book, fake([polished, noIssues, ex]), { assist: { mode: 'polish', draft } });
    const before = (await book.state()).scenes.at(-1)!;
    const raw = await book.sceneText(2);
    const original = '“你到底在哪里？”林晚对着照片低语。';
    const start = raw.indexOf(original);
    await editParagraph(book, async () => fake([ex]), { index: 2, revision: sceneRevision(before) }, {
      start, end: start + original.length, original, replacement: '“你到底在哪里？”林晚对着照片问。',
    });
    const after = (await book.state()).scenes.at(-1)!;
    expect(after.assist).toEqual(before.assist);
    expect(sceneRevision(after)).not.toBe(sceneRevision(before));
    const llm = fake([polished, noIssues, ex]);
    await runAction(book, async () => llm, { type: 'rewrite', direction: '' }, () => {});
    expect(steps(llm)).toEqual(['polish-1', 'check-1', 'extract']);
  });
});

describe('终端', () => {
  const run = (args: string[], input?: string) => spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { encoding: 'utf8', ...(input === undefined ? {} : { input }) });

  it('nh polish / expand / keep 没给文件、文件读不了：说清楚，书不变', async () => {
    const book = await seededBook();
    for (const cmd of ['polish', 'expand', 'keep']) {
      const r = run([cmd, book.dir]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`缺少你写的文件：bin/nh ${cmd} <书的文件夹> <文件.txt>`);
    }
    const missing = run(['polish', book.dir, join(book.dir, '没有这个文件.txt')]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('出错');
    expect((await book.state()).scenes).toHaveLength(1);
  });

  it('nh polish 空文件：不去连模型，直接说没有收到原稿', async () => {
    const book = await seededBook();
    const file = join(book.dir, '空的.txt');
    await writeFile(file, '\n\n');
    const r = run(['polish', book.dir, file, '-d', '对话短一点']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('· 润色我写的这一场：0 字，要求：对话短一点');
    expect(r.stderr).toContain('没有收到原稿');
  });

  it('对话里 /polish 后面写文件名：没写、读不了都说清楚；带引号的文件名和后面的要求分得开', async () => {
    const book = await seededBook();
    const file = join(book.dir, '第 八 场.txt');
    await writeFile(file, '她走了。');
    const r = run(['chat', book.dir], [`/polish`, `/润色 ${join(book.dir, '没有.txt')}`, `/polish "${file}" 对话短一点`, ''].join('\n'));
    expect(r.stderr).toContain('命令后面要写你写的那个文件');
    expect(r.stderr).toContain('读不了文件');
    // 文件读到了（4 个字），要求也分出来了；太短，所以没有去连模型
    expect(r.stderr).toContain('· 润色我写的这一场：4 字，要求：对话短一点');
    expect(r.stderr).toContain('原稿只有 4 字');
    expect((await book.state()).scenes).toHaveLength(1);
  });

  it('帮助里有三个命令', () => {
    const r = run(['--help']);
    for (const cmd of ['polish <书的文件夹>', 'expand <书的文件夹>', 'keep   <书的文件夹>']) expect(r.stderr).toContain(cmd);
  });
});
