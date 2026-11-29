import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { describe, expect, it } from 'vitest';
import { readRounds, rejudge, runEval, type Arm } from '../src/eval.js';
import { Llm } from '../src/llm.js';
import { countIssues, distinctN, hasMetaText } from '../src/metrics.js';
import { lineChart, writeReport } from '../src/report.js';

const opening = await readFile(new URL('./fixtures/opening.txt', import.meta.url), 'utf8');
const clean = await readFile(new URL('./fixtures/clean.txt', import.meta.url), 'utf8');

function fake(responses: string[]): Llm {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}

const json = (x: unknown) => JSON.stringify(x);
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象。';
const importExtract = json({
  summary: '林晚收到失踪妹妹的照片，给周叙打电话。',
  characters: [{ name: '林晚', status: '刚收到照片', traits: '姐姐' }, { name: '周叙', status: '接起电话', traits: '当年的警察' }],
  newHooks: [{ text: '照片是谁寄来的', evidence: '没有邮票，没有寄件人' }],
  resolvedHooks: [],
  facts: [],
});
const plan = json({ goal: '林晚回想往事', beats: ['翻看照片', '找到日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' });
const sceneExtract = json({ summary: '林晚找到林晓的日记。', characters: [{ name: '林晚', status: '决定不睡', traits: '' }], newHooks: [], resolvedHooks: [], facts: [] });

describe('指标', () => {
  it('复读的文字用词多样性更低', () => {
    const looped = Array(6).fill('她推开门，冷风灌进来，走廊尽头的灯一闪一闪。').join('\n');
    expect(distinctN(looped)).toBeLessThan(distinctN(clean));
  });
  it('能认出正文以外的话', () => {
    expect(hasMetaText('好的，以下是续写：\n林晚推开门。')).toBe(true);
    expect(hasMetaText('林晚推开门。\n以上是续写内容，希望你喜欢。')).toBe(true);
    expect(hasMetaText(clean)).toBe(false);
  });
  it('裁判的结论：只计入明确是矛盾、且引用都能核对上的', () => {
    const facts = '- 林晓在十二年前失踪。\n- 这是写实的悬疑故事，不存在鬼魂等超自然现象。';
    const c = (over: object) => ({ fact: '林晓在十二年前失踪', evidence: '那年林晓十五岁', reason: '时间对不上', verdict: '矛盾' as const, ...over });
    const { counted, dropped } = countIssues([
      c({}),                                                       // 计入
      c({ verdict: '不矛盾' }),                                     // 结论是不矛盾
      c({ reason: '设定没有规定，这里没有矛盾' }),                    // 说明里自我否定
      c({ fact: '林晓是周叙的女儿' }),                               // 设定表里没有这条
      c({ evidence: '林晓变成了鬼魂飘走了' }),                        // 正文里没有这句
      c({ fact: '不存在鬼魂等超自然现象', evidence: '窗外，雨声依旧，淅沥不绝', reason: '出现了鬼魂，属于超自然' }), // 计入，类型是超自然
      c({ fact: '不存在鬼魂等超自然现象', evidence: '思绪飘回了十二年前', reason: '雨夜里突然出现阳光，前后不连贯' }), // 计入，类型是矛盾
    ], clean, facts);
    expect(counted.map((x) => x.type)).toEqual(['矛盾', '超自然', '矛盾']);
    expect(dropped).toHaveLength(4);
  });

  it('同一处矛盾（同一条资料、同一句正文）列了几遍，只算一次', () => {
    const facts = '- 林晓在十二年前失踪。';
    const c = (reason: string, evidence = '那年林晓十五岁') => ({ fact: '林晓在十二年前失踪', evidence, reason, verdict: '矛盾' as const });
    const { counted, dropped } = countIssues([c('时间对不上'), c('年份矛盾'), c('时间对不上', '那年林晓十五岁。'), c('另一处', '思绪飘回了十二年前')], clean, facts);
    expect(counted.map((x) => x.evidence)).toEqual(['那年林晓十五岁', '思绪飘回了十二年前']);
    expect(dropped).toHaveLength(2);
  });
});

describe('runEval', () => {
  it('两组各跑一轮，结果写进 rounds.jsonl；重跑时跳过已完成的轮次', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'nh-eval-'));
    const make = () => {
      const llms = {
        harness: fake([importExtract, GENRE, plan, clean, json({ checks: [] }), sceneExtract]),
        baseline: fake([`好的，以下是续写：\n${clean}`]),
        judge: fake([
          json({ checks: [
            { fact: '林晓十二年前失踪', evidence: '那年林晓十五岁', reason: '年龄', verdict: '矛盾' },
            { fact: '林晓十二年前失踪', evidence: '那年林晓十五岁', reason: '这里没有矛盾', verdict: '矛盾' },
          ] }),
          json({ checks: [] }),
        ]),
      };
      return (role: Arm | 'judge') => llms[role];
    };
    const opts = { outDir, seed: opening, facts: '- 林晓十二年前失踪', rounds: 1, sceneChars: 500, arms: ['baseline', 'harness'] as Arm[] };

    const { meta, results } = await runEval({ ...opts, makeLlm: make() });
    expect(meta.harnessImport?.calls).toBe(2);   // 导入一块、写题材约定
    const base = results.find((r) => r.arm === 'baseline')!;
    const harness = results.find((r) => r.arm === 'harness')!;
    expect(base.metaText).toBe(true);
    expect(base.issues).toHaveLength(1);
    expect(base.droppedIssues).toBe(1);
    expect(base.calls).toBe(1);
    expect(harness.calls).toBe(4);               // 规划、写作、一致性检查、提取
    expect(harness.drafts).toEqual([{ attempt: 1, problems: [], checkIssues: 0 }]);
    expect(harness.firstDraftIssues).toBeUndefined();
    expect(harness.metaText).toBe(false);
    expect(harness.maxPromptChars).toBeGreaterThan(0);

    // 再跑一次同样的命令：已完成的轮次不再调用模型（假模型没有剩余回复，调用就会报错）
    const again = await runEval({ ...opts, makeLlm: () => fake([]) });
    expect(again.results).toHaveLength(2);
    expect(await readRounds(outDir, 'baseline')).toHaveLength(1);

    const report = await writeReport(outDir, again.meta, again.results);
    const md = await readFile(report, 'utf8');
    expect(md).toContain('| 和设定矛盾（条，均有原文依据） |');
    expect(md).toContain('直接续写 第 1 轮（矛盾）：年龄');
    expect((await readdir(join(outDir, 'charts'))).sort()).toEqual(['issues.svg', 'overlap.svg', 'prompt-size.svg']);

    // 只换裁判重新检查：正文不动，矛盾数按新裁判更新
    const before = await readFile(join(outDir, 'baseline', 'text.txt'), 'utf8');
    const re = await rejudge(outDir, opts.facts, { makeJudge: () => fake([json({ checks: [] }), json({ checks: [] })]) });
    expect(re.results.every((x) => x.issues.length === 0)).toBe(true);
    expect(await readFile(join(outDir, 'baseline', 'text.txt'), 'utf8')).toBe(before);
    expect((await readRounds(outDir, 'harness'))[0]!.sceneFile).toBe(join('harness', 'scenes', '0002.txt'));
  });
});

