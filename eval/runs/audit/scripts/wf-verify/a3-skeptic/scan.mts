// scan existing model drafts in scratchpad for leakedNotes hits
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { leakedNotes, countChars } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const ROOT = '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad';
const skip = new Set([join(ROOT, 'wf-verify'), join(ROOT, 'bughunt-a'), join(ROOT, 'bughunt-b'), join(ROOT, 'bughunt-c')]);
const files: string[] = [];
async function walk(d: string) {
  if (skip.has(d) || d.includes('xiaoyi')) return;
  for (const e of await readdir(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) await walk(p);
    else if ((p.includes('/scenes/') && p.endsWith('.txt')) || (p.includes('/runs/') && e.name === 'calls.json')) files.push(p);
  }
}
await walk(ROOT);
const seen = new Set<string>();
let n = 0, chars = 0;
const hits: Record<string, string[]> = {};
for (const f of files) {
  let texts: string[] = [];
  if (f.endsWith('.txt')) texts = [await readFile(f, 'utf8')];
  else {
    try {
      const calls = JSON.parse(await readFile(f, 'utf8'));
      const arr = Array.isArray(calls) ? calls : calls.calls ?? [];
      for (const c of arr) if (typeof c.step === 'string' && c.step.startsWith('write-') && typeof c.output === 'string') texts.push(c.output);
    } catch { /* ignore */ }
  }
  for (const t of texts) {
    if (seen.has(t)) continue;
    seen.add(t);
    n++; chars += countChars(t);
    for (const l of leakedNotes(t)) (hits[l.kind] ??= []).push(l.snippet);
  }
}
console.log('unique texts', n, 'chars', chars);
for (const [k, v] of Object.entries(hits)) console.log(k, v.length, JSON.stringify(v.slice(0, 15)));
// 全部文本里 上文/前文 的子串次数
let sub = 0;
for (const t of seen) sub += (t.match(/前文|上文/g) ?? []).length;
console.log('前文|上文 substring total', sub);
