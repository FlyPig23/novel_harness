/** 评测报告：汇总表、趋势、三张折线图（SVG）、每轮明细和裁判找到的矛盾。 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Book, type Language } from './book.js';
import { loadPrompt, promptCap } from './context.js';
import { armName, type Arm, type EvalMeta, type RoundResult } from './eval.js';

/** 色板来自 dataviz 参考色板的前两个槽位，浅色和深色背景都通过了校验。 */
const COLORS: Record<Arm, { light: string; dark: string }> = {
  harness: { light: '#2a78d6', dark: '#3987e5' },
  baseline: { light: '#eb6834', dark: '#d95926' },
};
const ARMS: Arm[] = ['harness', 'baseline'];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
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
  language?: Language;
  title: string; unit: string; series: Series[]; format: (v: number) => string;
  /** 数值都是整数（条数）：纵轴取 4 的倍数，四等分的刻度才都是整数，标签和网格线对得上 */
  integer?: boolean;
  /** 一条水平参考线，比如 harness 单次输入的上限 */
  ref?: { value: number; label: string };
}): string {
  const lang = o.language ?? 'zh';
  const en = lang === 'en';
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
  const stride = Math.ceil(rounds / 13);
  const xLabels = Array.from({ length: rounds }, (_, i) => i % stride && i !== rounds - 1 ? '' : `<text class="muted" x="${x(i)}" y="${T + ph + 20}" text-anchor="middle">${i + 1}</text>`).join('');
  const lines = o.series.map((s) => {
    const pts = s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ');
    const describe = (v: number, i: number) => en ? `${armName(s.arm, lang)} · Round ${i + 1} · ${o.format(v)}${o.unit}`
      : `${armName(s.arm, lang)} · 第 ${i + 1} 轮：${o.format(v)}${o.unit}`;
    const dots = s.values.map((v, i) => `<circle class="dot-${s.arm}" cx="${x(i)}" cy="${y(v)}" r="4"><title>${esc(describe(v, i))}</title></circle>`).join('');
    return `<polyline class="line-${s.arm}" points="${pts}"/>${dots}`;
  }).join('');

  // 线尾标注：末端距离太近就不加，避免标签挤在一起，由图例负责区分
  const ends = o.series.filter((s) => s.values.length).map((s) => ({ s, yy: y(s.values.at(-1)!) }));
  const separated = ends.length < 2 || Math.abs(ends[0]!.yy - ends[1]!.yy) >= 16;
  const endLabels = separated ? ends.map(({ s, yy }) =>
    `<text class="secondary" x="${x(s.values.length - 1) + 10}" y="${yy + 4}">${esc(armName(s.arm, lang))} ${esc(o.format(s.values.at(-1)!))}</text>`).join('') : '';
  const ref = o.ref
    ? `<line class="ref" x1="${L}" x2="${L + pw}" y1="${y(o.ref.value)}" y2="${y(o.ref.value)}"/>`
      + `<text class="muted" x="${L + 6}" y="${y(o.ref.value) - 6}">${esc(o.ref.label)}</text>`
    : '';
  const legend = o.series.map((s, i) =>
    `<line class="line-${s.arm}" x1="${L + i * 140}" x2="${L + i * 140 + 18}" y1="50" y2="50"/>`
    + `<text class="secondary" x="${L + i * 140 + 24}" y="54">${esc(armName(s.arm, lang))}</text>`).join('');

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
${xLabels}<text class="muted" x="${L + pw}" y="${H - 6}" text-anchor="end">${en ? 'Round' : '轮次'}</text>
${ref}${lines}${endLabels}
</svg>
`;
}

const by = (results: RoundResult[], arm: Arm) => results.filter((r) => r.arm === arm).sort((a, b) => a.round - b.round);
const cumulative = (xs: number[]) => xs.reduce<number[]>((acc, v) => [...acc, (acc.at(-1) ?? 0) + v], []);

/** Render Markdown and a self-contained, script-free HTML file from the same
 * labels and values. Model output is text, never a fragment of HTML. */
class Report {
  private md: string[] = [];
  private html: string[] = [];

  constructor(readonly language: Language, readonly title: string) { this.heading(title, 1); }

  heading(value: string, level = 2) {
    this.md.push('#'.repeat(level) + ' ' + value);
    this.html.push(`<h${level}>${esc(value)}</h${level}>`);
  }

  paragraph(value: string) {
    this.md.push(value);
    this.html.push('<p>' + esc(value) + '</p>');
  }

  list(lines: string[]) {
    this.md.push(lines.map((s) => '- ' + s).join('\n'));
    this.html.push('<ul>' + lines.map((s) => '<li>' + esc(s) + '</li>').join('') + '</ul>');
  }

  chart(file: string, title: string, svg: string) {
    this.md.push(`![${title}](charts/${file})`);
    this.html.push('<figure>' + svg + '</figure>');
  }

  table(head: string[], rows: (string | number)[][]) {
    const line = (values: (string | number)[]) => '| ' + values.map((v) => String(v).replaceAll('|', '\\|').replace(/\r?\n/g, ' ')).join(' | ') + ' |';
    this.md.push([line(head), '|' + '---|'.repeat(head.length), ...rows.map(line)].join('\n'));
    const body = rows.map((r) => '<tr>' + r.map((v) => '<td>' + esc(String(v)) + '</td>').join('') + '</tr>').join('');
    this.html.push('<div class="scroll"><table><thead><tr>' + head.map((v) => '<th scope="col">' + esc(v) + '</th>').join('')
      + '</tr></thead><tbody>' + body + '</tbody></table></div>');
  }

  async write(outDir: string) {
    const path = join(outDir, 'report.md');
    const html = `<!doctype html>
<html lang="${this.language === 'en' ? 'en' : 'zh-CN'}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(this.title)}</title>
<style>
:root{color-scheme:light dark;--paper:#fcfcfb;--ink:#222220;--rule:#deded9;--sub:#55554e;--accent:#2563a4}
@media(prefers-color-scheme:dark){:root{--paper:#1a1a19;--ink:#f0efec;--rule:#393938;--sub:#c3c2b7;--accent:#78b6ff}}
body{background:var(--paper);color:var(--ink);font:16px/1.65 system-ui,sans-serif;margin:0 auto;padding:4vw;max-width:980px}
h1{font-size:clamp(2rem,5vw,3rem);line-height:1.1;letter-spacing:-.035em}h2{margin-top:2em}h3{color:var(--accent)}
p,li{max-width:80ch;color:var(--sub);overflow-wrap:anywhere}li+li{margin-top:.55em}
.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;text-align:right;font-size:.91rem;font-variant-numeric:tabular-nums}
th,td{padding:.62em .85em;border-bottom:1px solid var(--rule)}th:first-child,td:first-child{text-align:left}th{color:var(--accent)}
figure{margin:1.25rem 0;overflow:auto;break-inside:avoid}figure svg{display:block;width:100%;height:auto;max-width:780px;min-width:530px}
</style></head><body><main>${this.html.join('\n')}</main></body></html>\n`;
    await Promise.all([writeFile(path, this.md.join('\n\n') + '\n'), writeFile(join(outDir, 'report.html'), html)]);
    return path;
  }
}

function consistencySection(report: Report, rows: RoundResult[]) {
  const withDrafts = rows.filter((r) => r.drafts);
  if (!withDrafts.length) return;
  const en = report.language === 'en';
  const fmtDrafts = (r: RoundResult) => r.drafts!.map((d) => {
    if (en) return `Draft ${d.attempt} · ` + (d.checkIssues === null ? d.problems.join(', ') || 'Unchecked'
      : d.checkIssues ? `${d.checkIssues} flagged` : 'Passed');
    return d.checkIssues === null ? `第 ${d.attempt} 版：${d.problems.join('、') || '未检查'}` : `第 ${d.attempt} 版：${d.checkIssues ? `矛盾 ${d.checkIssues} 处` : '通过'}`;
  }).join(en ? ' / ' : '；');
  const caught = withDrafts.filter((r) => (r.drafts![0]?.checkIssues ?? 0) > 0);
  const paired = withDrafts.filter((r) => r.firstDraftIssues);
  const firstSum = paired.reduce((n, r) => n + r.firstDraftIssues!.length, 0);
  const finalSum = paired.reduce((n, r) => n + r.issues.length, 0);
  const remaining = withDrafts.filter((r) => (r.drafts!.find((x) => x.attempt === r.chosenAttempt)?.checkIssues ?? 0) > 0).length;
  report.heading(en ? 'Harness continuity checks' : '写作中的一致性检查（harness）');
  report.list(en ? [
    `The checker flagged the first draft in ${caught.length} of ${withDrafts.length} rounds.`,
    `${remaining} saved drafts still had continuity warnings.`,
    `Across ${paired.length} revised rounds, the judge found ${firstSum} contradictions in first drafts and ${finalSum} in final drafts.`,
  ] : [
    `第一版被一致性检查拦下：${caught.length} / ${withDrafts.length} 轮。`,
    `最终保存的版本仍被检查认为有矛盾：${remaining} 轮。`,
    `最终稿不是第一版的 ${paired.length} 轮里，裁判对第一版判出 ${firstSum} 条矛盾，对最终稿判出 ${finalSum} 条。`,
  ]);
  report.table(en ? ['Round', 'Checks by draft', 'Saved draft', 'Judge · first → final'] : ['轮', '各版检查结果', '用了第几版', '裁判：第一版 → 最终稿'],
    withDrafts.map((r) => [r.round, fmtDrafts(r), r.chosenAttempt ?? '-', r.firstDraftIssues ? `${r.firstDraftIssues.length} → ${r.issues.length}` : '-']));
}

export async function writeReport(outDir: string, meta: EvalMeta, results: RoundResult[]): Promise<string> {
  const language = meta.language ?? 'zh';
  const en = language === 'en';
  const arms = ARMS.filter((a) => results.some((r) => r.arm === a));
  const rows = Object.fromEntries(arms.map((a) => [a, by(results, a)])) as Record<Arm, RoundResult[]>;
  const names = arms.map((a) => armName(a, language));
  await mkdir(join(outDir, 'charts'), { recursive: true });
  const home = new Book(outDir);
  const cap = Math.max(...(await Promise.all(['plan', 'write', 'check', 'extract'].map(async (n) => promptCap(await loadPrompt(home, n, language))))));
  const report = new Report(language, en ? 'Evaluation report' : '评测报告');
  const started = meta.startedAt.slice(0, 16).replace('T', ' ');
  report.paragraph(en
    ? `${meta.model} · Opening of ${num(meta.seedChars)} characters · Target of ${num(meta.sceneChars)} characters per round · ${meta.rounds} planned rounds · ${started} UTC`
    : `模型 ${meta.model}｜开头 ${meta.seedChars} 字｜每轮目标 ${meta.sceneChars} 字｜计划 ${meta.rounds} 轮｜开始于 ${started} UTC`);
  report.paragraph(en ? 'Both methods use the same opening and model. Only the judge sees the reference facts. Length targets exclude whitespace.'
    : '两组使用同一个开头、同一个模型。设定表只给裁判，用来找矛盾。');
  const setup = meta.harnessImport;
  if (setup) report.paragraph(en
    ? `The harness imported the opening in ${setup.calls} calls and ${(setup.ms / 1000).toFixed(0)} seconds. The figures below exclude that step.`
    : `harness 组开始前导入开头用了 ${setup.calls} 次调用、${(setup.ms / 1000).toFixed(0)} 秒，没有计入下面的表。`);
  if (meta.rejudging) report.paragraph(en ? 'Rejudging is incomplete. Finish it before comparing the results.' : '重评尚未完成，请完成后再比较两组数据。');
  if (!arms.length) {
    report.paragraph(en ? 'No completed rounds yet.' : '还没有完成的轮次。');
    return report.write(outDir);
  }

  const metric = (label: string, f: (r: RoundResult[]) => string | number) => [label, ...arms.map((a) => f(rows[a]))];
  const seconds = en ? ' s' : ' 秒';
  const supernatural = (type: string) => type === 'supernatural' || type === '超自然';
  report.heading(en ? 'Summary' : '汇总');
  report.table([en ? 'Metric' : '指标', ...names], [
    metric(en ? 'Completed rounds' : '完成轮数', (r) => r.length),
    metric(en ? 'Mean deviation from target length' : '平均字数偏差', (r) => pct(mean(r.map((x) => x.lengthDev)))),
    metric(en ? 'Mean repetition within scenes' : '平均内部重复', (r) => pct(mean(r.map((x) => x.selfRepeat)))),
    metric(en ? 'Mean overlap with earlier text' : '平均和前文重合', (r) => pct(mean(r.map((x) => x.overlapPrev)))),
    metric(en ? 'Mean share of distinct four-character sequences' : '平均用词多样性（不重复的 4 字片段占比）', (r) => pct(mean(r.map((x) => x.distinct4)))),
    metric(en ? 'Rounds with commentary outside the story' : '正文以外的话（轮数）', (r) => r.filter((x) => x.metaText).length),
    metric(en ? 'Contradictions with verified quotations' : '和设定矛盾（条，均有原文依据）', (r) => r.reduce((n, x) => n + x.issues.length, 0)),
    metric(en ? 'Of which supernatural' : '其中超自然', (r) => r.reduce((n, x) => n + x.issues.filter((i) => supernatural(i.type)).length, 0)),
    metric(en ? 'Largest prompt in characters · first → last' : '单次调用最大输入：第 1 轮 → 最后一轮（字）', (r) => `${num(r[0]!.maxPromptChars)} → ${num(r.at(-1)!.maxPromptChars)}`),
    metric(en ? 'Calls per round' : '每轮调用次数', (r) => mean(r.map((x) => x.calls)).toFixed(1)),
    metric(en ? 'Mean duration per round' : '每轮平均耗时', (r) => (mean(r.map((x) => x.ms)) / 1000).toFixed(0) + seconds),
    metric(en ? 'Total input / output tokens' : '输入 / 输出 token 合计', (r) => `${num(r.reduce((n, x) => n + x.inputTokens, 0))} / ${num(r.reduce((n, x) => n + x.outputTokens, 0))}`),
  ]);
  const half = (r: RoundResult[], f: (x: RoundResult) => number) => {
    const k = Math.floor(r.length / 2);
    return r.length < 2 ? '-' : `${pct(mean(r.slice(0, k).map(f)))} → ${pct(mean(r.slice(k).map(f)))}`;
  };
  report.heading(en ? 'Trends' : '前半和后半对比');
  report.table([en ? 'First half → second half' : '前半 → 后半', ...names], [
    metric(en ? 'Repetition' : '内部重复', (r) => half(r, (x) => x.selfRepeat)),
    metric(en ? 'Overlap' : '和前文重合', (r) => half(r, (x) => x.overlapPrev)),
    metric(en ? 'Diversity' : '用词多样性', (r) => half(r, (x) => x.distinct4)),
  ]);
  report.heading(en ? 'Charts' : '图');
  const charts = [
    {
      file: 'prompt-size.svg', title: en ? 'Largest prompt per round (characters)' : '单次调用的最大输入（字）', unit: en ? ' characters' : ' 字', format: num,
      pick: (r: RoundResult[]) => r.map((x) => x.maxPromptChars),
    },
    {
      file: 'overlap.svg', title: en ? 'Overlap with earlier text' : '和前文的重合（越低越好）', unit: '', format: (v: number) => pct(v),
      pick: (r: RoundResult[]) => r.map((x) => x.overlapPrev),
    },
    {
      file: 'issues.svg', title: en ? 'Cumulative contradictions' : '累计和设定矛盾的条数（越低越好）', unit: en ? '' : ' 条', format: (v: number) => String(Math.round(v)), integer: true,
      pick: (r: RoundResult[]) => cumulative(r.map((x) => x.issues.length)),
    },
  ];
  for (const c of charts) {
    const ref = c.file === 'prompt-size.svg' && arms.includes('harness')
      ? { value: cap, label: en ? `Harness template limit · ${num(cap)} characters` : `harness 单次输入的上限：${num(cap)} 字` } : undefined;
    const svg = lineChart({ language, title: c.title, unit: c.unit, format: c.format, integer: c.integer, ref,
      series: arms.map((a) => ({ arm: a, values: c.pick(rows[a]) })) });
    await writeFile(join(outDir, 'charts', c.file), svg);
    report.chart(c.file, c.title, svg);
  }

  report.heading(en ? 'Round details' : '每一轮');
  for (const arm of arms) {
    report.heading(armName(arm, language), 3);
    report.table(en ? ['Round', 'Characters', 'Repetition', 'Overlap', 'Diversity', 'Contradictions', 'Largest prompt', 'Calls', 'Time']
      : ['轮', '字数', '内部重复', '和前文重合', '用词多样性', '矛盾', '单次最大输入（字）', '调用', '耗时'],
    rows[arm].map((x) => [x.round, x.chars, pct(x.selfRepeat), pct(x.overlapPrev), pct(x.distinct4), x.issues.length,
      num(x.maxPromptChars), x.calls, (x.ms / 1000).toFixed(0) + seconds]));
  }
  consistencySection(report, rows.harness ?? []);
  report.heading(en ? 'Contradictions found by the judge' : '裁判找到的矛盾');
  const issues = arms.flatMap((a) => rows[a].flatMap((x) => x.issues.map((i) => en
    ? `${armName(a, language)} · Round ${x.round} · ${supernatural(i.type) ? 'Supernatural' : 'Contradiction'} — ${i.claim} Manuscript “${i.evidence}” Reference “${i.fact}”`
    : `${armName(a, language)} 第 ${x.round} 轮（${i.type}）：${i.claim}　正文：“${i.evidence}”　设定：“${i.fact}”`)));
  if (issues.length) report.list(issues);
  else report.paragraph(en ? 'None.' : '（没有）');
  const dropped = arms.map((a) => `${armName(a, language)} ${rows[a].reduce((n, x) => n + x.droppedIssues, 0)}${en ? '' : ' 条'}`).join(en ? ', ' : '，');
  report.paragraph(en ? `Excluded checks — ${dropped}. Cleared concerns, duplicate citations and unsupported claims do not count.`
    : `裁判列出、但没有计入的可疑之处（结论是不矛盾、说明里自我否定，或者引用对不上）：${dropped}。`);
  report.heading(en ? 'Reading the results' : '怎么读这份报告');
  report.list(en ? [
    'Each method ran once. Try several openings and repeat the evaluation to estimate variation.',
    'The judge can miss contradictions or misread a passage. Each counted issue has a matching quotation in the reference facts and the scene.',
    `The baseline includes the full manuscript in each prompt. The largest of the harness planning, drafting, checking and extraction templates allows ${num(cap)} characters. The model’s token limit depends on the text.`,
    'Harness calls include planning, drafting, checking, extraction and any retries. Judge calls are excluded.',
    'The writing checker only sees information from the book. When the same model also judges the final drafts, the two checks may share blind spots.',
  ] : [
    '每组只跑了 1 次。模型输出有随机性，要下结论需要多跑几次、换几个开头。',
    '裁判可能漏报，也可能误报。只有设定和正文中的引文都能核对的问题才计入。',
    `直接续写每轮发送全文，输入随书稿增长。harness 的规划、写作、检查和提取模板中，最大输入为 ${num(cap)} 字。实际占用的 token 数取决于正文。`,
    'harness 每轮有规划、写作、检查、提取和可能的重写。表格不含裁判的调用。',
    '写作中的检查只能看到从正文里提取的资料。它与裁判使用相同模型时，可能漏报同一类问题。',
  ]);
  return report.write(outDir);
}
