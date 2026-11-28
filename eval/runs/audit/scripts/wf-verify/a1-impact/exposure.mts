/** Read-only: how many real write drafts were made when the book already exceeded 8000 chars (opening outside the copy window). */
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
async function* walk(dir: string): AsyncGenerator<string> {
  for (const name of await readdir(dir)) {
    if (/xiaoyi/i.test(name)) continue;
    const p = join(dir, name);
    const s = await stat(p);
    if (s.isDirectory()) yield* walk(p); else yield p;
  }
}
let total = 0, beyond = 0, unknown = 0; const seen = new Set<string>();
for await (const p of walk(ROOT)) {
  if (!p.endsWith('/calls.json')) continue;
  const m0 = /^(.*)\/runs\/[^/]*scene-(\d+)\/calls\.json$/.exec(p);
  if (!m0) continue;
  const bookDir = m0[1]!, idx = Number(m0[2]);
  let st: any; try { st = JSON.parse(await readFile(join(bookDir, 'state.json'), 'utf8')); } catch { st = null; }
  const arr = JSON.parse(await readFile(p, 'utf8'));
  for (const c of arr) {
    if (!/^write-\d+$/.test(c.step)) continue;
    const key = c.output.slice(0, 200); if (seen.has(key)) continue; seen.add(key);
    total++;
    if (!st) { unknown++; continue; }
    const before = st.scenes.filter((s: any) => s.index < idx).reduce((n: number, s: any) => n + s.chars, 0);
    if (before > 8000) beyond++;
  }
}
console.log({ total, beyondWindow: beyond, unknown });
