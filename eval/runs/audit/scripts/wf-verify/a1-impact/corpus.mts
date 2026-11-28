/**
 * Read-only: over real eval runs (small local model output), measure how often a write draft
 * copies >20 chars verbatim from each prompt section (opening / passages / recent), and whether
 * the pipeline's copy check reported it. Also: which drafts were written when the book was
 * longer than the 8000-char window (opening outside the window).
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { longestCopy } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
async function* walk(dir: string): AsyncGenerator<string> {
  for (const name of await readdir(dir)) {
    if (/xiaoyi/i.test(name)) continue;
    const p = join(dir, name);
    const s = await stat(p);
    if (s.isDirectory()) yield* walk(p); else yield p;
  }
}
const section = (prompt: string, head: string, next: string): string => {
  const a = prompt.indexOf(`\n【${head}`);
  if (a < 0) return '';
  const b = prompt.indexOf(`\n【${next}`, a + 1);
  return prompt.slice(prompt.indexOf('】', a) + 1, b < 0 ? undefined : b);
};
const seen = new Set<string>();
let drafts = 0, openSame = 0, openReal = 0, passReal = 0;
const hist = { recent: [0, 0, 0, 0], open: [0, 0, 0, 0], pass: [0, 0, 0, 0] }; // >12, >20, >40, >100
const bucket = (n: number, h: number[]) => { if (n > 12) h[0]!++; if (n > 20) h[1]!++; if (n > 40) h[2]!++; if (n > 100) h[3]!++; };
const notable: string[] = [];
const sceneNums: number[] = [];
for await (const p of walk(ROOT)) {
  if (!p.endsWith('/calls.json')) continue;
  let arr: any[], rep: any;
  try { arr = JSON.parse(await readFile(p, 'utf8')); rep = JSON.parse(await readFile(join(dirname(p), 'report.json'), 'utf8')); } catch { continue; }
  const m0 = /scene-(\d+)/.exec(p); if (m0) sceneNums.push(Number(m0[1]));
  for (const c of arr) {
    const m = /^write-(\d+)$/.exec(c.step);
    if (!m) continue;
    const key = c.output.slice(0, 200);
    if (seen.has(key)) continue;
    seen.add(key);
    drafts++;
    const opening = section(c.prompt, '开头片段', '人物');
    const passages = section(c.prompt, '较早场次里相关的原文', '最近的原文');
    const recent = section(c.prompt, '最近的原文', '这一场的计划');
    if (opening.includes('和下面【最近的原文】的开头相同')) openSame++; else if (opening.trim()) openReal++;
    if (passages.trim() && !/（暂无）|^\s*$/.test(passages)) passReal++;
    const o = longestCopy(c.output, opening).length, ps = longestCopy(c.output, passages).length, r = longestCopy(c.output, recent).length;
    bucket(r, hist.recent); bucket(o, hist.open); bucket(ps, hist.pass);
    const at = rep.attempts?.find((a: any) => a.attempt === Number(m[1]));
    if (o > 12 || ps > 12 || r > 20) notable.push(`${p.split('/runs/')[1]?.split('/')[0]} ${m0?.[1]} ${c.step}: open ${o}, pass ${ps}, recent ${r}; reported copy ${at?.copyChars}, problems ${JSON.stringify(at?.problems ?? [])}`);
  }
}
console.log('unique drafts', drafts, '| prompts with real opening (book past recent window)', openReal, '| with "same as recent" opening', openSame, '| with passages', passReal);
console.log('max scene index in runs', Math.max(...sceneNums));
console.log('longest copy thresholds [>12, >20, >40, >100]:', JSON.stringify(hist));
for (const n of notable) console.log(n);
