/**
 * 规划的第一个情节点里写了时间跳跃（“次日清晨”“午后”“深夜”……），正文开头 200 字里有没有交代时间。
 * 方向里写了时间的也单独数。只是关键词匹配，结论要配合人工阅读。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const OUT = dirname(new URL(import.meta.url).pathname);
const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const list = JSON.parse(readFileSync(join(OUT, 'pairs.json'), 'utf8')) as any[];
const pad = (i: number) => String(i).padStart(4, '0');
const TIME = /(次日|翌日|第二天|第三天|隔天|清晨|一早|早上|早晨|晨曦|上午|中午|午后|下午|傍晚|黄昏|入夜|深夜|半夜|后半夜|凌晨|天亮|天光|几天|数日|一周|一个月|当晚|那天晚上|夜雨|雨夜|夜色|晚宴|散场|散得|宴席结束|家宴结束|[一二三四五六七八九十两\d]+(天|日|周|个月|小时)[后以过])/;

const rows = list.filter((p) => p.bBeat1).map((p) => {
  const tb = readFileSync(join(ROOT, p.book, 'scenes', `${pad(p.b)}.txt`), 'utf8').trim();
  return {
    id: `${p.book} ${p.a}→${p.b}`,
    shen: /^(relations|address)/.test(p.book),
    dirTime: (String(p.bDirection ?? '').match(TIME) ?? [])[0] ?? '',
    planTime: (String(p.bBeat1).match(TIME) ?? [])[0] ?? '',
    textTime: (tb.slice(0, 200).match(TIME) ?? [])[0] ?? '',
  };
});
for (const shen of [true, false]) {
  const rs = rows.filter((r) => r.shen === shen);
  const plan = rs.filter((r) => r.planTime);
  const both = plan.filter((r) => r.textTime);
  console.log(`${shen ? 'shen 组（每场有方向）' : 'linwan 组（含探针）'}：${rs.length} 处有规划记录；方向里有时间词 ${rs.filter((r) => r.dirTime).length}；`
    + `规划情节点1有时间词 ${plan.length}，其中正文开头 200 字也有时间词 ${both.length}，没有 ${plan.length - both.length}`);
  for (const r of plan.filter((x) => !x.textTime)) console.log(`   规划有、正文开头没有：${r.id}  规划「${r.planTime}」`);
}
