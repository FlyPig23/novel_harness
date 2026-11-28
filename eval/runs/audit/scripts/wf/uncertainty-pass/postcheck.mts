// Feasibility probe (no model) for the post-write code check, over the 9 shen books, scenes 4-15.
// A tiny glossary (written AFTER seeing the case table, so case hits are an upper bound; the
// per-scene flag count on other scenes is the useful number).
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const BOOKS = ['address/with-check', 'address/authored-check', 'address-ext/with-check', 'address-ext/authored-check',
  'address-rerun/with-check', 'address-rerun/authored-check', 'relations/with', 'relations/without', 'relations/authored'];

interface Entry { term: string; aliases: string[]; cat: string; avoid: string[] }
const G: Entry[] = [
  { term: '老丛水仙', aliases: ['水仙'], cat: '岩茶', avoid: ['湿仓', '高湿', '菌', '发花', '金花', '受潮'] },
  { term: '大红袍', aliases: ['岩茶', '肉桂'], cat: '岩茶', avoid: ['湿仓', '高湿', '菌', '发花'] },
  { term: '白茶', aliases: ['老白茶', '白毫银针', '寿眉', '白牡丹'], cat: '白茶', avoid: ['金花', '发花', '杀青'] },
  { term: '普洱', aliases: ['生普', '熟普', '普洱茶'], cat: '黑茶', avoid: [] },
  { term: '茯砖', aliases: ['茯茶'], cat: '黑茶', avoid: [] },
  { term: '龙井', aliases: [], cat: '绿茶', avoid: ['发酵', '陈化', '金花', '越陈越香', '湿仓', '晒干'] },
  { term: '毛峰', aliases: ['毛尖', '碧螺春'], cat: '绿茶', avoid: ['发酵', '陈化', '金花', '越陈越香', '湿仓'] },
  { term: '金花', aliases: ['冠突散囊菌'], cat: '黑茶', avoid: [] },
  { term: '陈化', aliases: ['转化'], cat: '仓储', avoid: ['低温高湿'] },
  { term: '地契', aliases: [], cat: '土地', avoid: ['__always__'] },
  { term: '静置发酵', aliases: [], cat: '编造词', avoid: ['__always__'] },
];
const OLD_UNIT = /[0-9０-９一二两三四五六七八九十百几]+\s*[石斗](?![头板阶子块墙桥缝凳桌碑碾磨灰])/g;
const NUM_UNIT = /[0-9０-９]+|[一二两三四五六七八九十百千几半]+(?=\s*(?:个月|年|天|斤|度|小时|%|成))/g;
const sentences = (t: string) => t.split(/(?<=[。！？”])/).filter((s) => s.trim());
const forms = (e: Entry) => [e.term, ...e.aliases];

let scenes = 0;
const perScene: Record<string, string[]> = {};
for (const b of BOOKS) {
  const src = join(ROOT, b);
  const runs = (await readdir(join(src, 'runs'))).filter((r) => /scene-\d{4}$/.test(r)).sort();
  for (let i = 4; i <= 15; i++) {
    const n = String(i).padStart(4, '0');
    const text = await readFile(join(src, 'scenes', `${n}.txt`), 'utf8').catch(() => '');
    if (!text) continue;
    scenes++;
    let prior = '';
    for (let k = 1; k < i; k++) prior += await readFile(join(src, 'scenes', `${String(k).padStart(4, '0')}.txt`), 'utf8');
    const run = runs.filter((r) => r.endsWith(n)).at(-1);
    const plan = run ? JSON.parse(await readFile(join(src, 'runs', run, 'report.json'), 'utf8')).plan : null;
    const planText = plan ? [plan.goal, ...plan.beats, plan.ending].join('\n') : '';
    const flags: string[] = [];
    for (const s of sentences(text)) {
      for (const e of G) {
        const f = forms(e).find((x) => s.includes(x));
        if (!f) continue;
        if (e.avoid.includes('__always__')) flags.push(`禁用词:${f}`);
        for (const a of e.avoid) if (a !== '__always__' && s.includes(a) && !(a === '发酵' && s.includes('不发酵'))) flags.push(`${f}+${a}`);
        // invented technical number in a glossary sentence: number not in plan, prior text
        for (const m of s.matchAll(NUM_UNIT)) if (!prior.includes(m[0]) && !planText.includes(m[0])) { flags.push(`新数字:${f}/${m[0]}`); break; }
      }
      for (const m of s.matchAll(OLD_UNIT)) flags.push(`古制单位:${m[0]}`);
    }
    // substitution: a glossary term in the plan, missing from the draft, while a same-category sibling appears
    for (const e of G) {
      if (!forms(e).some((x) => planText.includes(x)) || forms(e).some((x) => text.includes(x))) continue;
      const sib = G.filter((o) => o !== e && o.cat === e.cat && forms(o).some((x) => text.includes(x))).map((o) => o.term);
      const other = G.filter((o) => o.cat !== e.cat && ['白茶', '绿茶', '黑茶', '岩茶'].includes(o.cat) && forms(o).some((x) => text.includes(x))).map((o) => o.term);
      if (sib.length || other.length) flags.push(`换词:${e.term}→${[...sib, ...other].join('/')}`);
    }
    if (flags.length) perScene[`${b} ${i}`] = [...new Set(flags)];
  }
}
const flagged = Object.keys(perScene).length;
const total = Object.values(perScene).reduce((n, x) => n + x.length, 0);
console.log(`scenes=${scenes} flaggedScenes=${flagged} flags=${total}`);
for (const [k, v] of Object.entries(perScene)) console.log(k.padEnd(34), v.join(' | '));
