/** 一条悬念的历史只追加。状态由最后一份仍有效的答案推导，进展不能替代答案。 */
import { z } from 'zod';
import type { Change, Hook, HookEvent, State, Origin } from './book.js';
import { clip, normalize } from './text.js';
import { ground, invalidateDescriptions, locate, modality, type Rejection, type Source } from './world.js';

export const UpdateSchema = z.object({
  id: z.string(), part: z.number().int(), kind: z.enum(['progress', 'answer', 'retract']),
  text: z.string(), evidence: z.string(),
});
export type Update = z.infer<typeof UpdateSchema>;
export const ChangeClaimSchema = z.object({ cause: z.string(), effect: z.string() });

/** 兼容旧书的复合悬念。只在后半句也像问题时拆分，保留原词。 */
export function questions(text: string): string[] {
  const parts = text.split(/(?:[？?，,、；;]|以及|并且|和(?=为什|何时|何人|谁)|又(?=是?为什|是?谁|是?何))\s*(?=(?:又|还|到底|究竟|那|他|她|它|是|为何|为什|何时|谁|哪|怎样|如何|几时|什么)|[^，、？?。；;]{1,14}(?:是谁|什么|为何|为什|哪|如何|几时|何时))/u)
    .map((s) => s.trim()).filter(Boolean);
  const interrogative = /谁|哪|怎么|怎样|如何|何|几|为什么|什么|能否|是否|有无|吗|缘故|原因|动机|去向|身份|下落|时间|日期/;
  if (parts.length < 2 || parts.length > 6 || !parts.every((p) => interrogative.test(p))) return [text];
  return parts;
}

export const hookQuestions = (h: Hook) => h.questions?.length ? h.questions : questions(h.text);
export function activeAnswers(h: Hook) {
  const answers = new Map<number, HookEvent>();
  for (const event of h.events ?? []) {
    if (event.kind === 'answer') answers.set(event.part, event);
    if (event.kind === 'retract') answers.delete(event.part);
  }
  return answers;
}

export function refreshHook(h: Hook) {
  const answers = activeAnswers(h);
  if (hookQuestions(h).every((_, i) => answers.has(i + 1))) {
    h.status = 'resolved';
    h.resolved = Math.max(...[...answers.values()].map((event) => event.origin.scene));
  } else {
    h.status = 'open';
    delete h.resolved;
  }
}

/** 未回答的部分不能被已经揭示的信息淹没。 */
export function progressText(h: Hook): string {
  const answers = activeAnswers(h);
  const parts = hookQuestions(h);
  const notes = parts.flatMap((q, i) => {
    const answer = answers.get(i + 1);
    if (answer) return ['第' + answer.origin.scene + '场已答' + (parts.length > 1 ? (i + 1) : '') + '：' + clip(answer.text, 36)];
    return parts.length > 1 ? ['待答' + (i + 1) + '：' + clip(q, 26)] : [];
  });
  const last = h.events?.at(-1);
  if (last && last.kind !== 'answer') {
    notes.push('第' + last.origin.scene + '场' + (last.kind === 'progress' ? '进展' : '推翻') + '：' + clip(last.text, 40));
  }
  return notes.join('；');
}

/** 某人说了什么与他说的事是否为真，是两个问题。 */
export function completedAnswer(question: string, text: string, proof: { origin: Origin; evidence: string }, source: Source) {
  const { origin, evidence } = proof;
  const mode = modality(source, origin, evidence);
  if (mode !== 'world') {
    if (mode !== 'claim' || !/答复|回应|说了什么|怎么回答/.test(question)
      || !/亲口|明确|正式|当面|回答|答复|回应|拒绝|答应/.test(evidence)
      || /练习|排练|心想|如果|假如|设想|谎|传闻|好像/.test(evidence)) return false;
  }
  if (/无人知|尚未|未定|不详|未知|无从|无法确认|不清楚|不得而知|没[有能]?(?:答案|查明)|[?？]/.test(text)) return false;
  if (/哪天|哪一天|何时|日期|什么时候|几点/.test(question)
    && !/今天|昨天|明天|今晚|前天|当晚|次日|凌晨|天亮|早上|清晨|中午|傍晚|下午|夜里|春季|夏季|秋季|冬季|\d|[零〇初一二三四五六七八九十两]+(?:年|月|日|时|点|号|天|周|刻)/.test(text)) return false;
  if (/谁|何人|身份/.test(question)) {
    const start = origin.start - source.offset + evidence.indexOf(text);
    const left = source.text.slice(Math.max(0, start - 10), start);
    if (/(?:并非|不是|不可能是|排除|排除了|不会是|从来不是|绝非|并非是|不可能就是)\s*$/.test(left)
      || /^(?:不是|并非|不可能|排除)/.test(text)) return false;
  }
  return true;
}

