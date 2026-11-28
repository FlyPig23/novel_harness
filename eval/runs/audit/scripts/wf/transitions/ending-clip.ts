/**
 * sanitizePlan 用 clip(ending, 80) 截断规划的“结尾停在”，超过 80 字时末尾会加上“……”。
 * 看截断和“这一场停在半句话”有没有关系：每一场（不重复，按正文哈希）比较
 *   规划原始的 ending 长度（plan-raw.json）、发给写作的 ending 是否以……结尾（report.json）、正文是否以……/...结尾。
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
function findBooks(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (!statSync(p).isDirectory()) continue;
    if (existsSync(join(p, 'state.json')) && existsSync(join(p, 'scenes'))) out.push(p);
    else if (!['scenes', 'runs', 'history', 'drafts'].includes(e)) out.push(...findBooks(p));
  }
  return out;
}
const pad = (i: number) => String(i).padStart(4, '0');
const seen = new Set<string>();
const tab = { clippedMid: 0, clippedFull: 0, notClippedMid: 0, notClippedFull: 0 };
const midEndingRaw = { mid: 0, full: 0 };
const examples: string[] = [];
for (const book of findBooks(ROOT)) {
  const state = JSON.parse(readFileSync(join(book, 'state.json'), 'utf8'));
  const rd = join(book, 'runs');
  for (const sc of state.scenes) {
    if (sc.source !== 'generated') continue;
    const text = readFileSync(join(book, 'scenes', `${pad(sc.index)}.txt`), 'utf8').trim();
    const h = createHash('md5').update(text).digest('hex');
    if (seen.has(h)) continue;
    seen.add(h);
    const dirs = existsSync(rd) ? readdirSync(rd).filter((d) => d.endsWith(`scene-${pad(sc.index)}`)).sort() : [];
    if (!dirs.length) continue;
    const dir = join(rd, dirs.at(-1)!);
    if (!existsSync(join(dir, 'plan-raw.json'))) continue;
    const raw = JSON.parse(readFileSync(join(dir, 'plan-raw.json'), 'utf8'));
    const rawEnding = String(raw.ending ?? '');
    const clipped = rawEnding.length > 80;
    const mid = /(……|\.\.\.|…)[”’」』]?$/.test(text);
    if (clipped) { if (mid) tab.clippedMid++; else tab.clippedFull++; } else { if (mid) tab.notClippedMid++; else tab.notClippedFull++; }
    // 规划自己就写成半句话（没截断，但原文以……结尾）
    if (!clipped && /(……|\.\.\.|…)[”’」』]?$/.test(rawEnding.trim())) { if (mid) midEndingRaw.mid++; else midEndingRaw.full++; }
    if (clipped && mid && examples.length < 6) examples.push(`${relative(ROOT, book)} 第${sc.index}场：规划 ending ${rawEnding.length} 字；正文末尾「${text.slice(-20)}」`);
  }
}
console.log('不重复的生成场次（有规划记录）：', Object.values(tab).reduce((a, b) => a + b, 0));
console.log('规划 ending 超过 80 字被截断：停在半句', tab.clippedMid, '／完整结束', tab.clippedFull);
console.log('规划 ending 没被截断：停在半句', tab.notClippedMid, '／完整结束', tab.notClippedFull);
console.log('  其中规划自己写成半句（没截断、以……结尾）：停在半句', midEndingRaw.mid, '／完整结束', midEndingRaw.full);
console.log(examples.join('\n'));
