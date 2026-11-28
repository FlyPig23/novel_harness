import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { longestCopy } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const section = (prompt: string, head: string): string => {
  const i = prompt.indexOf(head);
  if (i < 0) return '';
  const rest = prompt.slice(i + head.length);
  const j = rest.search(/\n【/);
  return j < 0 ? rest : rest.slice(0, j);
};
const OPEN = '【开头片段（基调和文风的参考）】';
const PASS = '【较早场次里相关的原文（细节以这里为准）】';
const RECENT = '【最近的原文】';

const hist: any = {old: {}, win: {}, open: {}, pass: {}, withPass: 0, withOpen: 0};
const bump = (k: string, v: number) => { hist[k][v] = (hist[k][v] ?? 0) + 1; };
let totals = { scenes: 0, drafts: 0, outWinScenes: 0, savedOver20Out: 0, draftOver20Out: 0, savedOver20OpenPass: 0, draftOver20OpenPass: 0 };
const rows: string[] = [];
for (const run of await readdir(ROOT)) {
  for (const b of (await readdir(join(ROOT, run))).filter((x) => existsSync(join(ROOT, run, x, 'state.json')))) {
    const dir = join(ROOT, run, b);
    const state = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'));
    const texts: Record<number, string> = {};
    for (const s of state.scenes) texts[s.index] = (await readFile(join(dir, 'scenes', String(s.index).padStart(4, '0') + '.txt'), 'utf8')).trim();
    const runsDir = join(dir, 'runs');
    const runDirs = existsSync(runsDir) ? (await readdir(runsDir)).sort() : [];
    const runFor: Record<number, string> = {};
    for (const r of runDirs) { const m = r.match(/scene-(\d+)$/); if (m) runFor[Number(m[1])] = r; }
    for (const s of state.scenes) {
      if (s.source !== 'generated') continue;
      const before = state.scenes.filter((x: any) => x.index < s.index).map((x: any) => texts[x.index]).join('\n');
      if (before.length <= 8000) continue;
      totals.outWinScenes++;
      const win = before.slice(-8000);
      const old = before.slice(0, before.length - 8000);
      const saved = texts[s.index]!;
      const lcWin = longestCopy(saved, win).length;
      const lcOld = longestCopy(saved, old).length;
      let lcOpen = 0, lcPass = 0; let draftsInfo: string[] = [];
      const r = runFor[s.index];
      if (r && existsSync(join(runsDir, r, 'calls.json'))) {
        const calls = JSON.parse(await readFile(join(runsDir, r, 'calls.json'), 'utf8'));
        for (const c of calls.filter((c: any) => /^write-\d+$/.test(c.step))) {
          const op = section(c.prompt, OPEN), pa = section(c.prompt, PASS), re = section(c.prompt, RECENT);
          const out = c.output as string;
          const dOpen = longestCopy(out, op).length, dPass = longestCopy(out, pa).length, dOld = longestCopy(out, old).length, dWin = longestCopy(out, win).length;
          totals.drafts++; bump("old", dOld); bump("win", dWin); bump("open", dOpen); bump("pass", dPass); if (pa.trim() && !/（无/.test(pa.trim().slice(0,3))) hist.withPass++; if (op.trim()) hist.withOpen++;
          if (dOld > 20 && dWin <= 20) totals.draftOver20Out++;
          if (Math.max(dOpen, dPass) > 20 && dWin <= 20) totals.draftOver20OpenPass++;
          draftsInfo.push(`${c.step}:open${dOpen}/pass${dPass}/old${dOld}/win${dWin}`);
          if (c.step === 'write-1') { lcOpen = longestCopy(saved, op).length; lcPass = longestCopy(saved, pa).length; }
        }
      }
      totals.scenes++;
      if (lcOld > 20 && lcWin <= 20) totals.savedOver20Out++;
      if (Math.max(lcOpen, lcPass) > 20 && lcWin <= 20) totals.savedOver20OpenPass++;
      if (lcOld > 14 || lcOpen > 14 || lcPass > 14) rows.push(`${run}/${b} #${s.index} saved: win=${lcWin} old=${lcOld} open=${lcOpen} pass=${lcPass} recorded=${s.metrics?.copyChars} | ${draftsInfo.join(' ')}`);
    }
  }
}
console.log(JSON.stringify(hist));
console.log(totals);
