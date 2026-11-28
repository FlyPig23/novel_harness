/** read-only: reconstruct the real pipeline score per attempt from report.json + check.json and see whether deduping counted issues changes the chosen draft. */
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { normalize } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
async function* walk(dir: string): AsyncGenerator<string> {
  for (const name of await readdir(dir)) {
    if (/xiaoyi/i.test(name)) continue;
    const p = join(dir, name);
    const s = await stat(p);
    if (s.isDirectory()) yield* walk(p); else yield p;
  }
}
const rel = (p: string) => p.split('/runs/').slice(1).join('/runs/');
const keys = {
  pair: (i: any) => normalize(i.fact) + '|' + normalize(i.evidence),
  evidence: (i: any) => normalize(i.evidence),
};
let scenes = 0, multi = 0, mismatchOrig = 0;
const changed: Record<string, string[]> = { pair: [], evidence: [] };
for await (const p of walk(ROOT)) {
  if (!p.endsWith('/report.json')) continue;
  let rep: any; try { rep = JSON.parse(await readFile(p, 'utf8')); } catch { continue; }
  if (!Array.isArray(rep.attempts)) continue;
  let chk: any[] = []; try { chk = JSON.parse(await readFile(join(dirname(p), 'check.json'), 'utf8')); } catch {}
  scenes++;
  if (rep.attempts.length < 2) continue;
  multi++;
  const score = (a: any, key?: (i: any) => string) => {
    const probs: string[] = a.problems ?? [];
    const cheap = probs.filter((s) => !/^和前文矛盾|^称呼不对/.test(s));
    let s = (cheap.length ? 1 : 0) + (a.selfRepeat ?? 0) + (a.overlapPrev ?? 0)
      + (probs.some((x) => /^只有 \d+ 字/.test(x)) ? 1 : 0) + (probs.some((x) => x === '写到长度上限被截断') ? 0.5 : 0)
      + (probs.some((x) => x.startsWith('正文里出现了写作资料')) ? 2 : 0);
    const c = chk.filter((x) => x.attempt === a.attempt && x.counted).at(-1);
    let counted: any[] = c ? c.counted.filter((i: any) => i.type !== '称呼') : [];
    const fromProb = probs.map((x) => /^和前文矛盾 (\d+) 处/.exec(x)).find(Boolean);
    if (!c && fromProb) counted = Array(Number(fromProb[1])).fill({ fact: '?', evidence: '?' + Math.random() });
    let n = counted.length;
    if (key) n = new Set(counted.map(key)).size;
    const addr = (a.issues ?? []).filter((i: any) => i.type === '称呼').length;
    return s + 0.5 * n + 0.5 * addr;
  };
  const pick = (key?: (i: any) => string) => rep.attempts.reduce((a: any, b: any) => (score(b, key) < score(a, key) ? b : a)).attempt;
  const orig = pick();
  if (orig !== rep.chosenAttempt) mismatchOrig++;
  for (const [k, fn] of Object.entries(keys)) {
    const d = pick(fn);
    if (d !== orig) changed[k].push(`${rel(p)} orig=${orig} (saved ${rep.chosenAttempt}) dedupe-${k}=${d} :: ` + rep.attempts.map((a: any) => `a${a.attempt} s=${score(a).toFixed(3)} s'=${score(a, fn).toFixed(3)}`).join(' | '));
  }
}
console.log({ scenes, multi, reconstructionMismatchesSaved: mismatchOrig });
for (const [k, v] of Object.entries(changed)) console.log(`dedupe by ${k}: changes chosen draft in ${v.length}\n` + v.join('\n'));
