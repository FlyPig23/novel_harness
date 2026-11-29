/** 评测报告：汇总表、趋势、三张折线图（SVG）、每轮明细和裁判找到的矛盾。 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Book } from './book.js';
import { loadPrompt, promptCap } from './context.js';
import { ARM_NAMES, type Arm, type EvalMeta, type RoundResult } from './eval.js';

/** 色板来自 dataviz 参考色板的前两个槽位，浅色和深色背景都通过了校验。 */
const COLORS: Record<Arm, { light: string; dark: string }> = {
  harness: { light: '#2a78d6', dark: '#3987e5' },
  baseline: { light: '#eb6834', dark: '#d95926' },
};
const ARMS: Arm[] = ['harness', 'baseline'];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const num = (x: number) => Math.round(x).toLocaleString('en-US');
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((m) => m * p).find((m) => m >= v)!;
}

export interface Series { arm: Arm; values: number[] }

/** 单个 y 轴的折线图。图例始终显示；两条线的末端分得开时再加线尾标注。 */
export function lineChart(o: {
  title: string; unit: string; series: Series[]; format: (v: number) => string;
  /** 数值都是整数（条数）：纵轴取 4 的倍数，四等分的刻度才都是整数，标签和网格线对得上 */
  integer?: boolean;
  /** 一条水平参考线，比如 harness 单次输入的上限 */
  ref?: { value: number; label: string };
}): string {
  const W = 680, H = 320, L = 64, R = 120, T = 72, B = 44;
  const pw = W - L - R, ph = H - T - B;
  const rounds = Math.max(1, ...o.series.map((s) => s.values.length));
  const top = Math.max(0, o.ref?.value ?? 0, ...o.series.flatMap((s) => s.values));
  const yMax = o.integer ? Math.max(4, Math.ceil(niceMax(top * 1.05) / 4) * 4) : niceMax(top * 1.05);
  const x = (i: number) => L + (rounds === 1 ? pw / 2 : (i / (rounds - 1)) * pw);
  const y = (v: number) => T + ph - (v / yMax) * ph;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * yMax);

  const grid = ticks.map((t) => `<line class="grid" x1="${L}" x2="${L + pw}" y1="${y(t)}" y2="${y(t)}"/>`
    + `<text class="muted" x="${L - 8}" y="${y(t) + 4}" text-anchor="end">${esc(o.format(t))}</text>`).join('');
  const xLabels = Array.from({ length: rounds }, (_, i) => `<text class="muted" x="${x(i)}" y="${T + ph + 20}" text-anchor="middle">${i + 1}</text>`).join('');
  const lines = o.series.map((s) => {
    const pts = s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ');
    const dots = s.values.map((v, i) => `<circle class="dot-${s.arm}" cx="${x(i)}" cy="${y(v)}" r="4"><title>${esc(`${ARM_NAMES[s.arm]} · 第 ${i + 1} 轮：${o.format(v)}${o.unit}`)}</title></circle>`).join('');
    return `<polyline class="line-${s.arm}" points="${pts}"/>${dots}`;
  }).join('');

  // 线尾标注：末端距离太近就不加，避免标签挤在一起，由图例负责区分
  const ends = o.series.filter((s) => s.values.length).map((s) => ({ s, yy: y(s.values.at(-1)!) }));
  const separated = ends.length < 2 || Math.abs(ends[0]!.yy - ends[1]!.yy) >= 16;
  const endLabels = separated ? ends.map(({ s, yy }) =>
    `<text class="secondary" x="${x(s.values.length - 1) + 10}" y="${yy + 4}">${esc(ARM_NAMES[s.arm])} ${esc(o.format(s.values.at(-1)!))}</text>`).join('') : '';
  const ref = o.ref
    ? `<line class="ref" x1="${L}" x2="${L + pw}" y1="${y(o.ref.value)}" y2="${y(o.ref.value)}"/>`
      + `<text class="muted" x="${L + 6}" y="${y(o.ref.value) - 6}">${esc(o.ref.label)}</text>`
    : '';
  const legend = o.series.map((s, i) =>
    `<line class="line-${s.arm}" x1="${L + i * 140}" x2="${L + i * 140 + 18}" y1="50" y2="50"/>`
    + `<text class="secondary" x="${L + i * 140 + 24}" y="54">${esc(ARM_NAMES[s.arm])}</text>`).join('');

  const css = (mode: 'light' | 'dark') => ARMS.map((a) => `.line-${a}{stroke:${COLORS[a][mode]}}.dot-${a}{fill:${COLORS[a][mode]}}`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(o.title)}">
