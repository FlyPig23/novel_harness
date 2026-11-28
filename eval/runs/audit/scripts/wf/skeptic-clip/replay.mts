/**
 * Replay recorded passage picks from eval books' runs/*\/context.json:
 * rebuild each picked chunk from scenes/, check the rebuild against the recorded usedChars,
 * and see whether the recorded top terms sit only in the part clip(chunk,200) hides.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { chunkParagraphs } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { clip } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
async function findBooks(d: string, out: string[] = []): Promise<string[]> {
  for (const e of await readdir(d, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.includes('xiaoyi')) continue;
    const p = join(d, e.name);
    if (await stat(join(p, 'state.json')).then(() => true, () => false)) out.push(p);
    else await findBooks(p, out);
  }
  return out;
}

const books = await findBooks(ROOT);
const shownOf = (c: string) => (c.length > 200 ? clip(c, 200).slice(0, -2) : c);
// Chunk stats over final scenes (all, and deduped by scene text)
let chunks = 0, hiddenChunks = 0, scenes = 0, closingHidden = 0, closingHiddenChars = 0;
const seen = new Set<string>(); let uChunks = 0, uHidden = 0, uScenes = 0, uClosing = 0;
const lens: number[] = [];
for (const b of books) {
  for (const f of (await readdir(join(b, 'scenes'))).filter((x) => /^\d+\.txt$/.test(x))) {
    const t = (await readFile(join(b, 'scenes', f), 'utf8')).trim();
    const cs = chunkParagraphs(t);
    const hid = cs.filter((c) => c.length > 200);
    scenes++; chunks += cs.length; hiddenChunks += hid.length;
    const lastC = cs.at(-1)!; const lastP = t.split('\n').map((x) => x.trim()).filter(Boolean).at(-1)!;
    const closingGone = lastC.length > 200 && !shownOf(lastC).includes(lastP);
    if (closingGone) { closingHidden++; }
    for (const c of hid) { const v = shownOf(c); lens.push(c.length - v.length); }
    if (!seen.has(t)) { seen.add(t); uScenes++; uChunks += cs.length; uHidden += hid.length; if (closingGone) uClosing++; }
  }
}
lens.sort((a, b) => a - b);
console.log(`books ${books.length}; scenes ${scenes} (unique ${uScenes}); chunks ${chunks} (unique ${uChunks})`);
console.log(`chunks whose shown line hides part of the chunk: ${hiddenChunks} (${(100 * hiddenChunks / chunks).toFixed(1)}%), unique ${uHidden} (${(100 * uHidden / uChunks).toFixed(1)}%)`);
console.log(`hidden chars per such chunk: min ${lens[0]} median ${lens[lens.length >> 1]} max ${lens.at(-1)}`);
console.log(`scenes whose closing paragraph is not fully in any passage line: ${closingHidden}/${scenes} (unique ${uClosing}/${uScenes})`);

// Replay recorded picks
let sections = 0, verified = 0, mism = 0, picks = 0, pickHidden = 0, someTermHiddenOnly = 0, allTermsHiddenOnly = 0;
const examples: string[] = [];
const byStep: Record<string, [number, number]> = {};
for (const b of books) {
  const runsDir = join(b, 'runs');
  const runs = await readdir(runsDir).catch(() => [] as string[]);
  const sceneCache = new Map<number, string[]>();
  const chunksOf = async (s: number) => {
    if (!sceneCache.has(s)) sceneCache.set(s, chunkParagraphs((await readFile(join(b, 'scenes', `${String(s).padStart(4, '0')}.txt`), 'utf8')).trim()));
    return sceneCache.get(s)!;
  };
  for (const r of runs) {
    const ctx = await readFile(join(runsDir, r, 'context.json'), 'utf8').then(JSON.parse, () => null);
    if (!ctx) continue;
    for (const [step, secs] of Object.entries<any>(ctx)) {
      if (!Array.isArray(secs)) continue;
      for (const sec of secs) {
        if (sec.name !== 'passages' || !sec.picks?.length) continue;
        sections++;
        const rows: { key: string; chunk: string; line: string; terms?: string[] }[] = [];
        let ok = true;
        for (const p of sec.picks) {
          const m = /^P(\d+)-(\d+)$/.exec(p.key)!;
          const cs = await chunksOf(+m[1]!).catch(() => null);
          const chunk = cs?.[+m[2]! - 1];
          if (!chunk) { ok = false; break; }
          rows.push({ key: p.key, chunk, line: `第 ${m[1]} 场：${clip(chunk, 200)}`, terms: p.terms });
        }
        const used = ok ? rows.reduce((n, x) => n + x.line.length, 0) + rows.length - 1 : -1;
        if (!ok || used !== sec.usedChars) { mism++; continue; }
        verified++;
        for (const x of rows) {
          picks++;
          const shown = shownOf(x.chunk);
          const hidden = shown.length < x.chunk.length;
          byStep[step] ??= [0, 0]; byStep[step]![0]++;
          if (!hidden) continue;
          pickHidden++; byStep[step]![1]++;
          const terms = x.terms ?? [];
          const hiddenOnly = terms.filter((g) => !shown.includes(g) && x.chunk.includes(g));
          if (hiddenOnly.length) someTermHiddenOnly++;
          if (terms.length && hiddenOnly.length === terms.length) allTermsHiddenOnly++;
          if (examples.length < 12) examples.push(`${b.replace(ROOT + '/', '')} ${r.slice(-10)} ${step} ${x.key} chunk ${x.chunk.length} shown ${shown.length} terms ${JSON.stringify(terms)} hiddenOnly ${JSON.stringify(hiddenOnly)} | tail "${x.chunk.slice(shown.length).replace(/\n/g, '/').slice(0, 36)}"`);
        }
      }
    }
  }
}
console.log(`\npassage sections with picks: ${sections}; rebuilt exactly (usedChars match): ${verified}; not rebuildable: ${mism}`);
console.log(`picked passages in verified sections: ${picks}; with a hidden tail: ${pickHidden}`);
console.log(`  of those, at least one recorded top term only in hidden tail: ${someTermHiddenOnly}; all recorded top terms only in hidden tail: ${allTermsHiddenOnly}`);
console.log('by step [picks, hidden]:', JSON.stringify(byStep));
for (const e of examples) console.log('  ' + e);
