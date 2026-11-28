/**
 * 把评测书里相邻两场的交界处导出：第 N 场末尾、第 N+1 场开头，附上 N 的规划结尾、N+1 的方向和规划。
 * 只要第 N+1 场是生成的（第 N 场可以是导入的最后一场）。同样的两场（按内容哈希）在多本书里出现只算一次。
 * 只读项目文件，输出写到本脚本所在目录。
 */
import { readFileSync, readdirSync, existsSync, writeFileSync, statSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { createHash } from 'node:crypto';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const OUT = dirname(new URL(import.meta.url).pathname);
const N = Number(process.env.N ?? 150);

function findBooks(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (!statSync(p).isDirectory()) continue;
    if (existsSync(join(p, 'state.json')) && existsSync(join(p, 'scenes'))) out.push(p);
    else if (e !== 'scenes' && e !== 'runs' && e !== 'history' && e !== 'drafts') out.push(...findBooks(p));
  }
  return out;
}

const md5 = (s: string) => createHash('md5').update(s).digest('hex').slice(0, 10);
const pad = (i: number) => String(i).padStart(4, '0');
const flat = (s: string) => s.replace(/\s*\n\s*/g, '⏎');

interface Pair {
  key: string; book: string; a: number; b: number; aSource: string; tail: string; head: string;
  aEnding?: string; bDirection?: string; bGoal?: string; bBeat1?: string; alsoIn: string[];
  writeInstr?: boolean;
}

function planFor(book: string, idx: number): any {
  const rd = join(book, 'runs');
  if (!existsSync(rd)) return undefined;
  const dirs = readdirSync(rd).filter((d) => d.endsWith(`scene-${pad(idx)}`)).sort();
  if (!dirs.length) return undefined;
  const rp = join(rd, dirs.at(-1)!, 'report.json');
  return existsSync(rp) ? JSON.parse(readFileSync(rp, 'utf8')) : undefined;
}

function writeInstrFor(book: string, idx: number): boolean | undefined {
  const rd = join(book, 'runs');
  if (!existsSync(rd)) return undefined;
  const dirs = readdirSync(rd).filter((d) => d.endsWith(`scene-${pad(idx)}`)).sort();
  if (!dirs.length) return undefined;
  const cp = join(rd, dirs.at(-1)!, 'calls.json');
  if (!existsSync(cp)) return undefined;
  const calls = JSON.parse(readFileSync(cp, 'utf8')) as any[];
  const w = calls.find((c) => String(c.step ?? '').startsWith('write'));
  const prompt = String(w?.prompt ?? w?.input ?? JSON.stringify(w ?? ''));
  return /最后一句之后直接写起/.test(prompt);
}

const pairs = new Map<string, Pair>();
// 同一处交界记在最早写出它的那本书上：场数少的在前，leak-check 是后来重写 34-36 场的，放最后
const sceneCount = (b: string) => JSON.parse(readFileSync(join(b, 'state.json'), 'utf8')).scenes.length;
const books = findBooks(ROOT).sort((x, y) => sceneCount(x) - sceneCount(y) || Number(x.includes('leak-check')) - Number(y.includes('leak-check')) || x.localeCompare(y));
for (const book of books) {
  const state = JSON.parse(readFileSync(join(book, 'state.json'), 'utf8'));
  const scenes = state.scenes as any[];
  for (let k = 0; k + 1 < scenes.length; k++) {
    const A = scenes[k], B = scenes[k + 1];
    if (B.source !== 'generated') continue;
    const ta = readFileSync(join(book, 'scenes', `${pad(A.index)}.txt`), 'utf8').trim();
    const tb = readFileSync(join(book, 'scenes', `${pad(B.index)}.txt`), 'utf8').trim();
    const key = md5(ta) + '-' + md5(tb);
    const rel = relative(ROOT, book);
    if (pairs.has(key)) { pairs.get(key)!.alsoIn.push(rel); continue; }
    const pa = planFor(book, A.index), pb = planFor(book, B.index);
    pairs.set(key, {
      key, book: rel, a: A.index, b: B.index, aSource: A.source,
      tail: ta.slice(-N), head: tb.slice(0, N),
      aEnding: pa?.plan?.ending, bDirection: B.direction, bGoal: pb?.plan?.goal, bBeat1: pb?.plan?.beats?.[0],
      alsoIn: [], writeInstr: writeInstrFor(book, B.index),
    });
  }
}

const list = [...pairs.values()];
let txt = `# 场景交界处（每处：第 N 场末尾 ${N} 字 | 第 N+1 场开头 ${N} 字）\n# 共 ${list.length} 处不重复的交界（按两场正文的哈希去重），来自 ${books.length} 本书目录\n\n`;
list.forEach((p, i) => {
  txt += `### [${i + 1}] ${p.book}  ${p.a}→${p.b}${p.aSource === 'imported' ? '（N 是导入的）' : ''}${p.alsoIn.length ? `  也在：${p.alsoIn.length} 本` : ''}\n`;
  if (p.aEnding) txt += `N 的规划结尾：${flat(p.aEnding)}\n`;
  txt += `N+1 的方向：${p.bDirection ?? '（无）'}\n`;
  if (p.bGoal) txt += `N+1 的目标：${flat(p.bGoal)}\n`;
  if (p.bBeat1) txt += `N+1 的情节点1：${flat(p.bBeat1)}\n`;
  txt += `写作提示有“最后一句之后直接写起”：${p.writeInstr === undefined ? '（没有记录）' : p.writeInstr ? '有' : '没有'}\n`;
  txt += `【N 末尾】…${flat(p.tail)}\n【N+1 开头】${flat(p.head)}…\n\n`;
});
writeFileSync(join(OUT, 'pairs.txt'), txt);
writeFileSync(join(OUT, 'pairs.json'), JSON.stringify(list, null, 1));
const byBook: Record<string, number> = {};
for (const p of list) byBook[p.book] = (byBook[p.book] ?? 0) + 1;
console.log(list.length, 'unique boundaries');
console.log(byBook);
console.log('writeInstr:', list.reduce((m: any, p) => { const k = String(p.writeInstr); m[k] = (m[k] ?? 0) + 1; return m; }, {}));
