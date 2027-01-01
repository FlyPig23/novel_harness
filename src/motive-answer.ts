import { z } from 'zod';
import type { Book, State } from './book.js';
import { LIMITS, type Sections } from './context.js';
import { connectsChanges, type Memory } from './retrieve.js';
import { InvalidModelReply, type Llm } from './llm.js';
import { locateInScenes, type AnswerSource } from './knowledge-answer.js';

/** One question about intent can be answered with the author's words. A
 * multipart question, or a request for ideas, needs the regular conversation. */
export function asksMotive(parts: string[], en: boolean) {
  if (parts.length !== 1) return false;
  const q = parts[0]!;
  if (en) {
    if (/\b(?:could|might|perhaps|suggest|imagine|would|and (?:who|what|how|why|where|when))\b/i.test(q)) return false;
    // In “what did she need it for?” the author may paraphrase both
    // the object and the action. “What did she ask for?” asks for an object.
    const purpose = /\bwhat (?:did|does|do) .{1,60} (?:need|want|use|keep|save|bring|buy|take|borrow|reserve|carry|pack|set aside) .{1,80} for[.?!\s]*$/i;
    const indirect = /\bwhat .{1,60} (?:was|is|were|are) (?:trying|planning|hoping|intending|meant) to\b/i;
    return purpose.test(q) || indirect.test(q)
      || /\b(?:why|for whom|what (?:was|is|were|are) .{1,64} (?:for|trying to|hoping to|planning to)|what (?:prompted|made|drove|motivated)|(?:did|does) .{1,80} (?:because|in order to|so that|for fear)|purpose|motivation|motive|reason(?:s)? (?:for|behind|why)|who .{1,64} for)\b/i.test(q);
  }
  return /为什么|为何|为啥|干[嘛吗]|什么(?:原因|目的|缘故|用意|打算)|动机|(?:想|要|打算|准备|指望|希望).{0,24}(?:干什么|做什么|什么|哪样|什么用)|怎么(?:偏|会|突然|就|又|非|反倒)|(?:是|为了)(?:嫌|想|怕|因为|担心|图|舍不得|为了|打算|不愿|不想).{1,45}(?:吗|么|吧)$|图什么|[留送备做买订]给谁|给谁(?:留|准备|买|订|做)|为谁/u.test(q)
    && !/猜|设想|建议|构思|可能|你觉得|以及|(?:[，,、]|还有|并且|又)(?:是?谁|又?为什么|又?为何|怎样|怎么|哪|何时)/u.test(q);
}

/** A single quotation cannot explain a chain spread across scenes.
 * A connected passage may already have been selected for its recency. */
export function needsPlotContext(s: Sections, mem: Memory) {
  const picks = s.trace.find(t => t.name === 'outcomes')?.picks ?? [];
  if (picks.some(p => p.why === 'cause' || p.why === 'effect')) return true;
  const active = new Set(picks.filter(p => p.why === 'relevant').map(p => p.key));
  if (!active.size) return false;
  const selected = new Set(picks.map(p => p.key));
  const links = mem.outcomes.items.filter(c => c.change && selected.has(c.key));
  return links.some(({ key, change: link }) => {
    if (!link || !active.has(key)) return false;
    if (link.causeAt.scene !== link.effectAt.scene) return true;
    return links.some(({ change: other }) => other && other !== link && (connectsChanges(link, other) || connectsChanges(other, link)));
  });
}

// The regular context joins scenes with a newline. Number the exact tail
// selected for the model so it can cite an earlier scene, even after a cut.
export function numberedScenes(tail: string, sources: { index: number; length: number }[], en: boolean) {
  const lines: string[] = [];
  let end = tail.length, remaining = LIMITS.recent;
  for (const { index, length } of sources) {
    if (end <= 0) break;
    const label = en ? 'Scene ' + index + '\n' : '第' + index + '场\n';
    if (remaining <= label.length) break;
    let start = Math.max(0, end - length, end - remaining + label.length);
    if (/[\uDC00-\uDFFF]/u.test(tail[start] ?? '')) start++;
    if (end > start) {
      lines.unshift(label + tail.slice(start, end));
      remaining -= end - start + label.length + 1;
    }
    end -= length + 1;
  }
  return lines.join('\n');
}

export function motiveInstruction(en: boolean) {
  return en
    ? 'For this question return only JSON {"status":"stated"|"attributed"|"unknown","scene":1,"evidence":"..."}. Copy the SHORT passage that gives BOTH the action and its reason or intended recipient, verbatim from one manuscript scene, up to 320 characters. If a character claims a reason, use attributed. A thought, fact, or event next to an action is not its cause unless the text connects them. Preserve deliberate omissions. If the link is missing, use unknown with the passage showing the action alone, or 0 and an empty string. Do not include a guessed explanation.'
    : '本题仅输出 JSON，字段为 status、scene（场号）、evidence（从同一场正文连续照抄的短引文，最多 320 字）。原文明说了这个动作的原因、目的或对象，用 stated，引文要同时包含动作和理由或对象。人物自己给出的解释用 attributed。前后相邻不代表因果，知道或不知道某件事也不能直接解释动机。没有写明联系用 unknown，原文只摘动作。找不到原句就填 0 和空串。不要推测，也不要改写原文。';
}

const Reply = z.object({
  status: z.enum(['stated', 'attributed', 'unknown']),
  scene: z.number().int().nonnegative(), evidence: z.string().max(320),
});

/** The provider selects a passage, never the prose displayed as an explanation.
 * A quote must be present in both the selected context and that scene revision.
 * A failed lookup is different from a deliberate gap in the story. */
export async function answerMotive(book: Book, llm: Llm, state: State, s: Sections, prompt: string,
  cite?: (source: AnswerSource) => void) {
  const en = s.language === 'en';
  const missing = en ? 'The passages I found leave that open.' : '查到的资料里没有写明这一点。';
  const unverified = en ? 'I could not verify the passage in this version of the manuscript.' : '这次没能在当前书稿中核对到对应的原句。';
  const start = llm.calls.length;
  let reply;
  try {
    reply = await llm.json({ step: 'ask', prompt, temperature: 0.1, maxTokens: 540 }, Reply, 0);
  } catch (error) {
    if (!(error instanceof InvalidModelReply)) throw error;
    // Earlier recordings and plain-text providers may decline to answer
    // without an envelope. Never accept a rationale or truncated output here.
    const call = llm.calls[start];
    if (call?.step === 'ask' && call.stopReason !== 'length' && llm.calls.length === start + 1
      && /^(?:资料里没有。?|not established\.?)$/iu.test(call.output.trim())) return missing;
    return unverified;
  }
  const quote = reply.evidence.trim();
  const unknown = reply.status === 'unknown';
  if (quote.length < 6 || ![s.vars.recent, s.vars.passages].some(v => v?.includes(quote))) return unknown ? missing : unverified;
  const source = await locateInScenes(book, state, [reply.scene], [quote]);
  if (!source) return unknown ? missing : unverified;
  cite?.(source);
  const passage = en ? 'Scene ' + reply.scene + ' — “' + quote + '”' : '第' + reply.scene + '场原文“' + quote + '”';
  if (unknown) return missing + '\n' + passage;
  if (reply.status === 'attributed') return (en ? 'The character gives this explanation.' : '这是人物自己的说法。') + '\n' + passage;
  return passage;
}
