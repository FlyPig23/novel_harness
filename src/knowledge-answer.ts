/** 只在作者追问一次未获答复的提问者是否知情时取证。没答话也可能通过别处得知。 */
import { z } from 'zod';
import { sameSceneText, sceneRevision, type Book, type Origin, type State } from './book.js';
import type { Sections } from './context.js';
import { InvalidModelReply, type Llm } from './llm.js';
import { narrativeSpans } from './narration.js';
import { findCharacter, formsOf } from './relations.js';
import { bigrams, type Memory } from './retrieve.js';
import { viewpoints } from './viewpoint.js';
import { checkFact, chineseKnowledgeTopic } from './world.js';
import { english, englishClauses, englishTerms, hasName } from './english-evidence.js';
import { directKnowledgeTopic, explicitKnowledge, limitedKnowledge } from './english-memory.js';

const knowledge = /^(?:是否|已经|是|怎么|如何|从哪[儿里]|到底|当时|早就|真的|还|不|并不|才|才会){0,4}(?:知道|知情|知晓|得知|获悉|确认)/u;
const knowledgeEn = /^\s+(?:(?:still|already|ever|then|finally|now|not|had|has|have|was|is|were|really|actually|yet)\s+)*(?:know[s]?|known|knew|hear[d]?|learn(?:ed|t)?|aware|unaware|find out|found out|discover(?:ed)?)\b/i;

export type AnswerSource = { origin: Origin; quote: string };

/** A link proves only where a quote appears. The model never supplies
 * offsets, paths or revisions. Limit reads to a few cited, in-scope scenes. */
export async function locateQuotedSource(book: Book, state: State, answer: string): Promise<AnswerSource | undefined> {
  const quotes = [...new Set([...answer.matchAll(/“([^“”\r\n]{6,320})”|「([^「」\r\n]{6,320})」|"([^"\r\n]{6,320})"/gu)]
    .map(m => (m[1] ?? m[2] ?? m[3]!).trim()).filter(t => t.length >= 6))].slice(0, 6);
  if (!quotes.length) return;
  const indices = [...new Set([...answer.matchAll(/第\s*([0-9]{1,7})\s*场|\bscene\s*#?(\d{1,7})\b/giu)]
    .map(m => Number(m[1] ?? m[2])))];
  return locateInScenes(book, state, indices, quotes, true);
}

export async function locateInScenes(book: Book, state: State, indices: number[], quotes: string[],
  nestedPunctuation = false): Promise<AnswerSource | undefined> {
  if (!indices.length || indices.length > 4) return;
  const results = new Map<string, AnswerSource | null>();
  for (const scene of indices) {
    const meta = state.scenes[scene - 1];
    if (!meta?.contentHash || meta.index !== scene) continue;
    const text = await book.sceneText(scene).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
      return undefined;
    });
    if (!text || !sameSceneText(meta, text)) continue;
    for (const quote of quotes) {
      // Quoting dialogue in Chinese commonly turns “…” into ‘…’ inside an
      // outer quote. Accept only that paired change, require a unique match
      // across both forms, and send the actual manuscript slice to the UI.
      const alternative = nestedPunctuation ? quote.replace(/([：:])‘([^‘’“”\n]+)’/gu, '$1“$2”') : quote;
      for (const form of new Set([quote, alternative])) {
        const start = text.indexOf(form);
        if (start < 0) continue;
        if (results.has(quote) || text.indexOf(form, start + 1) >= 0) results.set(quote, null);
        else results.set(quote, { origin: { scene, revision: sceneRevision(meta), start, end: start + form.length },
          quote: text.slice(start, start + form.length) });
      }
    }
  }
  for (const quote of quotes) {
    const source = results.get(quote);
    if (source) return source;
  }
}

/** Only answer a simple yes/no question directly. The caller selects the
 * appropriate historical state first. A missing or stale citation must fall
 * back to search, never to a confident negative answer. */