<style>
svg{--surface:#fcfcfb;--text:#0b0b0b;--secondary:#52514e;--muted:#898781;--grid:#e1e0d9;--axis:#c3c2b7;font-family:-apple-system,"PingFang SC","Noto Sans SC",system-ui,sans-serif;font-size:12px}
${css('light')}
@media (prefers-color-scheme: dark){svg{--surface:#1a1a19;--text:#f0efec;--secondary:#c3c2b7;--muted:#898781;--grid:#2c2c2a;--axis:#383835}${css('dark')}}
.bg{fill:var(--surface)}.title{fill:var(--text);font-size:15px;font-weight:600}.secondary{fill:var(--secondary)}.muted{fill:var(--muted)}
.grid{stroke:var(--grid);stroke-width:1}.axis{stroke:var(--axis);stroke-width:1}.ref{stroke:var(--muted);stroke-width:1}
polyline,line[class^="line-"]{fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
circle{stroke:var(--surface);stroke-width:2}
</style>
<rect class="bg" width="${W}" height="${H}" rx="8"/>
<text class="title" x="${L}" y="28">${esc(o.title)}</text>
${legend}${grid}
<line class="axis" x1="${L}" x2="${L + pw}" y1="${y(0)}" y2="${y(0)}"/>
${xLabels}<text class="muted" x="${L + pw}" y="${H - 6}" text-anchor="end">轮次</text>
${ref}${lines}${endLabels}
</svg>
`;
}

const by = (results: RoundResult[], arm: Arm) => results.filter((r) => r.arm === arm).sort((a, b) => a.round - b.round);
const cumulative = (xs: number[]) => xs.reduce<number[]>((acc, v) => [...acc, (acc.at(-1) ?? 0) + v], []);

/** harness 写作中的一致性检查：每轮写了几版、检查结果，以及被拦下重写时裁判对第一版和最终稿的判断。 */
function consistencySection(rows: RoundResult[]): string {
  const withDrafts = rows.filter((r) => r.drafts);
  if (!withDrafts.length) return '';
  const fmtDrafts = (r: RoundResult) => r.drafts!.map((d) =>
    d.checkIssues === null ? `第 ${d.attempt} 版：${d.problems.join('、') || '未检查'}` : `第 ${d.attempt} 版：${d.checkIssues ? `矛盾 ${d.checkIssues} 处` : '通过'}`).join('；');
  const caught = withDrafts.filter((r) => (r.drafts![0]?.checkIssues ?? 0) > 0);
  const paired = withDrafts.filter((r) => r.firstDraftIssues);
  const firstSum = paired.reduce((n, r) => n + r.firstDraftIssues!.length, 0);
  const finalSum = paired.reduce((n, r) => n + r.issues.length, 0);
  const remaining = withDrafts.filter((r) => { const d = r.drafts!.find((x) => x.attempt === r.chosenAttempt); return (d?.checkIssues ?? 0) > 0; }).length;
  return `## 写作中的一致性检查（harness）

- 第一版被一致性检查拦下：${caught.length} / ${withDrafts.length} 轮。
- 最终保存的版本仍被检查认为有矛盾：${remaining} 轮（重写次数用完了，选了问题最少的一版）。
- 最终稿不是第一版的 ${paired.length} 轮里，裁判对第一版判出 ${firstSum} 条矛盾，对最终稿判出 ${finalSum} 条。

| 轮 | 各版检查结果 | 用了第几版 | 裁判：第一版 → 最终稿 |
|---|---|---|---|
${withDrafts.map((r) => `| ${r.round} | ${fmtDrafts(r)} | ${r.chosenAttempt} | ${r.firstDraftIssues ? `${r.firstDraftIssues.length} → ${r.issues.length}` : '-'} |`).join('\n')}

`;
}

export async function writeReport(outDir: string, meta: EvalMeta, results: RoundResult[]): Promise<string> {
  const arms = ARMS.filter((a) => results.some((r) => r.arm === a));
  const rows = Object.fromEntries(arms.map((a) => [a, by(results, a)])) as Record<Arm, RoundResult[]>;
  await mkdir(join(outDir, 'charts'), { recursive: true });
  // harness 单次调用输入的上限：各个模板算出的上限里取最大值
  const home = new Book(outDir);
  const cap = Math.max(...(await Promise.all(['plan', 'write', 'check', 'extract'].map(async (n) => promptCap(await loadPrompt(home, n))))));

  const charts = [
    {
      file: 'prompt-size.svg', title: '单次调用的最大输入（字）', unit: ' 字', format: num,
      pick: (r: RoundResult[]) => r.map((x) => x.maxPromptChars),
    },
    {
      file: 'overlap.svg', title: '和前文的重合（越低越好）', unit: '', format: (v: number) => pct(v),
      pick: (r: RoundResult[]) => r.map((x) => x.overlapPrev),
    },
    {
      file: 'issues.svg', title: '累计和设定矛盾的条数（越低越好）', unit: ' 条', format: (v: number) => String(Math.round(v)), integer: true,
      pick: (r: RoundResult[]) => cumulative(r.map((x) => x.issues.length)),
    },
  ];
  for (const c of charts) {
    const svg = lineChart({
      title: c.title, unit: c.unit, format: c.format, series: arms.map((a) => ({ arm: a, values: c.pick(rows[a]) })),
      ...('integer' in c && c.integer ? { integer: true } : {}),
      ...(c.file === 'prompt-size.svg' && arms.includes('harness') ? { ref: { value: cap, label: `harness 单次输入的上限：${num(cap)} 字` } } : {}),
    });
    await writeFile(join(outDir, 'charts', c.file), svg);
  }

  const col = (f: (r: RoundResult[]) => string) => arms.map((a) => f(rows[a])).join(' | ');
  const head = `| 指标 | ${arms.map((a) => ARM_NAMES[a]).join(' | ')} |\n|---|${arms.map(() => '---').join('|')}|`;
  const summary = [
    head,
    `| 完成轮数 | ${col((r) => String(r.length))} |`,
    `| 平均字数偏差 | ${col((r) => pct(mean(r.map((x) => x.lengthDev))))} |`,
    `| 平均内部重复 | ${col((r) => pct(mean(r.map((x) => x.selfRepeat))))} |`,
    `| 平均和前文重合 | ${col((r) => pct(mean(r.map((x) => x.overlapPrev))))} |`,
    `| 平均用词多样性（不重复的 4 字片段占比） | ${col((r) => pct(mean(r.map((x) => x.distinct4))))} |`,
    `| 正文以外的话（轮数） | ${col((r) => String(r.filter((x) => x.metaText).length))} |`,
    `| 和设定矛盾（条，均有原文依据） | ${col((r) => String(r.reduce((n, x) => n + x.issues.length, 0)))} |`,
    `| 其中超自然 | ${col((r) => String(r.reduce((n, x) => n + x.issues.filter((i) => i.type === '超自然').length, 0)))} |`,
    `| 单次调用最大输入：第 1 轮 → 最后一轮（字） | ${col((r) => (r.length ? `${num(r[0]!.maxPromptChars)} → ${num(r.at(-1)!.maxPromptChars)}` : '-'))} |`,
    `| 每轮调用次数 | ${col((r) => mean(r.map((x) => x.calls)).toFixed(1))} |`,
    `| 每轮平均耗时 | ${col((r) => `${(mean(r.map((x) => x.ms)) / 1000).toFixed(0)} 秒`)} |`,
    `| 输入 / 输出 token 合计 | ${col((r) => `${num(r.reduce((n, x) => n + x.inputTokens, 0))} / ${num(r.reduce((n, x) => n + x.outputTokens, 0))}`)} |`,
  ].join('\n');

  const half = (r: RoundResult[], f: (x: RoundResult) => number) => {
    const k = Math.floor(r.length / 2);
    return r.length < 2 ? '-' : `${pct(mean(r.slice(0, k).map(f)))} → ${pct(mean(r.slice(k).map(f)))}`;
  };
  const trend = [
    `| 前半 → 后半 | ${arms.map((a) => ARM_NAMES[a]).join(' | ')} |\n|---|${arms.map(() => '---').join('|')}|`,
    `| 内部重复 | ${col((r) => half(r, (x) => x.selfRepeat))} |`,
    `| 和前文重合 | ${col((r) => half(r, (x) => x.overlapPrev))} |`,
    `| 用词多样性 | ${col((r) => half(r, (x) => x.distinct4))} |`,
  ].join('\n');

  const detail = arms.map((a) => [
    `### ${ARM_NAMES[a]}`,
    '| 轮 | 字数 | 内部重复 | 和前文重合 | 用词多样性 | 矛盾 | 单次最大输入（字） | 调用 | 耗时 |',
    '|---|---|---|---|---|---|---|---|---|',
    ...rows[a].map((x) => `| ${x.round} | ${x.chars} | ${pct(x.selfRepeat)} | ${pct(x.overlapPrev)} | ${pct(x.distinct4)} | ${x.issues.length} | ${num(x.maxPromptChars)} | ${x.calls} | ${(x.ms / 1000).toFixed(0)} 秒 |`),
  ].join('\n')).join('\n\n');

  const checkSection = consistencySection(rows.harness ?? []);

  const issues = arms.flatMap((a) => rows[a].flatMap((x) => x.issues.map((i) => `- ${ARM_NAMES[a]} 第 ${x.round} 轮（${i.type}）：${i.claim}　正文：“${i.evidence}”　设定：“${i.fact}”`)));
  const dropped = arms.map((a) => `${ARM_NAMES[a]} ${rows[a].reduce((n, x) => n + x.droppedIssues, 0)} 条`).join('，');
  const limitChars = Math.round(32768 * 1.6 - meta.sceneChars * 2);

  const md = `# 评测报告

模型 \`${meta.model}\`｜开头 ${meta.seedChars} 字｜每轮目标 ${meta.sceneChars} 字｜计划 ${meta.rounds} 轮｜开始于 ${meta.startedAt.slice(0, 16).replace('T', ' ')} UTC

两组用同一个开头、同一个模型。两组都不提供作者意图和设定表；设定表只给裁判，用来找矛盾。
${meta.harnessImport ? `harness 组开始前导入开头用了 ${meta.harnessImport.calls} 次调用、${(meta.harnessImport.ms / 1000).toFixed(0)} 秒，没有计入下面的表。\n` : ''}
## 汇总

${summary}

## 前半和后半对比

${trend}

## 图

![单次调用的最大输入](charts/prompt-size.svg)

![和前文的重合](charts/overlap.svg)

![累计矛盾](charts/issues.svg)

## 每一轮

${detail}

${checkSection}## 裁判找到的矛盾

${issues.length ? issues.join('\n') : '（没有）'}

裁判列出、但没有计入的可疑之处（结论是不矛盾、说明里自我否定，或者引用对不上）：${dropped}。

## 怎么读这份报告

- **样本量：** 每组只跑了 1 次。模型输出有随机性，要下结论需要多跑几次、换几个开头。
- **裁判的局限：** 裁判是同一个本地模型，可能漏报，也可能误报。只有依据在正文里能找到的问题才计入。
- **短篇时的信息差：** 书很短时，直接续写组能看到全文，信息比 harness 多。它的单次输入约等于全书字数，会一直增长：全书超过约 ${num(cap)} 字后，就超过了 harness 的上限；按每 token 约 1.6 个字估算，超过约 ${num(limitChars)} 字后，就会超出 32K 上下文，开头被悄悄截掉。harness 的单次输入最多 ${num(cap)} 字，书再长也不会超过。
- **成本：** harness 每轮要做规划、写作、一致性检查、提取至少四次调用，重复太多或有矛盾时还会重写，所以耗时和 token 都比直接续写多。
- **写作中的检查和裁判是同一个模型：** 写作中的检查只能看到从正文里提取的资料，看不到设定表；但两者的提示词规矩相近，裁判判出的矛盾变少，有一部分可能只是因为躲开了这个模型自己会挑的毛病。
`;
  const path = join(outDir, 'report.md');
  await writeFile(path, md);
  return path;
}
