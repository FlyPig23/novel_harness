import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const books = ['address-ext/authored-check','address-ext/with-check','address-rerun/authored-check','address-rerun/with-check','address/authored-check','address/with-check','relations/authored','relations/with','relations/without'];
const LORE = { 老丛水仙: ['老丛水仙','老枞水仙','老丛','老枞'], 岩茶: ['岩茶'], 普洱: ['普洱'], 白茶: ['白茶'], 龙井: ['龙井'], 毛峰: ['毛峰'], 金花: ['金花','发花'], 湿仓: ['湿仓','湿度'], 陈化: ['陈化','转化','陈放'], 发酵: ['发酵'], 复焙: ['复焙','焙火'], 地契: ['地契','承包'], 抵押: ['抵押'], 产权: ['产权','过户'], 股权: ['股权','股份'], 遗嘱: ['遗嘱','继承','公证'], 户口: ['户口'] };
const dist = { plan: [], write: [], check: [] };
for (const b of books) {
  const dir = join(root, b);
  for (const r of readdirSync(join(dir, 'runs')).filter((r) => /scene-\d{4}$/.test(r))) {
    const calls = JSON.parse(readFileSync(join(dir, 'runs', r, 'calls.json'), 'utf8'));
    const plan = calls.find((c) => c.step === 'plan'); const write = calls.find((c) => c.step === 'write-1');
    const scene = readFileSync(join(dir, 'scenes', r.slice(-4) + '.txt'), 'utf8');
    const n = (t) => Object.values(LORE).filter((ks) => ks.some((k) => t.includes(k))).length;
    dist.plan.push(n(plan.prompt)); dist.write.push(n(plan.output)); dist.check.push(n(scene));
  }
}
for (const [k, a] of Object.entries(dist)) { a.sort((x, y) => x - y); console.log(k, '触发词条数 中位', a[a.length >> 1], '最大', a.at(-1), '平均', (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1)); }
