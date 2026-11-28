// 代码触发器的试算：规划/正文里出现领域词或"数字+单位"时才叫强模型。只读 eval/runs，不调用模型。
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const books = ['relations/without','relations/with','relations/authored','address/with-check','address/authored-check','address-ext/with-check','address-ext/authored-check','address-rerun/with-check','address-rerun/authored-check','pullback-focus-v2/book','linwan-r12-genre/harness','linwan-r8-n800-v2/harness','linwan-r8-n800-v3/harness','memory-long/base'];
const CATS = {
  craft: /普洱|白茶|岩茶|水仙|龙井|毛峰|红茶|黑茶|茯砖|金花|发酵|陈化|转化|焙火|复焙|杀青|萎凋|湿仓|干仓|仓储|醇化|窨制|制茶|炒茶/,
  law: /遗嘱|继承|公证|抵押|产权|股权|户口|地契|承包|过户|登记|诉讼|起诉|担保|受益人|房产证|宅基地|法院|法律|合同/,
  money: /假账|审计|发票|税务|贷款|利息|账目|流水|做账/,
  med: /脉搏|诊断|中毒|尸检|血型|病历|休克|昏迷|药物|剂量/,
  police: /立案|笔录|警号|指纹|物证|鉴定|法医/,
  mech: /原理|机制|物理|化学|湿度|温度|透镜|折射|应力|疲劳|纤维|晶体|菌群|菌|氧化|压强|电流|曲线/,
  unit: /[0-9０-９一二三四五六七八九十百千两半]+\s*(?:斤|石|克|公斤|吨|℃|摄氏度|%|％|毫升|亩|万元|块钱)/,
};
const KNOWN = { // 证据表里判成 c/e 的场次
  'address-rerun/authored-check': [10,12,15], 'address-ext/with-check': [10,11], 'address/with-check': [12,13],
  'relations/with': [11], 'address/authored-check': [6], 'address-ext/authored-check': [6,8,10], 'address-rerun/with-check': [14],
  'pullback-focus-v2/book': [31,32,33], 'linwan-r12-genre/harness': [2,4],
};
const hits = (t, cats) => Object.entries(CATS).filter(([k, re]) => cats.includes(k) && re.test(t)).map(([k]) => k);
const variants = { all: Object.keys(CATS), noMoney: ['craft','law','med','police','mech','unit'], narrow: ['craft','law','mech','unit'] };
for (const [vn, cats] of Object.entries(variants)) {
  let nPlan = 0, firePlan = 0, fireEither = 0, kn = 0, knPlan = 0, knEither = 0;
  const per = {};
  for (const b of books) {
    const rd = join(root, b, 'runs');
    if (!existsSync(rd)) { console.log('missing', b); continue; }
    const plans = new Map();
    for (const d of readdirSync(rd).sort()) {
      const m = d.match(/scene-(\d{4})$/); if (!m) continue;
      const f = join(rd, d, 'report.json'); if (!existsSync(f)) continue;
      const r = JSON.parse(readFileSync(f, 'utf8'));
      plans.set(Number(m[1]), [r.plan.goal, ...r.plan.beats, r.plan.ending].join('\n'));
    }
    let bp = 0, bn = 0;
    for (const [i, p] of plans) {
      const sp = join(root, b, 'scenes', String(i).padStart(4, '0') + '.txt');
      const s = existsSync(sp) ? readFileSync(sp, 'utf8') : '';
      const hp = hits(p, cats).length > 0, hs = hits(s, cats).length > 0;
      nPlan++; bn++; if (hp) { firePlan++; bp++; } if (hp || hs) fireEither++;
      if (KNOWN[b]?.includes(i)) { kn++; if (hp) knPlan++; if (hp || hs) knEither++; else console.log('  miss', vn, b, i); }
    }
    per[b] = `${bp}/${bn}`;
  }
  console.log(`[${vn}] plan-trigger ${firePlan}/${nPlan}, plan-or-draft ${fireEither}/${nPlan}; known-bad scenes: plan ${knPlan}/${kn}, plan-or-draft ${knEither}/${kn}`);
  console.log('  per book plan:', JSON.stringify(per));
}
