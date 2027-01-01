import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Book, State, Origin } from './book.js';
import { fill, LIMITS, loadPrompt, type Sections } from './context.js';
import { extractJson, type ExtractionSlot } from './extraction-cache.js';
import { LlmError, type Llm } from './llm.js';
import type { Extract } from './pipeline.js';
import { currentWorld, locate, modality, prospective, quoteSpan, quoteWithSubject, unspokenEvidence, type Rejection, type Source } from './world.js';
import { formsOf } from './relations.js';
import { english, englishDream, englishNegation, englishPronoun, englishReport, hasName } from './english-evidence.js';
import { asksIdentity, asksReason, englishExplanation, englishRefersBack, leadingConsequence, verifiedConsequence } from './english-plot.js';
import { activeAnswers, hookQuestions, recordUpdates, similarQuestion, type Update } from './threads.js';
import { clip, normalize, numbersGrounded, numbersNotIn } from './text.js';

export const ReviewSchema = z.object({
  duplicates: z.array(z.object({ proposal: z.string(), existing: z.string() })).default([]),
  checks: z.array(z.object({
    key: z.string(),
    verdict: z.enum(['confirmed', 'partial', 'uncertain', 'false']),
    answer: z.string(),
    missing: z.string(),
    evidence: z.string(),
  })),
});

export interface Admission {
  hooks: Set<number>;
  hookQuotes: Map<number, string>;
  narrated: Map<number, string>;
  leads: Set<number>;
  cited: Set<number>;
  facts: Set<number>;
  checkedFacts: Set<number>;
  factQuotes: Map<number, string>;
  /** Only a complete sentence in which the narrator explicitly names the knower. */
  knowledgeSentences?: Map<number, string>;
  duplicates: Map<number, string>;
  unsupportedProposals?: Set<number>;
  unsupportedSummary?: boolean;
  proposalQuotes?: Map<number, string>;
  changes: Set<number>;
  prior: Map<number, { origin: Origin; evidence: string }>;
  visibleHooks: Set<string>;
  visibleFacts: Set<string>;
  error?: string;
}

/** 同一句当面答复，前一次多摘了后面的“她回答”，复核多摘了前面的姓名。
 * 两个区间必须在原稿中相交于整句台词。即使逐字相同，也不能把排练时说的和现场说的接起来。 */
