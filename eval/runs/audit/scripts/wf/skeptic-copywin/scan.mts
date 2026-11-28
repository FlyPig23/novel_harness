// Read-only scan of saved eval books: copies longer than 20 chars that the 8000-char window misses.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { longestCopy, normalize } = await import(`${P}/src/text.ts`);
const runs = (await readdir(`${P}/eval/runs`)).filter((r) => !/xiaoyi/i.test(r));
let total = 0, missed = 0;
for (const r of runs) {
  let subs: string[] = [];
  try { subs = (await readdir(`${P}/eval/runs/${r}`, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name); } catch { continue; }
  for (const s of subs) {
    const dir = `${P}/eval/runs/${r}/${s}`;
    let state: any;
    try { state = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8')); } catch { continue; }
    const texts: string[] = [];
    for (const sc of state.scenes) texts.push((await readFile(join(dir, 'scenes', String(sc.index).padStart(4, '0') + '.txt'), 'utf8')).trim());
    for (let k = 1; k < state.scenes.length; k++) {
      const sc = state.scenes[k];
      if (sc.source !== 'generated') continue;
      total++;
      const prior = texts.slice(0, k).join('\n');
      const win = prior.length > 8000 ? prior.slice(prior.length - 8000) : prior;
      const cw = longestCopy(texts[k], win);
      const cf = longestCopy(texts[k], prior);
      if (cf.length > 20 && cw.length <= 20) {
        missed++;
        // locate source scene of the full-book match
        const src = texts.findIndex((t, i) => i < k && normalize(t).includes(cf));
        console.log(`${r}/${s} scene ${sc.index}: window=${cw.length} full=${cf.length} from scene ${state.scenes[src]?.index} (${state.scenes[src]?.source}) saved copyChars=${sc.metrics?.copyChars} | "${cf.slice(0, 30)}"`);
      }
    }
  }
}
console.log(`generated scenes scanned=${total}, copies >20 missed by window=${missed}`);
