/** 别名只用于找回同一对象的记录。不能因为两个名字相近就把两件物品合并。 */
import { z } from 'zod';
import type { State } from './book.js';
import { formsOf } from './relations.js';
import { locate, modality, type Rejection, type Source } from './world.js';
import { english, englishNegation, escaped, hasName } from './english-evidence.js';

export const AliasClaimSchema = z.object({
  type: z.enum(['place', 'object']), name: z.string(), alias: z.string(), evidence: z.string(),
});
type Claim = z.infer<typeof AliasClaimSchema>;

function explicitPair(name: string, alias: string, quote: string) {
  if (english(quote)) {
    if (!hasName(quote, name) || !hasName(quote, alias) || englishNegation.test(quote)) return false;
    return [[name, alias], [alias, name]].some(([a, b]) => new RegExp('\\b' + escaped(a)
      + '\\b[, ]+(?:(?:is|was|had been|has been)\\s+)?(?:(?:also|once|formerly|now|locally)\\s+)?'
      + '(?:known as|called|renamed|nicknamed|named|referred to as|went by|goes by|aka)\\s+(?:the )?[“"]?'
      + escaped(b) + '\\b', 'i').test(quote));
  }
  const body = quote.replace(/[“”「」『』"\s]/gu, '');
  for (const [a, b] of [[name, alias], [alias, name]]) {
    const start = body.indexOf(a);
    if (start < 0) continue;
    const i = start + a.length;
    const j = body.indexOf(b, i);
    if (j >= i && /^[，,（(]?(?:又称|也称|又叫|也叫|别名是?|俗称|原名是?|曾用名是?|原来叫|旧称|现在叫|改名为|改称|简称|绰号是?|代号是?)为?$/.test(body.slice(i, j))) return true;
  }
  return false;
}

export function recordAliases(state: State, claims: Claim[], source: Source, rejected: Rejection[]) {
  for (const c of claims.slice(0, 4)) {
    const name = c.name.trim();
    const alias = c.alias.trim();
    if (name === alias || [name, alias].some((s) => s.length < 2 || s.length > (english(s) ? 64 : 24))) continue;
    const proof = locate(source, c.evidence);
    const reject = (reason: string) => rejected.push({ kind: '别名', text: name + ' / ' + alias, reason });
    if (!proof || modality(source, proof.origin, proof.evidence) !== 'world' || !explicitPair(name, alias, proof.evidence)) {
      reject('原文没有明确写出这两个名称属于同一地点或物件');
      continue;
    }
    const links = state.entityLinks ?? [];
    const matching = links.filter((l) => l.type === c.type && [l.name, l.alias].some((n) => name === n || alias === n));
    if (new Set(matching.map((l) => l.id)).size > 1) { reject('分别属于两个已经记录的对象'); continue; }
    if (matching.some((l) => name === l.name || name === l.alias) && matching.some((l) => alias === l.name || alias === l.alias)) continue;
    const id = matching[0]?.id ?? c.type + ':' + name;
    (state.entityLinks ??= []).push({ id, type: c.type, name, alias, ...proof });
  }
}

export function aliasGroups(state: State): string[][] {
  const grouped = new Map<string, Set<string>>();
  for (const c of state.characters) if (c.aliases?.length) grouped.set(c.id ?? 'person:' + c.name, new Set(formsOf(c)));
  for (const link of state.entityLinks ?? []) {
    const group = grouped.get(link.id) ?? new Set<string>();
    group.add(link.name).add(link.alias);
    grouped.set(link.id, group);
  }
  const counts = new Map<string, number>();
  for (const group of grouped.values()) for (const n of group) counts.set(n, (counts.get(n) ?? 0) + 1);
  return [...grouped.values()].map((g) => [...g].filter((n) => counts.get(n) === 1)).filter((g) => g.length > 1);
}

export function withAliases(parts: { text: string; weight: number }[], groups: string[][]) {
  if (!groups.length) return parts;
  const extra: typeof parts = [];
  for (const { text, weight } of parts) {
    for (const group of groups) {
      if (!group.some((word) => hasName(text, word))) continue;
      const words = group.filter((word) => !hasName(text, word)).slice(0, 5);
      if (words.length) extra.push({ text: words.join('\n'), weight: 0.65 * weight });
      if (extra.length >= 8) return [...parts, ...extra];
    }
  }
  return [...parts, ...extra];
}