function sharedReply(scene: string, u: Update, second: string, answer: string) {
  if (u.kind !== 'answer' || answer.length < 4 || normalize(u.text) !== answer) return;
  const a = quoteSpan(scene, u.evidence);
  const b = quoteSpan(scene, second);
  if (!a || !b) return;
  const both = scene.slice(Math.max(a.start, b.start), Math.min(a.end, b.end));
  const same = [...both.matchAll(/[“「『"]([^“”「」『』"\n]+)[”」』"]/gu)].some((m) => normalize(m[1]!) === answer);
  if (!same) return;
  const joined = scene.slice(Math.min(a.start, b.start), Math.max(a.end, b.end));
  if (joined.length <= 280) return joined;
}

/** “甲在外地，不可能到场”里，第二次核对可能补出了否定句的主语。
 * 只接回同一句逗号之前唯一的姓名，且去掉这个名字后结论必须就是那句否定。 */
function deniedAction(state: State, scene: string, text: string, fragment: string, reviewed: string) {
  const quote = fragment.trim();
  const en = english(quote);
  if (!/^(?:不可能|无法|并未|从未|没有|没能|未能|不曾|未曾|(?:(?:did|could|had|would) not|[a-z]+n['’]t|never|cannot|was unable to)\b)/iu.test(quote)) return;
  const at = scene.indexOf(quote);
  if (at < 1 || at !== scene.lastIndexOf(quote)) return;
  const prefix = scene.slice(0, at).split(en ? /[.!?\r\n]/ : /[。！？!?\r\n]/u).at(-1)!.trimStart();
  if (!/^[^，,：:；;“”"]{2,60}[，,]\s*$/u.test(prefix) || !reviewed.includes(prefix + quote)) return;
  const matches = state.characters.filter((c) => formsOf(c).some((n) => prefix.includes(n)));
  if (matches.length !== 1) return;
  if (formsOf(matches[0]!).some((n) => prefix.startsWith(n) && !/^(?:的|['’]s\b)/.test(prefix.slice(n.length))
    && normalize(text) === normalize(n + quote))) return prefix + quote;
}

// “那部”指向先前有编号的物件时，提取和复核须指到同一处问话。
// 复核还要独立找出带编号的原句。只收中间没有其他编号的短连续原文。
function proposalQuote(scene: string, h: Extract['newHooks'][number], antecedent: string, evidence: string) {
  if (numbersGrounded(h.text, h.evidence) || !numbersGrounded(h.text, antecedent)) return;
  const first = quoteSpan(scene, h.evidence), second = quoteSpan(scene, evidence), prior = quoteSpan(scene, antecedent);
  if (!first || !second || !prior || prior.end > first.start || first.end - prior.start > 280) return;
  const overlap = scene.slice(Math.max(first.start, second.start), Math.min(first.end, second.end));
  if (normalize(overlap).length < 4 || numbersNotIn(scene.slice(prior.start, first.end), h.text).length) return;
  return scene.slice(prior.start, first.end);
}

// 有时核对者在事实项指出了带编号的原句，在悬念项只摘到“你拆下来的那部”。
// 必须有明确回指、相同动作和唯一的客观事实。只补出处，不采纳任何猜测的答案。
function priorObject(scene: string, h: Extract['newHooks'][number], proof: string, ex: Extract, review: Admission) {
  const en = english(proof);
  if (!/[？?]/u.test(proof) || numbersGrounded(h.text, h.evidence)) return;
  const action = en ? /\b(?:the|that|this) one (?:that )?(?:you|he|she|we|they|I) ([a-z]{4,}ed)\b/i.exec(proof)?.[1]
    : /([\p{Script=Han}]{2})(?:来|去)?的[那这][部把件台本辆支张封套只枚块]/u.exec(proof)?.[1];
  if (!action || !h.evidence.includes(action) || !h.text.includes(action)) return;
  const matches = [...review.facts].flatMap(i => {
    const f = ex.facts[i]!;
    if (f.kind !== 'world' || f.holder || !f.text.includes(action) || !f.evidence.includes(action)
      || !numbersGrounded(h.text, f.text) || !numbersGrounded(h.text, f.evidence)) return [];
    const passage = proposalQuote(scene, h, f.evidence, proof);
    return passage ? [passage] : [];
  });
  if (matches.length === 1) return matches[0];
}

/** 核对只看问题和成稿，不给模型看规划目标和第一轮对答案的猜测。 */
export async function reviewStory(book: Book, llm: Llm, state: State, ex: Extract, scene: string, s: Sections,
  slot?: ExtractionSlot, pendingScenes?: ReadonlyMap<number, string | null>) {
  const shown = (name: string) => s.trace.find((t) => t.name === name)?.picks?.map((p) => p.key) ?? [];
  const admission: Admission = {
    hooks: new Set(), hookQuotes: new Map(), narrated: new Map(), leads: new Set(), cited: new Set(),
    facts: new Set(), factQuotes: new Map(), duplicates: new Map(), checkedFacts: new Set(), changes: new Set(),
    prior: new Map(), visibleHooks: new Set([...shown('hooks'), ...shown('closedHooks')]),
    visibleFacts: new Set(shown('previousFacts')),
  };
  const rows: string[] = [];
  const en = s.language === 'en';
  const firstQuestions = new Map<string, number>();
  const repeated = new Map<number, number>();
  let verifyNarratedExplanation = false;
  const known = new Set(state.characters.flatMap(formsOf));
  const newcomers = new Set(ex.characters.map((c) => c.name.trim()).filter((name) => name.length >= 2 && !known.has(name) && scene.includes(name)));
  const cast = [...state.characters, ...[...newcomers].map((name) => ({ name }))];
  for (const [i, u] of (ex.hookUpdates ?? []).slice(0, 10).entries()) {
    if (!admission.visibleHooks.has(u.id)) continue;
    const h = state.hooks.find((h) => h.id === u.id);
    if (!h || !quoteSpan(scene, u.evidence)) continue;
    const q = hookQuestions(h)[u.part - 1];
    if (!q) continue;
    // “老金走到信箱前。他投了信。”只摘到后半句时，在核对后保留两句。
    // 复核仍需独立答出姓名，并且引用原来那句动作，光引用姓名无效。
    const name = u.text.trim();
    if (!u.evidence.includes(name)) {
      if (u.kind !== 'answer' || (!/谁|何人|身份/.test(q) && !asksIdentity.test(q)) || (!known.has(name) && !newcomers.has(name))) continue;
      const expanded = quoteWithSubject(cast, scene, u.evidence.trim(), name);
      if (!expanded?.includes(name) || !quoteSpan(scene, expanded)) continue;
      admission.hookQuotes.set(i, expanded);
    }
    const old = activeAnswers(h).get(u.part)?.text;
    if (u.kind === 'answer' && asksReason.test(q) && /["“”]/.test(u.evidence)) verifyNarratedExplanation = true;
    // 同一场可能既问“谁做的”，又问“谁做的、为什么”。重复发问容易把两问的答案混在一起。
    // 只合并同场开出、题面相同且两份提取逐字一致的第一问。后续各问的指代取决于前文，仍须分别核对。
    if (u.kind === 'answer' && u.part === 1 && !old && h.status === 'open') {
      const question = q.trim().replace(/[？?]$/u, '').replace(/(?:究竟|到底)(?=是?谁|为何|为什么|何时|在哪里|哪[个天里])|\b(?:really|exactly|actually) +/giu, '');
      const signature = JSON.stringify([h.opened, question, u.text.trim(), u.evidence.trim()]);
      const prior = firstQuestions.get(signature);
      if (prior !== undefined) {
        repeated.set(i, prior);
        continue;
      }
      firstQuestions.set(signature, i);
    }
    if (en) {
      const action = u.kind === 'retract'
        ? 'Does new evidence overturn ' + (old ? '"' + old + '"' : 'the previous answer') + ' for'
        : u.kind === 'progress' ? 'Is "' + clip(u.text, 50) + '" a new clue for' : 'Does the scene answer';
      const refers = u.part > 1 ? ' (Context only: ' + clip(hookQuestions(h)[0]!, 60) + ')' : '';
      rows.push('H' + i + ' ' + action + ' "' + clip(q, 80) + '"?' + refers);
      continue;
    }
    const action = u.kind === 'retract'
      ? '是否明确推翻原答案' + (old ? '“' + old + '”' : '（旧书，只记录了已解）')
      : u.kind === 'progress' ? '是否新增了线索“' + clip(u.text, 50) + '”，具体推进了' : '是否明确回答';
    const refers = u.part > 1 ? '（前一问仅供理解指代：' + clip(hookQuestions(h)[0]!, 60) + '）' : '';
    rows.push('H' + i + ' ' + action + '“' + clip(q, 80) + '”？' + refers);
  }
  for (const [i, f] of ex.facts.slice(0, 5).entries()) {
    // 原句本身没有推断，保留本地检查。跨句改写、人物认知和状态替代要另查。
    if (!f.kind && !f.replaces) continue;
    const attributed = english(f.evidence) && (englishDream.test(f.evidence) || englishReport.test(f.evidence) || /"/.test(f.evidence));
    if (!f.replaces && f.kind === 'world' && f.evidence.includes(f.text) && !/[“”问说梦谎猜]/.test(f.evidence)
      && !attributed && !(verifyNarratedExplanation && englishExplanation(f.evidence))) continue;
    admission.checkedFacts.add(i);
    const old = admission.visibleFacts.has(f.replaces ?? '') ? state.facts[Number(f.replaces!.slice(1))] : undefined;
    rows.push('F' + i + ' ' + f.kind + ' ' + clip(f.holder ?? '', 20) + (en ? ': ' : '：') + clip(f.text, 100)
      + (old ? en ? ' replacing "' + clip(old.text, 100) + '"' : '，并且明确取代“' + clip(old.text, 100) + '”' : ''));
  }
  for (const [i, c] of (ex.changes ?? []).slice(0, 3).entries()) {
    const prior = await previousProof(book, state, c.cause, shown('priorChanges'), admission.visibleFacts, pendingScenes);
    if (!prior && /^(?:F\d+|C\d+-\d+)$/.test(c.cause)) continue;
    if (!prior) {
      rows.push('C' + i + (en ? ' Did "' + clip(c.effect, 100) + '" happen? What caused it?'
        : ' “' + clip(c.effect, 100) + '”确已发生吗？具体由什么造成？'));
      continue;
    }
    const effect = quoteSpan(scene, c.effect);
    if (!effect) continue;
    const lead = scene.slice(0, effect.start).trim();
    const adjacent = prior.atEnd && !slot?.part && (!lead || (en && leadingConsequence(lead)));
    if (!adjacent && !refersBack(state, prior.evidence, c.effect)) continue;
    admission.prior.set(i, { origin: prior.origin, evidence: prior.evidence });
    if (en) {
      rows.push('C' + i + ' Scene ' + prior.origin.scene + (adjacent ? ' directly precedes this scene.' : ' (intervening events).')
        + '\nEarlier: "' + prior.evidence + '"\nHere: "' + clip(adjacent ? scene.slice(0, effect.end).trim() : c.effect, 280) + '"\nDid the first cause the second? '
        + 'If confirmed, copy the first into answer and the second into evidence. Reject ambiguous references.');
      continue;
    }
    // 跨场要把两段原文都当作证据。只有实际读过上一场的尾部，才能声称两句紧接。
    const where = adjacent ? '末句和本场开头紧接，合起来读' : '的原句与本场原句，中间另有情节';
    rows.push('C' + i + ' 以下两处均是已核实的正文。第' + prior.origin.scene + '场' + where + '：\n'
      + '前文原句：“' + prior.evidence + '”\n本场原句：“' + clip(c.effect, 280) + '”\n'
      + '后一句明确承接前一句，且发生了实际后果吗？前文已提供，不必在本场重复。'
      + '成立时填 confirmed，answer 抄前文原句，evidence 抄本场原句。若有其他原因或指代不清，不能确认。');
  }
  if (!rows.length) return admission;
  // 把本批真实编号给结构化解码器。旧服务仍可能在编号后面跟上整句说明，
  // 这种结果只忽略该项，不能用它作数组下标，也不能让整份核对失效。
  const proposals = ex.newHooks.slice(0, 5).map((h, i) => 'N' + i + ' ' + clip(h.text, 100));
  // 只借已有的核对轮次检查新悬念与摘要，优先给旧悬念、事实和因果留出输出空间。
  const extra = proposals.slice();
  // 摘要也可能复述新悬念里臆造的动作。核对旧悬念时不能提前泄露候选答案。
  if (proposals.length && !rows.some(row => row.startsWith('H')) && ex.summary.trim() && ex.summary.length <= 160) extra.push('S ' + ex.summary);
  for (const row of extra) {
    if (rows.length >= 14 || rows.join('\n').length + row.length + 1 > LIMITS.candidates) break;
    rows.push(row);
  }
  const keys = new Set(rows.map((row) => row.slice(0, row.indexOf(' '))));
  const dedupe = proposals.length && admission.visibleHooks.size
    ? [...proposals, s.vars.hooks, s.vars.closedHooks].join('\n') : '';
  // 有的模型会循环复述最后一项，直到把整批 JSON 截断。解码时只给每项留一个位置。
  // 不把上限用于本地解析，兼容不支持结构化解码的服务，下面仍逐一排除冲突。
  const response = ReviewSchema.extend({
    duplicates: ReviewSchema.shape.duplicates.meta({ maxItems: Math.max(1, proposals.length) }),
    checks: z.array(ReviewSchema.shape.checks.element.extend({ key: z.string().meta({ enum: [...keys] }) }))
      .meta({ maxItems: keys.size }),
  });
  try {
    const review = await extractJson(book, llm, slot, {
      step: 'verify-story', temperature: 0, maxTokens: 2600,
      prompt: fill(await loadPrompt(book, 'verify-story'), { scene, candidates: rows.join('\n'), dedupe }),
    }, response, 1);
    for (const pair of review.duplicates ?? []) {
      if (!/^N[0-4]$/.test(pair.proposal) || !admission.visibleHooks.has(pair.existing)) continue;
      const n = Number(pair.proposal.slice(1));
      const h = state.hooks.find((h) => h.id === pair.existing);
      if (h && ex.newHooks[n] && similarQuestion(ex.newHooks[n]!.text, h.text) && !admission.duplicates.has(n)) {
        admission.duplicates.set(n, h.id);
      }
    }
    // 模型偶尔会把整个数组再抄一遍。完全相同的只读一次，任意一项不同都不采信这个编号。
    const checks = new Map<string, typeof review.checks[number] | null>();
    for (const c of review.checks) {
      if (!keys.has(c.key)) continue;
      const already = checks.get(c.key);
      checks.set(c.key, already === undefined || isDeepStrictEqual(already, c) ? c : null);
    }
    for (const raw of checks.values()) {
      if (!raw) continue;
      if (raw.key === 'S') {
        if (raw.verdict === 'false' && raw.missing.trim()) admission.unsupportedSummary = true;
        continue;
      }
      if (raw.key.startsWith('N')) {
        const n = Number(raw.key.slice(1));
        if (raw.verdict === 'false' && raw.missing.trim()) (admission.unsupportedProposals ??= new Set()).add(n);
        if (raw.verdict === 'confirmed' && !raw.missing.trim()) {
          const quote = proposalQuote(scene, ex.newHooks[n]!, raw.answer, raw.evidence);
          if (quote) (admission.proposalQuotes ??= new Map()).set(n, quote);
        }
        continue;
      }
      if (!raw.evidence.trim()) continue;
      // 与最终入库共用定位规则。模型常会略去段间换行，核对时还原连续原文。
      const span = scene.includes(raw.evidence.trim()) ? undefined : quoteSpan(scene, raw.evidence);
      const c = span ? { ...raw, evidence: scene.slice(span.start, span.end) } : raw;
      const i = Number(c.key.slice(1));
      // 两次都读到了同一个动作，但核对者认为还缺证据。只保留连续原句，不把提取的答案写入问题。
      if (c.verdict !== 'confirmed' && c.key.startsWith('H') && c.missing.trim() && scene.includes(c.evidence.trim())) {
        const update = ex.hookUpdates![i]!;
        const quote = update.evidence.trim();
        if (update.kind === 'answer' && update.text.trim() && quote.length <= 100 && c.evidence.includes(quote)
          && quote.includes(update.text.trim()) && normalize(quote).length >= normalize(update.text).length + 3) {
          if (c.verdict === 'partial') admission.leads.add(i);
          else if (!c.answer.trim() && c.evidence.trim() === quote) {
            // 否决了答案，但两次都单独指出同一句。只在另有已入库的原文事实时关联出处。
            const h = state.hooks.find((h) => h.id === update.id)!;
            const q = hookQuestions(h)[update.part - 1]!;
            if (refersBack(state, q, quote.replaceAll(update.text.trim(), ' '))) admission.cited.add(i);
          }
        }
      }
      if (c.verdict !== 'confirmed' || c.missing.trim()) continue;
      if (!scene.includes(c.evidence.trim())) {
        // 复核者可以按叙述顺序摘录。方向由独立回答的前因和正文中的连接词共同确认。
        const link = c.key.startsWith('C') && ex.changes?.[i];
        const pair = c.evidence.split(/…+|\.{3,}/).map((part) => part.trim());
        if (link && agreesOnCause(link.cause, c.answer) && pair.length === 2 && pair.every((q) => scene.includes(q))
          && pair.some((q, j) => q.includes(link.cause) && pair[1 - j]!.includes(link.effect))) admission.changes.add(i);
        continue;
      }
      const evidence = normalize(c.evidence);
      const answer = normalize(c.answer);
      if (!evidence || (!answer && !c.key.startsWith('F'))) continue;
      const overlaps = (quote: string) => {
        const orig = normalize(quote);
        return orig.length >= 4 && evidence.length >= 4 && (orig.includes(evidence) || evidence.includes(orig));
      };
      if (c.key.startsWith('H')) {
        const u = ex.hookUpdates![i]!;
        // 两次独立读稿须得到同一个答案。核对“谁做的”时不能拿动机或相邻段落作证。
        const first = normalize(u.text);
        const expanded = admission.hookQuotes.get(i);
        if (expanded && first !== answer) continue;
        const grounded = evidence.includes(answer) || (normalize(expanded ?? u.evidence).includes(answer)
          && (/[他她它]/.test(evidence) || englishPronoun.test(c.evidence.trim())));
        const sameQuote = overlaps(u.evidence);
        // A surname or first name embedded in a different word ("Ann" in "Anne")
        // is not independent confirmation, even when the same paragraph mentions both.
        if (sameQuote && u.kind === 'answer' && english(u.text) && first !== answer) {
          const shorter = first.length < answer.length ? u.text : c.answer;
          const longer = first.length < answer.length ? c.answer : u.text;
          if (!hasName(longer, shorter.trim().replace(/[.!,]$/, ''))) continue;
        }
        if (sameQuote && /[“「『"]/u.test(u.evidence) && !quoteSpan(scene, c.evidence)) continue;
        const joined = sameQuote ? undefined : sharedReply(scene, u, c.evidence, answer);
        if (first && grounded && (joined || sameQuote) &&
          (first.includes(answer) || answer.includes(first) || (u.kind === 'progress' && evidence.includes(first)))) {
          if (joined) admission.hookQuotes.set(i, joined);
          admission.hooks.add(i);
        } else if (u.kind === 'answer' && !sameQuote && c.evidence.includes(c.answer.trim()) && quoteSpan(scene, c.answer)) {
          // 例如提取者只摘到人物说的名称，复核者却摘到了旁白里的解释。
          // 此处既不采信台词，也不把复核者的单次判断交给入库流程。
          admission.narrated.set(i, c.answer.trim());
        }
      } else if (c.key.startsWith('F')) {
        const f = ex.facts[i]!;
        // F 的 answer 可以复述候选。实际入库只采用经过 checkFact 验证的连续原句。
        if (!answer && (!f.kind || f.kind === 'world' || f.replaces)) continue;
        const pronoun = c.evidence.trim().match(englishPronoun)?.[0];
        if (!evidence.includes(answer) && !normalize(f.text).includes(answer)
          && !(/^[他她它]/.test(evidence) && answer.endsWith(evidence.slice(1)))
          && !(pronoun && evidence.length > normalize(pronoun).length && answer.endsWith(evidence.slice(normalize(pronoun).length)))) continue;
        const fragments = f.evidence.split(/…+|\.{3,}/).map(normalize).filter(Boolean);
        if (!overlaps(f.evidence) && !(fragments.length > 1 && fragments.every((t) => evidence.includes(t)))) {
          // 引文后的叙述可能才标出说话人，或点明此前是梦。两处必须紧邻且能定位到同一个原文区间。
          if (f.kind !== 'dream' && f.kind !== 'claim') continue;
          const start = scene.indexOf(f.evidence);
          const next = scene.indexOf(c.evidence);
          if (start < 0 || next < start + f.evidence.length || next > start + f.evidence.length + 35
            || scene.lastIndexOf(f.evidence) !== start || scene.lastIndexOf(c.evidence) !== next) continue;
          const joined = scene.slice(start, next + c.evidence.length);
          if (joined.length > 280 || (f.holder && !joined.includes(f.holder))) continue;
          if (f.kind === 'dream' ? !/梦里|梦境|一场梦/.test(c.evidence) && !englishDream.test(c.evidence)
            : !/说|传闻|听闻|的话|谎/.test(c.evidence) && !englishReport.test(c.evidence)) continue;
          admission.factQuotes.set(i, joined);
        }
        admission.facts.add(i);
        // Both passes cite the report, but the verifier may also quote the
        // narrator explicitly stating what the listener came to know. Retain
        // that sentence as a fallback, never a paraphrase of the report.
        if (f.holder && (f.kind === 'knows' || f.kind === 'unaware') && !f.replaces && c.evidence.length <= 280
          && c.evidence.includes(f.evidence.trim()) && c.evidence.trim() !== f.evidence.trim()) {
          const sentences = c.evidence.match(/[^。！？.!?；;\n]+[。.!]?/gu) ?? [];
          const explicit = sentences.map(s => s.trim().replace(/^[”」』"]\s*/u, '')).filter(s => s.startsWith(f.holder!)
            && normalize(s) === answer && /[。.!]$/u.test(s) && s.length <= 100 && scene.includes(s));
          if (explicit.length === 1) (admission.knowledgeSentences ??= new Map()).set(i, explicit[0]!);
        }
        // 第二次核对可能给出了含人物姓名的完整原句。只接受确实在原文中的连续引文。
        if (f.kind === 'world' && !f.holder) {
          const anchored = deniedAction(state, scene, f.text, f.evidence, c.evidence);
          if (anchored) admission.factQuotes.set(i, anchored);
        }
        if (!admission.factQuotes.has(i) && c.evidence.length <= 280 && (!scene.includes(f.evidence) ||
          (f.holder && c.evidence.includes(f.holder) && !f.evidence.includes(f.holder)))) {
          admission.factQuotes.set(i, c.evidence.trim());
        }
      } else if (c.key.startsWith('C')) {
        const change = ex.changes![i]!;
        const prior = admission.prior.get(i);
        if (!overlaps(change.effect)) continue;
        if (agreesOnCause(prior?.evidence ?? change.cause, c.answer)
          || (!prior && en && verifiedConsequence(change.cause, change.effect, c.answer, c.evidence))) admission.changes.add(i);
      }
    }
    for (const [i, h] of ex.newHooks.slice(0, 5).entries()) {
      const c = checks.get('N' + i);
      if (!c || admission.proposalQuotes?.has(i) || (c.verdict !== 'confirmed' && c.verdict !== 'partial')) continue;
      const quote = priorObject(scene, h, c.evidence, ex, admission);
      if (quote) (admission.proposalQuotes ??= new Map()).set(i, quote);
    }
    for (const [index, first] of repeated) {
      if (admission.hooks.has(first)) admission.hooks.add(index);
      const narration = admission.narrated.get(first);
      if (narration) admission.narrated.set(index, narration);
      const quote = admission.hookQuotes.get(first);
      if (quote) admission.hookQuotes.set(index, quote);
      if (admission.leads.has(first)) admission.leads.add(index);
      if (admission.cited.has(first)) admission.cited.add(index);
    }
  } catch (err) {
    if (!(err instanceof LlmError)) throw err;
    admission.error = err.message;
  }
  return admission;
}

/** 引文能包含一整段，复核者实际指出的原因也要与提取者一致。不能把段内别的事接到这个结果上。 */
function agreesOnCause(cause: string, answer: string) {
  if (english(cause)) {
    const clean = (s: string) => s.trim().replace(/\s+/g, ' ').replace(/[.!?;,]+$/, '');
    const a = clean(cause), b = clean(answer);
    if (normalize(a).length < 4 || normalize(b).length < 4) return false;
    if (englishNegation.test(a) !== englishNegation.test(b)) return false;
    return hasName(a, b) || hasName(b, a);
  }
  const clean = (s: string) => s.replace(/\s/gu, '').replace(/[。！？；，,;!?]+$/u, '');
  const a = clean(cause), b = clean(answer);
  return normalize(a).length >= 4 && normalize(b).length >= 4 && (a.includes(b) || b.includes(a));
}

const explanation = /之所以|原因|缘故|因为|由于|为了|为的是|源于|引起|引发|导致|使得|所致|造成|才会|在[^。！？\n]{2,36}后(?:才|就|会)?(?:发生|出现|形成|变成)/u;

function possibleExplanation(line: string) {
  if (english(line)) return line.length <= 100 && englishExplanation(line);
  return line.length <= 100 && explanation.test(line) && !prospective.test(line)
    && !/否认|不属实|不成立|被(?:推翻|否定|排除)|未能?证实|并非因为|不是因为|没(?:有|能)?(?:引发|导致|造成)/u.test(line);
}

/** 复核指向另一处时只取其逐字答案中完整的叙述句。不能截去句首的“听说”“他猜”或句末的否定。 */
function narratedSentences(state: State, source: Source, answer: string) {
  const span = quoteSpan(source.text, answer);
  if (!span) return [];
  const sentences: string[] = [];
  const en = english(answer);
  const sentence = en ? /[^.?!\r\n]+[.!](?=\s|$)/gu : /[^。！？!?\r\n]+[。！]/gu;
  const boundary = en ? /(?:^|[.!?\r\n])\s*$/u : /(?:^|[。！？!?\r\n])\s*$/u;
  for (const m of source.text.slice(span.start, span.end).matchAll(sentence)) {
    if (m.index === 0 && !boundary.test(source.text.slice(0, span.start))) continue;
    const line = m[0].trim();
    if (!possibleExplanation(line)) continue;
    const proof = locate(source, line);
    if (!proof || modality(source, proof.origin, line) !== 'world') continue;
    const content = normalize(line);
    const other = [...state.facts, ...(state.removed?.facts ?? [])].some((f) => {
      if (f.scene !== source.index) return false;
      return [f.evidence ?? '', f.text].map(normalize).some((entry) =>
        entry.length >= 4 && (entry.includes(content) || content.includes(entry)));
    });
    // 已有记录须走事实卡的确认流程，不绕过视角、撤销、作者删除等处理。
    if (!other) sentences.push(line);
  }
  return sentences;
}

/** 人物说出一个称呼，旁白才交代原因。候选来自已经核实的事实，或另一位读者对这道题独立摘出的叙述。
 * 再按原文编号核对，不能借此改旧答案或把人物说法当成事实。 */
export async function reviewNarratedReasons(book: Book, llm: Llm, state: State, ex: Extract, admitted: Admission,
  source: Source, slot: ExtractionSlot, rejected: Rejection[]) {
  if (admitted.error || (!admitted.narrated.size && (!admitted.hooks.size || !admitted.facts.size))) return;
  const evidence = new Map<string, string>();
  for (const i of admitted.facts) {
    const f = ex.facts[i]!;
    if (f.kind !== 'world' || f.replaces) continue;
    const quote = locate(source, admitted.factQuotes.get(i) ?? f.evidence);
    if (!quote || !possibleExplanation(quote.evidence)
      || modality(source, quote.origin, quote.evidence) !== 'world') continue;
    if (state.facts.some((v) => v.kind === 'world' && !v.until && v.text === f.text.trim()
      && v.origin?.scene === source.index && v.origin.revision === source.revision && v.origin.start === quote.origin.start
      && v.evidence === quote.evidence)) evidence.set('E' + i, quote.evidence);
  }
  if (!evidence.size && !admitted.narrated.size) return;
  const questions = new Map<string, { item: Update; question: string; choices: string[] }>();
  for (const i of new Set([...admitted.hooks, ...admitted.narrated.keys()])) {
    const u = ex.hookUpdates![i]!;
    if (u.kind !== 'answer' || !admitted.visibleHooks.has(u.id)) continue;
    const h = state.hooks.find((h) => h.id === u.id && h.status === 'open' && h.opened < source.index);
    if (!h || activeAnswers(h).has(u.part) || h.events?.some((e) =>
      e.part === u.part && e.kind === 'retract' && e.origin.scene === source.index)) continue;
    const question = hookQuestions(h)[u.part - 1];
    if (!question || (!/原因|为何|为什么|机制|缘故|原理|起因|动机/u.test(question) && !asksReason.test(question))) continue;
    const spoken = locate(source, u.evidence);
    if (!spoken || modality(source, spoken.origin, spoken.evidence) !== 'claim'
      || unspokenEvidence(source, spoken.origin, u.text)) continue;
    // In "Who mailed it, and why?" the second question has no subject of
    // its own. Match explanations against the event in the first part.
    const first = u.part > 1 && english(question) ? hookQuestions(h)[0] : '';
    const topic = (first ? first + ' ' + question : question).replace(/原因|为何|为什么|机制|缘故|原理|起因|动机|是什么|究竟|到底|这么做|这样做/gu, ' ');
    const answer = admitted.narrated.get(i);
    const choices = [...evidence].filter(([key, line]) => key.startsWith('E') && refersBack(state, topic, line)
      && (!answer || answer.includes(line))).map(([key]) => key);
    if (answer) {
      // 复核者没认可台词时，只能从其针对本问摘出的句子里选，不能串到另一问。
      for (const line of narratedSentences(state, source, answer)) {
        if (!refersBack(state, topic, line)) continue;
        const id = 'R' + i + '-' + choices.length;
        evidence.set(id, line);
        choices.push(id);
      }
    }
    if (choices.length) questions.set('Q' + i, { item: u, question: first ? question + ' (about: ' + first + ')' : question, choices });
  }
  if (!questions.size) return;
  const en = (await book.config()).language === 'en';
  const choices = new Set([...questions.values()].flatMap((q) => q.choices));
  const prompt = fill(await loadPrompt(book, 'verify-reason'), {
    questions: [...questions].map(([id, q]) => id + ' ' + q.question
      + (en ? ' (options: ' + q.choices.join(', ') + ')' : '（可选 ' + q.choices.join('、') + '）')).join('\n'),
    evidence: [...choices].map((id) => id + ' ' + evidence.get(id)).join('\n'), scene: source.text,
  });
  const response = z.object({ matches: z.array(z.object({
    question: z.string().meta({ enum: [...questions.keys()] }),
    evidence: z.string().meta({ enum: [...choices] }),
  })).max(10) });
  try {
    const { matches } = await extractJson(book, llm, slot,
      { step: 'verify-reason', temperature: 0, maxTokens: 360, prompt }, response, 1);
    const updates: Update[] = [];
    for (const { question, evidence: key } of matches) {
      const q = questions.get(question);
      if (!q?.choices.includes(key) || matches.filter((m) => m.question === question).length !== 1) continue;
      const quote = evidence.get(key)!;
      updates.push({ ...q.item, text: quote, evidence: quote });
    }
    recordUpdates(state, source, updates, new Set(updates.keys()), rejected, admitted.visibleHooks);
  } catch (err) {
    if (!(err instanceof LlmError)) throw err;
    rejected.push({ kind: '证据核对', text: '第 ' + source.index + ' 场的原因', reason: err.message });
  }
}

/** 隔了别的事件时，“因此”本身不能证明指代。至少要提到同一事物或动作，光是同名人物也不够。 */
function refersBack(state: State, cause: string, effect: string) {
  if (english(cause) && english(effect)) return englishRefersBack(state, cause, effect);
  const names = state.characters.flatMap((c) => [c.name, ...(c.aliases ?? [])]).filter((s) => s.length >= 2);
  const topic = (s: string) => names.reduce((t, n) => t.replaceAll(n, ' '), s)
    .replace(/因此|只好|不得不|因为|于是|终于|导致|所以|后来|当时|已经|这一|那一|从此|由此|才得以|只得|因而|造成|使得|结果|为此/g, ' ');
  const prior = topic(cause);
  const current = topic(effect);
  for (const item of prior.matchAll(/(?=([\p{L}\p{N}]{2}))/gu)) {
    if (current.includes(item[1]!)) return true;
  }
  return false;
}

/** 跨场只接受本次确实提供过、仍在当前书稿中的证据编号。 */
async function previousProof(book: Book, state: State, key: string, shown: string[], facts: Set<string>, pendingScenes?: ReadonlyMap<number, string | null>) {
  const match = /^C(\d+)-(\d+)$/.exec(key);
  let proof;
  if (match && shown.includes(key)) {
    const from = state.scenes.find((s) => s.index === Number(match[1]))?.changes?.[Number(match[2])];
    if (from) proof = { origin: from.effectAt, evidence: from.effect };
  } else if (/^F\d+$/.test(key) && facts.has(key)) {
    const f = state.facts[Number(key.slice(1))];
    if (f?.origin && f.evidence && currentWorld(f)) proof = { origin: f.origin, evidence: f.evidence };
  }
  if (!proof) return;
  const old = state.scenes.find((s) => s.index === proof.origin.scene);
  if (!old || (old.revision ?? old.createdAt) !== proof.origin.revision) return;
  // 编辑、移除章节时新稿还未发布，优先使用同一事务中将要保存的正文。
  const raw = pendingScenes?.has(old.index) ? pendingScenes.get(old.index)
    : await book.sceneText(old.index).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
      return undefined;
    });
  if (raw?.slice(proof.origin.start, proof.origin.end) === proof.evidence) {
    return { ...proof, atEnd: state.scenes.at(-1)?.index === old.index && !normalize(raw.slice(proof.origin.end)) };
  }
}