export async function directKnowledgeAnswer(book: Book, state: State, question: string,
  cite?: (source: AnswerSource) => void): Promise<string | undefined> {
  const q = question.trim().replace(/[?？]$/, '').trim().replace(/\s+yet$/i, '');
  const zh = /^([\p{Script=Han}]{1,12}?)(?:(?:是否|现在|当时|已经|已|终于|还|早就)){0,3}(?:知道|知晓|得知|获悉)了?([\p{Script=Han}]{2,32}?)(?:了?[吗么]|了)?$/u.exec(q);
  const m = zh ?? /^(?:does|did|do|has|have|had|is|are|was|were)\s+(.+?)\s+(?:(?:now|already|still|finally)\s+)?(?:know|learn|learned|learnt|aware of)\s+([^?;!,\r\n]+)$/i.exec(q);
  if (!m || /\b(?:and|or|whether|not|if|before|since|after|during|why|how|when|scene|where|from|via|through|without|by)\b/i.test(m[2]!)) return;
  const cast = state.characters.filter((c) => formsOf(c).some((n) => n.toLowerCase() === m[1]!.toLowerCase()));
  if (cast.length !== 1) return;
  const who = cast[0]!;
  const names = formsOf(who);
  const all = state.characters.flatMap(formsOf);
  const subject = (line: string) => zh ? chineseKnowledgeTopic(line, names, all) : directKnowledgeTopic(line, names, all);
  const topic = subject(who.name + (zh ? '知道' : ' knows ') + m[2]);
  if (!topic) return;
  const hits = state.facts.filter((f) => !f.until && f.holder === who.name && (f.kind === 'knows' || f.kind === 'unaware')
    && (subject(f.text) === topic || (f.evidence && subject(f.evidence) === topic)));
  if (hits.length !== 1) return;
  const fact = hits[0]!;
  // A later author note or an unresolved change deserves a full reading.
  if (viewpoints(state).some(c => names.includes(c.holder) && c.origin.scene >= fact.scene)) return;
  const { origin, evidence } = fact;
  if (!origin || !evidence || subject(evidence) !== topic) return;
  if (zh ? !chineseKnowledgeTopic(evidence, names, all, fact.kind) : !explicitKnowledge(evidence)) return;
  const meta = state.scenes.find((s) => s.index === fact.scene && s.index === origin.scene && sceneRevision(s) === origin.revision);
  if (!meta) return;
  const text = await book.sceneText(meta.index).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
    return undefined; // The author may have removed this scene while the question was in flight.
  });
  if (!text || !sameSceneText(meta, text) || text.slice(origin.start, origin.end) !== evidence) return;
  const proof = checkFact(state, { text, index: meta.index, revision: origin.revision, offset: 0 }, { ...fact, evidence }, []);
  if (!proof || proof.kind !== fact.kind || proof.origin?.start !== origin.start || proof.origin.end !== origin.end) return;
  if (zh) {
    const before = text.slice(0, origin.start).trimEnd();
    const after = text.slice(origin.end).trimStart();
    if ((before && !/[。！？]$/u.test(before)) || (after && !/[。！]$/u.test(evidence) && !/^[。！]/u.test(after))) return;
    cite?.({ origin, quote: evidence });
    return who.name + (fact.kind === 'knows' ? '已知情。' : '当时并不知情。') + '\n第' + meta.index + '场原文“' + evidence + '”';
  }
  cite?.({ origin, quote: evidence });
  const present = /^(does|do|is|are)\b/i.test(q);
  const answer = fact.kind === 'knows' ? 'Yes, ' + who.name + (present ? ' knows.' : ' knew.')
    : 'No, ' + who.name + (present ? ' does not know.' : ' did not know.');
  return answer + '\nScene ' + meta.index + ' — “' + evidence + '”';
}

