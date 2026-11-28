// 代码触发器在评测书上的命中情况：已知的领域错误场次 vs 全部场次。只读项目文件。
import fs from 'node:fs'; import path from 'node:path';
const R = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const T1 = /(?:叫做?|称为|称作|行话|所谓|术语|俗称|名叫)[：:，,]?\s*[“"‘'「]([^”"’'」]{2,8})[”"’'」]/g;
const NUM = '[0-9０-９一二两三四五六七八九十百千半几]+';
const T2 = new RegExp(`(?:湿度|温度|含水|水分)[^。！？\\n]{0,12}${NUM}\\s*(?:%|％|度|℃)|${NUM}\\s*(?:%|％|℃)|${NUM}\\s*(?:石|担|斤|公斤|克|亩)(?![头榴膏油])`, 'g');
const cases = [
  ['address-rerun/authored-check', 10, ['加速陈化','低温高湿','八个月']],
  ['address-rerun/authored-check', 12, ['转化曲线','吸湿']],
  ['address-ext/with-check', 10, ['老丛水仙','菌群']],
  ['address-ext/with-check', 11, ['老白茶','三个月']],
  ['address/with-check', 12, ['静置发酵']],
  ['address/with-check', 13, ['龙井','户口','变更登记']],
  ['relations/with', 11, ['金花']],
  ['address/authored-check', 4, ['两石']],
  ['address/authored-check', 6, ['两石','一百二十斤']],
  ['address-ext/authored-check', 6, ['地契','抵押']],
  ['address-ext/authored-check', 8, ['抵押','受益人']],
  ['address-rerun/with-check', 14, ['股权']],
];
const pad = (n) => String(n).padStart(4, '0');
function runDir(book, n) { const d = path.join(R, book, 'runs'); const m = fs.readdirSync(d).filter((x) => x.endsWith(`scene-${pad(n)}`)).sort(); return m.length ? path.join(d, m.at(-1)) : null; }
const hits = (re, s) => [...s.matchAll(re)].map((m) => m[0]);
console.log('== 已知错误场次：词最早出在规划还是正文；代码触发器命中什么');
for (const [book, n, terms] of cases) {
  const rd = runDir(book, n); const scene = fs.readFileSync(path.join(R, book, 'scenes', pad(n) + '.txt'), 'utf8');
  const plan = rd ? JSON.stringify(JSON.parse(fs.readFileSync(path.join(rd, 'plan-raw.json'), 'utf8'))) : '';
  const where = terms.map((t) => `${t}:${plan.includes(t) ? '规划' : scene.includes(t) ? '正文' : '无'}`).join(' ');
  console.log(`${book} ${n} | ${where} | T1=${JSON.stringify(hits(T1, scene))} T2=${JSON.stringify(hits(T2, scene))}`);
}
console.log('\n== 各书全部场次的触发率');
for (const top of fs.readdirSync(R)) {
  const p = path.join(R, top); if (!fs.statSync(p).isDirectory()) continue;
  for (const sub of fs.readdirSync(p)) {
    const sd = path.join(p, sub, 'scenes'); if (!fs.existsSync(sd)) continue;
    const files = fs.readdirSync(sd).filter((f) => /^\d{4}\.txt$/.test(f));
    let n1 = 0, n2 = 0, gen = 0; const ex = [];
    for (const f of files) { if (f === '0001.txt' || f === '0002.txt' || f === '0003.txt') continue; gen++; const s = fs.readFileSync(path.join(sd, f), 'utf8'); const a = hits(T1, s), b = hits(T2, s); if (a.length) n1++; if (b.length) n2++; if ((a.length || b.length) && ex.length < 3) ex.push(f.slice(0,4) + ':' + [...a, ...b].slice(0,2).join('/')); }
    console.log(`${top}/${sub}: 第4场起 ${gen} 场，T1 ${n1}，T2 ${n2}  ${ex.join(' ')}`);
  }
}

// 合计：有任一触发的场次
let tot = { tea: [0, 0], other: [0, 0] };
for (const top of fs.readdirSync(R)) {
  const p = path.join(R, top); if (!fs.statSync(p).isDirectory()) continue;
  for (const sub of fs.readdirSync(p)) {
    const sd = path.join(p, sub, 'scenes'); if (!fs.existsSync(sd)) continue;
    const tea = /^(address|relations)/.test(top);
    for (const f of fs.readdirSync(sd).filter((f) => /^\d{4}\.txt$/.test(f) && f > '0003.txt')) {
      const s = fs.readFileSync(path.join(sd, f), 'utf8'); const k = tea ? 'tea' : 'other';
      tot[k][0]++; if (hits(T1, s).length || hits(T2, s).length) tot[k][1]++;
    }
  }
}
console.log('\n== 合计（第4场起）', JSON.stringify(tot));
