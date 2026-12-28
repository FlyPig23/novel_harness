/**
 * 检索的召回率：不调用模型，用假的模型回复走一遍真实的续写流程，看前面埋下的细节有没有进到提示词里。
 *
 * 书有 200 场，第 3–29 场埋了 10 条细节（见 test/helpers/longbook.ts）。每条细节试两种方向：
 *   用词有重合（比如“妹妹手腕上的疤”找“左手腕上有一道月牙形的疤”）
 *   换了说法（比如“妹妹手上的旧伤”）——字面检索的弱项，预期大多找不回来
 * 假的规划直接复述方向，所以这里测的是检索本身，不含模型规划得好不好。
 *
 *   npm run recall-check
 *   npm run recall-check -- --full [--scenes 场数] [--selector 模型名] [--url 服务地址] [--out 新文件]
 *   npm run recall-check -- --mixed 1 [--selector 模型名] [--out 新文件]
 */
import { parseArgs } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { Llm } from '../src/llm.js';
import { writeNextScene } from '../src/pipeline.js';
import { namesIn, type Pick } from '../src/retrieve.js';
import { NEEDLES, longBook } from '../test/helpers/longbook.js';

const SCENES = 200;
const clean = await readFile(new URL('../test/fixtures/clean.txt', import.meta.url), 'utf8');
const json = (x: unknown) => JSON.stringify(x);

function fake(responses: string[]): Llm {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}

const { values } = parseArgs({ options: {
  full: { type: 'boolean' }, mixed: { type: 'string' }, selector: { type: 'string' }, url: { type: 'string' }, out: { type: 'string' },
  scenes: { type: 'string' },
} });
if (values.full || values.scenes !== undefined || values.mixed !== undefined || values.selector || values.out) {
  const { recallSuite } = await import('./recall-suite.js');
  await recallSuite(values);
} else {
  const dir = await mkdtemp(join(tmpdir(), 'nh-recall-'));
  try { await originalChecks(dir); }
  finally { await rm(dir, { recursive: true, force: true }); }
}

async function originalChecks(dir: string) {
  const book = await longBook(dir, SCENES);
  const state = await book.state();
  const factKey = new Map(state.facts.map((f, i) => [f.text, `F${i}`]));

  type Row = { plan: boolean; writeFact: boolean; writePassage: boolean; oldPlan: boolean; oldWrite: boolean };
  const results: Record<'lexical' | 'paraphrase', Row[]> = { lexical: [], paraphrase: [] };
  const maxPrompt: Record<string, number> = {};

  for (const needle of NEEDLES) {
    for (const kind of ['lexical', 'paraphrase'] as const) {
      const direction = needle[kind];
      const plan = json({
        goal: direction, beats: [direction, '她把东西收好'], characters: namesIn(state, direction), newCharacter: '',
        advanceHooks: [], mustAvoid: [], ending: '她关了灯',
      });
      const extract = json({ summary: '林晚回想往事。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
      const llm = fake([plan, clean, json({ checks: [] }), extract]);
      const report = await writeNextScene(book, llm, { direction, sceneChars: 500 });
      const prompt = (step: string) => llm.calls.find((c) => c.step === step)?.prompt ?? '';
      for (const c of llm.calls) maxPrompt[c.step.replace(/-\d+$/, '')] = Math.max(maxPrompt[c.step.replace(/-\d+$/, '')] ?? 0, c.prompt.length);

      // 以前的挑法（只按新旧）能不能放进来：被选中、而且不是检索找回来的
      if (!report.runDir) throw new Error(`第 ${report.index} 场的运行记录没能保存，没法核对`);
      const trace = JSON.parse(await readFile(join(report.runDir, 'context.json'), 'utf8'));
      const key = factKey.get(needle.fact)!;
      const oldHas = (step: 'plan' | 'write') => {
        const picks: Pick[] = trace[step].find((s: { name: string }) => s.name === 'facts')?.picks ?? [];
        return picks.some((p) => p.key === key && !p.recovered);
      };
      results[kind].push({
        plan: prompt('plan').includes(needle.fact),
        writeFact: prompt('write-1').includes(needle.fact),
        writePassage: prompt('write-1').includes(needle.passage),
        oldPlan: oldHas('plan'),
        oldWrite: oldHas('write'),
      });
      await book.undo();
    }
  }

  const pct = (rows: Row[], k: keyof Row) => `${rows.filter((r) => r[k]).length}/${rows.length}`;
  console.log(`\n${SCENES} 场的书，${NEEDLES.length} 条埋在第 ${NEEDLES[0]!.scene}–${NEEDLES.at(-1)!.scene} 场的细节\n`);
  console.log('| 方向的写法 | 规划：事实 | 写作：事实 | 写作：原文 | 以前的挑法（规划 / 写作） |');
  console.log('|---|---|---|---|---|');
  for (const [kind, name] of [['lexical', '用词有重合'], ['paraphrase', '换了说法']] as const) {
    const rows = results[kind];
    console.log(`| ${name} | ${pct(rows, 'plan')} | ${pct(rows, 'writeFact')} | ${pct(rows, 'writePassage')} | ${pct(rows, 'oldPlan')} / ${pct(rows, 'oldWrite')} |`);
  }
  console.log('\n逐条：');
  NEEDLES.forEach((n, i) => {
    const l = results.lexical[i]!;
    const p = results.paraphrase[i]!;
    const mark = (r: Row) => [r.plan, r.writeFact, r.writePassage].map((x) => (x ? '✓' : '·')).join('');
    console.log(`  第 ${String(n.scene).padStart(2)} 场 ${n.fact.padEnd(18, '　')} 重合 ${mark(l)}  换说法 ${mark(p)}（${n.paraphrase}）`);
  });
  console.log('\n各步骤单次输入的最大字数：', maxPrompt);
}
