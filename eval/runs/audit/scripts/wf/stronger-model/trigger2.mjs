import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const books = ['relations/without','relations/with','relations/authored','address/with-check','address/authored-check','address-ext/with-check','address-ext/authored-check','address-rerun/with-check','address-rerun/authored-check','pullback-focus-v2/book','linwan-r12-genre/harness','linwan-r8-n800-v2/harness','linwan-r8-n800-v3/harness','memory-long/base'];
const KNOWN = { 'address-rerun/authored-check': [10,12,15], 'address-ext/with-check': [10,11], 'address/with-check': [12,13], 'relations/with': [11], 'address/authored-check': [6], 'address-ext/authored-check': [6,8,10], 'address-rerun/with-check': [14], 'pullback-focus-v2/book': [31,32,33], 'linwan-r12-genre/harness': [2,4] };
const TERM = /普洱|白茶|岩茶|水仙|龙井|毛峰|黑茶|茯砖|金花|发酵|陈化|焙火|复焙|杀青|萎凋|湿仓|干仓|仓储|醇化|遗嘱|继承|公证|抵押|产权|股权|户口|地契|过户|诉讼|担保|受益人|房产证|宅基地|假账|审计|脉搏|诊断|中毒|尸检|病历|立案|笔录|指纹|物证|鉴定|法医/;
const MECH = /原理|机制|物理|化学|湿度|温度|透镜|折射|应力|疲劳|纤维|晶体|菌|氧化|压强|电流|曲线|转化/;
const EXPLAIN = /解释|证明|原理|机制|揭示|推断|鉴定|检测|分析|为什么|原因|真相|说明了|意味着|手法|伪造|做手脚/;
const UNIT = /[0-9０-９一二三四五六七八九十百千两半]+\s*(?:斤|石|克|公斤|吨|℃|摄氏度|%|％|毫升|亩|万元)/;
const rules = {
  term: (p) => TERM.test(p),
  'term|unit': (p) => TERM.test(p) || UNIT.test(p),
  'mech&explain': (p) => MECH.test(p) && EXPLAIN.test(p),
  'term|unit|mech&explain': (p) => TERM.test(p) || UNIT.test(p) || (MECH.test(p) && EXPLAIN.test(p)),
  'termOrMech & explain|unit': (p) => ((TERM.test(p) || MECH.test(p)) && EXPLAIN.test(p)) || UNIT.test(p),
};
for (const [name, rule] of Object.entries(rules)) {
  let n = 0, f = 0, kn = 0, kf = 0; const miss = [];
  for (const b of books) {
    const rd = join(root, b, 'runs');
    const plans = new Map();
    for (const d of readdirSync(rd).sort()) {
      const m = d.match(/scene-(\d{4})$/); if (!m) continue;
      const fp = join(rd, d, 'report.json'); if (!existsSync(fp)) continue;
      const r = JSON.parse(readFileSync(fp, 'utf8'));
      plans.set(Number(m[1]), [r.plan.goal, ...r.plan.beats, r.plan.ending].join('\n'));
    }
    for (const [i, p] of plans) { n++; const hit = rule(p); if (hit) f++; if (KNOWN[b]?.includes(i)) { kn++; if (hit) kf++; else miss.push(`${b}:${i}`); } }
  }
  console.log(`${name}: fires ${f}/${n} (${(100*f/n).toFixed(0)}%), known-bad ${kf}/${kn}; miss ${miss.join(' ')}`);
}
