/** 只读：eval/runs 里的 state.json / report.json / calls.json 统计。不写任何文件。 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { leakedNotes, repetition, normalize } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
async function* walk(dir: string): AsyncGenerator<string> {
  for (const name of await readdir(dir)) {
    if (/xiaoyi/i.test(name)) continue;
    const p = join(dir, name);
    const s = await stat(p);
    if (s.isDirectory()) yield* walk(p); else yield p;
  }
}
const files: string[] = [];
for await (const p of walk(ROOT)) files.push(p);
const rel = (p: string) => p.split('/runs/').slice(1).join('/runs/');

// A. state.json：同一场里开了又解决的悬念；重复的事实；没通过核对的摘要
console.log('=== state.json');
for (const p of files.filter((f) => f.endsWith('/state.json') && !f.includes('/history/'))) {
  const s = JSON.parse(await readFile(p, 'utf8'));
  if (!s.scenes) continue;
  const sameScene = s.hooks.filter((h: any) => h.status === 'resolved' && h.resolved === h.opened);
  const factTexts = s.facts.map((f: any) => normalize(f.text));
  const dup = factTexts.length - new Set(factTexts).size;
  const hookTexts = s.hooks.filter((h: any) => h.status === 'open').map((h: any) => normalize(h.text));
  const dupHooks = hookTexts.length - new Set(hookTexts).size;
  const unverified = s.scenes.filter((x: any) => x.summary.startsWith('（未通过核对）')).length;
  console.log(`${rel(p).padEnd(52)} 场=${s.scenes.length} 悬念=${s.hooks.length}（未解决 ${hookTexts.length}，重复 ${dupHooks}）同场开又解=${sameScene.length}${sameScene.length ? ' ' + sameScene.map((h: any) => `${h.id}@${h.opened}`).join(',') : ''} 事实=${s.facts.length}（字面重复 ${dup}）摘要没过核对=${unverified}`);
}

// B. report.json：被丢弃的 resolvedHooks；选中的版本
console.log('=== report.json');
let nReports = 0, rejResolved = 0, chosenHasProblems = 0, chosenUnchecked = 0; const rejEx: string[] = [];
for (const p of files.filter((f) => f.endsWith('/report.json'))) {
  let r: any; try { r = JSON.parse(await readFile(p, 'utf8')); } catch { continue; }
  if (!r.attempts) continue;
  nReports++;
  for (const x of r.rejected ?? []) if (x.kind === '已解决的悬念') { rejResolved++; if (rejEx.length < 10) rejEx.push(`${rel(p).replace('/report.json', '')}: ${x.text}`); }
  const ch = r.attempts.find((a: any) => a.attempt === r.chosenAttempt);
  if (ch?.problems.length) chosenHasProblems++;
  if (ch && ch.issues === undefined && ch.problems.length) chosenUnchecked++;
}
console.log({ nReports, rejResolved, chosenHasProblems, chosenUnchecked });
console.log(rejEx);

// C. calls.json：写作输出里 /前文|上文/ 的命中，区分真漏和子串误报
console.log('=== 写作输出里的 “前文|上文”');
const hits = new Map<string, number>();
let drafts = 0, draftsHit = 0;
for (const p of files.filter((f) => f.endsWith('/calls.json'))) {
  let arr: any[]; try { arr = JSON.parse(await readFile(p, 'utf8')); } catch { continue; }
  for (const c of arr) {
    if (!/^write-/.test(c.step)) continue;
    drafts++;
    const ls = leakedNotes(c.output).filter((l) => l.kind === '“前文”');
    if (ls.length) draftsHit++;
    for (const l of ls) hits.set(l.snippet, (hits.get(l.snippet) ?? 0) + 1);
  }
}
console.log({ drafts, draftsHit });
for (const [k, n] of [...hits].sort((a, b) => b[1] - a[1]).slice(0, 40)) console.log(`  ${n}× ${k}`);