describe('runEval：写作中的一致性检查', () => {
  it('第一版被拦下重写时，裁判也检查第一版，和最终稿配对比较', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'nh-eval-'));
    const wrong = clean.replace('思绪飘回了十二年前。', '思绪飘回了十年前。');
    const checkIssue = { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '年数不对', verdict: '矛盾' };
    const judgeIssue = { fact: '林晓十二年前失踪', evidence: '思绪飘回了十年前', reason: '年数不对', verdict: '矛盾' };
    const harness = fake([importExtract, GENRE, plan, wrong, json({ checks: [checkIssue] }), clean, json({ checks: [] }), sceneExtract]);
    // 裁判的调用顺序：先第一版，再最终稿
    const judge = fake([json({ checks: [judgeIssue] }), json({ checks: [] })]);
    const opts = { outDir, seed: opening, facts: '- 林晓十二年前失踪', rounds: 1, sceneChars: 500, arms: ['harness'] as Arm[] };

    const { meta, results } = await runEval({ ...opts, makeLlm: (role) => (role === 'judge' ? judge : harness) });
    const row = results[0]!;
    expect(row.chosenAttempt).toBe(2);
    expect(row.drafts).toEqual([
      { attempt: 1, problems: ['和前文矛盾 1 处'], checkIssues: 1 },
      { attempt: 2, problems: [], checkIssues: 0 },
    ]);
    expect(row.firstDraftIssues).toHaveLength(1);
    expect(row.issues).toHaveLength(0);
    expect(await readFile(join(outDir, row.firstDraftFile!), 'utf8')).toContain('思绪飘回了十年前');

    const md = await readFile(await writeReport(outDir, meta, results), 'utf8');
    expect(md).toContain('第一版被一致性检查拦下：1 / 1 轮');
    expect(md).toContain('裁判对第一版判出 1 条矛盾，对最终稿判出 0 条');

    // rejudge 也会重新检查第一版：顺序是最终稿、第一版
    const re = await rejudge(outDir, opts.facts, { makeJudge: () => fake([json({ checks: [] }), json({ checks: [] })]) });
    expect(re.results[0]!.firstDraftIssues).toEqual([]);
  });
});

describe('lineChart', () => {
  it('两组都有图例，各点带悬停提示，深色模式有单独的颜色', () => {
    const svg = lineChart({
      title: '测试', unit: ' 字', format: String,
      series: [{ arm: 'harness', values: [10, 12, 11] }, { arm: 'baseline', values: [10, 40, 80] }],
    });
    expect(svg).toContain('>harness</text>');
    expect(svg).toContain('>直接续写</text>');
    expect(svg).toContain('<title>直接续写 · 第 3 轮：80 字</title>');
    expect(svg).toContain('prefers-color-scheme: dark');
    expect(svg).toContain('#3987e5');
  });

  it('条数这类整数的图：纵轴刻度都是整数，标签不重复', () => {
    for (const max of [0, 1, 2, 5, 9, 23]) {
      const svg = lineChart({
        title: '累计矛盾', unit: ' 条', format: (v) => String(Math.round(v)), integer: true,
        series: [{ arm: 'harness', values: [0, max] }],
      });
      const labels = [...svg.matchAll(/<text class="muted" x="56" [^>]*>(\d+)<\/text>/g)].map((m) => Number(m[1]));
      expect(labels, `max=${max}`).toHaveLength(5);
      expect(new Set(labels).size, `max=${max}`).toBe(5);
      expect(labels.at(-1)! % 4, `max=${max}`).toBe(0);
      expect(labels.at(-1)!).toBeGreaterThanOrEqual(max);
    }
  });
});
