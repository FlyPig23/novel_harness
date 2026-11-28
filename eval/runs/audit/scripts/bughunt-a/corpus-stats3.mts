/** 只读：检查被截断的一致性检查输出长什么样；check.json 里的 error；各场保存下来的问题。 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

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

let shown = 0, checkErr = 0, checkRuns = 0;
const lenByKind = new Map<string, number>();
for (const p of files.filter((f) => f.endsWith('/calls.json'))) {
  let arr: any[]; try { arr = JSON.parse(await readFile(p, 'utf8')); } catch { continue; }
  for (const c of arr) {
    if (c.stopReason !== 'length') continue;
    const kind = String(c.step).replace(/-\d+/, '');
    lenByKind.set(kind, (lenByKind.get(kind) ?? 0) + 1);
    if (/^check/.test(c.step) && shown < 3) {
      shown++;
      let n = 0; try { n = (c.output.match(/"verdict"/g) ?? []).length; } catch {}
      console.log(`--- ${rel(p)} ${c.step} 输出 ${c.output.length} 字，${c.outputTokens} tok，"verdict" 出现 ${n} 次`);
      console.log('  开头：', c.output.slice(0, 300).replace(/\n/g, ' '));
      console.log('  结尾：', c.output.slice(-300).replace(/\n/g, ' '));
    }
  }
}
console.log('stopReason=length 按步骤：', Object.fromEntries(lenByKind));
for (const p of files.filter((f) => f.endsWith('/check.json'))) {
  let arr: any[]; try { arr = JSON.parse(await readFile(p, 'utf8')); } catch { continue; }
  if (!Array.isArray(arr)) continue;
  for (const c of arr) { checkRuns++; if (c.error) checkErr++; }
}
console.log({ checkRuns, checkErr });