/** 原文没有直接给出答案时，模型的结案建议只能保留为线索。 */
export function recordUpdates(
  state: State, source: Source, updates: Update[], verified: ReadonlySet<number>,
  rejected: Rejection[], visible?: ReadonlySet<string>,
) {
  const changed = new Set<string>();
  for (const [i, u] of updates.entries()) {
    const id = u.id.trim();
    const h = state.hooks.find((h) => h.id === id && h.opened < source.index);
    const reject = (reason: string) => rejected.push({ kind: '悬念变化', text: id, reason, evidence: u.evidence });
    if (!h || (visible && !visible.has(id))) { reject('不是这次提供的旧悬念'); continue; }
    const parts = hookQuestions(h);
    if (!Number.isInteger(u.part) || u.part < 1 || u.part > parts.length) { reject('这条悬念没有这一问'); continue; }
    const previous = activeAnswers(h).get(u.part);
    const answered = !!previous || (!h.events?.length && h.status === 'resolved');
    if (answered !== (u.kind === 'retract')) { reject(answered ? '已有答案，需先给出推翻证据' : '没有可以推翻的答案'); continue; }
    const text = u.text.trim();
    if (!text || text.length > 100 || !u.evidence.includes(text)) { reject('变化必须是引文中的原话'); continue; }
    const proof = ground(source, u, '悬念变化', rejected);
    if (!proof) continue;
    const key = id + '/' + u.part + '/' + u.kind;
    if (changed.has(key)) { reject('同一问的重复变化'); continue; }
    if (!verified.has(i)) { reject('没有独立核对通过的证据'); continue; }
    if (u.kind === 'answer') {
      if (!completedAnswer(parts[u.part - 1]!, text, proof, source)) {
        reject('说法、猜想、梦境和待确认的信息不能结案');
        continue;
      }
    }
    const mode = modality(source, proof.origin, proof.evidence);
    if (u.kind === 'progress' && (mode === 'uncertain' || /^[^。！？!?]+[？?]$/.test(proof.evidence))) {
      reject('重复提问没有提供新的线索'); continue;
    }
    if (u.kind === 'retract' && mode !== 'world') {
      reject('仅凭人物说法或猜想不能推翻旧答案'); continue;
    }
    if (h.events?.some((e) => e.part === u.part && e.kind === u.kind && e.text === text && e.origin.scene === source.index)) continue;
    // 同一结论也可能记在事实卡里。只有原结论与答案共用原文区间和关键词，才一起撤销。
    if (u.kind === 'retract' && previous) {
      invalidateDescriptions(state, previous.origin);
      for (const fact of [...state.facts, ...(state.removed?.facts ?? [])]) {
        const from = previous.origin;
        if (fact.until || !fact.origin || (fact.kind && fact.kind !== 'world') || !fact.evidence
          || fact.origin.scene !== from.scene || fact.origin.revision !== from.revision
          || fact.origin.end <= from.start || fact.origin.start >= from.end) continue;
        const keyword = normalize(previous.text);
        const sameAnswer = keyword.length >= 2 && (normalize(fact.evidence).includes(keyword)
          || (normalize(fact.evidence).length >= 4 && keyword.includes(normalize(fact.evidence))));
        if (sameAnswer) fact.until = { ...proof.origin, evidence: proof.evidence };
      }
    }
    changed.add(key);
    if (parts.length > 1) h.questions = parts;
    (h.events ??= []).push({ part: u.part, kind: u.kind, text, ...proof });
    refreshHook(h);
  }
}

