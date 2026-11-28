/**
 * plotQuery keeps only "plot terms" (bigrams in characters / open hooks / facts / summaries) so passages are not
 * picked for description words. Memory.load builds plotTerms from Candidate.text, which for hooks and facts includes
 * the verbatim evidence quote from the prose. Measure how much of the prose vocabulary becomes "plot terms" as the
 * book grows, with and without evidence, on the generated eval books (prefixes of k scenes).
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bigrams } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';

const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
for (const b of ['leak-check/book', 'pullback-focus/book', 'memory-long/base']) {
  const dir = join(root, b);
  const st = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'));
  const texts: string[] = [];
  for (const s of st.scenes) texts.push((await readFile(join(dir, 'scenes', String(s.index).padStart(4, '0') + '.txt'), 'utf8')).trim());
  const out: string[] = [];
  for (const k of [5, 10, 20, st.scenes.length]) {
    const chars = st.characters.filter((c: any) => c.firstScene <= k).map((c: any) => [c.name, ...(c.aliases ?? []), c.traits, c.status].join(' '));
    const hooks = st.hooks.filter((h: any) => h.opened <= k && (h.status === 'open' || (h.resolved ?? 0) > k));
    const facts = st.facts.filter((f: any) => f.scene <= k);
    const sums = st.scenes.filter((s: any) => s.index <= k).map((s: any) => s.summary);
    const base = [...chars, ...hooks.map((h: any) => h.text), ...facts.map((f: any) => f.text), ...sums];
    const withEv = [...base, ...hooks.map((h: any) => h.evidence ?? ''), ...facts.map((f: any) => f.evidence ?? '')];
    const terms = new Set(withEv.flatMap((t) => bigrams(t)));
    const termsNoEv = new Set(base.flatMap((t) => bigrams(t)));
    const prose = new Set(texts.slice(0, k).flatMap((t) => bigrams(t)));
    const cov = [...prose].filter((g) => terms.has(g)).length / prose.size;
    const covNo = [...prose].filter((g) => termsNoEv.has(g)).length / prose.size;
    // description-only bigrams: appear in prose and in evidence quotes, but in no name/hook/fact/summary text
    const onlyEv = [...terms].filter((g) => !termsNoEv.has(g)).length;
    out.push(`k=${k}: prose bigrams ${prose.size}, in plotTerms ${(cov * 100).toFixed(1)}% (without evidence ${(covNo * 100).toFixed(1)}%), plot terms that come only from evidence quotes: ${onlyEv}/${terms.size}`);
  }
  const k = st.scenes.length;
  const facts = st.facts; const hooks = st.hooks.filter((h: any) => h.status === 'open');
  const ev = [...facts.map((f: any) => f.evidence ?? ''), ...hooks.map((h: any) => h.evidence ?? '')].join(' ');
  const base = [...st.characters.map((c: any) => [c.name, c.traits, c.status].join(' ')), ...hooks.map((h: any) => h.text), ...facts.map((f: any) => f.text), ...st.scenes.map((s: any) => s.summary)].join(' ');
  const desc = ['玻璃', '缝隙', '厚重'].map((w) => `${w}:${ev.includes(w) ? 'ev' : ''}${base.includes(w) ? '+text' : ''}`).join(' ');
  console.log(`${b} (${k} scenes)\n  ` + out.join('\n  ') + `\n  README's description-word examples at scene ${k}: ${desc}`);
}
