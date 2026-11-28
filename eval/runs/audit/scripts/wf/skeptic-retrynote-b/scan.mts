// Read-only scan of eval/runs/**/calls.json: find write-N (N>=2) prompts, extract the retry note, see which were clipped
// and whether the contradiction list survived.
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';

async function* walk(dir: string): AsyncGenerator<string> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name.toLowerCase().includes('xiaoyi')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name === 'calls.json') yield p;
  }
}

let notes = 0, clipped = 0, withContradictionLead = 0, withAddress = 0, withBoth = 0;
const lens: number[] = [];
const out: unknown[] = [];
for await (const f of walk(ROOT)) {
  let calls: { step: string; prompt: string }[];
  try { calls = JSON.parse(await readFile(f, 'utf8')); } catch { continue; }
  if (!Array.isArray(calls)) continue;
  for (const c of calls) {
    if (!/^write-[2-9]/.test(c.step ?? '')) continue;
    const m = c.prompt.match(/\n?【上一版的问题】[\s\S]*?(?=\n写作要求：|$)/);
    if (!m) continue;
    notes++;
    const note = m[0];
    lens.push(note.length);
    const hasAddr = note.includes('称呼不对');
    const hasLead = note.includes('和前文有矛盾');
    if (hasAddr) withAddress++;
    if (hasLead) withContradictionLead++;
    if (hasAddr && hasLead) withBoth++;
    const isClipped = /……\s*$/.test(note);
    if (isClipped) {
      clipped++;
      out.push({
        file: f.replace(ROOT + '/', ''), step: c.step, len: note.length, hasAddr, hasLead,
        hasList: note.includes('矛盾的地方'),
        addrItems: (note.match(/该叫|家里没有人|说不通/g) ?? []).length,
        tail: note.trimEnd().slice(-50),
      });
    }
  }
}
lens.sort((a, b) => a - b);
console.log({ notes, clipped, withAddress, withContradictionLead, withBoth, maxLen: lens.at(-1), p95: lens[Math.floor(lens.length * 0.95)] });
console.log(JSON.stringify(out, null, 1));
