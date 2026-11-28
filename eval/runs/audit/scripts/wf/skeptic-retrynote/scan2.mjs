import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const files = execSync(`find ${root}/eval/runs -name calls.json -not -path "*xiaoyi*"`).toString().trim().split('\n');
const by = {};
for (const f of files) {
  const dir = f.replace(root + '/eval/runs/', '').split('/').slice(0, 2).join('/');
  const calls = JSON.parse(readFileSync(f, 'utf8'));
  for (const c of calls) {
    const m = /^write-(\d+)$/.exec(c.step); if (!m || m[1] === '1') continue;
    const i = c.prompt.indexOf('【上一版的问题】'); if (i < 0) continue;
    const j = c.prompt.indexOf('写作要求：', i);
    const note = c.prompt.slice(i, j).replace(/\n$/, '');
    const b = by[dir] ??= { n: 0, max: 0, guide: 0, addr: 0, clipped: 0, over400: 0, firstTs: '', lastTs: '' };
    b.n++; b.max = Math.max(b.max, note.length);
    if (note.includes('称呼各叫各的')) b.guide++;
    if (note.includes('称呼不对')) b.addr++;
    if (note.endsWith('……')) b.clipped++;
    if (note.length > 400) b.over400++;
    const ts = /runs\/(\d{8}T\d{6})/.exec(f)?.[1] ?? '';
    if (!b.firstTs || ts < b.firstTs) b.firstTs = ts; if (ts > b.lastTs) b.lastTs = ts;
  }
}
console.table(by);
