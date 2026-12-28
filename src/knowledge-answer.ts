/** 只在作者追问一次未获答复的提问者是否知情时取证。没答话也可能通过别处得知。 */
import { z } from 'zod';
import { sameSceneText, sceneRevision, type Book, type State } from './book.js';
import type { Sections } from './context.js';
import { InvalidModelReply, type Llm } from './llm.js';
import { narrativeSpans } from './narration.js';
import { findCharacter, formsOf } from './relations.js';
import { bigrams, type Memory } from './retrieve.js';
import { checkFact } from './world.js';

const knowledge = /^(?:是否|已经|是|怎么|如何|从哪[儿里]|到底|当时|早就|真的|还|不|并不|才|才会){0,4}(?:知道|知情|知晓|得知|获悉|确认)/u;

/** 问到几个人、几件不同的事时，仍交给普通问答逐项回答。 */
export function unansweredQuery(state: State, mem: Memory, sections: Sections, parts: string[]) {
  const query = parts[0];
  if (!query || parts.length > 2 || /[和与及、]|另外|还有|以及/u.test(query)) return;
  if (parts[1] && !/^(?:他|她|对方)?(?:是|又)?(?:怎么|从哪[儿里]|如何|凭什么)(?:才|会|能)?(?:知道|得知|知晓|获悉|确认)(?:的|这件事|这点|此事)*$/u.test(parts[1].trim())) return;
  const at = query.match(/第\s*(\d+)\s*场/u);
  const cutoff = at ? Number(at[1]) - (/^第\s*\d+\s*场(?:之前|前)/u.test(query.slice(at.index)) ? 1 : 0) : state.scenes.length;
  const matches = mem.summaries.items.flatMap((item) => {
    const pending = item.unanswered;
    if (!pending || item.order > cutoff || !sections.vars.summaries?.includes(item.line)) return [];
    const person = findCharacter(state.characters, pending.speaker);
    if (!person) return [];
    const forms = formsOf(person);
    const who = forms.find((n) => query.includes(n) && knowledge.test(query.slice(query.indexOf(n) + n.length)));
    if (!who) return [];
    const subject = query.slice(query.indexOf(who) + who.length).replace(knowledge, '');
    const topic = state.characters.flatMap(formsOf).reduce((s, n) => s.replaceAll(n, ' '), subject);
    const terms = bigrams(topic).filter((g) => pending.context.includes(g));
    if (!terms.length) return [];
    return [{ ...pending, name: person.name, scene: item.order, terms, cutoff }];
  });
  return matches.length === 1 ? matches[0] : undefined;
}

const Answer = z.object({ status: z.enum(['知道', '不知道', '未交代']), scene: z.number().int(), evidence: z.string() });

/** 先核对再显示。取证用原来的那一次问答请求，不能把未核实的回答流给网页或终端。 */
export async function answerWithEvidence(book: Book, llm: Llm, state: State, sections: Sections,
  probe: NonNullable<ReturnType<typeof unansweredQuery>>, prompt: string) {
  const { name, speaker, question, scene, terms, cutoff } = probe;
  const exchange = '第' + scene + '场，' + speaker + '问' + question + '原文没有写出明确的答复。';
  let reply: z.infer<typeof Answer>;
  try {
    reply = await llm.json({ step: 'ask', prompt, temperature: 0.1, maxTokens: 400 }, Answer, 0);
  } catch (error) {
    if (!(error instanceof InvalidModelReply)) throw error;
    return '模型没有返回可核对的记录。' + exchange;
  }
  const evidence = reply.evidence.trim();
  const meta = state.scenes.find((s) => s.index === reply.scene && s.index <= cutoff);
  if (reply.status !== '未交代' && meta && evidence.length <= 100 && terms.some((g) => evidence.includes(g))
    && [sections.vars.passages, sections.vars.recent].some((p) => p?.includes(evidence))) {
    const text = await book.sceneText(meta.index);
    const kind = reply.status === '知道' ? 'knows' : 'unaware';
    const forms = formsOf(findCharacter(state.characters, name) ?? { name });
    const linked = evidence.split(/[，,。！？?!；;\n]/u).some((clause) => forms.some((n) => clause.includes(n))
      && terms.some((g) => clause.includes(g)));
    const proof = linked && sameSceneText(meta, text) && checkFact(state, {
      text, index: meta.index, revision: sceneRevision(meta), offset: 0, spans: narrativeSpans(text),
    }, { text: evidence, evidence, kind, holder: name }, []);
    if (proof && proof.kind === kind) {
      return name + (kind === 'knows' ? '已知情。' : '当时并不知情。') + '\n第' + meta.index + '场原文“' + proof.evidence + '”';
    }
  }
  return '资料里没有足够的依据判断' + name + '是否知情。' + exchange;
}
