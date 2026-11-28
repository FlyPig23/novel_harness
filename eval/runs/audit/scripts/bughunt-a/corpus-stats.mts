/** 只读：从项目自带的 eval/runs 里统计真实运行记录，估计各个问题在实际数据里出现过没有。不写任何文件。 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { leakedNotes } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
async function* walk(dir: string): AsyncGenerator<string> {
  for (const name of await readdir(dir)) {
    if (/xiaoyi/i.test(name)) continue;
    const p = join(dir, name);
    const s = await stat(p);
    if (s.isDirectory()) yield* walk(p); else yield p;
  }
}
const calls: string[] = [], scenes: string[] = [], states: string[] = [], extracts: string[] = [], reports: string[] = [];
for await (const p of walk(ROOT)) {
  if (p.endsWith('/calls.json')) calls.push(p);
  else if (/\/scenes\/\d{4}\.txt$/.test(p)) scenes.push(p);
  else if (p.endsWith('/state.json')) states.push(p);
  else if (p.endsWith('/extract.json')) extracts.push(p);
  else if (p.endsWith('/report.json')) reports.push(p);
}
console.log({ calls: calls.length, scenes: scenes.length, states: states.length, extracts: extracts.length, reports: reports.length });

// 1. 字/token，按步骤；stopReason；空输出
const byStep = new Map<string, { n: number; chars: number; tok: number; maxChars: number; maxTok: number; length: number; empty: number; outTokMax: number }>();
let writeEmpty = 0, writeLen = 0, writeN = 0;
const ratios: number[] = [];
for (const p of calls) {
  let arr: any[];
  try { arr = JSON.parse(await readFile(p, 'utf8')); } catch { continue; }
  for (const c of arr) {
    const step = String(c.step).replace(/-\d+$/, '').replace(/-retry\d+$/, '-retry').replace(/-\d+-retry$/, '-retry');
    const s = byStep.get(step) ?? { n: 0, chars: 0, tok: 0, maxChars: 0, maxTok: 0, length: 0, empty: 0, outTokMax: 0 };
    s.n++; s.chars += c.prompt.length; s.tok += c.inputTokens; s.maxChars = Math.max(s.maxChars, c.prompt.length); s.maxTok = Math.max(s.maxTok, c.inputTokens);
    if (c.stopReason === 'length') s.length++;
    if (!String(c.output).trim()) s.empty++;
    s.outTokMax = Math.max(s.outTokMax, c.outputTokens);
    byStep.set(step, s);
    if (c.inputTokens > 0) ratios.push(c.prompt.length / c.inputTokens);
    if (/^write/.test(c.step)) { writeN++; if (!String(c.output).trim()) writeEmpty++; if (c.stopReason === 'length') writeLen++; }
  }
}
console.log('按步骤：');
for (const [k, s] of [...byStep].sort()) console.log(`  ${k.padEnd(18)} n=${s.n} 平均 ${Math.round(s.chars / s.n)} 字 / ${Math.round(s.tok / s.n)} tok（${(s.chars / Math.max(s.tok, 1)).toFixed(2)} 字/tok）最大 ${s.maxChars} 字 / ${s.maxTok} tok；length=${s.length} 空输出=${s.empty} 输出最多 ${s.outTokMax} tok`);
ratios.sort((a, b) => a - b);
console.log('字/token：最小', ratios[0]?.toFixed(2), '中位', ratios[ratios.length >> 1]?.toFixed(2), '最大', ratios.at(-1)?.toFixed(2));
console.log({ writeN, writeEmpty, writeLen });

// 2. 保存的正文：前文/上文 子串、最长段落
let fp = 0; const fpEx: string[] = []; let maxPara = 0; const longParas: number[] = [];
for (const p of scenes) {
  const t = await readFile(p, 'utf8');
  for (const l of leakedNotes(t)) if (l.kind === '“前文”') { fp++; if (fpEx.length < 12) fpEx.push(`${p.split('/runs/')[1]}: ${l.snippet}`); }
  for (const para of t.split('\n')) { maxPara = Math.max(maxPara, para.length); if (para.length > 600) longParas.push(para.length); }
}
console.log('保存的正文里 /前文|上文/ 命中', fp, '处，例子：', fpEx);
console.log('最长的一段', maxPara, '字；超过 600 字的段落', longParas.length, '个');
