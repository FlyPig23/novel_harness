/**
 * 流水线：由程序决定每一步做什么，模型只做范围很小的单次任务。
 *   续写一场：规划 → 写作 → 代码查重 → 一致性检查（不合格就带着问题重写）→ 提取状态变化 → 核对 → 保存
 *   导入旧稿：分块 → 提取状态变化 → 核对 → 保存
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { type Book, type Config, type State, StateSchema } from './book.js';
import {
  CHECK_RULES, LIMITS, Sections, characterLines, factLines, fill, hookLines, loadPrompt, summaryText,
} from './context.js';
import type { Llm } from './llm.js';
import { JudgeSchema, countIssues, type Check, type Issue } from './metrics.js';
import {
  clip, countChars, numbersGrounded, quoteFound, repetition, singleSpaced, tailParagraphs, type RepetitionReport,
} from './text.js';

export const PlanSchema = z.object({
  goal: z.string(),
  beats: z.array(z.string()).min(1),
  characters: z.array(z.string()),
  newCharacter: z.string(),
  advanceHooks: z.array(z.string()),
  mustAvoid: z.array(z.string()),
  ending: z.string(),
});
export type Plan = z.infer<typeof PlanSchema>;

/** 每条悬念和事实都要带一句原文依据，由代码核对依据是否真的在原文里。 */
const ClaimSchema = z.object({ text: z.string(), evidence: z.string() });
export const ExtractSchema = z.object({
  summary: z.string(),
  characters: z.array(z.object({ name: z.string(), status: z.string(), traits: z.string() })),
  newHooks: z.array(ClaimSchema),
  resolvedHooks: z.array(z.string()),
  facts: z.array(ClaimSchema),
});
export type Extract = z.infer<typeof ExtractSchema>;

export interface Rejected { kind: string; text: string; reason: string }

export type PipelineEvent =
  | { type: 'step'; text: string }
  | { type: 'delta'; text: string }
  /** 开始写第几版，界面据此新开一段正文 */
  | { type: 'draft'; attempt: number }
  | { type: 'attempt'; attempt: number; chars: number; rep: RepetitionReport; problems: string[] }
  | { type: 'check'; attempt: number; issues: Issue[]; dropped: number }
  | { type: 'rejected'; item: Rejected };

export interface AttemptInfo {
  attempt: number;
  chars: number;
  selfRepeat: number;
  overlapPrev: number;
  /** 和前文连续相同的最长一段有多少字 */
  copyChars: number;
  problems: string[];
  /** 一致性检查计入的矛盾；代码检查没通过的版本不做一致性检查，没有这一项 */
  issues?: Issue[];
}