/** 问到几个人、几件不同的事时，仍交给普通问答逐项回答。 */
export function unansweredQuery(state: State, mem: Memory, sections: Sections, parts: string[]) {
  const query = parts[0];
  if (!query || parts.length > 2 || /[和与及、]|另外|还有|以及|\band\b/iu.test(query)) return;
  const en = english(query);
  const followup = en ? /^(?:how|where|from whom)(?: (?:did|does|would) (?:he|she|they) (?:know|learn|find out)(?: it| that)?)?$/i
    : /^(?:他|她|对方)?(?:是|又)?(?:怎么|从哪[儿里]|如何|凭什么)(?:才|会|能)?(?:知道|得知|知晓|获悉|确认)(?:的|这件事|这点|此事)*$/u;
  if (parts[1] && !followup.test(parts[1].trim())) return;
  const at = en ? query.match(/\bscene\s*#?(\d+)\b/i) : query.match(/第\s*(\d+)\s*场/u);
  const earlier = en ? /\bbefore\s+(?:scene|the start of scene)\b/i.test(query) : /^第\s*\d+\s*场(?:之前|前)/u.test(query.slice(at?.index));
  const cutoff = at ? Number(at[1]) - (earlier ? 1 : 0) : state.scenes.length;
  const matches = mem.summaries.items.flatMap((item) => {
    const pending = item.unanswered;
    if (!pending || item.order > cutoff || !sections.vars.summaries?.includes(item.line)) return [];
    const person = findCharacter(state.characters, pending.speaker);
    if (!person) return [];
    const forms = formsOf(person);
    const verb = en ? knowledgeEn : knowledge;
    const who = forms.find((n) => hasName(query, n) && verb.test(query.slice(query.indexOf(n) + n.length)));
    if (!who) return [];
    const subject = query.slice(query.indexOf(who) + who.length).replace(verb, '').replace(/\bscene\s*#?\d+\b/i, '');
    const topic = state.characters.flatMap(formsOf).reduce((s, n) => s.replaceAll(n, ' '), subject);
    const terms = en ? englishTerms(topic).filter((w) => englishTerms(pending.question).includes(w)) : bigrams(topic).filter((g) => pending.context.includes(g));
    if (!terms.length) return [];
    return [{ ...pending, name: person.name, scene: item.order, terms, cutoff, language: en ? 'en' as const : 'zh' as const }];
  });
  return matches.length === 1 ? matches[0] : undefined;
}

const Answer = z.object({ status: z.enum(['知道', '不知道', '未交代']), scene: z.number().int(), evidence: z.string() });
const EnglishAnswer = Answer.extend({ status: z.enum(['knows', 'unaware', 'unknown']) });

/** 先核对再显示。取证用原来的那一次问答请求，不能把未核实的回答流给网页或终端。 */
export async function answerWithEvidence(book: Book, llm: Llm, state: State, sections: Sections,
  probe: NonNullable<ReturnType<typeof unansweredQuery>>, prompt: string, cite?: (source: AnswerSource) => void) {
  const { name, speaker, question, scene, terms, cutoff } = probe;
  const en = probe.language === 'en';
  const exchange = en ? 'In scene ' + scene + ', ' + speaker + ' asked ' + question + ' The manuscript gives no clear reply.'
    : '第' + scene + '场，' + speaker + '问' + question + '原文没有写出明确的答复。';
  let reply: z.infer<typeof Answer> | z.infer<typeof EnglishAnswer>;
  try {
    const request = { step: 'ask', prompt, temperature: 0.1, maxTokens: 400 };
    reply = en ? await llm.json(request, EnglishAnswer, 0) : await llm.json(request, Answer, 0);
  } catch (error) {
    if (!(error instanceof InvalidModelReply)) throw error;
    return (en ? 'The model returned no verifiable evidence. ' : '模型没有返回可核对的记录。') + exchange;
  }
  const evidence = reply.evidence.trim();
  const meta = state.scenes.find((s) => s.index === reply.scene && s.index <= cutoff);
  const mentions = (s: string) => terms.some((g) => en ? englishTerms(s).includes(g) : s.includes(g));
  if (!['未交代', 'unknown'].includes(reply.status) && meta && evidence.length <= 100 && mentions(evidence)
    && [sections.vars.passages, sections.vars.recent].some((p) => p?.includes(evidence))) {
    const text = await book.sceneText(meta.index);
    const kind = reply.status === '知道' || reply.status === 'knows' ? 'knows' : 'unaware';
    const forms = formsOf(findCharacter(state.characters, name) ?? { name });
    const clauses = en ? englishClauses(evidence) : evidence.split(/[，,。！？?!；;\n]/u);
    const linked = clauses.some((clause) => forms.some((n) => hasName(clause, n)) && mentions(clause));
    const proof = linked && sameSceneText(meta, text) && checkFact(state, {
      text, index: meta.index, revision: sceneRevision(meta), offset: 0, spans: narrativeSpans(text),
    }, { text: evidence, evidence, kind, holder: name }, []);
    if (proof && proof.kind === kind && !(en && kind === 'knows' && limitedKnowledge(evidence))) {
      if (proof.origin && proof.evidence) cite?.({ origin: proof.origin, quote: proof.evidence });
      if (en) return name + (kind === 'knows' ? ' knew.' : ' was unaware.') + '\nScene ' + meta.index + ' — “' + proof.evidence + '”';
      return name + (kind === 'knows' ? '已知情。' : '当时并不知情。') + '\n第' + meta.index + '场原文“' + proof.evidence + '”';
    }
  }
  return en ? 'There is not enough evidence to tell whether ' + name + ' knew. ' + exchange
    : '资料里没有足够的依据判断' + name + '是否知情。' + exchange;
}
