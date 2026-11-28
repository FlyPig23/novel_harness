// Read-only scan of every write-N draft in eval runs: how long a copy each draft takes from the
// 开头片段 and 较早场次原文 sections of its own prompt, and whether the 8000-char window covers it.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { longestCopy } = await import(`${P}/src/text.ts`);
const section = (prompt: string, head: string) => {
  const i = prompt.indexOf(head); if (i < 0) return '';
  const rest = prompt.slice(i + head.length); const j = rest.indexOf('\n【'); return j < 0 ? rest : rest.slice(0, j);
};
const runs = (await readdir(`${P}/eval/runs`)).filter((r) => !/xiaoyi/i.test(r));
let drafts = 0; const hist: Record<string, number> = {}; const bad: string[] = [];
let maxOpen = 0, maxPass = 0;
for (const r of runs) {
  let subs: string[] = [];
  try { subs = (await readdir(`${P}/eval/runs/${r}`, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name); } catch { continue; }
  for (const s of subs) {
    const dir = `${P}/eval/runs/${r}/${s}`;
    let state: any; try { state = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8')); } catch { continue; }
    const texts = new Map<number, string>();
    for (const sc of state.scenes) texts.set(sc.index, (await readFile(join(dir, 'scenes', String(sc.index).padStart(4, '0') + '.txt'), 'utf8')).trim());
    let rds: string[] = []; try { rds = await readdir(join(dir, 'runs')); } catch { continue; }
    for (const rd of rds) {
      const m = rd.match(/scene-(\d+)/); if (!m) continue;
      const idx = Number(m[1]);
      let calls: any[]; try { calls = JSON.parse(await readFile(join(dir, 'runs', rd, 'calls.json'), 'utf8')); } catch { continue; }
      const prior = [...texts.entries()].filter(([i]) => i < idx).sort((a, b) => a[0] - b[0]).map(([, t]) => t).join('\n');
      const win = prior.length > 8000 ? prior.slice(prior.length - 8000) : prior;
      for (const c of calls) {
        if (!/^write-\d+$/.test(c.step)) continue;
        drafts++;
        const op = section(c.prompt, '【开头片段（基调和文风的参考）】');
        const ps = section(c.prompt, '【较早场次里相关的原文（细节以这里为准）】');
        const co = longestCopy(c.output, op).length, cp = longestCopy(c.output, ps).length;
        maxOpen = Math.max(maxOpen, co); maxPass = Math.max(maxPass, cp);
        const b = Math.max(co, cp); const key = b <= 10 ? '<=10' : b <= 15 ? '11-15' : b <= 20 ? '16-20' : '>20';
        hist[key] = (hist[key] ?? 0) + 1;
        if (b > 14) {
          const cw = longestCopy(c.output, win).length;
          bad.push(`${r}/${s} ${rd.slice(-10)} ${c.step}: fromOpening=${co} fromPassages=${cp} windowCopy=${cw} priorLen=${prior.length}`);
        }
      }
    }
  }
}
console.log(`write drafts scanned=${drafts}; longest copy from opening/passages sections histogram:`, hist, `max opening=${maxOpen} max passages=${maxPass}`);
bad.forEach((l) => console.log('  ' + l));
