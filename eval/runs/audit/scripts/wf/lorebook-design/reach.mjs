// 确定性重放：假设作者写了一份词条，词条按“代码精确匹配触发词”注入，各步骤能不能看到它。
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const books = ['address-ext/authored-check','address-ext/with-check','address-rerun/authored-check','address-rerun/with-check','address/authored-check','address/with-check','relations/authored','relations/with','relations/without'];
// 一个词条 = 名称 + 触发词
const LORE = {
  老丛水仙: ['老丛水仙','老枞水仙','老丛','老枞'], 岩茶: ['岩茶'], 普洱: ['普洱'], 白茶: ['白茶'], 龙井: ['龙井'], 毛峰: ['毛峰'],
  金花: ['金花','发花'], 湿仓: ['湿仓','湿度'], 陈化: ['陈化','转化','陈放'], 发酵: ['发酵'], 复焙: ['复焙','焙火'],
  地契: ['地契','承包'], 抵押: ['抵押'], 产权: ['产权','过户'], 股权: ['股权','股份'], 遗嘱: ['遗嘱','继承','公证'], 户口: ['户口'],
};
const sec = (prompt, name) => { const i = prompt.indexOf(`【${name}`); if (i < 0) return ''; const j = prompt.indexOf('】', i); const rest = prompt.slice(j + 1); const k = rest.search(/\n【/); return k < 0 ? rest : rest.slice(0, k); };
const has = (t, keys) => keys.some((k) => t.includes(k));
const rows = []; const agg = {};
for (const b of books) {
  const dir = join(root, b);
  const runs = readdirSync(join(dir, 'runs')).filter((r) => /scene-\d{4}$/.test(r)).sort();
  const lastBy = new Map(); for (const r of runs) lastBy.set(Number(r.slice(-4)), r);
  const scenes = {}; for (let i = 1; i <= 15; i++) scenes[i] = readFileSync(join(dir, 'scenes', String(i).padStart(4, '0') + '.txt'), 'utf8');
  for (const [i, r] of lastBy) {
    const calls = JSON.parse(readFileSync(join(dir, 'runs', r, 'calls.json'), 'utf8'));
    const plan = calls.find((c) => c.step === 'plan'); const write = calls.find((c) => c.step === 'write-1');
    const checks = calls.filter((c) => c.step.startsWith('check'));
    if (!plan || !write) continue;
    const recent = sec(plan.prompt, '最近的原文'); const tail = recent.slice(-600);
    const zone = [sec(plan.prompt, '本次方向'), sec(plan.prompt, '当前重点'), tail].join('\n');
    const earlier = Object.entries(scenes).filter(([k]) => Number(k) < i).map(([, v]) => v).join('\n');
    for (const [name, keys] of Object.entries(LORE)) {
      if (!has(scenes[i], keys)) continue;
      const row = {
        b, i, name,
        planZone: has(zone, keys), planPrompt: has(plan.prompt, keys), planOut: has(plan.output, keys),
        writeZone: has(plan.output + '\n' + zone, keys), writePrompt: has(write.prompt, keys), newInBook: !has(earlier, keys),
        check: checks.length > 0,
      };
      rows.push(row);
    }
  }
}
const n = rows.length; const c = (f) => rows.filter(f).length;
console.log('(书,场,词条) 组合，词条触发词出现在存下的正文里：', n);
console.log('规划能看到（方向+当前重点+最近原文结尾 600 字触发）：', c((r) => r.planZone));
console.log('规划能看到（整个规划提示词里出现就触发）：', c((r) => r.planPrompt));
console.log('规划输出里已经用到这个词：', c((r) => r.planOut));
console.log('  其中规划提示词里没有、规划自己引入的：', c((r) => r.planOut && !r.planPrompt));
console.log('写作能看到（规划输出+方向+当前重点+最近原文结尾触发）：', c((r) => r.writeZone));
console.log('写作提示词全文里出现：', c((r) => r.writePrompt));
console.log('本书前面各场都没有、这一场第一次出现：', c((r) => r.newInBook));
console.log('  其中规划输出里就有：', c((r) => r.newInBook && r.planOut), ' 规划里没有、写作自己加的：', c((r) => r.newInBook && !r.planOut));
console.log('这一场做了一致性检查（检查按正文触发，必然能看到）：', c((r) => r.check));
const byName = {}; for (const r of rows) (byName[r.name] ??= []).push(r);
for (const [k, rs] of Object.entries(byName)) console.log(k.padEnd(6), '场数', rs.length, '规划区', rs.filter((r) => r.planZone).length, '规划全文', rs.filter((r) => r.planPrompt).length, '规划输出', rs.filter((r) => r.planOut).length, '写作区', rs.filter((r) => r.writeZone).length, '首次', rs.filter((r) => r.newInBook).length);
// 具体案例
const cases = [['address-rerun/authored-check',10],['address-ext/with-check',10],['address-ext/with-check',11],['address/with-check',12],['address/with-check',13],['relations/with',11],['address-ext/authored-check',6],['address-ext/authored-check',8],['address-ext/authored-check',10],['address/with-check',13],['address-rerun/with-check',14]];
for (const [b, i] of cases) console.log('案例', b, i, rows.filter((r) => r.b === b && r.i === i).map((r) => `${r.name}[规划区${+r.planZone}全文${+r.planPrompt}规划出${+r.planOut}写作区${+r.writeZone}首次${+r.newInBook}]`).join(' '));
const sc = (f) => new Set(rows.filter(f).map((r) => r.b + '#' + r.i)).size;
console.log('有领域词的场次', sc(() => true), '/ 108；规划自己引入新词条的场次', sc((r) => r.planOut && !r.planPrompt), '；写作区触发词条数 平均', (c((r)=>r.writeZone)/sc(()=>true)).toFixed(1));
// 每场按整个规划提示词触发会触发几个词条（上限压力）
