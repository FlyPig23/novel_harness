/**
 * 对 pairs.json 里全部不重复的交界做粗略的自动统计（只是启发式，最终分类以人工判断为准）：
 *  - N+1 开头 60 字里有没有时间跳跃的词；
 *  - N+1 开头 80 字里有没有换地点的动词短语；
 *  - N 是不是停在半句话（以……/...结尾，或没有句末标点）；
 *  - N 末尾 200 字和 N+1 开头 200 字连续相同的最长一段（去掉标点空白后）。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const OUT = dirname(new URL(import.meta.url).pathname);
const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const list = JSON.parse(readFileSync(join(OUT, 'pairs.json'), 'utf8')) as any[];
const pad = (i: number) => String(i).padStart(4, '0');
const norm = (s: string) => s.replace(/[\s\p{P}\p{S}]/gu, '');

const TIME = /(次日|翌日|第二天|第三天|隔天|清晨|一早|早上|早晨|上午|中午|午后|下午|傍晚|黄昏|入夜|夜里|深夜|半夜|后半夜|凌晨|天亮|天光|几天|数日|一周|一个星期|一个月|后来|当晚|那天晚上|过了[^，。]{0,4}(天|日|周|月|小时)|[一二三四五六七八九十两\d]+(天|日|周|个月|小时)[后以过])/;
const PLACE = /(来到|回到|走进|走出|赶到|去了|到了|推开[^，。]{0,6}门|摆在|在老宅|老宅的|茶庄|石桥|后山|公寓|五金店|柜台)/;

function longestCommon(a: string, b: string): string {
  let best = '';
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      let k = 0;
      while (i + k < a.length && j + k < b.length && a[i + k] === b[j + k]) k++;
      if (k > best.length) best = a.slice(i, i + k);
    }
  }
  return best;
}

const lineage = (book: string) => (/^(relations|address)/.test(book) ? 'shen（每场有方向）' : /probes/.test(book) ? 'linwan 探针（有方向）' : 'linwan（无方向）');
const rows = list.map((p) => {
  const ta = readFileSync(join(ROOT, p.alsoIn.length && false ? p.alsoIn[0] : p.book, 'scenes', `${pad(p.a)}.txt`), 'utf8').trim();
  const tb = readFileSync(join(ROOT, p.book, 'scenes', `${pad(p.b)}.txt`), 'utf8').trim();
  const head60 = tb.slice(0, 60), head80 = tb.slice(0, 80);
  const lcs = longestCommon(norm(ta.slice(-200)), norm(tb.slice(0, 200)));
  const midSentence = /(……|\.\.\.|…)[”’」』]?$/.test(ta) || !/[。！？”’」』）)]$/.test(ta);
  return {
    book: p.book, a: p.a, b: p.b, group: lineage(p.book), direction: p.bDirection ?? '',
    time: (head60.match(TIME) ?? [])[0] ?? '', place: (head80.match(PLACE) ?? [])[0] ?? '',
    midSentence, lcs: lcs.length, lcsText: lcs.slice(0, 30),
  };
});
const groups: Record<string, any> = {};
for (const r of rows) {
  const g = (groups[r.group] ??= { n: 0, time: 0, place: 0, mid: 0, lcs8: 0, lcs15: 0 });
  g.n++; if (r.time) g.time++; if (r.place) g.place++; if (r.midSentence) g.mid++; if (r.lcs >= 8) g.lcs8++; if (r.lcs >= 15) g.lcs15++;
}
console.log('总数', rows.length);
console.table(groups);
console.log('\n开头 60 字有时间词的：');
for (const r of rows.filter((x) => x.time)) console.log(`  ${r.book} ${r.a}→${r.b} 「${r.time}」 方向：${r.direction}`);
console.log('\n连续相同 ≥15 字的：');
for (const r of rows.filter((x) => x.lcs >= 15)) console.log(`  ${r.book} ${r.a}→${r.b} ${r.lcs} 字 「${r.lcsText}」`);
writeFileSync(join(OUT, 'heur.json'), JSON.stringify(rows, null, 1));
