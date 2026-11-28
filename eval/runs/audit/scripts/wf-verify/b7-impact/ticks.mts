import { lineChart } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/report.ts';
const fmt = (v: number) => String(Math.round(v));
for (const max of [0, 1, 2, 3, 4, 5, 6, 8, 12]) {
  const svg = lineChart({ title: 't', unit: ' 条', format: fmt, series: [{ arm: 'harness', values: [0, max] }, { arm: 'baseline', values: [0, 0] }] });
  const re = /<line class="grid"[^>]*y1="([\d.]+)"[^>]*\/><text class="muted"[^>]*>([^<]*)<\/text>/g;
  const out: string[] = [];
  for (const m of svg.matchAll(re)) out.push(`${m[2]}@y${Number(m[1]).toFixed(1)}`);
  // compute tick values from y: T=72, ph=204
  console.log(`max=${max}:`, out.join(' '));
}
