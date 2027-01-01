/**
 * 流水线：由程序决定每一步做什么，模型只做范围很小的单次任务。
 *   续写一场：规划 → 写作 → 代码查重 → 称呼检查（可选）→ 一致性检查（不合格就带着问题重写）→ 提取状态变化 → 核对 → 保存
 *   导入旧稿：分块 → 提取状态变化 → 核对 → 保存
 */
import { editSelection, restoreSpacing } from './selection.js';
import { callBeats, outlineDirection } from './outline-direction.js';
import { locateEdit } from './local-edit.js';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { z } from 'zod';
import { addressCheck, buildFamily, callGuide, kinGuard, type AddressFinding, type AddressResult } from './address.js';
import { type Book, type Config, type Language, type State, type Turn, sceneContentHash, StateSchema, sceneRevision, TurnSchema } from './book.js';
import { diagnostic, diagnosticText } from './diagnostics.js';
import { englishNumberLabel } from './english-numbers.js';
import { englishNotice, englishRejection } from './notices.js';
import { english, hasName, quoteMarks } from './english-evidence.js';
import { mentionsSecret } from './english-intent.js';
import { possessionConflict, recoverCopiedAction } from './english-memory.js';
import { CHECK_RULES, LIMITS, Sections, fill, loadPrompt } from './context.js';
import { LlmError, type Llm } from './llm.js';
import {
  conflictNote, conflictSummary, loreConflicts, loreCopied, loreSection, parseLore, requestedLorePairs,
  type LoreConflict, type LoreEntry, type LoreSection,
} from './lore.js';
import { JudgeSchema, countIssues, type Check, type Issue } from './metrics.js';
import { authoredLines, findCharacter, formsOf, mergeCharacters, mergeRelations, type MergeNote } from './relations.js';
import { matchRemovedHooks, removedAgain } from './removed.js';
import { flagViewpoint, type Viewpoint } from './viewpoint.js';
import { ClaimSchema, FactClaimSchema, archiveDescription, checkFact, narratedKnowledge, ground, relationProof, retirePriorKnowledge, supportedDescription, supersede, type Source } from './world.js';
import { ChangeClaimSchema, UpdateSchema, focusTargets, recordChanges, recordUpdates, repeatedHook, retractionReason, threadFocus, ungroundedActor } from './threads.js';
import { callWindow, datedPair, decisionCheck, DecisionSchema, directionViolations, DisclosureSchema, disputedDisclosure, keepLine, mistakenEndingCheck, paragraphToRepair, performedTurns, phraseCounts, questionAttribution, questionLimit, questionReviewSchema, refusal, refusalSuggestion, relativeDays, reviewedTopics, speakerSpelling, stopAtEnding, TopicSchema, topicChecks, trimEndingCue, unassignedSound, unsupportedOutcome, unsupportedReading, type Violation } from './intent.js';
import { changedBinding } from './bindings.js';
import { narrativeSpans, questionOnlyExcerpt, summaryNote, unansweredExcerpt, type Span } from './narration.js';
import { selectFacts } from './selector.js';
import { AliasClaimSchema, recordAliases } from './entities.js';
import { extractJson, type ExtractionSlot } from './extraction-cache.js';
import { reviewNarratedReasons, reviewStory, type Admission } from './story-review.js';
import { Memory, namesIn, type Query } from './retrieve.js';
import {
  clip, clipWhole, countChars, lastSentenceEnd, diffText, leakedNotes, normalize, numbersGrounded, numbersNotIn, repetition, singleSpaced, splitAtSentences, tailParagraphs, type RepetitionReport,
} from './text.js';

export const PlanSchema = z.object({
  goal: z.string(),
  beats: z.array(z.string()).min(1),
  characters: z.array(z.string()),
  newCharacter: z.string(),
  advanceHooks: z.array(z.string()),
  mustAvoid: z.array(z.string()),
  ending: z.string(),
  turn: TurnSchema.optional(),
});
export type Plan = z.infer<typeof PlanSchema>;
// 生成时明确要求返回这些字段。旧提示词和旧运行记录缺字段时仍可以读。
const PlanResponse = PlanSchema.extend({ turn: TurnSchema.default({ choice: '', cost: '', result: '' }) });

/** 每条悬念和事实都要带一句原文依据，由代码核对依据是否真的在原文里。 */
export const ExtractSchema = z.object({
  summary: z.string(),
  characters: z.array(z.object({ name: z.string(), aliases: z.array(z.string()).default([]), status: z.string(), traits: z.string() })),
  newHooks: z.array(ClaimSchema),
  /** 旧提示词可能只交回编号，保留在拒收记录中，不能直接结案。 */
  resolvedHooks: z.array(z.string()).default([]),
  hookUpdates: z.array(UpdateSchema).optional(),
  entityLinks: z.array(AliasClaimSchema).optional(),
  changes: z.array(ChangeClaimSchema).optional(),
  facts: z.array(FactClaimSchema),
  /** a 是 b 的 relation。加入人物关系之前的提取结果没有这一项 */
  relations: z.array(z.object({ a: z.string(), b: z.string(), relation: z.string(), evidence: z.string() })).default([]),
});
export type Extract = z.infer<typeof ExtractSchema>;
const ExtractResponse = ExtractSchema.extend({
  // 提供给结构化解码的字段是完整的。旧提示词没有这些字段时，仍走兼容的本地校验。
  facts: z.array(FactClaimSchema.meta({ required: Object.keys(FactClaimSchema.shape) })),
  hookUpdates: z.array(UpdateSchema).default([]),
  changes: z.array(ChangeClaimSchema).default([]),
  entityLinks: z.array(AliasClaimSchema).default([]),
});

/** evidence 只有“作者在这一场删掉过”没收的条目带：它在这份正文里引的依据（重写收拾删除记录时用，见 session.ts 的 settleRemoved） */
export interface Rejected { kind: string; text: string; reason: string; evidence?: string }
/** 提取出来的事实或悬念是作者在这一场删掉过的那一条时，不收的理由 */
export const REMOVED_BEFORE = '作者在这一场删掉过这一条';

export type PipelineEvent =
  | { type: 'step'; text: string }
  | { type: 'delta'; text: string }
  /** 开始写第几版，界面据此新开一段正文 */
  | { type: 'draft'; attempt: number }
  /** kept、mode 只有辅助创作时有：这一版和作者的原稿有多少字一样（见 keptShare），是润色还是扩写 */
  | { type: 'attempt'; attempt: number; chars: number; rep: RepetitionReport; problems: string[]; revisedText?: string; kept?: number; mode?: AssistMode }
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
  /** 一致性检查计入的矛盾，加上称呼检查查出的叫错的称呼（type 是“称呼”）；代码检查没通过的版本不做这两项检查，没有这一项 */
  issues?: Issue[];
  /** 没过代码检查、写的时候没查，因为分数最低要保存，保存前补查了称呼和矛盾 */
  checkedBeforeSave?: true;
  /** 和词条冲突的地方（词条的触发词和“不能同段出现”的词写在了同一段）；没有就没有这一项 */
  loreConflicts?: LoreConflict[];
  /** 辅助创作：润色是这一版里有多少字是原稿的，扩写是框架里的字用上了多少（见 keptShare） */
  kept?: number;
}

/** 辅助创作：polish 是照作者写好的一场润色，expand 是把作者写的框架扩写成一场 */
export type AssistMode = 'polish' | 'expand';
export const ASSIST_NAME: Record<AssistMode, string> = { polish: '润色', expand: '扩写' };