export interface SceneReport {
  index: number;
  chars: number;
  plan: Plan;
  attempts: AttemptInfo[];
  chosenAttempt: number;
  /** 最终保存的那一版里，一致性检查仍然认为矛盾的地方；没做检查就没有这一项 */
  issues?: Issue[];
  /** 每一版的正文（不写进 report.json，calls.json 里有原始输出） */
  drafts: string[];
  rejected: Rejected[];
  runDir: string;
  ms: number;
  inputTokens: number;
  outputTokens: number;
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const CHARS_PER_TOKEN = 1.6;

/** 把模型提取的变化合并进状态。纯函数：不读写文件、不调用模型，方便测试。 */
export function applyExtract(
  state: State, ex: Extract, sceneText: string, index: number,
  source: 'imported' | 'generated', metrics?: { selfRepeat: number; overlapPrev: number; copyChars?: number; attempts: number; issues?: number },
): { next: State; rejected: Rejected[] } {
  const next: State = structuredClone(state);
  const rejected: Rejected[] = [];
  const grounded = (kind: string, c: { text: string; evidence: string }): boolean => {
    if (!numbersGrounded(c.text, sceneText)) {
      rejected.push({ kind, text: c.text, reason: '数字或日期和正文对不上' });
      return false;
    }
    if (!quoteFound(c.evidence, sceneText)) {
      rejected.push({ kind, text: c.text, reason: `给的依据在正文里找不到：“${clip(c.evidence, 30)}”` });
      return false;
    }
    return true;
  };

  for (const c of ex.characters) {
    const name = c.name.trim();
    if (!name || !sceneText.includes(name)) {
      rejected.push({ kind: '人物', text: name, reason: '正文里没有这个名字' });
      continue;
    }
    const status = clip(c.status.trim(), 60);
    const known = next.characters.find((x) => x.name === name);
    if (known) {
      known.lastScene = index;
      if (status) known.status = status;
    } else {
      next.characters.push({ name, traits: clip(c.traits.trim(), 60), status, firstScene: index, lastScene: index });
    }
  }
  for (const h of ex.newHooks) {
    const text = h.text.trim();
    if (text && grounded('新悬念', h)) {
      next.hooks.push({
        id: `H${next.nextHookId++}`, text: clip(text, 60), status: 'open', opened: index, evidence: clip(h.evidence.trim(), 60),
      });
    }
  }
  for (const raw of ex.resolvedHooks) {
    const hook = next.hooks.find((x) => x.id === raw.trim() && x.status === 'open');
    if (hook) {
      hook.status = 'resolved';
      hook.resolved = index;
    } else {
      rejected.push({ kind: '已解决的悬念', text: raw, reason: '没有这个未解决的悬念编号' });
    }
  }
  for (const f of ex.facts.slice(0, 5)) {
    const text = f.text.trim();
    if (text && grounded('事实', f)) next.facts.push({ text: clip(text, 60), scene: index, evidence: clip(f.evidence.trim(), 60) });
  }
  let summary = clip(ex.summary.trim(), 160);
  if (!summary || !numbersGrounded(summary, sceneText)) {
    if (summary) rejected.push({ kind: '摘要', text: summary, reason: '数字或日期和正文对不上，改用正文开头代替' });
    summary = `（未通过核对）${clip(sceneText.replace(/\n/g, ' '), 100)}`;
  }
  next.scenes.push({
    index, source, chars: countChars(sceneText), summary, createdAt: new Date().toISOString(),
    ...(metrics ? { metrics } : {}),
  });
  return { next: StateSchema.parse(next), rejected };
}

/** 规划结果里只保留合法的人物和悬念编号。 */
export function sanitizePlan(plan: Plan, state: State): { plan: Plan; rejected: Rejected[] } {
  const rejected: Rejected[] = [];
  const known = new Set(state.characters.map((c) => c.name));
  const open = new Set(state.hooks.filter((h) => h.status === 'open').map((h) => h.id));
  const characters = known.size === 0
    ? plan.characters
    : plan.characters.filter((n) => {
      if (known.has(n)) return true;
      rejected.push({ kind: '规划里的人物', text: n, reason: '不是已有人物（新人物只能写在 newCharacter 里）' });
      return false;
    });
  const advanceHooks = plan.advanceHooks.filter((id) => {
    if (open.has(id)) return true;
    rejected.push({ kind: '规划里的悬念', text: id, reason: '没有这个未解决的悬念编号' });
    return false;
  });
  return {
    // 每一项都截断，保证规划部分合计不超过 LIMITS.plan
    plan: {
      ...plan,
      goal: clip(plan.goal, 120),
      beats: plan.beats.slice(0, 5).map((b) => clip(b, 80)),
      characters: characters.slice(0, 8),
      newCharacter: clip(plan.newCharacter, 20),
      advanceHooks,
      ending: clip(plan.ending, 80),
      mustAvoid: plan.mustAvoid.slice(0, 6).map((m) => clip(m, 60)),
    },
    rejected,
  };
}

const openingText = async (book: Book, state: State): Promise<string> =>
  (state.scenes[0] ? (await book.sceneText(state.scenes[0].index)).trim() : '');

async function baseSections(book: Book, state: State, cfg: Config, recent: string, prefer: { chars: string[]; hooks: string[] }) {
  const s = new Sections()
    .text('intent', await book.controlDoc('intent'), LIMITS.intent)
    .text('focus', await book.controlDoc('focus'), LIMITS.focus)
    .list('characters', characterLines(state, prefer.chars), LIMITS.characters)
    .list('hooks', hookLines(state, prefer.hooks), LIMITS.hooks)
    .list('facts', factLines(state), LIMITS.facts);
  const sum = summaryText(state, LIMITS.summaries);
  s.add('summaries', sum.original, sum.used);
  const usedRecent = tailParagraphs(recent, Math.min(cfg.recentChars, LIMITS.recent));
  s.add('recent', recent, usedRecent);
  // 书的开头固定附上，原文开头滑出“最近的原文”之后，题材和基调也不会丢；全书还很短时不重复放
  const total = state.scenes.reduce((n, x) => n + x.chars, 0);
  const opening = state.scenes.length && total <= countChars(usedRecent) + 20
    ? '（和下面【最近的原文】的开头相同）'
    : await openingText(book, state);
  s.text('opening', opening, LIMITS.opening);
  return s;
}

export interface CheckResult { counted: Issue[]; dropped: Check[]; sections: Sections }

/**
 * 一致性检查：让模型对照前文资料（固定规则、作者意图、开头、人物、事实、摘要）找矛盾。
 * 和评测裁判用同样的规矩：只计入结论是“矛盾”、而且两处引用都能由代码核对上的。
 */
export async function checkScene(
  book: Book, llm: Llm, state: State, scene: string, step = 'check', preferChars: string[] = [],
): Promise<CheckResult> {
  const s = new Sections()
    .text('rules', CHECK_RULES, LIMITS.rules)
    .text('intent', await book.controlDoc('intent'), LIMITS.intent)
    .text('opening', await openingText(book, state), LIMITS.opening)
    .list('characters', characterLines(state, preferChars), LIMITS.characters)
    .list('facts', factLines(state), LIMITS.facts);
  const sum = summaryText(state, LIMITS.summaries);
  s.add('summaries', sum.original, sum.used);
  s.text('scene', scene, LIMITS.scene);
  // 裁判引用的“资料”只能来自真正发给它的这几段
  const reference = ['rules', 'intent', 'opening', 'characters', 'facts', 'summaries'].map((k) => s.vars[k]).join('\n');
  const out = await llm.json(
    { step, prompt: fill(await loadPrompt(book, 'check'), s.vars), temperature: 0.1, maxTokens: 1500 },
    JudgeSchema,
  );
  return { ...countIssues(out.checks, scene, reference), sections: s };
}

/** 重写提示：先说要怎么改，再列具体问题，截断时丢的是列表末尾。 */
function retryNoteFor(problems: string[], rep: RepetitionReport, copied: string, issues: Issue[] | undefined): string {
  // 照抄的那段单独列出；已经包含在里面的重复片段不再重复列
  const snippets = rep.snippets.filter((s) => !copied.includes(s.replace(/…+$/, '')));
  const note = issues?.length
    ? '\n【上一版的问题】和前文有矛盾，这次重写时要避开；计划里的情节点如果和前文冲突，以前文为准。矛盾的地方：'
      + issues.map((i) => `正文“${clip(i.evidence, 30)}”——${clip(i.claim, 40)}`).join('；') + '。\n'
    : `\n【上一版的问题】${problems.join('；')}。这次换一种写法，不要再出现这些句子。`
      + (copied ? `照抄前文的是这一段：“${clip(copied, 60)}”，换成新的写法。` : '')
      + (snippets.length ? `重复的片段有：${snippets.map((s) => `“${s}”`).join('、')}。` : '') + '\n';
  return clip(note, LIMITS.retryNote);
}

async function extract(book: Book, llm: Llm, state: State, sceneText: string): Promise<{ ex: Extract; sections: Sections }> {
  const s = new Sections()
    .list('characters', characterLines(state), LIMITS.characters)
    .list('hooks', hookLines(state), LIMITS.hooks)
    .text('scene', sceneText, LIMITS.scene);
  const ex = await llm.json(
    { step: 'extract', prompt: fill(await loadPrompt(book, 'extract'), s.vars), temperature: 0.2, maxTokens: 1500 },
    ExtractSchema,
  );
  return { ex, sections: s };
}

async function saveRun(dir: string, files: Record<string, unknown>): Promise<void> {
  for (const [name, data] of Object.entries(files)) {
    await writeFile(join(dir, name), JSON.stringify(data, null, 2) + '\n', 'utf8');
  }
}

export interface NextOptions { direction?: string; sceneChars?: number; onEvent?: (e: PipelineEvent) => void }

/** 续写一场。成功后正文和状态一起保存；中途失败不会改动书。 */
export async function writeNextScene(book: Book, llm: Llm, opts: NextOptions = {}): Promise<SceneReport> {
  const t0 = performance.now();
  const emit = opts.onEvent ?? (() => {});
  const cfg = await book.config();
  const state = await book.state();
  const orphans = await book.orphanScenes(state);
  if (orphans.length) throw new Error(`scenes/ 里有上次中断留下的文件：${orphans.join('、')}。确认没用后删掉再继续。`);
  const index = (state.scenes.at(-1)?.index ?? 0) + 1;
  const target = opts.sceneChars ?? cfg.sceneChars;
  const firstCall = llm.calls.length;
  const recent = await book.recentText(state, LIMITS.recent * 2);
  const previousForRepetition = await book.recentText(state, 8000);
  const rejected: Rejected[] = [];

  // 1. 规划
  emit({ type: 'step', text: `规划第 ${index} 场` });
  const planSections = await baseSections(book, state, cfg, recent, { chars: [], hooks: [] });
  const rawPlan = await llm.json(
    {
      step: 'plan',
      prompt: fill(await loadPrompt(book, 'plan'), {
        ...planSections.vars, direction: clip(opts.direction?.trim() || '根据前文合理发挥。', LIMITS.direction), sceneChars: String(target),
      }),
      temperature: 0.7,
      maxTokens: 1200,
    },
    PlanSchema,
  );
  const { plan, rejected: planRejected } = sanitizePlan(rawPlan, state);
  planRejected.forEach((item) => { rejected.push(item); emit({ type: 'rejected', item }); });
  emit({ type: 'step', text: `目标：${plan.goal}` });

  // 2. 写作，代码查重，不合格就带着问题重写，最后选最好的一版
  const writeSections = await baseSections(book, state, cfg, recent, { chars: plan.characters, hooks: plan.advanceHooks });
  const writeTemplate = await loadPrompt(book, 'write');
  const planVars = {
    goal: plan.goal,
    beats: plan.beats.map((b, i) => `${i + 1}. ${b}`).join('\n'),
    planCharacters: clip([...plan.characters, plan.newCharacter.trim()].filter(Boolean).join('、') || '（按情节需要）', 160),
    ending: plan.ending,
    mustAvoid: plan.mustAvoid.map((m) => `- ${m}`).join('\n') || '（无）',
    sceneChars: String(target),
  };
  const attempts: (AttemptInfo & { text: string; score: number })[] = [];
  const checks: { attempt: number; counted: Issue[]; dropped: Check[] }[] = [];
  let checkSections: Sections | undefined;
  let retryNote = '';
  for (let attempt = 1; attempt <= 1 + cfg.maxRetries; attempt++) {
    emit({ type: 'step', text: attempt === 1 ? '写作' : `重写（第 ${attempt} 版）` });
    emit({ type: 'draft', attempt });
    const rec = await llm.call({
      step: `write-${attempt}`,
      prompt: fill(writeTemplate, { ...writeSections.vars, ...planVars, retryNote }),
      maxTokens: Math.ceil((target / CHARS_PER_TOKEN) * 2) + 300,
      onDelta: (d) => emit({ type: 'delta', text: d }),
    });
    let text = singleSpaced(rec.output);
    const problems: string[] = [];
    if (rec.stopReason === 'length') {
      const end = Math.max(text.lastIndexOf('。'), text.lastIndexOf('！'), text.lastIndexOf('？'), text.lastIndexOf('”'));
      if (end > 0) text = text.slice(0, end + 1);
      problems.push('写到长度上限被截断');
    }
    const rep = repetition(text, previousForRepetition);
    const chars = countChars(text);
    if (rep.selfRepeat > cfg.selfRepeatMax) problems.push(`这一场内部重复 ${pct(rep.selfRepeat)}`);
    if (rep.overlapPrev > cfg.overlapPrevMax) problems.push(`和前文重合 ${pct(rep.overlapPrev)}`);
    const copied = rep.longestCopy.length > cfg.copyCharsMax ? rep.longestCopy : '';
    if (copied) problems.push(`照抄前文连续 ${copied.length} 字`);
    if (chars < target * 0.5) problems.push(`只有 ${chars} 字`);
    emit({ type: 'attempt', attempt, chars, rep, problems: [...problems] });
    // 分数越低越好：没过代码检查的先加 1，每处矛盾加 0.5，再按重复率细分
    let score = (problems.length ? 1 : 0) + rep.selfRepeat + rep.overlapPrev
      + (chars < target * 0.5 ? 1 : 0) + (rec.stopReason === 'length' ? 0.5 : 0);

    // 便宜的代码检查通过了，才花一次调用做一致性检查
    let issues: Issue[] | undefined;
    if (problems.length === 0 && cfg.consistencyCheck) {
      emit({ type: 'step', text: '检查和前文有没有矛盾' });
      const chk = await checkScene(book, llm, state, text, `check-${attempt}`, plan.characters);
      checkSections = chk.sections;
      issues = chk.counted;
      checks.push({ attempt, counted: chk.counted, dropped: chk.dropped });
      emit({ type: 'check', attempt, issues, dropped: chk.dropped.length });
      if (issues.length) {
        problems.push(`和前文矛盾 ${issues.length} 处`);
        score += 0.5 * issues.length;
      }
    }
    attempts.push({ attempt, chars, selfRepeat: rep.selfRepeat, overlapPrev: rep.overlapPrev, copyChars: rep.longestCopy.length, problems, ...(issues ? { issues } : {}), text, score });
    if (problems.length === 0) break;
    retryNote = retryNoteFor(problems, rep, copied, issues);
  }
  const best = attempts.reduce((a, b) => (b.score < a.score ? b : a));

  // 3. 提取状态变化并核对
  emit({ type: 'step', text: '提取人物、悬念和事实' });
  const { ex, sections: extractSections } = await extract(book, llm, state, best.text);
  const { next, rejected: exRejected } = applyExtract(state, ex, best.text, index, 'generated', {
    selfRepeat: best.selfRepeat, overlapPrev: best.overlapPrev, copyChars: best.copyChars, attempts: attempts.length,
    ...(best.issues ? { issues: best.issues.length } : {}),
  });
  exRejected.forEach((item) => { rejected.push(item); emit({ type: 'rejected', item }); });
  const direction = opts.direction?.trim();
  if (direction) next.scenes.at(-1)!.direction = clip(direction, LIMITS.direction);

  // 4. 保存正文和状态，并留下这次运行的完整记录
  await book.commit(best.text, next);
  const calls = llm.calls.slice(firstCall);
  const report: SceneReport = {
    index,
    chars: best.chars,
    plan,
    attempts: attempts.map(({ text: _t, score: _s, ...a }) => a),
    chosenAttempt: best.attempt,
    ...(best.issues ? { issues: best.issues } : {}),
    drafts: attempts.map((a) => a.text),
    rejected,
    runDir: await book.newRunDir(`scene-${String(index).padStart(4, '0')}`),
    ms: Math.round(performance.now() - t0),
    inputTokens: calls.reduce((n, c) => n + c.inputTokens, 0),
    outputTokens: calls.reduce((n, c) => n + c.outputTokens, 0),
  };
  const { drafts: _d, ...reportFile } = report;
  await saveRun(report.runDir, {
    'report.json': reportFile,
    'plan-raw.json': rawPlan,
    'extract.json': ex,
    ...(cfg.consistencyCheck ? { 'check.json': checks } : {}),
    'context.json': {
      plan: planSections.trace, write: writeSections.trace, extract: extractSections.trace,
      ...(checkSections ? { check: checkSections.trace } : {}),
    },
    'calls.json': calls,
  });
  return report;
}

/** 把已有的小说正文按段落切块导入，逐块提取人物、悬念、事实和摘要。 */
export async function importText(
  book: Book, llm: Llm, text: string, onEvent: (e: PipelineEvent) => void = () => {},
): Promise<{ scenes: number; rejected: Rejected[] }> {
  const cfg = await book.config();
  const paragraphs = singleSpaced(text).split('\n');
  const chunks: string[] = [];
  let cur: string[] = [];
  let n = 0;
  for (const p of paragraphs) {
    cur.push(p);
    n += p.length + 1;
    if (n >= cfg.importChunk) { chunks.push(cur.join('\n')); cur = []; n = 0; }
  }
  if (cur.length) {
    if (chunks.length && n < cfg.importChunk * 0.3) chunks[chunks.length - 1] += '\n' + cur.join('\n');
    else chunks.push(cur.join('\n'));
  }
  const runDir = await book.newRunDir('import');
  const firstCall = llm.calls.length;
  const rejected: Rejected[] = [];
  let state = await book.state();
  for (const [k, chunk] of chunks.entries()) {
    const index = (state.scenes.at(-1)?.index ?? 0) + 1;
    onEvent({ type: 'step', text: `导入第 ${k + 1}/${chunks.length} 块（${countChars(chunk)} 字）` });
    const { ex } = await extract(book, llm, state, chunk);
    const { next, rejected: r } = applyExtract(state, ex, chunk, index, 'imported');
    r.forEach((item) => { rejected.push(item); onEvent({ type: 'rejected', item }); });
    await book.commit(chunk, next);
    state = next;
  }
  await saveRun(runDir, { 'calls.json': llm.calls.slice(firstCall), 'rejected.json': rejected });
  return { scenes: chunks.length, rejected };
}