export function recordChanges(
  source: Source, claims: { cause: string; effect: string }[], rejected: Rejection[],
  verified: ReadonlySet<number>, previous: ReadonlyMap<number, { origin: Origin; evidence: string }> = new Map(),
) {
  const changes: Change[] = [];
  for (const [i, { cause, effect }] of claims.slice(0, 3).entries()) {
    const prev = previous.get(i);
    const a = prev ?? locate(source, cause);
    const b = locate(source, effect);
    if (!verified.has(i) || !a || !b || (prev ? a.origin.scene >= source.index : a.origin.end > b.origin.start)
      || (!prev && modality(source, a.origin, a.evidence) !== 'world')
      || modality(source, b.origin, b.evidence) !== 'world'
      || /^(?:好在|以便|为了|希望|准备|计划|打算|想要|企图|试图|盼着|将会)/.test(b.evidence)) {
      rejected.push({ kind: '因果', text: clip(cause + ' → ' + effect, 100), reason: '需要经核对的前因和本场结果，先后出现本身不能证明因果' });
      continue;
    }
    if (!changes.some((x) => x.cause === a.evidence && x.effect === b.evidence)) {
      changes.push({ cause: a.evidence, effect: b.evidence, causeAt: a.origin, effectAt: b.origin });
    }
  }
  return changes;
}

/** 同一个问题别因为被推翻、措辞变了，就再领一个编号。允许同场不同来源的同名线索。 */
export function similarQuestion(a: string, b: string): boolean {
  const kinds = [/谁|何人|身份|姓名|名字/, /为什|为何|原因|缘故|动机|目的/, /哪里|哪儿|何处|去向|位置|地点|地址|坐标/, /时间|日期|哪天|哪一天|何时|几点/, /如何|怎么|怎样|经过|过程/];
  const left = kinds.filter((r) => r.test(a));
  return left.length ? left.some((r) => r.test(b)) : !kinds.some((r) => r.test(b));
}

export function repeatedHook(state: State, text: string, index: number) {
  const key = (s: string) => normalize(s).replace(/究竟|到底|真正的|到底是|到底有|到底谁|到底在/g, '');
  return state.hooks.find((h) => h.opened < index && key(h.text) === key(text));
}

/** 重点可以直接写悬念原话或编号。其余旧线索轮流出现，避免规划总盯着最近一场。 */
export function threadFocus(state: State, focus: string, direction: string) {
  const open = state.hooks.filter((h) => h.status === 'open');
  const requested = new Set((focus + '\n' + direction).match(/H\d+/g) ?? []);
  const priority = open.filter((h) => requested.has(h.id) || (h.text.length >= 5 && (focus.includes(h.text) || direction.includes(h.text))));
  const last = state.scenes.at(-1)?.index ?? 0;
  const due = open.filter((h) => !priority.includes(h) && last - (h.events?.at(-1)?.origin.scene ?? h.opened) >= 5);
  const lastShown = new Map<string, number>();
  for (const s of state.scenes) for (const id of s.plannedHooks ?? []) lastShown.set(id, s.index);
  due.sort((a, b) => (lastShown.get(a.id) ?? a.opened) - (lastShown.get(b.id) ?? b.opened));
  const older = due.length ? [due[0]!, due[last % due.length]!].filter((h, i, xs) => xs.indexOf(h) === i) : [];
  const held = new Set<string>();
  for (const line of (focus + '\n' + direction).split(/\r?\n/)) {
    if (!/暂不揭晓|暂不揭开|先别揭开|本场不揭晓|禁止揭晓/.test(line)) continue;
    const ids = new Set(line.match(/H\d+/g) ?? []);
    for (const h of open) if ((h.text.length >= 4 && line.includes(h.text)) || ids.has(h.id)) held.add(h.id);
  }
  return { priority: priority.slice(0, 4), older, held };
}