export interface SceneReport {
  index: number;
  revision: string;
  chars: number;
  plan: Plan;
  attempts: AttemptInfo[];
  chosenAttempt: number;
  /** 最终保存的那一版里，一致性检查仍然认为矛盾的地方和称呼检查查出的称呼；没做检查就没有这一项 */
  issues?: Issue[];
  /** 每一版的正文（不写进 report.json，calls.json 里有原始输出） */
  drafts: string[];
  rejected: Rejected[];
  /** 辅助创作的场次：原稿存在 drafts/ 的哪个文件、原稿多少字、保存的这一版和原稿有多少字一样（见 keptShare） */
  assist?: { mode: AssistMode; draft: string; draftChars: number; kept: number };
  runDir: string;
  ms: number;
  inputTokens: number;
  outputTokens: number;
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const CHARS_PER_TOKEN = 1.6;

/** Keep language-dependent presentation at the event boundary. Scoring,
 * retries and saved manuscript records must not change with the active tab. */
export function pipelineProblem(text: string): string {
  const known = englishNotice(text);
  if (known !== text) return /^和词条冲突：/.test(text) ? known.replaceAll('”和“', '” and “').replaceAll('、', ', ') : known;
  if (/^(?:有原稿里没有的数字或日期|少了原稿里的数字或日期|框架里的数字或日期没写进去)：/.test(text)) {
    const [heading, ...values] = text.split('：');
    const labels = values.join('：').split('、').map(v => englishNumberLabel(v)
      .replace(/^(\d+)号$/, 'No. $1').replace(/^(\d+)岁$/, 'age $1').replace(/^(\d+)两$/, '$1 taels'));
    text = heading + '：' + labels.join(', ');
  }
  const assist: [RegExp, string][] = [
    [/^接听者动手前，写出来电人要求转接 (\d+) 的话。$/, 'Show the request for a transfer to $1 before the operator acts.'],
    [/^“(.+)”最多出现一次。$/, 'Use “$1” at most once.'],
    [/^比原稿少了 (.+)（原稿 (\d+) 字，这一版 (\d+) 字）$/, '$1 shorter than the original ($2 to $3 characters).'],
    [/^比原稿多了 (.+)（原稿 (\d+) 字，这一版 (\d+) 字）$/, '$1 longer than the original ($2 to $3 characters).'],
    [/^改动太大：这一版只有 (.+) 的字是原稿的$/, 'Only $1 of this draft matches the original.'],
    [/^有原稿里没有的数字或日期：/, 'New numbers or dates — '],
    [/^少了原稿里的数字或日期：/, 'Missing numbers or dates — '],
    [/^数字和原稿对应不上：/, 'Number assigned to the wrong person or item — '],
    [/^少了原稿里的人物：/, 'Missing characters — '],
    [/^多了原稿里没有的人物：/, 'New characters — '],
    [/^没有写开（框架 (\d+) 字，这一版 (\d+) 字）$/, 'Expand the outline further ($1 to $2 characters).'],
    [/^框架里的数字或日期没写进去：/, 'Missing numbers or dates from the outline — '],
    [/^框架里的人物没写进去：/, 'Missing characters from the outline — '],
    [/^框架里写好的话没用上：/, 'Missing exact lines from the outline — '],
    [/^框架的最后一点之后又写了 (\d+) 字（从“(.+)”起）$/, 'Continued for $1 characters past the outline, starting with “$2”.'],
    [/^与前文可能有冲突：/, 'Possible inconsistency with an earlier scene — '],
    [/^内部重复 /, 'Repetition '],
    [/^称呼不对 (\d+) 处$/, 'Incorrect forms of address ($1).'],
    [/^(.+)：连续 (\d+) 次都没有得到合法的 JSON$/, '$1 returned invalid JSON after $2 attempts.'],
  ];
  for (const [pattern, replacement] of assist) if (pattern.test(text)) return text.replace(pattern, replacement).replaceAll('、', ', ');
  return text;
}

// Convert diagnostics only on the way to English run logs. The in-memory
// reports and canonical book state keep their shared discriminants.
function logIssue(issue: Issue) {
  return { ...issue, type: ({ 矛盾: 'contradiction', 超自然: 'supernatural', 称呼: 'address' })[issue.type] };
}

function stage(send: (event: PipelineEvent) => void, language: Language) {
  return (zh: string, en = englishNotice(zh)) => send({ type: 'step', text: diagnostic(zh, en, language) });
}

function errorText(e: unknown, language: Language) {
  const text = diagnosticText(e instanceof Error ? e.message : String(e), language);
  return language === 'en' ? pipelineProblem(text) : text;
}

const englishConflicts = (items: LoreConflict[]) => items.map((c) => '“' + c.trigger + '” and “' + c.term + '”').join(', ');

/** 把模型提取的变化合并进状态。纯函数：不读写文件、不调用模型，方便测试。 */
export function applyExtract(
  state: State, ex: Extract, sceneText: string, index: number,
  source: 'imported' | 'generated', metrics?: { selfRepeat: number; overlapPrev: number; copyChars?: number; attempts: number; issues?: number },
  /** 记人物关系时，作者在 relations.md 里写定的行；null 表示不记人物关系 */
  relations: { authored: string[] } | null = { authored: [] },
  removedHook = matchRemovedHooks(state.removed, index),
  options: { revision?: string; offset?: number; review?: Admission; spans?: Span[] } = {},
): { next: State; rejected: Rejected[]; merged: MergeNote[] } {
  const next: State = structuredClone(state);
  const rejected: Rejected[] = [];
  const merged: MergeNote[] = [];
  const offset = options.offset ?? 0;
  const spans = options.spans ?? narrativeSpans(sceneText, offset);
  const src: Source = { text: sceneText, index, revision: options.revision ?? randomUUID(), offset, spans };
  const { review } = options;
  if (review?.error) rejected.push({ kind: '证据核对', text: '第 ' + index + ' 场', reason: review.error });
  const names = [...new Set([...state.characters, ...ex.characters].map((c) => c.name).filter(Boolean))];
  const descriptions = ex.characters.map((c) => ({
    name: c.name, status: supportedDescription(c.status, src, c.name, names), traits: supportedDescription(c.traits, src, c.name, names),
  }));
  const characters = ex.characters.map((c, i) => ({
    ...c, status: descriptions[i]!.status?.value ?? '', traits: descriptions[i]!.traits?.value ?? '',
  }));

  if (relations) {
    mergeCharacters(next, characters, sceneText, index, rejected, merged, relations.authored);
    // 亲属关系和已经记下的对不上的不收：记错一条，称呼检查就会给出错的改法，提示词里也自相矛盾
    const guard = ex.relations.length ? kinGuard(next, relations.authored) : undefined;
    const supported = ex.relations.flatMap((r) => {
      const proof = relationProof(next, src, r);
      if (proof) return [{ ...r, ...proof }];
      rejected.push({ kind: '人物关系', text: english(r.evidence) ? r.a + ' is ' + r.b + '’s ' + r.relation : r.a + '是' + r.b + '的' + r.relation,
        reason: '需要能直接证明两人关系的叙述原句' });
      return [];
    });
    mergeRelations(next, supported, sceneText, index, relations.authored, rejected, guard);
  } else {
    for (const c of characters) {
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
  }
  for (const item of descriptions) {
    const person = findCharacter(next.characters, item.name);
    if (!person) continue;
    for (const field of ['status', 'traits'] as const) {
      const proof = item[field];
      if (proof && person[field] === clip(proof.value.trim(), 60)) {
        person[field === 'status' ? 'statusProof' : 'traitsProof'] = { origin: proof.origin, evidence: proof.evidence };
      }
    }
  }
  // 一场内可能重复提到同一个人物。只在最终状态确定后，归档上场仍有效的那一版。
  const changedPeople = new Map<string, State['characters'][number]>();
  for (const c of next.characters) {
    if (c.statusProof?.origin.scene !== index && c.traitsProof?.origin.scene !== index) continue;
    changedPeople.set(c.name, c);
    for (const alias of c.aliases ?? []) if (!changedPeople.has(alias)) changedPeople.set(alias, c);
  }
  for (const old of state.characters) {
    const person = changedPeople.get(old.name);
    if (!person) continue;
    for (const field of ['status', 'traits'] as const) {
      const key = field === 'status' ? 'statusProof' : 'traitsProof';
      const proof = person[key];
      if (!proof || proof.origin.scene !== index || !old[key]) continue;
      if (old.name === person.name && old[field] === person[field]) person[key] = old[key];
      else archiveDescription(next, old, field, proof);
    }
  }
  // 人物改用全名后，沿用已有认知。删除记录也要随同更新，避免别名绕开作者的选择。
  for (const m of merged) for (const fact of [...next.facts, ...(next.removed?.facts ?? [])]) {
    if (fact.holder === m.from) fact.holder = m.into;
  }
  recordAliases(next, ex.entityLinks ?? [], src, rejected);
  // 改稿以后重新提取这一场时，作者在这一场删掉过的那一条不再收（见 removed.ts）
  const removedBefore = (kind: 'fact' | 'hook', c: { text: string; evidence: string; holder?: string; kind?: string }): boolean => {
    const claim = { ...c, text: clip(c.text.trim(), 100) };
    const matches = kind === 'hook' ? removedHook(claim, sceneText) : removedAgain(state.removed, kind, index, claim, sceneText);
    if (!matches) return false;
    rejected.push({ kind: kind === 'fact' ? '事实' : '新悬念', text: c.text, reason: REMOVED_BEFORE, evidence: clip(c.evidence.trim(), 280) });
    return true;
  };
  const updates = (ex.hookUpdates ?? []).slice(0, 10).map((u, i) => {
    const evidence = review?.hooks.has(i) && review.hookQuotes.get(i);
    return evidence ? { ...u, evidence } : u;
  });
  recordUpdates(next, src, updates, review?.hooks ?? new Set(), rejected, review?.visibleHooks, review?.leads);
  const occurrences = new Map<string, number>();
  for (const [i, h] of ex.newHooks.slice(0, 5).entries()) {
    const text = h.text.trim();
    if (!text) continue;
    const key = JSON.stringify([text, h.evidence]);
    const n = occurrences.get(key) ?? 0;
    occurrences.set(key, n + 1);
    const claim = { text, evidence: review?.proposalQuotes?.get(i) ?? h.evidence };
    const proof = ground(src, claim, '新悬念', rejected, n);
    if (!proof || removedBefore('hook', h) || (claim.evidence !== h.evidence && removedBefore('hook', claim))) continue;
    if (review?.unsupportedProposals?.has(i) || unsupportedReading(text, sceneText) || unassignedSound(text, proof.evidence, 'motive')
      || ungroundedActor(next, sceneText, text, proof.evidence)) {
      rejected.push({ kind: '新悬念', text, reason: '成稿未支持这一悬念或其前提' });
      continue;
    }
    const same = repeatedHook(next, text, index) ?? next.hooks.find((h) => h.id === review?.duplicates.get(i));
    if (same || text.length > 100) {
      rejected.push({ kind: '新悬念', text, reason: same ? '已记录在 ' + same.id : '悬念太长，请拆开记录' });
      continue;
    }
    next.hooks.push({ id: 'H' + next.nextHookId++, text, status: 'open', opened: index, ...proof });
  }
  for (const raw of ex.resolvedHooks) {
    const open = state.hooks.some((h) => h.id === raw.trim() && h.opened < index && h.status === 'open');
    rejected.push({ kind: '已解决的悬念', text: raw, reason: open ? '只有编号，没有答案和原文依据' : '没有这个未解决的悬念编号' });
  }
  const knowledgeChecks: Viewpoint[] = [];
  for (const [i, f] of ex.facts.slice(0, 5).entries()) {
    if (removedBefore('fact', f)) continue;
    const old = f.replaces && review?.visibleFacts.has(f.replaces) ? next.facts[Number(f.replaces.slice(1))] : undefined;
    const flag = (prior = old, evidence = review?.factQuotes.get(i) ?? f.evidence) => {
      if (!review?.facts.has(i)) return;
      const item = flagViewpoint(next, src, { ...f, evidence }, prior);
      if (item && !knowledgeChecks.some(c => c.holder === item.holder && c.origin.start === item.origin.start)) knowledgeChecks.push(item);
    };
    const sentence = review?.facts.has(i) && review.knowledgeSentences?.get(i);
    const narrated = sentence && narratedKnowledge(next, src, f, sentence);
    const fact = narrated || checkFact(next, src, { ...f, evidence: review?.factQuotes.get(i) ?? f.evidence }, rejected, review?.facts.has(i));
    if (!fact) { flag(); continue; }
    if (fact.kind === 'world' && unassignedSound(fact.text, fact.evidence ?? f.evidence, 'statement')) {
      rejected.push({ kind: '事实', text: f.text, evidence: f.evidence, reason: '人物或内容和所引原文对不上' });
      continue;
    }
    if (review?.checkedFacts.has(i) && !review.facts.has(i)) {
      rejected.push({ kind: '事实', text: f.text, evidence: f.evidence, reason: '独立核对未能确认这条结论' });
      continue;
    }
    if (f.replaces?.trim()) {
      if (!old || !review?.facts.has(i) || !supersede(old, fact, next)) {
        flag();
        rejected.push({ kind: '变更', text: f.text, reason: '无法确认被替代的旧记录，保留原状态' });
        continue;
      }
    }
    if (!next.facts.some((x) => x.scene === index && x.text === fact.text && x.holder === fact.holder && x.kind === fact.kind)) {
      retirePriorKnowledge(next, fact);
      if (narrated) {
        const prior = next.facts.filter(p => p.scene < index && p.holder === fact.holder && !p.until
          && p.kind === (fact.kind === 'knows' ? 'unaware' : 'knows'));
        if (prior.length === 1) flag(prior[0], narrated.evidence);
      }
      next.facts.push(fact);
    }
  }
  // 结案建议已被否决。若同一原句已按事实规则独立收下，仅将它附作待核线索。
  // 不能恢复作者删过的事实，也不算完成了本场的推进目标。
  for (const i of review?.cited ?? []) {
    const u = updates[i]!;
    const quote = u.evidence.trim();
    if (!next.facts.some((f) => f.kind === 'world' && !f.until && f.origin?.scene === index && f.origin.revision === src.revision
      && f.origin.start >= src.offset && f.evidence === quote && normalize(f.text) === normalize(quote))) continue;
    const h = next.hooks.find((h) => h.id === u.id);
    if (h?.events?.some((e) => e.part === u.part && e.origin.scene === index)) continue;
    recordUpdates(next, src, [u], new Set(), rejected, review?.visibleHooks, new Set([0]));
  }
  const changes = recordChanges(src, ex.changes ?? [], rejected, review?.changes ?? new Set(), review?.prior);
  let summary = clip(ex.summary.trim(), 160);
  const unsupported = review?.unsupportedSummary || rejected.some((r) => r.kind === '事实' && normalize(r.text).length >= 4 && normalize(summary).includes(normalize(r.text)));
  const summaryCast = next.characters.map(formsOf);
  const unanswered = unansweredExcerpt(sceneText, summary, summaryCast);
  const question = questionOnlyExcerpt(sceneText, summary);
  const outcome = unsupportedOutcome(summary, src, summaryCast) ?? unsupportedReading(summary, sceneText)
    ?? unassignedSound(summary, sceneText, 'statement');
  if (!summary || !numbersGrounded(summary, sceneText) || unsupported) {
    if (summary) rejected.push({ kind: '摘要', text: summary, reason: unsupported ? '含未核实的结论，改用原文' : '数字或日期和正文对不上，改用正文开头代替' });
    // 原样收下的稿子可能是 CRLF 换行：留着 \r 的话，终端里打印这一行会回到行首把前面盖掉
    summary = (english(sceneText) ? '(Unverified) ' : '（未通过核对）') + clip(sceneText.replace(/\r\n?|\n/g, ' '), 100);
  } else if (unanswered?.excerpt) {
    rejected.push({ kind: '摘要', text: summary, reason: '末尾的问话未见明确答复，不能单凭提问认定已获知' });
    summary = unanswered.excerpt;
  } else if (question) {
    rejected.push({ kind: '摘要', text: summary, reason: '结论只在原文的疑问中出现，保留原句' });
    summary = question;
  } else if (outcome) {
    rejected.push({ kind: '摘要', text: summary, reason: '缺少“' + outcome + '”的叙述依据，改用原文' });
    // 收尾处往往还有最后一句命令或电话另一端的回应，不能只留开头。
    const raw = sceneText.replace(/\r\n?|\n/g, ' ');
    summary = english(raw)
      ? '[Excerpt] ' + (raw.length <= 149 ? raw : clipWhole(raw, 68) + ' … ' + tailParagraphs(raw, 78).trimStart())
      : '（原文节选）' + (raw.length <= 150 ? raw : clipWhole(raw, 65) + ' …… ' + tailParagraphs(raw, 80).trimStart());
  }
  const note = summaryNote(spans, offset, sceneText, summary);
  if (note) summary = note + clipWhole(summary, 160 - note.length);
  next.scenes.push({
    index, source, chars: countChars(sceneText), summary, createdAt: new Date().toISOString(), revision: src.revision,
    ...(changes.length ? { changes } : {}),
    ...(knowledgeChecks.length ? { knowledgeChecks } : {}),
    ...(metrics ? { metrics } : {}),
  });
  return { next: StateSchema.parse(next), rejected, merged };
}

/** 规划结果里只保留合法的人物和悬念编号。 */
export function sanitizePlan(plan: Plan, state: State): { plan: Plan; rejected: Rejected[] } {
  const rejected: Rejected[] = [];
  const open = new Set(state.hooks.filter((h) => h.status === 'open').map((h) => h.id));
  // 规划可能用称呼（“二叔”），换成记下的名字
  const characters = state.characters.length === 0
    ? plan.characters
    : [...new Set(plan.characters.flatMap((n) => {
      const c = findCharacter(state.characters, n.trim());
      if (c) return [c.name];
      rejected.push({ kind: '规划里的人物', text: n, reason: '不是已有人物（新人物只能写在 newCharacter 里）' });
      return [];
    }))];
  const advanceHooks = plan.advanceHooks.filter((id) => {
    if (open.has(id)) return true;
    rejected.push({ kind: '规划里的悬念', text: id, reason: '没有这个未解决的悬念编号' });
    return false;
  });
  // 写作要看的规划里不留悬念编号和场次编号：写作会把它们原样写进正文（“H81的谜团在此刻有了着落”）
  // 悬念的文字也不带“……”：它可能正好在结尾里，写作会照着停在半句。悬念文字里的引号换成单引号，外面再加“”，引号总是配对的。
  // 换进去的悬念文字太长、这一项放不下时，先把悬念文字缩短到 24、12 字，还放不下就不放悬念文字，最后才截规划自己的话
  const hookText = new Map(state.hooks.map((h) => [h.id, h.text.replace(/[“「『]/g, '‘').replace(/[”」』]/g, '’')]));
  const expand = (s: string, n: number) => s
    .replace(/\((?:advance|resolve|revisit|close|open|hold) H\d+\)/gi, '')
    .replace(/\b(?:scene|chapter)s? #?\d+(?:\s*[-–]\s*\d+)?\b/gi, 'the earlier scene')
    .replace(/[（(]\s*(?:呼应|推进|对应|回收|关联|涉及)?\s*H\d+(?:\s*[、,，和/／]\s*H\d+)*\s*[）)]/g, '')
    .replace(/(?<![A-Za-z0-9])H\d{1,4}(?![\dA-Za-z])/g, (id) => (hookText.has(id) && n > 0 ? `“${clipWhole(hookText.get(id)!, n)}”` : ''))
    .replace(/第\s*[0-9０-９]+\s*(?:[-–~、至到]\s*[0-9０-９]+\s*)?场/g, '前面')
    .trim();
  const fit = (s: string, max: number) => {
    for (const n of [40, 24, 12, 0]) {
      const x = expand(s, n);
      if (x.length <= max) return x;
    }
    return clipWhole(expand(s, 0), max);
  };
  return {
    // 每一项都截断，保证规划部分合计不超过 LIMITS.plan。只在句末截、不加“……”：
    // 结尾截成“……”，写作就照着停在半句（评测里结尾被截的 104 场有 19 场这样，没截的 86 场只有 1 场）。
    // 上限按评测里存下的 350 份规划定：情节点 99% 在 170 字以内，结尾 99% 在 141 字以内
    plan: {
      ...plan,
      goal: fit(plan.goal, 120),
      beats: plan.beats.slice(0, 5).map((b) => fit(b, 150)),
      characters: characters.slice(0, 8),
      newCharacter: clip(plan.newCharacter, 20),
      advanceHooks,
      ending: fit(plan.ending, 150),
      ...(plan.turn ? { turn: { choice: fit(plan.turn.choice, 70), cost: fit(plan.turn.cost, 70), result: fit(plan.turn.result, 70) } } : {}),
      mustAvoid: plan.mustAvoid.slice(0, 6).map((m) => fit(m, 60)),
    },
    rejected,
  };
}

const openingText = async (book: Book, state: State): Promise<string> =>
  (state.scenes[0] ? (await book.sceneText(state.scenes[0].index)).trim() : '');

/**
 * 题材约定：这本书是什么题材、不能出现什么。作者没写的话，根据作者意图和开头写一句，存进 genre.md，以后都用这一句。
 * 为什么要单独写下来：第三次评测的书没写作者意图，开头是写实悬疑，从第 6 场起一步步变成了超自然。
 * 每一场的规划只比前一场怪一点，“前文铺垫过”就成了再怪一点的理由；一致性检查也按同样的理由放行。
 * 写下来的题材不随前文漂移，规划、写作和检查都以它为准。
 */
export async function ensureGenre(book: Book, llm: Llm, state: State, emit: (e: PipelineEvent) => void = () => {}): Promise<string> {
  return book.withWriteLock((locked) => ensureGenreLocked(locked, llm, state, emit));
}

async function ensureGenreLocked(book: Book, llm: Llm, state: State, emit: (e: PipelineEvent) => void): Promise<string> {
  const current = await book.controlDoc('genre');
  if (current) return current;
  const intent = await book.controlDoc('intent');
  const opening = await openingText(book, state);
  if (!intent && !opening) return '';
  const en = (await book.config()).language === 'en';
  const none = en ? '(none)' : '（暂无）';
  const step = stage(emit, en ? 'en' : 'zh');
  step('根据作者意图和开头写题材约定', 'Inferring genre rules from the premise and opening');
  const rec = await llm.call({
    step: 'genre',
    prompt: fill(await loadPrompt(book, 'genre'), {
      intent: clip(intent, LIMITS.intent) || none, opening: clip(opening, LIMITS.opening) || none,
    }),
    temperature: 0.2,
    maxTokens: 400,
  });
  const genre = clip(singleSpaced(rec.output).replace(/^\s*(?:【?题材约定】?[：:]?|genre(?: rules)?\s*:)\s*/i, '').trim(), LIMITS.genre);
  if (!genre) return '';
  await book.setControlDoc('genre', genre);
  step(`题材约定：${genre}（可以在 genre.md 或网页右边的“意图与重点”里改）`, 'Genre rules — ' + genre);
  return genre;
}

/** 这一次调用关心什么：用来检索的查询、必须放进来的人物和悬念。 */
interface Focus {
  query: Query;
  chars: string[];
  /** 人物关系按这些人挑（不给就用 chars） */
  relChars?: string[];
  hooks: string[];
  facts?: string[];
  /** 另外放进来的最早几条未解决悬念（规划时用，让老伏笔有机会被回收） */
  oldestHooks?: number;
  /** 附上相关原文时，单独传作者写下的方向。空串仍按情节词检索。 */
  passageDirection?: string;
}

/**
 * 人物、悬念、事实、摘要四段的挑法：先放必须有的和最新的一部分，剩下的名额给和这一场有关的旧内容。
 * 比例是按“最近的事不能丢”定的：事实每场新增三四条，留三成多给最新的，大约是最近三场。
 */
function memorySections(s: Sections, mem: Memory, f: Focus): Sections {
  return s
    .picked('characters', mem.characters, { max: LIMITS.characters, query: f.query, pinned: f.chars, newestShare: 0.4 })
    .picked('relations', mem.relations, { max: LIMITS.relations, query: f.query, pinned: mem.relationPins(f.relChars ?? f.chars) })
    .picked('hooks', mem.hooks, { max: LIMITS.hooks, query: f.query, pinned: f.hooks, newestShare: 0.3, oldest: f.oldestHooks ?? 0 })
    .picked('facts', mem.facts, { max: LIMITS.facts, query: f.query, pinned: f.facts, newestShare: 0.35 })
    .story(mem, f.query)
    .picked('summaries', mem.summaries, { max: LIMITS.summaries, query: f.query, newestShare: 0.6, display: 'oldest' });
}

/**
 * 当前重点里已经做到的行：行里原样包含一条已解决悬念的文字（题材检查的“加到当前重点”按钮写的就是这样的行）。
 * 为什么要标出来：把三件旧怪事写进当前重点以后，规划按“当前重点要求的事这一场就要推进”办，三场就都解释完了，
 * 可当前重点还在，后面三场又反复解释同样的事，还给触须换了一种对不上的解释。
 * 不改 focus.md：撤回一场以后悬念重新打开，标记也跟着消失。
 */
export function focusProgress(focus: string, state: State): { line: string; done?: { id: string; scene: number } }[] {
  const resolved = state.hooks.filter((h) => h.status === 'resolved' && h.resolved !== undefined && h.text.trim().length >= 6);
  return focus.split(/\r?\n/).filter((l) => l.trim()).map((line) => {
    const target = /^(?:Advance|Hold)\s+(H\d+)(?:\s|$)/i.exec(line.trim())?.[1]?.toUpperCase();
    const h = resolved.find((x) => target ? x.id === target : line.includes(x.text.trim()));
    return h ? { line, done: { id: h.id, scene: h.resolved! } } : { line };
  });
}

/**
 * 列表符号：- * · •、1. 1、 1) （1） ① 一、 a. 。“3.5万”“2008.8.8”这种数字不算。
 * 网页上“从草稿里删掉”用的是同一条规则（web/index.html 的 FOCUS_MARKER）
 */
const MARKER = /^[ \t\u3000]*([-*·•]|\d+(?:[、)）]|\.(?!\d))|[（(]\d+[)）]|[①-⑳]|[一二三四五六七八九十]+、|[a-zA-Z][.)](?=\s))/;
/** 缩进有多宽：制表符算 4，全角空格算 2 */
const indentOf = (line: string) => [...line.match(/^[ \t\u3000]*/)![0]].reduce((n, c) => n + (c === '\t' ? 4 : c === '\u3000' ? 2 : 1), 0);
/** 列表符号属于哪一类：同一类的算平级 */
const markerKind = (line: string) => {
  const m = MARKER.exec(line)?.[1];
  return m === undefined ? undefined : /^\d/.test(m) ? 'num' : /^[（(]/.test(m) ? 'paren' : /^[①-⑳]/.test(m) ? 'circle' : /^[一二三四五六七八九十]/.test(m) ? 'cn' : /^[a-zA-Z]/.test(m) ? 'alpha' : m;
};

/**
 * 每一行的缩进。读控制文档时去掉了首尾空白，第一行的缩进也跟着没了：
 * 第一行是列表项、后面有同一类列表符号的行时，按后面那些行里最浅的缩进算，免得把平级的行当成它的子条目
 */
function focusIndents(lines: string[]): number[] {
  const ind = lines.map(indentOf);
  const kind = lines[0] !== undefined ? markerKind(lines[0]) : undefined;
  if (kind !== undefined && ind[0] === 0) {
    const same = lines.slice(1).map((l, i) => (markerKind(l) === kind ? ind[i + 1]! : Infinity));
    const m = Math.min(...same);
    if (Number.isFinite(m)) ind[0] = m;
  }
  return ind;
}

/**
 * 发给模型的当前重点：已经做到的行标上第几场解决的，用来检索的只用还没做到的行。
 * 标注让文字变长：超出 max 时，从前往后去掉已经做到的行，连同它下面缩进更深、以列表符号开头的子条目，直到放得下。
 * 还没做到的行不会单独被去掉，也不会只切掉标注、让做完的事看起来像新要求。顺序不变。
 * 还没做到的行本身就超出 max 时，交给调用的地方照常截断。full 是全部标上以后的样子，用来记下截掉了多少。
 */
export function focusForPrompt(focus: string, state: State, max: number = LIMITS.focus): { text: string; query: string; full: string } {
  const lines = focusProgress(focusTargets(state, focus), state).map((l) => ({
    ...l, shown: l.done && english(l.line)
      ? l.line + ' (completed in scene ' + l.done.scene + ', do not repeat)' : l.done ? `${l.line}（第 ${l.done.scene} 场已经做到了，不要再重复）` : l.line, keep: true,
  }));
  const text = () => lines.filter((l) => l.keep).map((l) => l.shown).join('\n');
  const full = text();
  const ind = focusIndents(lines.map((l) => l.line));
  for (let i = 0; i < lines.length && text().length > max; i++) {
    if (!lines[i]!.done || !lines[i]!.keep) continue;
    lines[i]!.keep = false;
    for (let j = i + 1; j < lines.length && markerKind(lines[j]!.line) !== undefined && ind[j]! > ind[i]!; j++) lines[j]!.keep = false;
  }
  return { text: text(), query: lines.filter((l) => !l.done).map((l) => l.line).join('\n'), full };
}

/** 全书第一场时放在【最近的原文】里的话 */
const FIRST_SCENE = '（这是全书的第一场，还没有前文：不用接前文，按作者意图、题材约定和本次方向开篇，人称和文风自己定下来）';

async function baseSections(book: Book, state: State, cfg: Config, recent: string, mem: Memory, f: Focus) {
  const focus = focusForPrompt(await book.controlDoc('focus'), state);
  const s = new Sections(mem.language)
    .text('intent', await book.controlDoc('intent'), LIMITS.intent)
    .text('genre', await book.controlDoc('genre'), LIMITS.genre)
    .add('focus', focus.full, clip(focus.text, LIMITS.focus));
  memorySections(s, mem, f);
  if (f.passageDirection !== undefined) s.passages(mem, f.query, f.passageDirection);
  const usedRecent = tailParagraphs(recent, Math.min(cfg.recentChars, LIMITS.recent));
  // 新书的第一场没有前文：模板里“紧接【最近的原文】”“沿用原文的口吻”都落空，这里说清楚是开篇
  s.add('recent', recent, state.scenes.length ? usedRecent : cfg.language === 'en' ? 'Opening scene. Begin from the premise and direction.' : FIRST_SCENE);
  // 书的开头固定附上，原文开头滑出“最近的原文”之后，题材和基调也不会丢；全书还很短时不重复放
  const total = state.scenes.reduce((n, x) => n + x.chars, 0);
  const opening = state.scenes.length && total <= countChars(usedRecent) + 20
    ? cfg.language === 'en' ? 'Same as the start of the recent text.' : '（和下面【最近的原文】的开头相同）'
    : await openingText(book, state);
  s.text('opening', opening, LIMITS.opening);
  return s;
}

/** 词条段：sources 里提到的词条，按提到的先后放进上限（见 lore.ts）。 */
function loreInto(s: Sections, entries: LoreEntry[], sources: string[], replace = false): LoreSection {
  const r = loreSection(entries, sources, LIMITS.lore, s.language);
  if (replace) s.replace('lore', r.allChars, r.text);
  else s.add('lore', r.allChars, r.text);
  return r;
}

const TurnCheck = JudgeSchema.extend({ performed: TurnSchema.default({ choice: '', cost: '', result: '' }) });
export const EnglishChecks = z.array(JudgeSchema.shape.checks.element.extend({
  verdict: z.enum(['contradiction', 'consistent']),
}));
const TopicCheck = TurnCheck.extend({ topics: TopicSchema });
// checks.fact 只能引前文资料。用独立字段让模型能同时引用本场的两句，避免套用旧规则填“暂无”。
const DatePairs = z.array(z.object({
  subject: z.string(), earlier: z.string(), later: z.string(),
  reason: z.string(), verdict: JudgeSchema.shape.checks.element.shape.verdict,
})).default([]);

// Constrain decoding to the language of the prompt. Convert at the boundary
// so the existing validators and stored reports share one set of verdicts.
const topicVerdicts = { within: '范围内', outside: '越界', exempt: '其他人或指定原句', uncertain: '不确定' } as const;
const decisionVerdicts = { refused: '拒绝', complied: '答应或照办', missing: '未写到', uncertain: '不明' } as const;
const reviewVerdicts = { sufficient: '直接可答', outside: '需要别的事', exempt: '其他人或指定原句', uncertain: '不确定' } as const;
const EnglishTopics = z.array(TopicSchema.unwrap().element.extend({
  speaker: z.string().default(''), verdict: z.enum(['within', 'outside', 'exempt', 'uncertain']),
})).default([]);
const EnglishDates = z.array(DatePairs.unwrap().element.extend({ verdict: EnglishChecks.element.shape.verdict })).default([]);
const EnglishDecision = DecisionSchema.extend({ verdict: z.enum(['refused', 'complied', 'missing', 'uncertain']) })
  .default({ verdict: 'uncertain', evidence: '', reason: '' });
const EnglishDisclosure = DisclosureSchema.extend({ verdict: z.enum(['disclosed', 'other', 'uncertain']) });

async function checkEnglish(llm: Llm, request: { step: string; prompt: string; temperature: number; maxTokens: number },
  turn: boolean, limit: boolean, dates: boolean, order: boolean) {
  const response = await llm.json(request, z.object({
    checks: EnglishChecks,
    ...(turn || limit ? { performed: TurnCheck.shape.performed } : {}),
    ...(limit ? { topics: EnglishTopics } : {}),
    ...(dates ? { dates: EnglishDates } : {}),
    ...(order ? { decision: EnglishDecision } : {}),
  }));
  const verdict = (v: 'consistent' | 'contradiction') => v === 'contradiction' ? '矛盾' as const : '不矛盾' as const;
  const decision = order ? EnglishDecision.parse(response.decision) : undefined;
  return {
    checks: response.checks.map((c) => ({ ...c, verdict: verdict(c.verdict) })),
    ...(response.performed ? { performed: response.performed } : {}),
    ...(limit ? { topics: EnglishTopics.parse(response.topics).map((q) => ({ ...q, verdict: topicVerdicts[q.verdict] })) } : {}),
    ...(dates ? { dates: EnglishDates.parse(response.dates).map((p) => ({ ...p, verdict: verdict(p.verdict) })) } : {}),
    ...(decision ? { decision: { ...decision, verdict: decisionVerdicts[decision.verdict] } } : {}),
  };
}

function englishQuestionReview(ids: string[], known: boolean) {
  return z.object({ reviews: z.array(z.object({
    id: z.string().meta({ enum: ids }), speaker: z.string(), needed: z.string(),
    verdict: known ? z.enum(['sufficient', 'outside', 'uncertain']) : z.enum(['sufficient', 'outside', 'exempt', 'uncertain']),
  })).meta({ maxItems: ids.length }) });
}
const turnText = (t: Turn, en = false) => en ? ['Choice: ' + t.choice, 'Cost: ' + t.cost, 'Result: ' + t.result].join('\n') : '选择：' + t.choice + '\n代价：' + t.cost + '\n结果：' + t.result;
export interface CheckResult { counted: Issue[]; dropped: Check[]; sections: Sections; lore: LoreSection; performed?: Turn; suggestion?: Violation }

/**
 * 一致性检查：让模型对照前文资料（固定规则、作者意图、开头、人物、词条、事实、摘要）找矛盾。
 * 和评测裁判用同样的规矩：只计入结论是“矛盾”、而且两处引用都能由代码核对上的。
 */
export async function checkScene(
  book: Book, llm: Llm, state: State, scene: string, step = 'check', preferChars: string[] = [],
  mem?: Memory, context = '', direction = '', turn?: Turn, sourceDraft = '',
) {
  const opening = await openingText(book, state);
  // 检查的提示词里没有【最近的原文】，所以最近几场的原文也要能找到：mem 要用不跳过最近原文的那一份
  mem ??= await Memory.load(book, state, { passages: true, skipText: clip(opening, LIMITS.opening) });
  const parts: CheckResult[] = [];
  const errors: string[] = [];
  const chunks = splitAtSentences(scene.trim(), LIMITS.scene);
  for (const [i, chunk] of chunks.entries()) {
    try {
      const label = i === 0 ? step : `${step}-part-${i + 1}`;
      parts.push(await checkScenePart(book, llm, state, chunk, label, preferChars, mem, context, opening, direction, turn, scene, sourceDraft));
    } catch (e) {
      if (!(e instanceof LlmError) || chunks.length === 1) throw e;
      errors.push(diagnostic(`第 ${i + 1}/${chunks.length} 段：${errorText(e, 'zh')}`,
        `Part ${i + 1}/${chunks.length} — ${errorText(e, 'en')}`, mem.language));
    }
  }
  if (!parts.length) throw new LlmError(diagnostic(errors.map((s) => diagnosticText(s, 'zh')).join('；'),
    errors.map((s) => diagnosticText(s, 'en')).join(' / '), mem.language));
  const counted = new Map<string, Issue>();
  for (const part of parts) for (const issue of part.counted) {
    counted.set(JSON.stringify([normalize(issue.fact), normalize(issue.evidence)]), issue);
  }
  const possession = mem.language === 'en' && possessionConflict(state, scene);
  if (possession) counted.set(JSON.stringify([normalize(possession.fact), normalize(possession.evidence)]), possession);
  return { ...parts[0]!, counted: [...counted.values()], dropped: parts.flatMap((p) => p.dropped), parts, errors };
}

/** 首场的人物还没有卡片。作者点名、规划也列出的名字可以用来核对本场台词。
 * 这些临时名字不写进人物表，也不拿来推断关系。 */
function directionCast(state: State, direction: string, planned: string[]) {
  const cast = state.characters.map(formsOf);
  const known = new Set(cast.flat());
  for (const raw of planned) {
    const name = raw.trim();
    if (known.has(name) || !/^[\p{L}·][\p{L}·'’ -]{1,30}$/u.test(name) || !hasName(direction, name)) continue;
    if ([...known].some((other) => other.includes(name))) continue;
    cast.push([name]);
    known.add(name);
  }
  return cast;
}

async function checkScenePart(
  book: Book, llm: Llm, state: State, scene: string, step: string, preferChars: string[], mem: Memory, context: string, opening: string, direction: string, turn: Turn | undefined, fullScene: string, sourceDraft: string,
): Promise<CheckResult> {
  // 查询以新写的这一场为主：要找的是和它说的事情有关的旧资料
  const query = mem.query([{ text: scene, weight: 1 }, { text: context, weight: 1 }]);
  const chars = [...new Set([...preferChars, ...namesIn(state, scene)])];
  const s = new Sections(mem.language)
    .text('rules', mem.language === 'en' ? 'Respect the genre limits even if an earlier scene broke them. An impossible event in a realistic story needs a realistic explanation.' : CHECK_RULES, LIMITS.rules)
    .text('genre', await book.controlDoc('genre'), LIMITS.genre)
    .text('intent', await book.controlDoc('intent'), LIMITS.intent)
    .text('opening', opening, LIMITS.opening)
    .picked('characters', mem.characters, { max: LIMITS.characters, query, pinned: chars, newestShare: 0.4 })
    .picked('relations', mem.relations, { max: LIMITS.relations, query, pinned: mem.relationPins(chars) })
    .picked('facts', mem.facts, { max: LIMITS.facts, query, newestShare: 0.35 })
    .story(mem, query)
    .picked('summaries', mem.summaries, { max: LIMITS.summaries, query, newestShare: 0.6, display: 'oldest' });
  // 上一场的结尾固定放进去：新的一场是接着它写的，谁在场、什么时候、东西在谁手里，最容易在交界的地方写岔
  const last = state.scenes.at(-1)?.index;
  const tail = last === undefined ? [] : mem.passages.items.filter((c) => c.key.startsWith(`P${last}-`)).slice(-1).map((c) => c.key);
  s.passages(mem, query, '', tail);
  // 词条按新写的这一场提到的挑：正文违反了作者写定的写法，也算矛盾
  const lore = loreInto(s, parseLore(await book.controlDoc('lore')).entries, [scene, context]);
  s.text('direction', direction, LIMITS.direction).text('turn', turn ? turnText(turn, mem.language === 'en') : '', LIMITS.turn).text('scene', scene, LIMITS.scene);
  const limit = questionLimit(direction);
  const dates = relativeDays(scene).size > 1;
  const en = mem.language === 'en';
  const scope = en ? [
    limit ? 'In topics give each question ID as evidence, speaker, verdict and reason (minimum information needed).' : '',
    dates ? 'In dates check one subject for conflicting relative dates. Quote earlier and later from the scene. Include subject, reason and verdict as in checks. Skip time jumps, guesses and corrections.' : '',
  ] : [
    limit ? '限定“' + limit + '”。另填 topics，逐句填问话 evidence、说话人 speaker。reason 只填作答必需的资料和时段。追问关联的另一件事也越界。' : '',
    dates ? '另填 dates，仅查同一物品或事件的日期矛盾。subject 填共有名词，不带修饰。earlier、later 顺次摘本场两段原文，各含该名词和一个相对日期，代词须带上邻句。reason、verdict 同 checks。跨天、不同动作、口误和猜测不算。没有填 []。' : '',
  ];
  s.text('scope', scope.filter(Boolean).join('\n'), LIMITS.scope);
  const template = await loadPrompt(book, 'check');
  // Only an author's outline is primary evidence. Never promote a model plan to a fact.
  const source = template.includes('{{sourceDraft}}') ? clip(sourceDraft, LIMITS.draft) : '';
  if (source) s.text('sourceDraft', (en
    ? '\n## Author outline for this scene\nCheck the message source, channel, speaker and sequence. Quote only a direct contradiction. The author’s explicit revisions take precedence.\n'
    : '\n【本场的作者框架】\n核对消息来源、传递方式、谁说了什么、哪件事还没发生。只报与框架直接冲突的改动，引用框架原话。本次要求明确改动的地方，以要求为准。\n') + source, LIMITS.sourceDraft);
  const cast = directionCast(state, direction, preferChars);
  const order = template.includes('{{decision}}') ? refusal(direction, cast.flat()) : undefined;
  if (order) s.text('decision', en
    ? '\nIn decision classify the final response of ' + order.actor + ' as refused, complied (agreed or acted), missing or uncertain. Give verdict, exact evidence and reason. Ignore past acts and other people.'
    : '\n作者要求“' + order.line + '”。另填 decision，核实' + order.actor
    + '最终的决定。先拒绝又答应、实际照办都填“答应或照办”。回忆旧事、他人做了不算。'
    + 'verdict 填判断，evidence 只抄能证明最终决定的连续原句，reason 说明依据。未写到或不明时引文留空。', LIMITS.decision);
  const dialogue = limit ? questionAttribution(direction, scene, cast) : undefined;
  const questions = dialogue?.questions ?? [];
  let shown: string[] = [];
  if (limit && template.includes('{{questionList}}')) {
    const guide = en
      ? 'Limit: "' + limit + '". Use within if this alone answers the question, outside if another event, time or source is needed, exempt for another speaker or required line, uncertain if ambiguous.'
      : '假设答话人只知道“' + limit + '”限定的内容，对其他时期和其他人的经历一无所知。'
      + '仅凭这些就能回答，verdict 才填“范围内”。还得查另一时期、另一份材料或另一件事才能回答就填“越界”，即使问的是同一个人。'
      + '作者指定的原句或不受限的人问的填“其他人或指定原句”。拿不准填“不确定”。'
      + '列出的问句逐一填写，evidence 只填编号，其余问话摘原句。';
    s.list('questionList', [guide, ...questions.map((q, i) => 'Q' + (i + 1) + ' ' + q)], LIMITS.questionList);
    shown = questions.slice(0, s.vars.questionList!.split('\n').length - 1);
  }
  // 裁判引用的“资料”只能来自真正发给它的这几段
  const reference = source + '\n' + ['rules', 'genre', 'intent', 'direction', 'opening', 'characters', 'relations', 'lore', 'facts', 'entities', 'perspectives', 'outcomes', 'summaries', 'passages'].map((k) => s.vars[k]).join('\n');
  const base = limit ? TopicCheck : turn ? TurnCheck : JudgeSchema;
  const schema = order ? base.extend({ decision: DecisionSchema.default({ verdict: '不明', evidence: '', reason: '' }) }) : base;
  const request = { step, prompt: fill(template, s.vars), temperature: 0.1, maxTokens: 3000 };
  // Localize the model contract while keeping existing run reports readable.
  const out = en
    ? await checkEnglish(llm, request, !!turn, !!limit, dates, !!order)
    : await llm.json(request, dates ? schema.extend({ dates: DatePairs }) : schema);
  const topics = 'topics' in out ? topicChecks(direction, scene, TopicSchema.parse(out.topics), shown, dialogue) : [];
  const decision = 'decision' in out && out.decision ? DecisionSchema.parse(out.decision) : undefined;
  const decisions = order && decision ? decisionCheck(order, scene, cast, decision) : [];
  // 计划从不作为判断矛盾的资料。成稿取证要和计划分开保存。
  // Rewriting against an author's explicit outline needs an actual passage,
  // not two distant fragments joined by the reviewer or a fuzzy paraphrase.
  const mistakes = out.checks.filter(c => mistakenEndingCheck(direction, fullScene, c) || dialogue?.misassigned(c)
    || (source && source.includes(c.fact.trim()) && !fullScene.includes(c.evidence.trim())));
  const checked = countIssues([...out.checks.filter((c) => !mistakes.includes(c)), ...topics, ...decisions], scene, reference);
  // 不采纳初检对隐情来源的猜测。只有复核能引回同一句话，并明确说清它另有所指，
  // 才撤掉这条指控。复核失败、无法归属、原话直接提到秘密都保留原判断。
  if (scene === fullScene && checked.counted.length === 1) {
    const issue = checked.counted[0]!;
    const dispute = disputedDisclosure(direction, scene, issue);
    if (dispute && dispute.fact.length <= LIMITS.scope && s.vars.direction!.includes(dispute.fact)
      && s.vars.scene!.includes(dispute.evidence)) {
      const prompt = fill(await loadPrompt(book, 'verify-disclosure'), {
        direction: s.vars.direction!, scene: s.vars.scene!, line: dispute.evidence, scope: dispute.fact,
      });
      try {
        const request = { step: 'verify-disclosure-' + step, prompt, temperature: 0.1, maxTokens: 460 };
        const review = en ? await llm.json(request, EnglishDisclosure, 0) : await llm.json(request, DisclosureSchema, 0);
        const quote = review.evidence.trim();
        if (review.verdict === (en ? 'other' : '另有所指') && quote.length >= 4 && dispute.evidence.includes(quote)
          && review.received.trim() && !(en ? mentionsSecret(review.received, dispute.secret) : review.received.includes(dispute.secret))) {
          checked.counted.length = 0;
          mistakes.push({ fact: issue.fact, evidence: issue.evidence, reason: issue.claim, verdict: '矛盾' });
        }
      } catch (e) {
        if (!(e instanceof LlmError)) throw e;
      }
    }
  }
  // 通用校对有时引用完整方向，专题校对只引其中的限制。同一条越界台词只扣一次。
  if (limit && topics.length) {
    const phrases = topics.map((c) => normalize(c.evidence))
      .filter((q) => checked.counted.some((issue) => issue.fact === limit && normalize(issue.evidence) === q));
    checked.counted = checked.counted.filter((issue) => {
      if (issue.type !== '矛盾' || !issue.fact.includes(limit) || !direction.includes(issue.fact)) return true;
      const evidence = normalize(issue.evidence);
      return !phrases.some((q) => evidence.includes(q) && (issue.fact !== limit || evidence !== q));
    });
  }
  // 只有这个单独的字段能以本场前句为据，不把整段成稿当成通用的前文资料。
  if (dates && 'dates' in out) {
    const pairs = DatePairs.parse(out.dates);
    const valid: Check[] = [];
    for (const { earlier, later, ...record } of pairs) {
      const pair = { ...record, fact: earlier, evidence: later };
      const checkedPair = datedPair(scene, pair);
      if (checkedPair) valid.push(checkedPair);
      else checked.dropped.push(pair);
    }
    const local = countIssues(valid, scene, scene);
    for (const issue of local.counted) checked.counted.push({ ...issue, fact: en ? 'Earlier in this scene: "' + issue.fact + '"' : '本场前文“' + issue.fact + '”' });
    checked.dropped.push(...local.dropped);
  }
  // 同一件事连问几次，最容易把另一个时间的经历也算进来。只对仍可能采用的稿子单独核对，
  // 不把计划、人物背景和初次判断交给复核者。单句及作者指定的问句不增加调用。
  const pending = shown.flatMap((q, i) => direction.includes(q) || dialogue?.other(q, i) ? [] : [{ id: 'Q' + (i + 1), q }]);
  if (limit && !checked.counted.length && pending.length > 1) {
    const ids = pending.map((v) => v.id);
    const prompt = fill((await loadPrompt(book, 'verify-topics')).trimEnd(), {
      direction: s.vars.direction!, scene: s.vars.scene!, questionLimit: clip(limit, LIMITS.questionLimit),
      questionList: pending.map(({ id, q }) => id + ' ' + q).join('\n'),
      speakers: en ? dialogue?.owner
        ? 'Only ' + dialogue.owner.join(' / ') + ' is restricted. Identify each speaker and assess the required information separately.'
        : 'Identify who is restricted from the wording of the direction. Use exempt for other speakers.'
        : dialogue?.owner ? '只限制' + dialogue.owner.join('、') + '。每句都填实际说话人，再独立判断信息来源，程序会另行排除其他人的问话。'
        : '请按作者原话辨认提问者。其他人所问的填“其他人或指定原句”。',
    });
    const request = { step: 'verify-topics-' + step, prompt, temperature: 0.1, maxTokens: 1100 };
    const review = en
      ? await llm.json(request, englishQuestionReview(ids, !!dialogue?.owner), 0).then((r) => ({
          reviews: r.reviews.map((q) => ({ ...q, verdict: reviewVerdicts[q.verdict] })),
        }))
      : await llm.json(request, questionReviewSchema(ids, !!dialogue?.owner), 0);
    review.reviews = review.reviews.filter((r) => ids.includes(r.id));
    const extra = countIssues(reviewedTopics(direction, scene, review, shown, dialogue), scene, reference);
    checked.counted.push(...extra.counted);
    checked.dropped.push(...extra.dropped);
  }
  // 只有看过整场才可判断选择没写出来。长场的另一段可能已经写清，不凭局部片段改稿。
  const suggestion = order && decision && !checked.counted.length && scene === fullScene
    ? refusalSuggestion(order, scene, cast, decision) : undefined;
  return { ...checked, dropped: [...checked.dropped, ...mistakes], sections: s, lore, ...(suggestion ? { suggestion } : {}),
    performed: 'performed' in out ? TurnSchema.parse(out.performed) : undefined };
}

/**
 * 重写提示：先说要怎么改，再列具体问题。
 * - guide 是这几版查出叫错以后，各人该怎么叫（address.ts 的 callGuide）：这一版没叫错、但因为别的原因重写时也带上，免得改对的又改回去。
 * - earlier 是前几版查出、这一版没再查出（或者这一版没过代码检查、根本没查）的矛盾：规划没变，下一版很容易又写回去。
 * - 同一句叫错只列一次，称呼和各人怎么叫各有字数上限，后面的矛盾列表不会被挤掉。
 * - lore 是这几版和词条不符的地方（见 lore.ts 的 conflictNote）：点出是哪两个词，附上作者的写法。
 */
export function retryNoteFor(
  problems: string[], rep: RepetitionReport, copied: string, issues: Issue[] | undefined,
  o: { leaked?: boolean; guide?: string; earlier?: Issue[]; target?: number; lore?: string } = {},
): string {
  const { leaked = false, guide = '', earlier = [], target, lore = '' } = o;
  // 照抄的那段单独列出；已经包含在里面的重复片段不再重复列
  const snippets = rep.snippets.filter((s) => !copied.includes(s.replace(/…+$/, '')));
  const listed = (xs: Issue[]) => xs.map((i) => `正文“${clip(i.evidence, 30)}”——${clip(i.claim, 40)}`).join('；');
  const distinct = (xs: Issue[], key: (i: Issue) => string) => [...new Map(xs.map((i) => [key(i), i])).values()];
  const address = distinct(issues?.filter((i) => i.type === '称呼') ?? [], (i) => i.claim);
  const others = distinct(issues?.filter((i) => i.type !== '称呼') ?? [], (i) => `${i.fact}\u0000${i.evidence}`);
  const carried = distinct(earlier.filter((e) => !others.some((x) => x.evidence === e.evidence && x.fact === e.fact)), (i) => `${i.fact}\u0000${i.evidence}`);
  const CONTRA = '直接改情节和描写，不要在正文里解释，也不要提“资料”“前文”；计划里的情节点如果和前文或题材约定冲突，以前文和题材约定为准。';
  const carriedPart = carried.length ? `前几版出过的矛盾，这次也不要再写回去：${listed(carried)}。${others.length ? '' : CONTRA}` : '';
  let note: string;
  if (issues?.length) {
    // 后面还有矛盾要列时，称呼和各人怎么叫都只占一部分
    const rest = others.length || carried.length;
    note = '\n【上一版的问题】'
      // 称呼放前面：这类错提示词里写明了模型也照犯，要点名改哪一句
      + (address.length ? clip(`称呼不对，每个人说到自己的亲人要用自己的叫法（叙述和外人可以用主角的叫法）：${listed(address)}。`, rest ? 150 : 320) : '')
      + (guide ? clip(`${GUIDE_LEAD}${guide}。`, rest ? 100 : 200) : '')
      + (others.length ? `和前文有矛盾，这次重写时要避开，${CONTRA}矛盾的地方：${listed(others)}。` : '')
      + carriedPart
      // 这一版过了代码检查，词条的事是前几版的：提醒一句，免得改矛盾时又写回去
      + (lore ? clip(`前几版和词条不符，这次也不要再写回去：${lore}`, 140) : '');
  } else {
    const repeated = problems.some((p) => /重复|重合|照抄/.test(p));
    const short = problems.some((p) => /^只有 \d+ 字/.test(p));
    const cut = problems.includes('写到长度上限被截断');
    const offLore = problems.some((p) => p.startsWith('和词条冲突'));
    note = `\n【上一版的问题】${problems.join('；')}。`
      + (repeated || !(short || cut || offLore) ? '这次换一种写法，不要再出现这些句子。' : '')
      + lore
      + (short ? `这次把每个情节点都展开写${target ? `，篇幅要到 ${target} 字左右` : ''}。` : '')
      + (cut ? '这次控制篇幅，写到“结尾停在”的位置就收住。' : '')
      + (leaked ? '小说正文里不能出现悬念编号、场次编号、“前文”“资料”这类写作资料里的说法，也不要加括号解释，直接写成故事里发生的事。' : '')
      + (copied ? `照抄前文的是这一段：“${clip(copied, 60)}”，换成新的写法。` : '')
      + (snippets.length ? `重复的片段有：${snippets.map((s) => `“${s}”`).join('、')}。` : '')
      + (guide ? `${GUIDE_LEAD}${guide}。` : '')
      + carriedPart;
  }
  return clip(`${note}\n`, LIMITS.retryNote);
}

/** 只说一个人该怎么改，模型会让别人也跟着改：写明每个人各叫什么 */
const GUIDE_LEAD = '称呼各叫各的，不要跟着别人改：';

/** advanceHooks：规划说这一场要推进的悬念，固定放进去 */
export async function extract(
  book: Book, llm: Llm, state: State, sceneText: string, mem?: Memory, advanceHooks: string[] = [], slot?: ExtractionSlot,
  pendingScenes?: ReadonlyMap<number, string | null>,
): Promise<{ ex: Extract; sections: Sections; review: Admission }> {
  mem ??= await Memory.load(book, state);
  // 用这一场正文去找：正文里出现的人物必须在，被这一场回答了的老悬念也要能看到，才能标成已解决。
  // 规划要推进的悬念固定放进去：书长了、未解决的悬念多了以后，只靠检索常常找不回来，这一场回答了也标不成已解决
  const query = mem.query([{ text: sceneText, weight: 1 }]);
  const names = namesIn(state, sceneText);
  const s = new Sections(mem.language)
    .picked('characters', mem.characters, { max: LIMITS.characters, query, pinned: names, newestShare: 0.4 })
    // 已知的关系也给它看：没变的就不用再写，变了的才写
    .picked('relations', mem.relations, { max: LIMITS.relations, query, pinned: mem.relationPins(names) })
    .picked('hooks', mem.hooks, { max: LIMITS.hooks, query, pinned: advanceHooks, newestShare: 0.3 })
    .picked('closedHooks', mem.closedHooks, { max: LIMITS.closedHooks, query, pinned: advanceHooks, newestShare: 0.25 })
    .picked('entities', mem.entities, { max: LIMITS.entities, query, newestShare: 0.2 })
    .picked('priorChanges', mem.priorChanges, { max: LIMITS.priorChanges, query, newestShare: 0.35 })
    .picked('previousFacts', mem.previousFacts, { max: LIMITS.previousFacts, query, newestShare: 0.15 })
    .text('scene', sceneText, LIMITS.scene);
  const ex = await extractJson(book, llm, slot,
    { step: 'extract', prompt: fill(await loadPrompt(book, 'extract'), s.vars), temperature: 0.2, maxTokens: 2600 },
    ExtractResponse,
  );
  if (mem.language === 'en') {
    // Normalize only verbatim copies of rows the extractor actually saw. The
    // revised proposal still needs independent review and a grounded replacement.
    ex.facts = ex.facts.map((f) => recoverCopiedAction(state, f, sceneText, s.vars.previousFacts ?? ''));
  }
  if (ex.hookUpdates) ex.hookUpdates = ex.hookUpdates.map((u) => retractionReason(state, u));
  return { ex, sections: s, review: await reviewStory(book, llm, state, ex, sceneText, s, slot, pendingScenes) };
}

export const relationOptions = async (book: Book, cfg: Config) =>
  (cfg.relations ? { authored: authoredLines(await book.controlDoc('relations')) } : null);

/** 超长正文逐段核对。后一段可以引用前一段记下的人物，最后只登记一场。 */
export async function extractSceneState(
  book: Book, llm: Llm, before: State, text: string, index: number, source: 'generated' | 'imported',
  relations: Awaited<ReturnType<typeof relationOptions>>, mem?: Memory, advanceHooks: string[] = [],
  context: { revision?: string; replay?: boolean; pendingScenes?: ReadonlyMap<number, string | null> } = {},
) {
  const { revision = randomUUID(), replay = false, pendingScenes } = context;
  const parts: { ex: Extract; sections: Sections }[] = [];
  const summaries: string[] = [];
  const rejected: Rejected[] = [];
  const merged: MergeNote[] = [];
  const chunks = splitAtSentences(text.trim(), LIMITS.scene);
  const spans = narrativeSpans(text);
  const removedHook = matchRemovedHooks(before.removed, index);
  const changes: NonNullable<State['scenes'][number]['changes']> = [];
  const knowledgeChecks: Viewpoint[] = [];
  let offset = text.length - text.trimStart().length;
  let next = before;
  for (const [i, chunk] of chunks.entries()) {
    const part = await extract(book, llm, next, chunk, i === 0 ? mem : undefined, advanceHooks, { index, part: i, replay }, pendingScenes);
    const applied = applyExtract(next, part.ex, chunk, index, source, undefined, relations, removedHook, { offset, revision, spans, review: part.review });
    await reviewNarratedReasons(book, llm, applied.next, part.ex, part.review, { text: chunk, index, offset, revision, spans },
      { index, part: i, replay }, applied.rejected);
    offset += chunk.length;
    changes.push(...(applied.next.scenes.at(-1)!.changes ?? []));
    knowledgeChecks.push(...(applied.next.scenes.at(-1)!.knowledgeChecks ?? []));
    next = applied.next;
    parts.push(part);
    rejected.push(...applied.rejected);
    merged.push(...applied.merged);
    summaries.push(next.scenes.at(-1)!.summary);
    if (i < chunks.length - 1) next.scenes.pop();
  }
  const scene = next.scenes.at(-1)!;
  scene.chars = countChars(text);
  if (parts[0]?.sections.language === 'en') {
    scene.words = text.match(/[\p{Script=Latin}\p{N}]+(?:['’-][\p{Script=Latin}\p{N}]+)*/gu)?.length ?? 0;
  }
  scene.contentHash = sceneContentHash(text);
  if (changes.length) scene.changes = changes;
  if (knowledgeChecks.length) scene.knowledgeChecks = knowledgeChecks;
  if (parts.length > 1) {
    const share = Math.max(1, Math.floor(160 / parts.length) - 1);
    scene.summary = clip(summaries.map((s) => clipWhole(s, share)).join(' '), 160);
  }
  return { next, parts, rejected, merged };
}

async function saveRun(dir: string, files: Record<string, unknown>): Promise<void> {
  for (const [name, data] of Object.entries(files)) {
    await writeFile(join(dir, name), JSON.stringify(data, null, 2) + '\n', 'utf8');
  }
}

/**
 * 在原来的错误后面补一句交代（已经存到了哪里、怎么接着来）。
 * 原来的消息留在开头，是 LlmError 的还是 LlmError：别处按消息开头、按错误的种类判断的照样认得。
 */
function explained(e: unknown, more: string, moreEnglish: string, language: Language): Error {
  const original = errorText(e, 'zh');
  const originalEnglish = errorText(e, 'en');
  const message = diagnostic(`${original}${/[。！？!?]$/.test(original) ? '' : '。'}${more}`,
    `${originalEnglish}${/[.?!]$/.test(originalEnglish) ? '' : '.'} ${moreEnglish}`, language);
  // 不改原来那个错误的 message（有的错误的 message 是只读的），另包一层，原来的留在 cause 里
  const wrapped = e instanceof LlmError ? new LlmError(message) : new Error(message);
  // 原来的错误上另外带着的字段（比如网页用来定状态码的 status）也带过来
  const extra = e instanceof Error ? Object.fromEntries(Object.entries(e).filter(([k]) => !(k in wrapped))) : {};
  return Object.assign(wrapped, extra, { cause: e });
}

/**
 * 写一场时提取这一步出错：把选中的这一版正文和已经做完的调用存进 runs/<时间>-scene-NNNN-failed/，返回要抛出去的错误。
 * 不放进 scenes/（状态里没登记的场次文件会被当成中断留下的残留，下一次写作直接拒绝），也不放进 drafts/（那里只放作者自己的原稿）。
 * 留底写不下来就返回原来的错误：不能让它盖住真正的原因。
 */
async function withFailedScene(book: Book, index: number, text: string, calls: unknown, e: unknown): Promise<unknown> {
  let saved: string;
  try {
    const dir = await book.newRunDir(`scene-${String(index).padStart(4, '0')}-failed`);
    await writeFile(join(dir, 'scene.txt'), `${text.trim()}\n`, 'utf8');
    saved = relative(book.dir, join(dir, 'scene.txt'));
    // 调用记录是排查用的，写不下来不影响正文的留底
    await saveRun(dir, { 'calls.json': calls }).catch(() => {});
  } catch {
    return e;
  }
  // failedScene：留底在书里的位置（相对书的文件夹）。这里只说存在哪，不说怎么收下：那要看这一次是在做什么
  // （写下一场直接 keep 就行；重写时旧的一场已经放回去，要先撤回；评测里接着跑，不用收），由调用的一方交代，见 session.ts、cli.ts
  return Object.assign(explained(e, `选中的这一版正文存在 ${saved}（在书的文件夹里），书没有改动`,
    `The draft is saved in ${saved} inside the book folder. The manuscript is unchanged.`, await book.languageHint()), { failedScene: saved });
}

/** 提取出错时留底的那一版正文在书里的位置（withFailedScene 记在错误上的）；别的错没有 */
export function failedSceneOf(e: unknown): string | undefined {
  const at = (e as { failedScene?: unknown } | null)?.failedScene;
  return typeof at === 'string' ? at : undefined;
}

export interface NextOptions {
  /** 这一场的方向。辅助创作时是作者对这一次润色、扩写的要求 */
  direction?: string;
  sceneChars?: number;
  onEvent?: (e: PipelineEvent) => void;
  /** 辅助创作：不规划，照作者写的原稿润色，或者照作者写的框架扩写 */
  assist?: { mode: AssistMode; draft: string };
}

/** 原稿不能拿来润色或扩写的原因；能用就返回空串。 */
export function draftProblem(mode: AssistMode, draft: string, language: Language = 'zh'): string {
  const chars = countChars(draft);
  const what = mode === 'polish' ? '原稿' : '框架';
  const reason = !chars ? `没有收到${what}：要${ASSIST_NAME[mode]}的文字是空的。`
    : chars > LIMITS.draft ? `${what}有 ${chars} 字，超过 ${LIMITS.draft} 字。请分成几场再${ASSIST_NAME[mode]}。`
    : mode === 'polish' && chars < 50 ? `原稿只有 ${chars} 字，没什么可润色的。想让模型把它写开，用扩写。` : '';
  if (reason) return diagnostic(reason, englishNotice(reason), language);
  return '';
}

/**
 * 这一版和作者的原稿有多少字是一样的（标点和空白不算），按 diffText 对照出来的算：网页上“对照原稿”里没标颜色的字就是这些。
 * 润色：占这一版的比例（这一版里有多少字是原稿的）。扩写：占框架的比例（框架里的字用上了多少）。
 */
export function keptShare(mode: AssistMode, text: string, draft: string): number {
  const total = normalize(mode === 'polish' ? text : draft).length;
  if (!total) return 0;
  const same = diffText(draft, text).reduce((n, op) => n + (op.type === 'same' ? normalize(op.text).length : 0), 0);
  return same / total;
}

/**
 * 扩写写到框架的最后一点以后，又往下写了多少：返回多出来的那一段（去掉标点的），没有多写或者认不出来就返回空串。
 * 拿框架最后一行里的 4 个字去正文里找，找到的最靠后的地方算框架的结尾。
 * 真模型试过：框架停在许平的一句话上，扩写出来又加了 100 多字，写许平起身、开车走了。
 */
export function writtenPastEnd(draft: string, text: string): string {
  const lastLine = normalize(draft.trim().split('\n').at(-1) ?? '');
  const t = normalize(text);
  let end = -1;
  for (let i = 0; i + 4 <= lastLine.length; i++) {
    const at = t.lastIndexOf(lastLine.slice(i, i + 4));
    if (at >= 0) end = Math.max(end, at + 4);
  }
  return end < 0 ? '' : t.slice(end);
}
/** 框架结束以后最多再写多少字：收个尾的一两句话可以，再多就是替作者往下写了 */
const PAST_END_MAX = 100;

// 仅去掉行首编号。“3.14米”和“3、4个人”开头的数仍是正文。
const OUTLINE_NUMBER = /^[ \t\u3000]*(?:[（(][\d０-９一二三四五六七八九十百]+[)）]|[\d０-９]+[.．](?![\d０-９])|[\d０-９一二三四五六七八九十百]+(?:、(?![\d０-９])|[)）])|[①-⑳])/gm;

/** 作者在框架里用引号写好的话，包括带否定的短句 */
function quotedLines(draft: string): string[] {
  if (english(draft)) return [...quoteMarks(draft).matchAll(/[“"]([^”"\r\n]+)[”"]/g)].map((m) => m[1]!).filter((q) => /[a-z0-9]/i.test(q));
  const quotes = /“([^”\r\n]+)”|「([^」\r\n]+)」|『([^』\r\n]+)』|"([^"\r\n]+)"|(?<![a-z0-9])'([^'\r\n]+)'(?![a-z0-9])/gi;
  return [...draft.matchAll(quotes)].map((m) => (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5])!).filter((q) => normalize(q).length >= 6 || /没有|并未|不曾|从未|不是|没去|不许|不能|不去|不知/.test(q));
}

/** 仅当证据和它在这一版所在的分句都是作者原话，才把矛盾留给作者处理。 */
function authorEvidence(draft: string) {
  const clauses = (s: string) => s.split(/[，,。！？!?；;\r\n]+|[.](?=\s|$)/).map(normalize).filter(Boolean);
  const original = normalize(draft);
  const authored = new Set(clauses(draft));
  return (issue: Issue, text: string): boolean => {
    const output = normalize(text);
    if (output === original) return true;
    const evidence = normalize(issue.evidence);
    if (evidence.length < 4 || !original.includes(evidence) || !output.includes(evidence)) return false;
    const revised = clauses(text);
    return clauses(issue.evidence).every((part) => {
      const containing = revised.filter((clause) => clause.includes(part));
      return containing.length > 0 && containing.every((clause) => authored.has(clause));
    });
  };
}

/**
 * 辅助创作的代码把关：模型有没有动作者的内容。
 * 润色：篇幅不能差太多，不能大半是重写的，数字、日期和记下的人物不能多也不能少。
 * 扩写：要比框架长，框架里的数字、日期、人物和用引号写好的话都要写进去。
 * 阈值是按真模型的两次润色定的：一份有错别字、啰嗦的 354 字原稿，润色后是 336 字和 289 字，81% 和 86% 的字是原稿的。
 */
export function assistProblems(mode: AssistMode, draft: string, text: string, state: State, kept = keptShare(mode, text, draft)): string[] {
  const problems: string[] = [];
  const a = countChars(draft);
  const b = countChars(text);
  const inDraft = namesIn(state, draft);
  const inText = namesIn(state, text);
  const missing = inDraft.filter((n) => !inText.includes(n));
  if (mode === 'polish') {
    if (b < a * 0.7) problems.push(`比原稿少了 ${pct(1 - b / a)}（原稿 ${a} 字，这一版 ${b} 字）`);
    if (b > a * 1.4) problems.push(`比原稿多了 ${pct(b / a - 1)}（原稿 ${a} 字，这一版 ${b} 字）`);
    if (kept < 0.5) problems.push(`改动太大：这一版只有 ${pct(kept)} 的字是原稿的`);
    const changed = numbersNotIn(text, draft, { countQuantities: true });
    if (changed.length) problems.push(`有原稿里没有的数字或日期：${changed.slice(0, 4).join('、')}`);
    const dropped = numbersNotIn(draft, text, { countQuantities: true });
    if (dropped.length) problems.push(`少了原稿里的数字或日期：${dropped.slice(0, 4).join('、')}`);
    const swapped = !changed.length && !dropped.length && changedBinding(draft, text, inDraft);
    if (swapped) problems.push('数字和原稿对应不上：' + clip(swapped, 48));
    if (missing.length) problems.push(`少了原稿里的人物：${missing.join('、')}`);
    const extra = inText.filter((n) => !inDraft.includes(n));
    if (extra.length) problems.push(`多了原稿里没有的人物：${extra.join('、')}`);
  } else {
    if (b < a * 1.2) problems.push(`没有写开（框架 ${a} 字，这一版 ${b} 字）`);
    const outline = draft.replace(OUTLINE_NUMBER, '');
    const dropped = numbersNotIn(outline, text, { countQuantities: true });
    if (dropped.length) problems.push(`框架里的数字或日期没写进去：${dropped.slice(0, 4).join('、')}`);
    if (missing.length) problems.push(`框架里的人物没写进去：${missing.join('、')}`);
    // 真模型扩写时把作者写好的一句问话换成了别的话：只容许排版空白不同，否定词不能模糊匹配
    const rendered = text.replace(/\s/gu, '');
    const unused = quotedLines(draft).filter((q) => !rendered.includes(q.replace(/\s/gu, '')));
    if (unused.length) problems.push(`框架里写好的话没用上：${unused.slice(0, 3).map((q) => `“${clip(q, 30)}”`).join('、')}`);
    // 写好的话没用上时，框架的结尾认不准，不再报多写
    const past = unused.length ? '' : writtenPastEnd(draft, text);
    if (past.length > PAST_END_MAX) problems.push(`框架的最后一点之后又写了 ${past.length} 字（从“${clip(past, 16)}”起）`);
  }
  return problems;
}

/** 辅助创作没过检查、自动再来一版时附带的话：说清上一版哪里动了作者的内容。 */
export function assistRetryNote(
  mode: AssistMode, problems: string[], added: Issue[],
  o: { copied?: string; leaked?: boolean; lore?: string } = {},
): string {
  const what = mode === 'polish' ? '原稿' : '框架';
  const note = `\n【上一版的问题】${problems.join('；')}。`
    + (mode === 'polish'
      ? '这一次只改文字：原稿里的人物、数字、日期和发生的事，一处都不要少、不要添、不要换。'
      : '这一次照框架写：框架里的每一点、每个人物、每个数字和日期都要写到，框架里用引号写好的话一个字不改地用上；写开，但不要加框架里没有的情节，框架停在哪里，这一场就停在哪里。')
    + (added.length ? `这几处是上一版自己加出来的，和前文对不上，${what}里没有，这次不要写：${added.map((i) => `“${clip(i.evidence, 30)}”——${clip(i.claim, 40)}`).join('；')}。` : '')
    + (o.lore ?? '')
    + (o.leaked ? '正文里不能出现悬念编号、场次编号、“前文”“资料”“原稿”“框架”这类说法，也不要加括号解释。' : '')
    + (o.copied ? `照抄前文的是这一段：“${clip(o.copied, 60)}”，${what}里没有这一段，不要写。` : '');
  return clip(`${note}\n`, LIMITS.retryNote);
}

/** 空书上什么都没交代就要写第一场：没有写，message 是要告诉作者的话。终端和网页拿它当提醒显示，不当成出错 */
export class NothingToStartFrom extends Error {}

/**
 * 写第一场之前：这本书还没有正文，作者意图和当前重点都没写，这一场也没给方向的话，返回要告诉作者的话；其它情况返回空串。
 * 这种时候模型只能自己随便开一个故事。真模型试过一次：空书直接 nh next，写出来的是一个人在没有窗户的库房里醒来、怀表倒着走。
 * 题材约定不算交代：它只说不能出现什么，没说写什么。
 * @param scenes 写这一场之前书里有几场；重写最后一场时传撤回以后剩下的场数
 */
export async function blankStart(book: Book, scenes: number, direction: string | undefined, rewriting = false): Promise<string> {
  if (scenes > 0 || direction?.trim()) return '';
  if (await book.controlDoc('intent') || await book.controlDoc('focus')) return '';
  const reason = (rewriting
    ? '要重写的是全书的第一场，作者意图和当前重点都没写，原来和这一次也都没给方向：模型只能自己随便再开一个故事，所以没有重写，第 1 场没有动。\n给这一场一个方向再重写，'
    : '这本书还没有正文，作者意图和当前重点都没写，这一场也没给方向：模型只能自己随便开一个故事，所以没有写。\n给第一场一个方向，')
    + '或者先写几句作者意图（intent.md，网页右边的“意图与重点”）。想让模型自己定，就把这句话当方向，比如“你自己开个头”。';
  return diagnostic(reason, englishNotice(reason), await book.languageHint());
}

/** 续写一场。成功后正文和状态一起保存；中途失败不会改动书。 */
export async function writeNextScene(book: Book, llm: Llm, opts: NextOptions = {}): Promise<SceneReport> {
  return book.withWriteLock((locked) => writeNextSceneLocked(locked, llm, opts));
}

interface DraftPreview {
  text: string;
  warnings: string[];
}

/** One pass through the regular writing context and local checks. No new
 * genre notes, retries, extraction, manuscript changes or run logs. */
export async function previewAssist(book: Book, llm: Llm, assist: NonNullable<NextOptions['assist']>, direction = '',
  onEvent?: (e: PipelineEvent) => void): Promise<DraftPreview> {
  return book.withWriteLock(locked => writeNextSceneLocked(locked, llm,
    { assist, direction, ...(onEvent ? { onEvent } : {}) }, true));
}

async function writeNextSceneLocked(book: Book, llm: Llm, opts: NextOptions): Promise<SceneReport>;
async function writeNextSceneLocked(book: Book, llm: Llm, opts: NextOptions, preview: true): Promise<DraftPreview>;
async function writeNextSceneLocked(book: Book, llm: Llm, opts: NextOptions, preview = false): Promise<SceneReport | DraftPreview> {
  const t0 = performance.now();
  const emit = opts.onEvent ?? (() => {});
  const cfg = await book.config();
  const language = cfg.language ?? 'zh';
  const step = stage(emit, language);
  const state = await book.state();
  const orphans = await book.orphanScenes(state);
  if (orphans.length) throw new Error(diagnostic(`scenes/ 里有上次中断留下的文件：${orphans.join('、')}。确认没用后删掉再继续。`,
    `Check leftover files in scenes/ before continuing. Move any drafts you want to keep to a safe location first. Files — ${orphans.join(', ')}`, language));
  // 控制文档不是 UTF-8 的话，下面读进提示词的是乱码：先停下
  await book.assertControlDocsReadable();
  const assist = opts.assist ? { mode: opts.assist.mode, draft: opts.assist.mode === 'polish' ? (preview ? opts.assist.draft : opts.assist.draft.trimEnd()) : singleSpaced(opts.assist.draft) } : undefined;
  if (assist) {
    const smallEdit = preview && assist.mode === 'polish' && countChars(assist.draft) > 0 && countChars(assist.draft) < 50;
    const bad = smallEdit ? '' : draftProblem(assist.mode, assist.draft, language);
    if (bad) throw new Error(bad);
  }
  const selection = assist?.mode === 'polish' ? locateEdit(assist.draft, opts.direction ?? '', language) : undefined;
  // 作者交了自己写的稿子，就不算“什么都没交代”
  const blank = assist ? '' : await blankStart(book, state.scenes.length, opts.direction);
  if (blank) throw new NothingToStartFrom(blank);
  const index = (state.scenes.at(-1)?.index ?? 0) + 1;
  const en = cfg.language === 'en';
  const draftChars = assist ? countChars(assist.draft) : 0;
  // 润色：篇幅跟着原稿。扩写：框架本身就不短的话，至少写到框架的一倍半
  const target = assist?.mode === 'polish' ? draftChars
    : Math.max(opts.sceneChars ?? cfg.sceneChars, Math.ceil((draftChars * 1.5) / 50) * 50);
  const firstCall = llm.calls.length;
  const recent = await book.recentText(state, LIMITS.recent * 2);
  const previousForRepetition = await book.recentText(state, 8000);
  const rejected: Rejected[] = [];
  const recentUsed = Math.min(cfg.recentChars, LIMITS.recent);
  const openingClip = clip(await openingText(book, state), LIMITS.opening);
  // 已经在【最近的原文】和开头片段里的段落不再当成“较早的原文”找回来。按内容跳过，不按场次：
  // 最近的原文常常只截到某一场的中间，那一场的前半截既不在最近的原文里，也得能找回来
  const mem = await Memory.load(book, state, { passages: true, skipText: [openingClip, tailParagraphs(recent, recentUsed)] });
  if (!preview) await ensureGenre(book, llm, state, emit);
  /** 一致性检查用的：检查的提示词里没有最近的原文，最近几场的段落也要能找到。第一次检查时才读 */
  let checkMem: Memory | undefined;
  const direction = opts.direction?.trim() ?? '';
  // 规划看到的、存下来的（重写时沿用的）都是这一份
  const usedDirection = clipWhole(direction, LIMITS.direction);
  if (assist && direction.length > LIMITS.direction) {
    step(`对这一次${ASSIST_NAME[assist.mode]}的要求有 ${direction.length} 字，超过 ${LIMITS.direction} 字：只用前 ${usedDirection.length} 字（到“${usedDirection.slice(-12)}”为止）`);
  } else if (direction.length > LIMITS.direction) {
    step(`本次方向有 ${direction.length} 字，超过 ${LIMITS.direction} 字：规划只看得到前 ${usedDirection.length} 字（到“${usedDirection.slice(-12)}”为止），后面的规划看不到，只用来找前文资料；重写时也只沿用这一部分。要紧的话放在前面；要一直记住的，写进作者意图或当前重点`);
  }
  // 已经做到的当前重点不再拿去找旧资料，免得把解释过的事又翻出来
  const focusDoc = focusForPrompt(await book.controlDoc('focus'), state).query;
  const recentTail = tailParagraphs(recent, 600);

  // 1. 规划：按方向、当前重点和最近原文的结尾去找旧内容（包括较早场次的原文）；另外放几条最早的未解决悬念
  step(!assist ? `规划第 ${index} 场`
      : assist.mode === 'polish' ? `润色第 ${index} 场：原稿 ${draftChars} 字`
        : `扩写第 ${index} 场：框架 ${draftChars} 字，写到约 ${target} 字`);
  // 词条：作者在 lore.md 里写定的专业词、自造词和情境的写法。提到了才放进提示词
  const lore = parseLore(await book.controlDoc('lore'));
  if (lore.problems.length) step(`词条里有 ${lore.problems.length} 处没用上：${lore.problems[0]}${lore.problems.length > 1 ? ' 等' : ''}（在 lore.md 或网页右边“意图与重点”里的“词条”一栏改）`);
  // 作者自己在方向或当前重点里把两个词写在一起的（“陆衡想把老丛水仙挪进湿仓，沈知秋不同意”），是作者要的情节：这一场不按这一条查
  // 辅助创作时，作者在原稿里自己写在同一段的也一样
  // 方向里的换行换成逗号：分几行写的方向，每一行是一个分句，禁令和它禁的那件事常常不在同一行（换成空格会粘成一句）。
  // 原稿单独传：那是小说正文，里面的“不要”“不能”是人物的话，不当成作者的禁令
  // 扩写的框架不全是正文：要点里有写给模型的话（“注意：老丛水仙不能进湿仓，这一点不要写错”），这种禁令和写在要求里的一样算数。
  // 所以框架另外按行当成方向再看一遍（一行一句，不和别的行连起来）：带否定词又点到这两个词的那一行把这一对重新变成要查的，
  // 别的搭配照旧按段放行。框架里用引号写好的话（quotedLines）是正文，要一字不改地用上，先拿掉，不当成禁令
  const outline = assist?.mode === 'expand' ? quotedLines(assist.draft).reduce((text, q) => text.split(q).join(''), assist.draft) : '';
  const allowedPairs = requestedLorePairs(lore.entries, `${usedDirection.replace(/\s*\n\s*/g, '，')}\n${focusDoc}${outline ? `\n${outline}` : ''}`, assist?.draft);
  if (allowedPairs.length) step(`${assist ? '原稿、要求' : '方向'}或当前重点里把${conflictSummary(allowedPairs)}写在了一起：这一场不查这几处词条冲突`,
    `The author used these terms together. Skipping their glossary exclusions for this scene — ${englishConflicts(allowedPairs)}.`);
  const offLore = (text: string) => loreConflicts(lore.entries, text).filter((c) => !allowedPairs.some((a) => a.name === c.name && a.term === c.term));
  const threads = threadFocus(state, focusDoc, usedDirection);
  const limit = !assist && questionLimit(usedDirection);
  const order = !assist && refusal(usedDirection, state.characters.flatMap(formsOf));
  const topic = limit ? '\n作者限定“' + limit + '”。即使对方提到旁人或别的事，也不要顺着追问。'
    + '每个问题都得能单凭指定时段的这件事作答。限定一份材料时，从同一页的两处记载里找矛盾，不另造单据，不追问经手人的经历或事后手续。'
    + '指定用问句收尾时，先让对方说出引起质疑的那处细节。' : '';
  const decision = order ? '\n作者要求“' + order.line + '”。让' + order.actor + '亲口拒绝或用动作拒绝，维持到场末。只说有难处不够。可凭记忆回应，不能松口或实际照办。' : '';
  const phone = !assist && keepLine.test(usedDirection)
    ? '\n停笔时电话仍接通，留在对话里，不写忙音或断线。听不到、看不见的事须先有人告知。只在一端看得到的细节可由在场者发现，交给旁白点明。' : '';
  const scope = clip(en ? [
    phone ? 'Keep the call connected. A listener cannot see events at the other end.' : '',
    order ? order.actor + ' must refuse and must not comply later.' : '',
    limit ? 'Ask only questions answerable from the specified topic and time. Do not pursue side issues.' : '',
  ].filter(Boolean).join('\n') : phone + decision + topic, LIMITS.scope);
  const planTemplate = await loadPrompt(book, 'plan');
  const hasSuggestions = planTemplate.includes('{{threadsToAdvance}}');
  // 简短的轮换建议有自己的位置，无需再挤掉相关的悬念。部分答案和推翻记录仍须连同问题一起读。
  const withHistory = threads.older.filter((h) =>
    h.events?.length || h.text.length > 120 || !hasSuggestions);
  const selectedFacts = await selectFacts(book, cfg, mem, usedDirection || (assist ? assist.draft : focusDoc), llm,
    (text) => step('辅助检索没有拿到可用结果，沿用原文检索。', englishNotice(text)));
  if (selectedFacts.length) step('按作者要求补选了 ' + selectedFacts.length + ' 条已有记录。');
  const planSections = await baseSections(book, state, cfg, recent, mem, {
    query: mem.query([{ text: direction, weight: 3 }, { text: focusDoc, weight: 1 }, { text: recentTail, weight: 1 }]),
    chars: namesIn(state, direction, focusDoc, recentTail),
    hooks: [...threads.priority, ...withHistory].map((h) => h.id),
    oldestHooks: 3,
    facts: selectedFacts,
    // 规划也要看得到较早的原文：人物的来历、物件的细节常常只在原文里（没被记成事实），
    // 规划看不到就自己编一个，写作再照着规划写错（评测里“许平是爷爷教语文时的学生”9 本书都写错了）
    passageDirection: usedDirection,
  });
  // 方向、当前重点、最近原文的结尾里提到的词条优先，其次是规划提示词里别的地方提到的：
  // 规划常常自己把前文、事实里的专业词拿来安排情节，只按方向找的话多数词条它看不到
  const suggestions = threads.older.map((h) => ({ id: h.id, line: (en ? 'Consider advancing ' : '可考虑推进 ') + h.id + (en ? ': ' : '：') + clip(h.text, 120) }));
  planSections.list('threadsToAdvance', [
    ...threads.priority.map((h) => (threads.held.has(h.id) ? (en ? 'Hold ' : '暂不揭晓 ') : (en ? 'Author priority ' : '作者提到 ')) + h.id + (en ? ': ' : '：') + h.text),
    ...suggestions.map((s) => s.line),
  ], LIMITS.threadsToAdvance);
  const planSources = [direction, focusDoc, recentTail, Object.values(planSections.vars).join('\n')];
  const planLore = loreInto(planSections, lore.entries, planSources);
  // 辅助创作不规划：写什么作者已经定了。下面照常走，只是这份“规划”不是模型写的
  const assistPlan: Plan | undefined = assist && {
    goal: en ? (assist.mode === 'polish' ? 'Polish the draft' : 'Expand the outline') : assist.mode === 'polish' ? '润色作者写的这一场' : '把作者写的框架扩写成一场',
    beats: [en ? 'Follow the draft.' : assist.mode === 'polish' ? '照原稿' : '照框架'],
    characters: namesIn(state, assist.draft), newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '',
  };
  const callPlan = (step: string, planNote: string) => (assistPlan ? Promise.resolve(assistPlan) : llm.json(
    {
      step,
      prompt: fill(planTemplate, {
        ...planSections.vars, direction: usedDirection || (en ? 'Follow the intent and the manuscript so far.' : state.scenes.length ? '根据前文合理发挥。' : '按作者意图开篇。'), scope, sceneChars: String(target), planNote,
      }),
      temperature: 0.7,
      maxTokens: 1200,
    },
    PlanResponse,
  ));
  let rawPlan = await callPlan('plan', '');
  // 自定义模板可能没有这个段落，作者指定的重点也可能占满它。只有发给规划模型的建议才算轮到。
  const planPrompt = llm.calls.slice(firstCall).find((c) => c.step === 'plan')?.prompt;
  const suggested = suggestions.flatMap(({ line, id }) => {
    const sent = hasSuggestions ? line : mem.hooks.items.find((h) => h.key === id)?.line;
    return sent && planPrompt?.includes(sent) ? [id] : [];
  });
  let { plan, rejected: planRejected } = sanitizePlan(rawPlan, state);
  const planBody = (p: Plan) => [p.goal, ...p.beats, ...Object.values(p.turn ?? {}), p.ending].join('\n');
  // 规划和词条冲突：带着那条词条重新规划一次。写作是照着规划写的，规划错了再靠重写改回来要贵得多。
  // mustAvoid 不查：那里写的本来就是不能出现的内容
  const firstPlanConflicts = offLore(planBody(plan));
  let planConflicts = firstPlanConflicts;
  let replanLore: LoreSection | undefined;
  if (planConflicts.length) {
    step(`规划和词条冲突（${conflictSummary(planConflicts)}写在了一起），带着词条重新规划一次`,
      'Replanning to separate glossary terms — ' + englishConflicts(planConflicts));
    // 冲突的那几条词条放在最前面，然后是第一版规划提到的：它自己引入的专业词，第一次规划时可能没给它看对应的词条
    replanLore = loreInto(planSections, lore.entries, [planConflicts.map((c) => c.trigger).join('\n'), planBody(plan), ...planSources], true);
    try {
      const raw2 = await callPlan('plan-2', en
        ? clip('Replan using the glossary. Keep these terms in separate paragraphs: ' + planConflicts.map((c) => c.name + ' / ' + c.term).join(', '), LIMITS.planNote)
        : `\n【上一版规划的问题】${conflictNote(lore.entries, planConflicts, 240)}。重新规划这一场，按词条的写法安排。\n`);
      const second = sanitizePlan(raw2, state);
      const left = offLore(planBody(second.plan));
      // 第二版冲突反而更多的话，还用第一版
      if (left.length <= planConflicts.length) {
        rawPlan = raw2;
        plan = second.plan;
        planRejected = second.rejected;
        planConflicts = left;
      }
      if (planConflicts.length) step(`重新规划以后还有和词条冲突的地方（${conflictSummary(planConflicts)}），写作时带着词条，写出来再查`,
        'The revised plan still conflicts with the glossary. Checking the draft for ' + englishConflicts(planConflicts));
    } catch (e) {
      // 重新规划只是多一道把关：拿不到合法结果就用第一版，不让这一场作废
      if (!(e instanceof LlmError)) throw e;
      step(`重新规划没有拿到合法的结果，沿用第一版规划（${errorText(e, 'zh')}）`, `Keeping the first plan. Replanning failed (${errorText(e, 'en')}).`);
    }
  }
  planRejected.forEach((item) => { rejected.push(item); emit({ type: 'rejected', item }); });
  if (!assist) step(`目标：${plan.goal}`);

  // 2. 写作，代码查重，不合格就带着问题重写，最后选最好的一版
  // 写作：按规划去找，计划里的人物和要推进的悬念必须在
  // 辅助创作：按作者的原稿去找前文资料
  const authorOutline = assist?.mode === 'expand' ? assist.draft : '';
  const beats = callBeats(authorOutline, usedDirection, language);
  const checkDirection = authorOutline ? outlineDirection(usedDirection, authorOutline, language) : usedDirection;
  const planText = assist ? assist.draft : planBody(plan);
  const hookTexts = state.hooks.filter((h) => plan.advanceHooks.includes(h.id)).map((h) => h.text).join('\n');
  const writeSections = await baseSections(book, state, cfg, recent, mem, {
    query: mem.query([
      { text: planText, weight: 2 }, { text: direction, weight: 2 }, { text: hookTexts, weight: 2 },
      { text: plan.characters.join('\n'), weight: 3 }, { text: recentTail, weight: 1 },
    ]),
    chars: plan.characters,
    // 计划里提到的人（“她想起死去的父亲”）也算：不在场的人常常被提起
    relChars: [...new Set([...plan.characters, ...namesIn(state, planText)])],
    hooks: plan.advanceHooks,
    facts: selectedFacts,
    passageDirection: usedDirection,
  });
  // 词条：计划里提到的优先，其次是方向和最近原文的结尾，最后是写作提示词里别的地方提到的
  const writeLore = loreInto(writeSections, lore.entries, [
    [planText, ...plan.mustAvoid].join('\n'), direction, recentTail, Object.values(writeSections.vars).join('\n'),
  ]);
  if (writeLore.used.length) {
    step(`用到的词条：${writeLore.used.map((h) => h.name).join('、')}${writeLore.cut.length ? `（放不下、没用上：${writeLore.cut.map((h) => h.name).join('、')}）` : ''}`,
      'Glossary entries — ' + writeLore.used.map((h) => h.name).join(', ')
      + (writeLore.cut.length ? '. Omitted for length — ' + writeLore.cut.map((h) => h.name).join(', ') : ''));
  }
  const found = writeSections.recovered();
  if (Object.keys(found).length) {
    const NAMES: Record<string, string> = { perspectives: '人物认知', outcomes: '剧情变化', characters: '人物', hooks: '悬念', facts: '事实', summaries: '摘要', passages: '原文' };
    step(`从前文找回：${Object.entries(found).map(([k, n]) => `${NAMES[k] ?? k} ${n} 条`).join('、')}`);
  }
  const voice = await book.controlDoc('style');
  if (voice) writeSections.text('style', voice, LIMITS.style);
  const writeStep = assist?.mode ?? 'write';
  const writeTemplate = await loadPrompt(book, writeStep);
  const assistVars: Record<string, string> = assist ? {
    draft: assist.draft, draftChars: String(draftChars),
    requiredBeats: clip(beats.map(b => b.instruction).join('\n'), LIMITS.requiredBeats),
    note: en ? usedDirection : usedDirection ? `\n【作者对这一次${ASSIST_NAME[assist.mode]}的要求】\n${usedDirection}\n` : '',
  } : {};
  /** 作者原稿里就有的句子：查出来和前文对不上，也不让模型改，只告诉作者 */
  const fromAuthor = assist ? authorEvidence(assist.draft) : () => false;
  const planVars = {
    direction: usedDirection || (en ? 'Follow the plan.' : '（按计划写）'),
    turn: plan.turn ? turnText(plan.turn, en) : (en ? '(none)' : '（按情节需要）'),
    goal: plan.goal,
    beats: plan.beats.map((b, i) => `${i + 1}. ${b}`).join('\n'),
    planCharacters: clip([...plan.characters, plan.newCharacter.trim()].filter(Boolean).join(en ? ', ' : '、') || (en ? '(as needed)' : '（按情节需要）'), 160),
    ending: plan.ending,
    held: state.hooks.filter((h) => threads.held.has(h.id)).slice(0, 4).map((h) => (en ? '\nKeep unresolved: ' : '\n暂不揭晓：') + clip(h.text, 84)).join(''),
    mustAvoid: plan.mustAvoid.map((m) => '- ' + m).join('\n') || (en ? '(none)' : '（无）'),
    sceneChars: String(target),
  };
  // 称呼检查：家谱按写这一场之前的人物关系建，每一版都用同一份
  const addrInfo = cfg.addressCheck && cfg.relations ? buildFamily(state, authoredLines(await book.controlDoc('relations'))) : undefined;
  const speakersTemplate = addrInfo ? await loadPrompt(book, 'speakers') : '';
  const addressRuns: (AddressResult & { attempt: number })[] = [];
  /** 这一场前几版查出的叫错，重写提示里的“各人该怎么叫”按它们写 */
  const addrFindings: AddressFinding[] = [];
  const expectedTurn = plan.turn && Object.values(plan.turn).some(Boolean) ? plan.turn : undefined;
  const turnRecords = new Map<number, ReturnType<typeof performedTurns>>();
  const attempts: (AttemptInfo & { text: string; score: number; checked: boolean; unusable: string; blocked: string[] })[] = [];
  const checks: { attempt: number; counted: Issue[]; dropped: Check[]; error?: string }[] = [];
  let checkTrace: Sections['trace'] | undefined;
  /** 每次一致性检查给它看了哪些词条 */
  const checkLore: { attempt: number; used: LoreSection['used']; cut: LoreSection['cut'] }[] = [];
  /** 每一版和词条冲突的地方、照抄词条的那一段 */
  const loreRuns: { attempt: number; conflicts: LoreConflict[]; copied: string }[] = [];
  /** 这一场各版出过的词条冲突，重写提示里一直带着 */
  const loreSeen: LoreConflict[] = [];
  const speakers = plan.newCharacter.trim() ? [...plan.characters, plan.newCharacter] : plan.characters;
  const cast = state.characters.flatMap((c) => [c.name, ...(c.aliases ?? [])]);
  const named = [...new Set([...cast, ...directionCast(state, usedDirection, speakers).flat()])];
  /** 查称呼、做一致性检查。查出的问题和要加的分返回给调用的地方 */
  const deepCheck = async (attempt: number, text: string): Promise<{ issues?: Issue[]; problems: string[]; penalty: number; suggestion?: Violation }> => {
    let issues: Issue[] | undefined;
    let suggestion: Violation | undefined;
    let addr: AddressResult | undefined;
    const problems: string[] = [];
    let penalty = 0;
    if (addrInfo) {
      addr = await addressCheck(llm, speakersTemplate, state, addrInfo, text, namesIn(state, text), `speakers-${attempt}`);
      addressRuns.push({ attempt, ...addr });
      addrFindings.push(...addr.findings);
      if (addr.error) step(`标说话人没有拿到合法的结果，这一版没查称呼（${errorText(addr.error, 'zh')}）`,
        `Could not verify speakers for this draft (${errorText(addr.error, 'en')}).`);
      else if (addr.candidates.length) {
        step(`查称呼：${addr.candidates.length} 句对话可能叫错，${addr.issues.length ? `叫错 ${addr.issues.length} 处：${addr.issues.map((i) => i.claim).join('；')}` : '都没叫错'}`,
          `Checked forms of address in ${addr.candidates.length} lines. ${addr.issues.length ? addr.issues.map((i) => i.claim).join(' ') : 'No errors found.'}`);
      }
    }
    if (cfg.consistencyCheck) {
      step('检查和前文有没有矛盾');
      try {
        checkMem ??= await Memory.load(book, state, { passages: true, skipText: openingClip });
        // Scope and style requests are checked on the selected span. A
        // continuity reviewer should not reject unchanged prose elsewhere.
        const chk = await checkScene(book, llm, state, text, `check-${attempt}`, speakers, checkMem, planText, selection ? '' : checkDirection, expectedTurn, authorOutline);
        if (!assist && chk.suggestion && !chk.errors.length && !addr?.issues.length) {
          suggestion = chk.suggestion;
          problems.push(suggestion.reason);
          penalty += 0.35;
          step('修订建议：' + suggestion.reason);
        }
        const performed = chk.parts.flatMap((p) => p.performed ? [p.performed] : []);
        if (expectedTurn && performed.length && !chk.errors.length) {
          const anchored = performedTurns({ index, text, offset: 0, revision: '' }, expectedTurn, performed, [...cast, plan.newCharacter],
            state.characters.map(formsOf));
          turnRecords.set(attempt, anchored);
          for (const k of ['choice', 'cost', 'result'] as const) {
            if (expectedTurn[k] && !anchored.some((p) => p.field === k)) penalty += 0.15;
          }
        }
        checkTrace = chk.parts.flatMap((p) => p.sections.trace);
        for (const { lore } of chk.parts) checkLore.push({ attempt, used: lore.used, cut: lore.cut });
        const error = chk.errors.map((s) => diagnosticText(s, language)).join(en ? ' / ' : '；');
        issues = error && !chk.counted.length ? undefined : chk.counted;
        checks.push({ attempt, counted: chk.counted, dropped: chk.dropped, ...(error ? { error } : {}) });
        if (error) step('这一版的部分正文没有完成一致性检查：' + chk.errors.map((s) => diagnosticText(s, 'zh')).join('；'),
          'Continuity check incomplete — ' + chk.errors.map((s) => diagnosticText(s, 'en')).join(' / '));
        if (issues) emit({ type: 'check', attempt, issues, dropped: chk.dropped.length });
        const added = chk.counted.filter((i) => !fromAuthor(i, text));
        if (added.length < chk.counted.length) step(`有 ${chk.counted.length - added.length} 处可能的矛盾是原稿里就有的句子，照原稿留着，没有让模型改`,
          `Preserved passages from the original draft with ${chk.counted.length - added.length} possible inconsistencies.`);
        if (added.length) {
          problems.push(`和前文矛盾 ${added.length} 处`);
          penalty += 0.5 * added.length;
        }
      } catch (e) {
        // 检查只是把关，拿不到合法结果不该让已经写好的这一版作废：记下来，这一版当作没检查
        if (!(e instanceof LlmError)) throw e;
        checks.push({ attempt, counted: [], dropped: [], error: errorText(e, language) });
        step(`一致性检查没有拿到合法的结果，这一版没检查（${errorText(e, 'zh')}）`,
          `Continuity check skipped for this draft (${errorText(e, 'en')}).`);
      }
    }
    if (addr?.issues.length) {
      issues = [...addr.issues, ...(issues ?? [])];
      const added = addr.issues.filter((i) => !fromAuthor(i, text));
      if (added.length) {
        problems.push(`称呼不对 ${added.length} 处`);
        penalty += 0.5 * added.length;
      }
    }
    return { issues, problems, penalty, suggestion };
  };
  let retryNote = '';
  let repair: ReturnType<typeof paragraphToRepair>;
  const triedRepairs = new Set<string>();
  const namesInContext = [usedDirection, planText, plan.newCharacter, ...Object.values(writeSections.vars)].join('\n');
  const authorConflicts = (issues: Issue[] | undefined, text: string) => (issues ?? []).filter((i) =>
    !fromAuthor(i, text) && i.type === '矛盾' && i.fact.trim().length >= 4 &&
    ((!selection && checkDirection.includes(i.fact.trim())) || authorOutline.includes(i.fact.trim())) && text.includes(i.evidence.trim())
  );
  /** 前几版查出的矛盾（不含称呼） */
  const earlierIssues: Issue[] = [];
  // 查重和照抄：除了最近的 8000 字，写作提示词里给模型看过的开头片段和较早场次的原文也算，
  // 书长了以后它们早就不在最近 8000 字里，整段照抄也查不出
  const shown = [writeSections.vars.opening, writeSections.vars.passages].filter((x) => x && x !== '（暂无）' && x !== '(none)');
  const repSource = [previousForRepetition, ...shown].join('\n');
  const ownRep = assist ? repetition(assist.draft, repSource) : undefined;
  // 辅助创作：原稿里本来就有的写法（“资料上说”、括号里的旁白、“第3场比赛”）是作者自己的句子，不算模型漏了写作资料。
  // 每种说法原稿里有几处，这一版里就放过几处，多出来的才算模型的；不然忠实的润色每一版都不过，重写提示还会让模型把作者的句子改掉
  // 扩写的框架是给模型的交代，不是正文：里面“（此处细写雨夜的气氛）”这样的括号说明、提示词的段落名、写作工具的说法不该进正文，
  // 模型原样留着或者自己另写一句，都照查，一处也不放过。框架里的“第3场比赛”“资料上说”是要写进正文的内容，照旧放过
  const ownLeaks = (assist ? leakedNotes(assist.draft) : [])
    .filter((o) => assist?.mode !== 'expand' || !['括号里的说明', '提示词的段落名', '写作工具的说法'].includes(o.kind));
  const modelLeaks = (text: string) => {
    const own = [...ownLeaks];
    const forgiven = (same: (o: (typeof own)[number]) => boolean) => {
      const i = own.findIndex(same);
      if (i >= 0) own.splice(i, 1);
      return i >= 0;
    };
    // 先认原封不动留着的那几处；再认命中的那几个字一样的（润色动了旁边的字，“资料上说”这几个字通常没动）；
    // 剩下的才按种类一处抵一处。这样算作多出来的是模型写的那一处，不会把作者的句子指给作者去改
    return leakedNotes(text)
      .filter((l) => !forgiven((o) => o.kind === l.kind && o.snippet === l.snippet))
      .filter((l) => !forgiven((o) => o.kind === l.kind && o.match === l.match))
      .filter((l) => !forgiven((o) => o.kind === l.kind));
  };
  for (let attempt = 1; attempt <= 1 + cfg.maxRetries; attempt++) {
    const doing = assist ? ASSIST_NAME[assist.mode] : '写作';
    step(attempt === 1 ? doing : assist ? `重新${doing}（第 ${attempt} 版）` : `重写（第 ${attempt} 版）`);
    emit({ type: 'draft', attempt });
    const generate = () => llm.call({
      step: `${writeStep}-${attempt}`,
      prompt: fill(writeTemplate, { ...writeSections.vars, ...planVars, ...assistVars, retryNote,
        scope: limit && earlierIssues.some((issue) => issue.fact.includes(limit))
          ? clip(scope + (en ? '\nRemove the off-topic question and its setup.' : '上稿追问越界。跳过计划中引向别的事情的情节点，连同引出它的铺垫一起改。'), LIMITS.scope) : scope }),
      maxTokens: Math.ceil((target / CHARS_PER_TOKEN) * 2) + 300,
      onDelta: (d) => emit({ type: 'delta', text: d }),
    });
    let rec: Pick<Awaited<ReturnType<typeof generate>>, 'output' | 'stopReason'> | undefined;
    if (selection && assist) {
      const output = await editSelection(book, llm, assist.draft, selection, usedDirection, language, `polish-part-${attempt}`, retryNote);
      rec = { output, stopReason: 'stop' };
      emit({ type: 'delta', text: output });
    }
    if (repair) {
      step('上一版只有一个段落需要改，保留其他段落。');
      const { prefix, line, suffix, problem } = repair;
      triedRepairs.add(problem);
      const prompt = fill(await loadPrompt(book, 'repair'), {
        style: writeSections.vars.style ?? '', line, problem: clip(problem, LIMITS.problem), before: tailParagraphs(prefix, LIMITS.before), after: clip(suffix, LIMITS.after), direction: usedDirection,
      });
      try {
        const alt = await llm.call({ step: 'repair-' + attempt, prompt, maxTokens: Math.max(200, line.length * 2), temperature: 0.3 });
        const replacement = alt.output.trim();
        if (alt.stopReason !== 'length' && replacement && replacement !== usedDirection.trim() && replacement !== line.trim() && !/[\n\r]/.test(replacement)
          && replacement.length <= Math.max(160, line.length * 2) && !prefix.includes(replacement) && !suffix.includes(replacement)) {
          rec = { ...alt, output: prefix + replacement + suffix };
          emit({ type: 'delta', text: rec.output });
        }
      } catch (e) {
        if (!(e instanceof LlmError)) throw e;
      }
      repair = undefined;
      if (!rec) step('没有拿到可单独替换的一段，按原要求重新写。');
    }
    if (!rec && preview && assist?.mode === 'polish') {
      const paragraphs = assist.draft.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      if (paragraphs.length > 1) {
        const n = paragraphs.length;
        const schema = z.object({ paragraphs: z.array(z.string()).length(n) });
        const prompt = fill(writeTemplate, { ...writeSections.vars, ...planVars, ...assistVars,
          draft: JSON.stringify(paragraphs), retryNote });
        const contract = en
          ? `The input is an array of ${n} paragraphs. Return a JSON object with paragraphs containing exactly ${n} prose strings in the same order. Each must replace just its corresponding paragraph. Keep small physical details, who possesses each object, and every question's precise meaning. Copy an already good paragraph exactly. Do not summarize. Follow this request: ${usedDirection}`
          : `原稿是 ${n} 段文字的数组。返回 JSON 对象，paragraphs 数组须有 ${n} 个字符串，逐段一一对应。每段只改本段，原有的具体细节、动作对象和问话意思要留住。原文写得好就原样返回，别概括。按本次要求改：${usedDirection}`;
        const result = await llm.call({ step: 'polish-1', prompt: prompt + '\n\n' + contract,
          json: { name: 'polish', schema: z.toJSONSchema(schema) }, maxTokens: Math.ceil(target / CHARS_PER_TOKEN * 2) + 300 + n * 6 });
        let lines: string[] = [];
        try {
          lines = schema.parse(JSON.parse(result.output)).paragraphs;
        } catch {
          // A server without JSON mode can still return one line per paragraph.
          if (!/^\s*[\[{`]/.test(result.output)) lines = result.output.split(/\r?\n/).filter(s => s.trim());
        }
        if (lines.length !== n || lines.some(s => !s.trim() || /[\r\n]/.test(s))) throw new Error(diagnostic(
          '模型没能按原稿分段，未改动草稿。请选中一段单独试改。',
          'The model changed paragraph boundaries. Your draft is intact. Try editing one paragraph at a time.', language));
        rec = { output: lines.join('\n'), stopReason: result.stopReason };
      }
    }
    rec ??= await generate();
    let text = selection ? rec.output : assist?.mode === 'polish'
      ? restoreSpacing(assist.draft, rec.output) : singleSpaced(rec.output);
    const plain = assist ? text : trimEndingCue(usedDirection, text, named);
    if (plain !== text) {
      step('已去掉指定末句前多出的引导语，保留作者原话。');
      text = plain;
    }
    const problems: string[] = [];
    const stopped = assist?.mode === 'polish' ? text : stopAtEnding(checkDirection, text);
    if (stopped !== text) {
      step('已在作者指定的末句停笔，省去模型在这句话后面续写的部分。');
      text = stopped;
    } else if (rec.stopReason === 'length') {
      const end = Math.max(en ? lastSentenceEnd(text) - 1 : -1, text.lastIndexOf('。'), text.lastIndexOf('！'), text.lastIndexOf('？'), text.lastIndexOf('”'));
      if (end > 0) text = text.slice(0, end + 1);
      problems.push('写到长度上限被截断');
    }
    const rep = repetition(text, repSource);
    const chars = countChars(text);
    // 辅助创作：作者自己的稿子里就有的重复、和前文一样的句子，不算模型的问题，阈值在原稿的基础上再放宽 3 个百分点
    const selfLimit = ownRep ? Math.max(cfg.selfRepeatMax, ownRep.selfRepeat + 0.03) : cfg.selfRepeatMax;
    const overlapLimit = ownRep ? Math.max(cfg.overlapPrevMax, ownRep.overlapPrev + 0.03) : cfg.overlapPrevMax;
    if (rep.selfRepeat > selfLimit) problems.push(`这一场内部重复 ${pct(rep.selfRepeat)}`);
    if (rep.overlapPrev > overlapLimit) problems.push(`和前文重合 ${pct(rep.overlapPrev)}`);
    const copied = rep.longestCopy.length > cfg.copyCharsMax && !(assist && normalize(assist.draft).includes(rep.longestCopy)) ? rep.longestCopy : '';
    if (copied) problems.push(`照抄前文连续 ${copied.length} 字`);
    // 润色的篇幅在 assistProblems 里和原稿比
    if (assist?.mode !== 'polish' && chars < target * 0.5) problems.push(`只有 ${chars} 字`);
    const kept = assist ? keptShare(assist.mode, text, assist.draft) : undefined;
    if (assist) problems.push(...assistProblems(assist.mode, assist.draft, text, state, kept));
    const editedRange = selection && assist ? text.slice(selection.start, text.length - (assist.draft.length - selection.end)) : text;
    const constraints = directionViolations(checkDirection, editedRange, named);
    for (const beat of beats) if (!beat.present(text)) constraints.push({ reason: beat.instruction });
    const suggestions = assist ? [] : [
      ...speakerSpelling(text, cast, namesInContext), ...phraseCounts(text, usedDirection), ...callWindow(text, usedDirection),
    ];
    const blocked = problems.filter((p) => /^(框架里写好的话没用上|数字和原稿对应不上)/.test(p));
    blocked.push(...constraints.map((v) => v.reason));
    problems.push(...constraints.map((v) => v.reason));
    problems.push(...suggestions.map((v) => v.reason));
    const leaks = modelLeaks(text);
    if (leaks.length) problems.push(`正文里出现了写作资料的说法：${leaks.slice(0, 3).map((l) => `“${clip(l.snippet.trim(), 30)}”`).join('、')}`);
    // 词条：触发词和“不能同段出现”的词写在了同一段；或者把词条的原话整句搬进了正文
    const conflicts = offLore(text);
    if (conflicts.length) problems.push(`和词条冲突：${conflictSummary(conflicts)}写在了同一段`);
    const loreCopy = loreCopied(lore.entries, writeLore.used.map((h) => h.name), text);
    // 辅助创作：原稿里本来就有的那一段是作者自己写的，和照抄前文一样不算
    const copiedLore = loreCopy.length > cfg.copyCharsMax && !(assist && normalize(assist.draft).includes(loreCopy)) ? loreCopy : '';
    if (copiedLore) problems.push(`照抄词条连续 ${copiedLore.length} 字`);
    if (lore.entries.length) loreRuns.push({ attempt, conflicts, copied: copiedLore });
    // Replace the streamed preview if the saved candidate has restored spacing
    // or stopped at the author's requested ending.
    emit({ type: 'attempt', attempt, chars, rep, ...(text !== rec.output ? { revisedText: text } : {}), problems: problems.map((p) => diagnostic(p, pipelineProblem(p), language)),
      ...(assist ? { kept: kept!, mode: assist.mode } : {}) });
    if (preview) {
      if (!chars || rec.stopReason === 'length') throw new Error(diagnostic(
        '试稿为空或被截断，草稿仍是原样。请缩短稿件再试。',
        'The suggestion was empty or incomplete. The draft is unchanged. Try a shorter passage.', language));
      return { text, warnings: problems.map(p => diagnostic(p, pipelineProblem(p), language)) };
    }
    // 不能用的版本：几乎是空的、一半以上在复读、一半以上照抄前文。存下来会变成下一场的“最近的原文”，把后面也带歪。
    // 书的配置把查重阈值放得比一半还宽的，按配置来
    const unusable = chars < target * 0.25 ? `只有 ${chars} 字`
      : rep.selfRepeat > Math.max(0.5, selfLimit) ? `内部重复 ${pct(rep.selfRepeat)}`
        : rep.overlapPrev > Math.max(0.5, overlapLimit) ? `和前文重合 ${pct(rep.overlapPrev)}` : '';
    // 分数越低越好：没过代码检查的先加 1，每处矛盾、每处词条冲突加 0.5，再按重复率细分。
    // 漏了写作资料的版本排在后面：小说里出现“H81的谜团”比一处细节矛盾更伤。不能用的版本排在所有能用的版本后面
    let score = (problems.length ? 1 : 0) + rep.selfRepeat + rep.overlapPrev
      + (chars < target * 0.5 ? 1 : 0) + (rec.stopReason === 'length' ? 0.5 : 0) + (leaks.length ? 2 : 0) + (unusable ? 100 : 0)
      + 0.5 * conflicts.length;

    // 便宜的代码检查通过了，才查称呼、做一致性检查
    const checked = problems.length === 0;
    let issues: Issue[] | undefined;
    let suggestion: Violation | undefined;
    if (checked) {
      const d = await deepCheck(attempt, text);
      issues = d.issues;
      suggestion = d.suggestion;
      problems.push(...d.problems);
      score += d.penalty;
    }
    const authorIssues = authorConflicts(issues, text);
    const violations = authorIssues.map((i) => ({ reason: i.claim, at: text.indexOf(i.evidence.trim()) }));
    blocked.push(...violations.map((v) => v.reason));
    const edits = [...constraints, ...suggestions, ...(suggestion ? [suggestion] : [])];
    if (!assist && (problems.length === edits.length || (issues?.length && violations.length === issues.length))) {
      repair = paragraphToRepair(text, [...edits, ...violations]);
      // 两次机会分别修两段时，先处理唯一的硬性冲突，保留下一次给建议。
      if (!repair && attempt < cfg.maxRetries && constraints.length === 1 && suggestions.length === 1
        && problems.length === 2 && !violations.length) repair = paragraphToRepair(text, constraints);
      if (repair && limit && violations.length) {
        const questions = authorIssues.filter((i) => i.fact.includes(limit) && /[？?]/u.test(i.evidence));
        if (questions.length) {
          const lines = [...new Set(questions.map((q) => '“' + clipWhole(q.evidence, 55) + '”'))];
          repair.problem = en ? 'Remove the off-topic question ' + lines.join(', ') + '. Keep the action or pause. Do not add a different question or an answer. Preserve required lines. ' + repair.problem
            : '去掉越界问话' + lines.join('、') + '。保留人物的动作或停顿，让它接上后文。'
            + '不用再问新问题，别替人物补出答案。保留作者指定的原话。' + repair.problem;
        }
      }
      if (repair && triedRepairs.has(repair.problem)) repair = undefined;
    }
    attempts.push({ blocked, attempt, chars, selfRepeat: rep.selfRepeat, overlapPrev: rep.overlapPrev, copyChars: rep.longestCopy.length, problems, ...(issues ? { issues } : {}), ...(conflicts.length ? { loreConflicts: conflicts } : {}), ...(kept !== undefined ? { kept } : {}), text, score, checked, unusable });
    if (problems.length === 0 || selection?.replacement !== undefined) break;
    const guide = addrInfo && addrFindings.length ? callGuide(addrInfo, addrFindings, namesIn(state, text)) : '';
    for (const c of conflicts) if (!loreSeen.some((x) => x.name === c.name && x.term === c.term)) loreSeen.push(c);
    const loreNote = (loreSeen.length ? `${conflictNote(lore.entries, loreSeen, 200)}。` : '')
      + (copiedLore ? `照抄词条的是这一段：“${clip(copiedLore, 40)}”，词条只是参考，换成故事里的人和事来写。` : '');
    if (en) {
      const feedback = [
        ...(guide ? ['Use the correct form of address for each speaker. ' + clip(guide, 200)] : []),
        ...edits.map((c) => c.reason),
        ...[...(issues ?? []), ...earlierIssues].filter((i) => !assist || !fromAuthor(i, text))
          .map((i) => i.type === '称呼' ? clip(i.claim, 150) : 'Reconcile "' + clip(i.evidence, 80) + '" with "' + clip(i.fact, 80) + '". ' + clip(i.claim, 140)),
        ...loreSeen.map((c) => 'Keep ' + c.name + ' and ' + c.term + ' in separate paragraphs.'),
        ...(leaks.length ? ['Remove all planning notes, scene labels and IDs.'] : []),
        ...(copiedLore ? ['Paraphrase the glossary rather than quoting it.'] : []),
        ...(rep.selfRepeat > selfLimit || rep.overlapPrev > overlapLimit || copied
          ? ['Do not repeat earlier paragraphs or phrases. Continue from the last action.'] : []),
        ...(chars < target * 0.5 ? ['Develop the beats to the requested length.'] : []),
        ...(rec.stopReason === 'length' ? ['Shorten the scene to finish within the length limit.'] : []),
        ...(assist ? ['Keep every quoted line, event, name and number from the draft.',
          ...assistProblems(assist.mode, assist.draft, text, state, kept).map(pipelineProblem)] : []),
      ];
      retryNote = clip('Revise the scene in English. ' + [...new Set(feedback)].join('\n'), LIMITS.retryNote);
    } else retryNote = assist
      ? assistRetryNote(assist.mode, problems, (issues ?? []).filter((i) => !fromAuthor(i, text)), { copied, leaked: leaks.length > 0, lore: loreNote })
      : retryNoteFor(problems, rep, copied, issues, { leaked: leaks.length > 0, guide, earlier: earlierIssues, target, lore: loreNote });
    // 这一版查出的矛盾记下来：后面哪一版没过代码检查、没法再查时，提示里照样带着
    for (const i of issues ?? []) if (i.type !== '称呼' && !earlierIssues.some((e) => e.fact === i.fact && e.evidence === i.evidence)) earlierIssues.push(i);
  }
  // 分数一样时取前面的版本
  const lowest = () => {
    const eligible = attempts.filter((a) => !a.unusable && !a.blocked.length);
    const usable = attempts.filter((a) => !a.unusable);
    return (eligible.length ? eligible : usable.length ? usable : attempts).reduce((a, b) => b.score < a.score ? b : a);
  };
  let best = lowest();
  // 每一版都不能用：不保存，书不变。空的一场、整场复读存下来，比这一次没写成更糟
  if (best.unusable) {
    throw new Error(diagnostic(`第 ${index} 场写了 ${attempts.length} 版都不能用（${attempts.map((a) => `第 ${a.attempt} 版${a.unusable}`).join('；')}），没有保存。`
      + (assist ? `你的${assist.mode === 'polish' ? '原稿' : '框架'}没有动，可以再试一次，或者原样收下` : '可以换个方向，或者把篇幅调小再试'),
      `Scene ${index} was not saved. ${attempts.map((a) => `Draft ${a.attempt} — ${pipelineProblem(a.unusable)}.`).join(' ')} `
      + (assist ? 'Your original text is unchanged. Retry or use Keep to save it verbatim.' : 'Try a shorter scene or a new direction.'), language));
  }
  // 没过代码检查的版本没查称呼和矛盾，分数可能反而比查过的低：要保存它，先补查，再重新比
  while (!best.blocked.length && !best.checked && (addrInfo || cfg.consistencyCheck)) {
    step(`第 ${best.attempt} 版没过代码检查，没查称呼和矛盾，但分数最低：保存前补查`);
    const d = await deepCheck(best.attempt, best.text);
    best.checked = true;
    best.checkedBeforeSave = true;
    best.problems.push(...d.problems);
    best.score += d.penalty;
    if (d.issues) best.issues = d.issues;
    best.blocked.push(...authorConflicts(d.issues, best.text).map((i) => i.claim));
    best = lowest();
  }
  if (best.blocked.length) {
    const problem = new Error(diagnostic('未满足作者的明确要求，未存入正文。' + best.blocked.join('。'),
      'Scene not saved. Unmet author requirements — ' + best.blocked.map(pipelineProblem).join(' / '), language));
    throw await withFailedScene(book, index, best.text, llm.calls.slice(firstCall), problem);
  }
  if (best.loreConflicts?.length) step(`注意：每一版都有不合词条的地方，保存的这一版里${conflictSummary(best.loreConflicts)}还写在同一段，需要自己改`,
    'Review the saved draft. These glossary terms still share a paragraph — ' + englishConflicts(best.loreConflicts));
  const bestLeaks = modelLeaks(best.text);
  if (bestLeaks.length) step(`注意：每一版都有写作资料漏进正文，保存的这一版里还有：${bestLeaks.map((l) => `“${l.snippet.trim()}”`).join('、')}，需要自己改`,
    'Review possible planning notes in the saved scene — ' + bestLeaks.map((l) => '“' + l.snippet.trim() + '”').join(', '));

  // 辅助创作：保存的这一版还动了作者的内容，要明说，让作者对照原稿看
  const touched = assist ? assistProblems(assist.mode, assist.draft, best.text, state) : [];
  if (assist) {
    const added = best.issues?.filter((i) => !fromAuthor(i, best.text)) ?? [];
    if (added.length) touched.push(`与前文可能有冲突：“${clip(added[0]!.evidence, 40)}”`);
  }
  if (touched.length) step(`注意：每一版都没完全照${assist!.mode === 'polish' ? '原稿' : '框架'}来，保存的这一版${touched.join('；')}。对照原稿看一下，不合适就撤回`,
    'Review the saved scene against your original text. ' + touched.map(pipelineProblem).join(' / ') + ' Use Undo to restore the previous state.');

  // 3. 提取状态变化并核对
  step('提取人物、悬念和事实');
  let extracted: Awaited<ReturnType<typeof extractSceneState>>;
  try {
    extracted = await extractSceneState(
      book, llm, state, best.text, index, 'generated', await relationOptions(book, cfg), mem, plan.advanceHooks,
    );
  } catch (e) {
    // 这一步出错，书不变；但选中的这一版正文还只在内存里（运行记录要等保存以后才写），先留一份底再报错
    throw await withFailedScene(book, index, best.text, llm.calls.slice(firstCall), e);
  }
  const { next, parts, rejected: exRejected, merged } = extracted;
  const revealed = next.hooks.find((h) => threads.held.has(h.id) && h.events?.some((e) => e.kind === 'answer' && e.origin.scene === index));
  if (revealed) {
    throw await withFailedScene(book, index, best.text, llm.calls.slice(firstCall), new Error(diagnostic(
      '作者要求暂不揭晓的悬念被提前回答，未存入正文。' + revealed.text,
      'Scene not saved. The draft answered a question marked Hold — ' + revealed.text, language)));
  }
  next.scenes.at(-1)!.generationMs = Math.round(performance.now() - t0);
  next.scenes.at(-1)!.metrics = {
    selfRepeat: best.selfRepeat, overlapPrev: best.overlapPrev, copyChars: best.copyChars, attempts: attempts.length,
    ...(best.issues ? { issues: best.issues.length } : {}),
  };
  exRejected.forEach((item) => { rejected.push(item); emit({ type: 'rejected', item }); });
  for (const m of merged) step(`“${m.from}”和“${m.into}”是同一个人，合成一条：${m.into}`);
  // 存下的和规划看到的一样（不超过上限、不带“……”）：重写时沿用它，不会再提示太长
  if (usedDirection) next.scenes.at(-1)!.direction = usedDirection;
  if (expectedTurn) {
    const meta = next.scenes.at(-1)!;
    meta.turn = expectedTurn;
    const records = turnRecords.get(best.attempt);
    if (records) {
      meta.performed = records.map((p) => ({ ...p, origin: { ...p.origin, revision: sceneRevision(meta) } }));
      const missing: string[] = [];
      for (const field of ['choice', 'cost', 'result'] as const) {
        if (expectedTurn[field] && !records.some((r) => r.field === field)) {
          missing.push({ choice: '选择', cost: '代价', result: '结果' }[field]);
        }
      }
      if (missing.length) step('计划里的' + missing.join('、') + '未找到成稿证据，可在本场阅读器中核对。');
    }
  }
  if (suggested.length) next.scenes.at(-1)!.suggestedHooks = suggested;
  if (plan.advanceHooks.length) {
    next.scenes.at(-1)!.plannedHooks = plan.advanceHooks;
    const missed = plan.advanceHooks.filter((id) => !next.hooks.find((h) => h.id === id)?.events?.some((e) => !e.tentative && e.origin.scene === index));
    if (missed.length) step('计划中有悬念没找到推进证据，仍待跟进：' + missed.join('、'));
  }

  // 4. 保存正文和状态，并留下这次运行的完整记录
  // 辅助创作：作者的原稿先存一份，场次里记下文件名，重写时还照它来
  const draftFile = opts.assist ? await book.saveDraft(index, opts.assist.draft) : undefined;
  if (assist) next.scenes.at(-1)!.assist = {
    mode: assist.mode, draft: draftFile!,
    ...(assist.mode === 'expand' && opts.sceneChars !== undefined ? { sceneChars: opts.sceneChars } : {}),
  };
  await book.commit(best.text, next);
  const calls = llm.calls.slice(firstCall);
  const report: SceneReport = {
    index,
    revision: sceneRevision(next.scenes.at(-1)!),
    chars: best.chars,
    plan,
    attempts: attempts.map(({ text: _t, score: _s, checked: _c, unusable: _u, blocked: _b, ...a }) => a),
    chosenAttempt: best.attempt,
    ...(best.issues ? { issues: best.issues } : {}),
    drafts: attempts.map((a) => a.text),
    rejected,
    ...(assist ? { assist: { mode: assist.mode, draft: draftFile!, draftChars, kept: best.kept ?? 0 } } : {}),
    runDir: '',
    ms: Math.round(performance.now() - t0),
    inputTokens: calls.reduce((n, c) => n + c.inputTokens, 0),
    outputTokens: calls.reduce((n, c) => n + c.outputTokens, 0),
  };
  // 这一场已经保存了：运行记录写不下来（磁盘满了、没有权限）只提示，不当成失败，
  // 否则重写会以为没写成，去恢复已经被替换掉的旧的一场
  try {
    const dir = await book.newRunDir(`scene-${String(index).padStart(4, '0')}`);
    // 写进文件的是相对书的文件夹的路径：书的文件夹交给别人、提交进仓库时，不带出本机的用户名和目录。返回给调用方的还是完整路径
    const { drafts: _d, ...reportFile } = { ...report, runDir: relative(book.dir, dir) };
    await saveRun(dir, {
      'report.json': en ? {
        ...reportFile, issues: reportFile.issues?.map(logIssue),
        attempts: reportFile.attempts.map((a) => ({
          ...a, problems: a.problems.map(pipelineProblem), issues: a.issues?.map(logIssue),
        })),
        rejected: reportFile.rejected.map(englishRejection),
      } : reportFile,
      ...(assist ? {} : { 'plan-raw.json': rawPlan }),
      'extract.json': parts.length === 1 ? parts[0]!.ex : {
        summary: next.scenes.at(-1)!.summary, characters: parts.flatMap((p) => p.ex.characters),
        newHooks: parts.flatMap((p) => p.ex.newHooks), resolvedHooks: parts.flatMap((p) => p.ex.resolvedHooks),
        hookUpdates: parts.flatMap((p) => p.ex.hookUpdates ?? []), changes: parts.flatMap((p) => p.ex.changes ?? []),
        facts: parts.flatMap((p) => p.ex.facts), relations: parts.flatMap((p) => p.ex.relations),
      },
      ...(cfg.consistencyCheck ? { 'check.json': en ? checks.map((c) => ({
        ...c, counted: c.counted.map(logIssue),
        dropped: c.dropped.map((check) => ({ ...check, verdict: check.verdict === '矛盾' ? 'contradiction' : 'consistent' })),
      })) : checks } : {}),
      ...(addrInfo ? { 'address.json': en ? addressRuns.map((a) => ({
        ...a, issues: a.issues.map(logIssue), error: a.error && errorText(a.error, 'en'),
      })) : addressRuns } : {}),
      // 词条：每一步给模型看了哪几条、哪几条放不下，规划和每一版正文各有哪些冲突
      ...(lore.entries.length || lore.problems.length ? {
        'lore.json': {
          problems: en ? lore.problems.map(englishNotice) : lore.problems,
          // 作者在方向或当前重点里自己写在一起的，这一场没查
          allowed: allowedPairs,
          plan: { used: (replanLore ?? planLore).used, cut: (replanLore ?? planLore).cut, conflicts: firstPlanConflicts, replanned: replanLore !== undefined, left: planConflicts },
          write: { used: writeLore.used, cut: writeLore.cut },
          attempts: loreRuns,
          check: checkLore,
        },
      } : {}),
      'context.json': {
        // 辅助创作没有规划这一步
        ...(assist ? {} : { plan: planSections.trace }), write: writeSections.trace, extract: parts.flatMap((p) => p.sections.trace),
        ...(checkTrace ? { check: checkTrace } : {}),
      },
      'calls.json': calls,
    });
    report.runDir = dir;
  } catch (e) {
    step(`第 ${index} 场已经保存，但这次运行的记录没能写下来（${errorText(e, 'zh')}）`,
      `Scene ${index} was saved. Could not write the log (${errorText(e, 'en')}).`);
  }
  return report;
}

/**
 * 把已有的小说正文按段落切块导入，逐块提取人物、悬念、事实和摘要。提取完一块就存一块：长稿有上百块，中途出错不用从头再来。
 * 返回的 scenes 是这份稿子一共切成几块，skipped 是其中已经在书里、这次没有再导的块数（见 importedAlready）。
 * 块对不上、按字认出来接着导的那种（见 importedPrefix），scenes 是已经在书里的场数加上剩下的切成的块数。
 */
export async function importText(
  book: Book, llm: Llm, text: string, onEvent: (e: PipelineEvent) => void = () => {},
): Promise<{ scenes: number; skipped: number; rejected: Rejected[] }> {
  // 空文件也会切出一块空的，模型对着“（暂无）”写一句摘要，存成 0 字的一场
  if (!countChars(text)) throw new Error(diagnostic('没有可导入的正文：文件是空的，或者只有空白。',
    'The manuscript contains no text to import.', await book.languageHint()));
  return book.withWriteLock((locked) => importTextLocked(locked, llm, text, onEvent));
}

/** 原样收下作者的稿子：在同一把写锁里提取各场，再一并提交正文、撤回记录和状态。 */
export async function keepText(book: Book, llm: Llm, text: string, onEvent: (e: PipelineEvent) => void = () => {}) {
  if (!countChars(text)) throw new Error(diagnostic('没有收到原稿：要收下的文字是空的。', 'The draft is empty.', await book.languageHint()));
  return book.withWriteLock((locked) => importTextLocked(locked, llm, text, onEvent, true));
}

function importChunks(text: string, size: number): string[] {
  const paragraphs = singleSpaced(text).split('\n').flatMap((p) => splitAtSentences(p, size));
  const chunks: string[] = [];
  let cur: string[] = [];
  let n = 0;
  for (const p of paragraphs) {
    if (cur.length && n + p.length + 1 > LIMITS.scene) { chunks.push(cur.join('\n')); cur = []; n = 0; }
    cur.push(p);
    n += p.length + 1;
    if (n >= size) { chunks.push(cur.join('\n')); cur = []; n = 0; }
  }
  if (cur.length) {
    const last = chunks.at(-1);
    if (last !== undefined && n < size * 0.3 && last.length + n <= LIMITS.scene) chunks[chunks.length - 1] = `${last}\n${cur.join('\n')}`;
    else chunks.push(cur.join('\n'));
  }
  // 段落里有很长一串空白时，会硬切出一块全是空白的：不留，不然会存成 0 字的一场
  return chunks.filter((c) => c.trim());
}

/** 直接切原字符串，拼回去即是作者的来稿。优先在换行或句末切，保留分隔符、缩进和空行。 */
function keepChunks(text: string, size: number): string[] {
  const chunks: string[] = [];
  let leading = '';
  for (let start = 0; start < text.length;) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const window = text.slice(start, end);
      const lineEnd = Math.max(window.lastIndexOf('\n'), window.lastIndexOf('\r')) + 1;
      const sentenceEnd = lineEnd ? 0 : lastSentenceEnd(window);
      if (lineEnd) end = start + lineEnd;
      else if (sentenceEnd) end = start + sentenceEnd;
      if ((text[end - 1] === '\r' && text[end] === '\n') || (/[\uD800-\uDBFF]/.test(text[end - 1]!) && /[\uDC00-\uDFFF]/.test(text[end]!))) end--;
    }
    const raw = text.slice(start, end);
    if (raw.trim()) {
      chunks.push(leading + raw);
      leading = '';
    } else if (chunks.length) chunks[chunks.length - 1] += raw;
    else leading += raw;
    start = end;
  }
  const tail = chunks.at(-1);
  if (tail && chunks.length > 1 && tail.length < size * 0.3 && chunks.at(-2)!.length + tail.length <= LIMITS.scene) {
    chunks.pop();
    chunks[chunks.length - 1] += tail;
  }
  return chunks;
}

/** “第 3 场”或者“第 3–5 场” */
const sceneSpan = (scenes: { index: number }[], language: Language = 'zh'): string => {
  const a = scenes[0]!.index;
  const b = scenes.at(-1)!.index;
  if (language === 'en') return a === b ? `scene ${a}` : `scenes ${a}–${b}`;
  return a === b ? `第 ${a} 场` : `第 ${a}–${b} 场`;
};

/**
 * 这份稿子开头的几块是不是已经在书里了：书末连续 j 场都是普通导入存下的（不是模型写的，也不是原样收下的），
 * 正文依次和前 j 块一字不差，就返回最大的 j；对不上返回 0。
 * 为什么要认：导入是逐块存的，某一块出错时前面的块已经是书里的场次，照原样重跑会把它们再存一遍。
 * 同一份稿子、同一个 importChunk 切出来的块是确定的，重跑时对得上；块对不上的（改过 importChunk、换行符变了）再看 importedPrefix。
 */
async function importedAlready(book: Book, state: State, chunks: string[]): Promise<number> {
  let run = 0;
  for (const s of state.scenes.toReversed()) {
    if (run >= chunks.length || s.source !== 'imported' || s.keepGroup) break;
    run++;
  }
  if (!run) return 0;
  // commit 存的是去掉首尾空白的正文，两边都这样比。读不到的场次当成对不上，不让这一步多出一种失败
  const tail: (string | undefined)[] = [];
  for (const s of state.scenes.slice(-run)) tail.push(await book.sceneText(s.index).then((t) => t.trim(), () => undefined));
  for (let j = run; j > 0; j--) {
    if (tail.slice(-j).every((t, i) => t === chunks[i]!.trim())) return j;
  }
  return 0;
}

const noSpace = (s: string): string => s.replace(/\s+/g, '');
/** 书末连续的普通导入场次里，最多往回看这么多字（不算空白）就够判断了：再多也只是同一份稿子更早的块 */
const PREFIX_MIN = 100;

/**
 * 块对不上时退一步，不看块、只看字：书末连续 j 场普通导入的正文连起来（不算空白），是不是这份稿子（不算空白）的开头。
 * 是就返回 j 和稿子里接着导的位置（原文里的下标）。上次导到一半以后换行符变了（CRLF/LF）、改过 importChunk、稿子后半改过，
 * 块的边界都会变，但已经在书里的那一段还是稿子的开头：接着往后导，不把它再导一遍。
 * 太短的不认（不到 PREFIX_MIN 个字）：书末一场很短的旧稿碰巧是另一份稿子的开头，不能当成续传。
 * 对不上、但书末那一场的一段话原样出现在稿子里（像是同一份稿子，只是改过）时，similar 是 true：调用方提醒作者这次会重复。
 */
async function importedPrefix(book: Book, state: State, text: string): Promise<{ scenes: number; at: number } | { similar: boolean }> {
  const plain = noSpace(text);
  const tail: string[] = [];
  let total = 0;
  for (const s of state.scenes.toReversed()) {
    if (s.source !== 'imported' || s.keepGroup) break;
    const t = await book.sceneText(s.index).then(noSpace, () => undefined);
    // 读不到的场次当成对不上；连起来已经比稿子长，再往回看也不可能是开头
    if (t === undefined || total + t.length > plain.length) break;
    tail.unshift(t);
    total += t.length;
  }
  for (let j = tail.length; j > 0; j--) {
    let at = 0;
    // 一场一场往后对，第一场对不上就换下一个 j：不把几场连成一个大字符串
    if (!tail.slice(-j).every((t) => { const ok = plain.startsWith(t, at); at += t.length; return ok; })) continue;
    if (at < PREFIX_MIN) break;
    // 稿子里第 at 个不是空白的字之后，就是接着导的位置
    let seen = 0;
    let pos = 0;
    for (; seen < at; pos++) if (!/\s/.test(text[pos]!)) seen++;
    return { scenes: j, at: pos };
  }
  const last = tail.at(-1) ?? '';
  const probe = last.slice(Math.floor(last.length / 2), Math.floor(last.length / 2) + 40);
  return { similar: probe.length === 40 && plain.includes(probe) };
}

async function importTextLocked(book: Book, llm: Llm, text: string, onEvent: (e: PipelineEvent) => void, keep = false) {
  const cfg = await book.config();
  const language = cfg.language ?? 'zh';
  const step = stage(onEvent, language);
  let state = await book.state();
  const orphans = await book.orphanScenes(state);
  if (orphans.length) throw new Error(diagnostic(`scenes/ 里有上次中断留下的文件：${orphans.join('、')}。请先核对原稿，再继续。`,
    `Check leftover manuscript files in scenes/ before continuing — ${orphans.join(', ')}.`, language));
  // 提取的提示词里也有作者意图、题材约定和词条：不是 UTF-8 的先停下，不然人物、事实是对着乱码记的
  await book.assertControlDocsReadable();
  const size = Math.min(cfg.importChunk, LIMITS.scene);
  let chunks = keep ? keepChunks(text, size) : importChunks(text, size);
  const rejected: Rejected[] = [];
  const before = state.scenes.length;
  // 上次导到一半的同一份稿子：已经在书里的块不再导一遍。原样收下是全部提取完才一次存进去，没有“导到一半”
  let done = keep ? 0 : await importedAlready(book, state, chunks);
  // 真想把同一份稿子再导一遍的人，要知道为什么被跳过、该怎么办
  const again = '先写下一场，或者用 keep 原样收下';
  const duplicate = 'Use Keep to append another copy verbatim.';
  if (done) {
    const where = sceneSpan(state.scenes.slice(-done));
    const span = sceneSpan(state.scenes.slice(-done), 'en');
    step(done < chunks.length
        ? `前 ${done} 块已经在书里（${where}），从第 ${done + 1} 块接着导。书末这几场和这份稿子的开头一字不差，所以没有再导一遍；确实要重复导入的话，${again}`
        : `这份稿子的 ${chunks.length} 块已经全部在书里（${where}），没有重复导入。确实要再导一遍的话，${again}`,
      done < chunks.length ? `Skipped ${done} existing chunks (${span}). Resuming at chunk ${done + 1}. ${duplicate}`
        : `Manuscript already imported as ${span}. ${duplicate}`);
  } else if (!keep) {
    // 块对不上（上次以后换行符变了、改过 importChunk、稿子后半改过）：按字认，已经在书里的那一段不再导，剩下的另切
    const found = await importedPrefix(book, state, text);
    if ('scenes' in found) {
      const rest = importChunks(text.slice(found.at), size);
      done = found.scenes;
      // 前面占位的几块对应已经在书里的那几场：“第几块”的数法、出错时报的进度都照旧
      chunks = [...Array<string>(done).fill(''), ...rest];
      const where = sceneSpan(state.scenes.slice(-done));
      const span = sceneSpan(state.scenes.slice(-done), 'en');
      step(rest.length
          ? `书末的${where}就是这份稿子的开头（不算空白，一字不差），没有再导一遍：从“${clip(rest[0]!.trim().replace(/\s+/g, ' '), 20)}”接着导，剩下的切成 ${rest.length} 块。确实要重复导入的话，${again}`
          : `这份稿子已经全部在书里（${where}），没有重复导入。确实要再导一遍的话，${again}`,
        rest.length ? `The opening is already saved as ${span}. Resuming at “${clip(rest[0]!.trim().replace(/\s+/g, ' '), 45)}” (${rest.length} chunks left). ${duplicate}`
          : `Manuscript already imported as ${span}. ${duplicate}`);
    } else if (found.similar) {
      step(`注意：第 ${state.scenes.at(-1)!.index} 场里的话在这份稿子里也有，像是这份稿子上次已经导入过一部分；但书末的场次和稿子的开头对不上（稿子的前半或者已经导入的场次改过），没法接着导。`
          + '这次是从头整份导入，已经在书里的那一段会重复。不想重复就现在中断，把稿子里已经导入的部分删掉，只导入剩下的',
        `This file overlaps scene ${state.scenes.at(-1)!.index}, but the opening has changed. Importing from the beginning can duplicate text. To avoid duplicates, cancel now and import just the remaining text.`);
    }
  }
  if (done && done === chunks.length) return { scenes: chunks.length, skipped: done, rejected, added: state.scenes.slice(before) };
  const runDir = await book.newRunDir('import');
  const firstCall = llm.calls.length;
  const keepGroup = keep ? randomUUID() : undefined;
  const scenes = new Map<number, string>();
  const history = new Map<number, State>();
  for (const [k, chunk] of chunks.entries()) {
    if (k < done) continue;
    const index = (state.scenes.at(-1)?.index ?? 0) + 1;
    step(`导入第 ${k + 1}/${chunks.length} 块（${countChars(chunk)} 字）`);
    try {
      // 原样收下是整份一起提交的。前面各场还在内存里，和改稿一样要按待提交的原文核对。
      const { next, rejected: r, merged } = await extractSceneState(book, llm, state, keep ? chunk : chunk.trim(),
        index, 'imported', await relationOptions(book, cfg), undefined, [], {
          // A previous /keep may have lost the model after successfully extracting
          // earlier parts. Only reuse identical requests. Apply all evidence and
          // author corrections again against this manuscript and new revision.
          pendingScenes: scenes, replay: keep,
        });
      r.forEach((item) => { rejected.push(item); onEvent({ type: 'rejected', item }); });
      for (const m of merged) step(`“${m.from}”和“${m.into}”是同一个人，合成一条：${m.into}`);
      if (keepGroup) {
        next.scenes.at(-1)!.keepGroup = keepGroup;
        scenes.set(index, chunk);
        history.set(index, state);
      } else {
        await book.commit(chunk.trim(), next);
      }
      state = next;
    } catch (e) {
      // 原样收下这时什么都还没存，书没有变：原样抛出
      if (keep) throw e;
      // 已经做完的调用留个记录；写不下来也不能盖住原来的错误
      await saveRun(runDir, { 'calls.json': llm.calls.slice(firstCall), 'rejected.json': language === 'en' ? rejected.map(englishRejection) : rejected }).catch(() => {});
      if (!k) throw e;
      // 前面的块已经存进书里，不回滚（长稿不白跑）。但要说清存到了哪里、怎么接着来，不然作者只能猜，照原样重跑还怕重复
      throw explained(e, `前 ${k} 块已经存为${sceneSpan(state.scenes.slice(-k))}，第 ${k + 1} 块（开头是“${clip(chunk.trim().replace(/\s+/g, ' '), 20)}”）起没有导入；`
        + '修好以后用 nh import 把同一份稿子再导入一次，会从这里接着导',
        `Saved through ${sceneSpan(state.scenes.slice(-k), 'en')}. Import stopped before chunk ${k + 1} (“${clip(chunk.trim().replace(/\s+/g, ' '), 45)}”). `
        + 'Run nh import again with the same file to resume here.', language);
    }
  }
  if (keep) await book.replaceManuscript({ scenes, history, state });
  // 正文已经收下，生成题材约定或写运行记录失败时，避免作者误以为需要重交全文：只提示，不当成失败。
  // 两步各自兜住：题材约定没写成，这次的调用记录照样要写下来
  const later = (what: string, english: string, e: unknown) => step(`正文已经保存，后续整理出错：${what}（${errorText(e, 'zh')}）。`,
    `The manuscript was saved. ${english} (${errorText(e, 'en')}).`);
  try {
    await ensureGenre(book, llm, state, onEvent);
  } catch (e) {
    later('题材约定没写成，下次写作时会再试', 'Could not infer genre rules. This will retry on the next scene', e);
  }
  try {
    await saveRun(runDir, { 'calls.json': llm.calls.slice(firstCall), 'rejected.json': language === 'en' ? rejected.map(englishRejection) : rejected });
  } catch (e) {
    later('这次的运行记录没写下来', 'Could not save the run log', e);
  }
  return { scenes: chunks.length, skipped: done, rejected, added: state.scenes.slice(before) };
}
