import { lineChart } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/report.ts';
const fmt = (v: number) => String(Math.round(v));
for (const max of [0, 1, 2, 3, 4, 5, 7, 10, 15]) {
  const svg = lineChart({ title: 't', unit: ' 条', format: fmt, series: [{ arm: 'harness', values: [0, max] }, { arm: 'baseline', values: [0, 0] }] });
  const re = /<line class="grid"[^>]*y1="([\d.]+)"[^>]*\/><text class="muted"[^>]*>([^<]*)<\/text>/g;
  const out: string[] = []; let m;
  while ((m = re.exec(svg))) out.push(`${m[2]}@y${Number(m[1]).toFixed(0)}`);
  // data point y for value=max
  const dots = [...svg.matchAll(/<circle class="dot-harness" cx="[\d.]+" cy="([\d.]+)"/g)].map((d) => Number(d[1]).toFixed(0));
  console.log(`max=${max}: labels ${out.join(' ')} | harness dot y: ${dots.join(',')}`);
}
