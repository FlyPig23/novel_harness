/**
 * 只读：真实运行里，每一版正文照抄提示词各段（开头片段 / 较早场次里相关的原文 / 最近的原文）最长多少字，
 * 和 report.json 里查重报出来的 copyChars 对比。看有没有“抄了开头或旧原文、但查重没报”的版本。
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { longestCopy } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
async function* walk(dir: string): AsyncGenerator<string> {
  for (const name of await readdir(dir)) {
    if (/xiaoyi/i.test(name)) continue;
    const p = join(dir, name);
    const s = await stat(p);
    if (s.isDirectory()) yield* walk(p); else yield p;
  }
}
const rel = (p: string) => p.split('/runs/').slice(1).join('/runs/');
const section = (prompt: string, head: string, next: string): string => {
  const a = prompt.indexOf(`\n【${head}`);
  if (a < 0) return '';
  const b = prompt.indexOf(`\n【${next}`, a + 1);
  return prompt.slice(prompt.indexOf('】', a) + 1, b < 0 ? undefined : b);
};
let drafts = 0; const seen = new Set<string>();
const rows: { where: string; open: number; pass: number; recent: number; reported: number; flagged: boolean; text: string }[] = [];
for await (const p of walk(ROOT)) {
  if (!p.endsWith('/calls.json')) continue;
  let arr: any[], rep: any;
  try { arr = JSON.parse(await readFile(p, 'utf8')); rep = JSON.parse(await readFile(join(dirname(p), 'report.json'), 'utf8')); } catch { continue; }
  for (const c of arr) {
    const m = /^write-(\d+)$/.exec(c.step);
    if (!m) continue;
    const key = c.output.slice(0, 200);
    if (seen.has(key)) continue;     // 同一本书复制出来的重复记录只算一次
    seen.add(key);
    drafts++;
    const opening = section(c.prompt, '开头片段', '人物');
    const passages = section(c.prompt, '较早场次里相关的原文', '最近的原文');
    const recent = section(c.prompt, '最近的原文', '这一场的计划');
    const o = longestCopy(c.output, opening), ps = longestCopy(c.output, passages), r = longestCopy(c.output, recent);
    const at = rep.attempts?.find((a: any) => a.attempt === Number(m[1]));
    if (o.length > 20 || ps.length > 20) {
      rows.push({ where: `${rel(p).replace('/calls.json', '')} ${c.step}`, open: o.length, pass: ps.length, recent: r.length, reported: at?.copyChars ?? -1,
        flagged: !!at?.problems.some((x: string) => x.startsWith('照抄') || x.startsWith('和前文重合')), text: (o.length >= ps.length ? o : ps).slice(0, 40) });
    }
  }
}
console.log('不重复的版本数', drafts, '；照抄开头片段或旧原文超过 20 字的', rows.length);
for (const r of rows) console.log(`${r.where}: 开头 ${r.open} 字，旧原文 ${r.pass} 字，最近原文 ${r.recent} 字；查重报 ${r.reported} 字，${r.flagged ? '报了' : '没报'}：${r.text}`);
