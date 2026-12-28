import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Book, State, Origin } from './book.js';
import { fill, loadPrompt, type Sections } from './context.js';
import { extractJson, type ExtractionSlot } from './extraction-cache.js';
import { LlmError, type Llm } from './llm.js';
import type { Extract } from './pipeline.js';
import { currentWorld, quoteSpan } from './world.js';
import { activeAnswers, hookQuestions, similarQuestion } from './threads.js';
import { clip, normalize } from './text.js';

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
  leads: Set<number>;
  facts: Set<number>;
  checkedFacts: Set<number>;
  factQuotes: Map<number, string>;
  duplicates: Map<number, string>;
  changes: Set<number>;
  prior: Map<number, { origin: Origin; evidence: string }>;
  visibleHooks: Set<string>;
  visibleFacts: Set<string>;
  error?: string;
}

/** 核对只看问题和成稿，不给模型看规划目标和第一轮对答案的猜测。 */
export async function reviewStory(book: Book, llm: Llm, state: State, ex: Extract, scene: string, s: Sections,
  slot?: ExtractionSlot, pendingScenes?: ReadonlyMap<number, string | null>) {
  const shown = (name: string) => s.trace.find((t) => t.name === name)?.picks?.map((p) => p.key) ?? [];
  const admission: Admission = {
    hooks: new Set(), leads: new Set(), facts: new Set(), factQuotes: new Map(), duplicates: new Map(), checkedFacts: new Set(), changes: new Set(),
    prior: new Map(), visibleHooks: new Set([...shown('hooks'), ...shown('closedHooks')]),
    visibleFacts: new Set(shown('previousFacts')),
  };
  const rows: string[] = [];
  const firstQuestions = new Map<string, number>();
  const repeated = new Map<number, number>();
  for (const [i, u] of (ex.hookUpdates ?? []).slice(0, 10).entries()) {
    if (!admission.visibleHooks.has(u.id)) continue;
    const h = state.hooks.find((h) => h.id === u.id);
    if (!h || !quoteSpan(scene, u.evidence) || !u.evidence.includes(u.text.trim())) continue;
    const q = hookQuestions(h)[u.part - 1];
    if (!q) continue;
    const old = activeAnswers(h).get(u.part)?.text;
    // 同一场可能既问“谁做的”，又问“谁做的、为什么”。重复发问容易把两问的答案混在一起。
    // 只合并同场开出、题面相同且两份提取逐字一致的第一问。后续各问的指代取决于前文，仍须分别核对。
    if (u.kind === 'answer' && u.part === 1 && !old && h.status === 'open') {
      const question = q.trim().replace(/[？?]$/u, '').replace(/(?:究竟|到底)(?=是?谁|为何|为什么|何时|在哪里|哪[个天里])/gu, '');
      const signature = JSON.stringify([h.opened, question, u.text.trim(), u.evidence.trim()]);
      const prior = firstQuestions.get(signature);
      if (prior !== undefined) {
        repeated.set(i, prior);
        continue;
      }
      firstQuestions.set(signature, i);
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
    if (!f.replaces && f.kind === 'world' && f.evidence.includes(f.text) && !/[“”问说梦谎猜]/.test(f.evidence)) continue;
    admission.checkedFacts.add(i);
    const old = admission.visibleFacts.has(f.replaces ?? '') ? state.facts[Number(f.replaces!.slice(1))] : undefined;
    rows.push('F' + i + ' ' + f.kind + ' ' + clip(f.holder ?? '', 20) + '：' + clip(f.text, 100)
      + (old ? '，并且明确取代“' + clip(old.text, 100) + '”' : ''));
  }
  for (const [i, c] of (ex.changes ?? []).slice(0, 3).entries()) {
    const prior = await previousProof(book, state, c.cause, shown('priorChanges'), admission.visibleFacts, pendingScenes);
    if (!prior && /^(?:F\d+|C\d+-\d+)$/.test(c.cause)) continue;
    if (!prior) {
      rows.push('C' + i + ' “' + clip(c.effect, 100) + '”确已发生吗？具体由什么造成？');
      continue;
    }
    if (!quoteSpan(scene, c.effect)) continue;
    const adjacent = prior.atEnd && !slot?.part && scene.trimStart().startsWith(c.effect.trim());
    if (!adjacent && !refersBack(state, prior.evidence, c.effect)) continue;
    admission.prior.set(i, { origin: prior.origin, evidence: prior.evidence });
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
  const keys = new Set(rows.map((row) => row.slice(0, row.indexOf(' '))));
  const response = ReviewSchema.extend({
    checks: z.array(ReviewSchema.shape.checks.element.extend({ key: z.string().meta({ enum: [...keys] }) })),
  });
  const proposals = ex.newHooks.slice(0, 5).map((h, i) => 'N' + i + ' ' + clip(h.text, 100));
  const dedupe = proposals.length && admission.visibleHooks.size
    ? [...proposals, s.vars.hooks, s.vars.closedHooks].join('\n') : '';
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
      if (!raw?.evidence.trim()) continue;
      // 与最终入库共用定位规则。模型常会略去段间换行，核对时还原连续原文。
      const span = scene.includes(raw.evidence.trim()) ? undefined : quoteSpan(scene, raw.evidence);
      const c = span ? { ...raw, evidence: scene.slice(span.start, span.end) } : raw;
      const i = Number(c.key.slice(1));
      // 两次都读到了同一个动作，但核对者认为还缺证据。只保留连续原句，不把提取的答案写入问题。
      if (c.verdict === 'partial' && c.key.startsWith('H') && c.missing.trim() && scene.includes(c.evidence.trim())) {
        const update = ex.hookUpdates![i]!;
        const quote = update.evidence.trim();
        if (update.kind === 'answer' && update.text.trim() && quote.length <= 100 && c.evidence.includes(quote)
          && quote.includes(update.text.trim()) && normalize(quote).length >= normalize(update.text).length + 3) {
          admission.leads.add(i);
        }
      }
      if (c.verdict !== 'confirmed' || c.missing.trim()) continue;
      if (!scene.includes(c.evidence.trim())) {
        // 因果的两端本来就分别定位。复核者分开摘录时，两端必须逐字对应、顺序一致。
        const link = c.key.startsWith('C') && ex.changes?.[i];
        const pair = c.evidence.split(/…+|\.{3,}/).map((part) => part.trim());
        if (link && agreesOnCause(link.cause, c.answer) && pair.length === 2 && pair[0]!.includes(link.cause) && pair[1]!.includes(link.effect)
          && pair.every((q) => scene.includes(q))) admission.changes.add(i);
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
        // 复核引文可能用“他”，但第一段引文必须同时含有这个名字和复核过的那句动作。
        const grounded = evidence.includes(answer) || (normalize(u.evidence).includes(answer) && /[他她它]/.test(evidence));
        if (first && grounded && overlaps(u.evidence) &&
          (first.includes(answer) || answer.includes(first) || (u.kind === 'progress' && evidence.includes(first)))) {
          admission.hooks.add(i);
        }
      } else if (c.key.startsWith('F')) {
        const f = ex.facts[i]!;
        // F 的 answer 可以复述候选。实际入库只采用经过 checkFact 验证的连续原句。
        if (!answer && (!f.kind || f.kind === 'world' || f.replaces)) continue;
        if (!evidence.includes(answer) && !normalize(f.text).includes(answer)
          && !(/^[他她它]/.test(evidence) && answer.endsWith(evidence.slice(1)))) continue;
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
          if (f.kind === 'dream' ? !/梦里|梦境|一场梦/.test(c.evidence) : !/说|传闻|听闻|的话|谎/.test(c.evidence)) continue;
          admission.factQuotes.set(i, joined);
        }
        admission.facts.add(i);
        // 第二次核对可能给出了含人物姓名的完整原句。只接受确实在原文中的连续引文。
        if (!admission.factQuotes.has(i) && c.evidence.length <= 280 && (!scene.includes(f.evidence) ||
          (f.holder && c.evidence.includes(f.holder) && !f.evidence.includes(f.holder)))) {
          admission.factQuotes.set(i, c.evidence.trim());
        }
      } else if (c.key.startsWith('C')) {
        const change = ex.changes![i]!;
        const prior = admission.prior.get(i);
        if (overlaps(change.effect) && agreesOnCause(prior?.evidence ?? change.cause, c.answer)) admission.changes.add(i);
      }
    }
    for (const [index, first] of repeated) {
      if (admission.hooks.has(first)) admission.hooks.add(index);
      if (admission.leads.has(first)) admission.leads.add(index);
    }
  } catch (err) {
    if (!(err instanceof LlmError)) throw err;
    admission.error = err.message;
  }
  return admission;
}

/** 引文能包含一整段，复核者实际指出的原因也要与提取者一致。不能把段内别的事接到这个结果上。 */
function agreesOnCause(cause: string, answer: string) {
  const clean = (s: string) => s.replace(/\s/gu, '').replace(/[。！？；，,;!?]+$/u, '');
  const a = clean(cause), b = clean(answer);
  return normalize(a).length >= 4 && normalize(b).length >= 4 && (a.includes(b) || b.includes(a));
}

/** 隔了别的事件时，“因此”本身不能证明指代。至少要提到同一事物或动作，光是同名人物也不够。 */
function refersBack(state: State, cause: string, effect: string) {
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
