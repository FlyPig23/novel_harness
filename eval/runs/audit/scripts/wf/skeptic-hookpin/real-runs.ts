/**
 * Real eval books: for every scene run, was each plan.advanceHooks id visible in the extract prompt
 * (context.json extract.hooks picks)? Was it resolved by that extract? How many open hooks were there?
 * Read-only over eval/runs.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
let total = 0, visible = 0, resolvedWhenVisible = 0, missing = 0;
const missRows: string[] = [];
for (const exp of await readdir(root)) {
  const ed = join(root, exp);
  if (!(await stat(ed)).isDirectory()) continue;
  for (const b of await readdir(ed)) {
    const runs = join(ed, b, 'runs');
    try { await stat(runs); } catch { continue; }
    for (const r of (await readdir(runs)).sort()) {
      if (!r.includes('scene-')) continue;
      const d = join(runs, r);
      let rep: any, ctx: any, ex: any;
      try {
        rep = JSON.parse(await readFile(join(d, 'report.json'), 'utf8'));
        ctx = JSON.parse(await readFile(join(d, 'context.json'), 'utf8'));
        ex = JSON.parse(await readFile(join(d, 'extract.json'), 'utf8'));
      } catch { continue; }
      const hooksSec = ctx.extract?.find?.((s: any) => s.name === 'hooks');
      if (!hooksSec || !hooksSec.picks) continue;
      const picks = new Set((hooksSec.picks ?? []).map((p: any) => p.key));
      const avail = hooksSec.available ?? hooksSec.total ?? '?';
      for (const id of rep.plan?.advanceHooks ?? []) {
        total++;
        if (picks.has(id)) {
          visible++;
          if ((ex.resolvedHooks ?? []).includes(id)) resolvedWhenVisible++;
        } else {
          missing++;
          missRows.push(`${exp}/${b}/${r}: ${id} not in extract hooks (${picks.size} shown of ${avail}); why keys=${JSON.stringify(Object.keys(hooksSec))}`);
        }
      }
    }
  }
}
console.log({ total, visible, missing, resolvedWhenVisible });
for (const x of missRows) console.log(x);
