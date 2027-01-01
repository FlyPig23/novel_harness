import type { Fact, SceneMeta, State } from './book.js';
import { formsOf } from './relations.js';
import { hasName } from './english-evidence.js';
import { locate, type FactClaim, type Source } from './world.js';

export type Viewpoint = NonNullable<SceneMeta['knowledgeChecks']>[number];

/** A reviewer saw a possible reversal, but the evidence cannot safely
 * replace a prior belief. Keep only the actual passage for the author.
 * No model interpretation or reference to a mutable F-number is persisted. */
export function flagViewpoint(state: State, src: Source, f: FactClaim, old?: Fact): Viewpoint | undefined {
  if (!f.holder || !old?.origin || old.until || old.scene >= src.index || f.holder.length > 80
    || !((f.kind === 'knows' && old.kind === 'unaware') || (f.kind === 'unaware' && old.kind === 'knows'))) return;
  const people = state.characters.filter(c => formsOf(c).includes(f.holder!));
  if (people.length !== 1 || people[0]!.name !== old.holder) return;
  const person = people[0]!;
  const proof = locate(src, f.evidence);
  if (!proof) return;
  const mentions = (s: string) => formsOf(person).some(n => hasName(s, n));
  if (mentions(proof.evidence)) return { holder: person.name, ...proof };
  // A pronoun alone is not proof. Include its immediate context so the
  // author can see who might be meant without resolving the pronoun here.
  const start = proof.origin.start - src.offset;
  const before = src.text.slice(0, start).match(/[^。！？.!?;\r\n]{1,200}[。！？.!?][”"]?[ \t]*$/u)?.[0];
  if (!before || !mentions(before)) return;
  const extended = locate(src, before.trimStart() + proof.evidence);
  if (extended) return { holder: person.name, ...extended };
}

export function viewpoints(state: State) {
  return state.scenes.flatMap(s => (s.knowledgeChecks ?? []).filter(c => !c.detached && c.origin.scene === s.index
    && c.origin.revision === (s.revision ?? s.createdAt)).sort((a, b) => a.origin.end - b.origin.end));
}

export function restoreViewpoints(meta: SceneMeta, original: SceneMeta, raw: string) {
  for (const prior of original.knowledgeChecks ?? []) {
    if (!prior.note) continue;
    if (prior.detached) {
      (meta.knowledgeChecks ??= []).push(prior);
      continue;
    }
    if (prior.origin.scene !== original.index || prior.origin.revision !== (original.revision ?? original.createdAt)) continue;
    const { start, end } = prior.origin;
    // The author can move a passage. Never attach a note to one of several
    // identical lines after editing. A rewritten passage needs a fresh reading.
    const at = raw.slice(start, end) === prior.evidence && original.contentHash === meta.contentHash
      ? start : raw.indexOf(prior.evidence);
    const checks = meta.knowledgeChecks ??= [];
    if (at < 0 || (original.contentHash !== meta.contentHash && at !== raw.lastIndexOf(prior.evidence))) {
      checks.push({ ...prior, manual: true, detached: true });
      continue;
    }
    const same = checks.find(c => c.holder === prior.holder && c.origin.start === at && c.evidence === prior.evidence);
    if (same) same.note = prior.note;
    else checks.push({ ...prior, manual: true, origin: { scene: meta.index, revision: meta.revision ?? meta.createdAt,
      start: at, end: at + prior.evidence.length } });
  }
}
