/**
 * 评测报告的“累计矛盾条数”图：y 轴刻度取 yMax 的 0、1/4、1/2、3/4、1，标签用 Math.round 取整，
 * 所以刻度线的位置和标的数字对不上（比如画在 2.5 的线标成 3）。
 * 运行：cd <项目根目录> && npx tsx <本文件>
 */
import { ROOT } from './lib.mts';
const { lineChart } = await import(`${ROOT}/src/report.ts`);
const format = (v: number) => String(Math.round(v));           // report.ts:130 issues.svg 用的 format
for (const total of [0, 1, 2, 4, 5, 9, 12]) {
  const values = Array.from({ length: 8 }, (_, i) => Math.round((total * (i + 1)) / 8));   // 累计到 total
  const svg: string = lineChart({ title: '累计和设定矛盾的条数', unit: ' 条', format, series: [{ arm: 'harness', values }] });
  // 网格线的 y 坐标和旁边的标签
  const ticks = [...svg.matchAll(/<line class="grid"[^>]*y1="([\d.]+)"[^>]*\/><text class="muted"[^>]*>([^<]*)<\/text>/g)].map((m) => ({ y: Number(m[1]), label: m[2] }));
  const y0 = ticks[0]!.y, yTop = ticks.at(-1)!.y;
  const yMax = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 15, 20].find((m) => m >= total * 1.05) ?? 1;
  const shown = ticks.map((t) => `${t.label}（实际 ${(((y0 - t.y) / (y0 - yTop)) * (total ? yMax : 1)).toFixed(2).replace(/\.?0+$/, '')}）`);
  console.log(`累计 ${String(total).padStart(2)} 条：刻度标签 ${shown.join('、')}`);
}
