import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { writeReport } = await import(`${P}/src/report.ts`);

const issue = { type: '矛盾', fact: 'f', claim: 'c', evidence: 'e' };
function row(arm: string, round: number, nIssues: number) {
  return { arm, round, calls: 1, inputTokens: 1, outputTokens: 1, maxCallTokens: 1, maxPromptChars: 1000, ms: 1000,
    issues: Array.from({ length: nIssues }, () => issue), droppedIssues: 0, bookChars: 100,
    chars: 500, lengthDev: 0, selfRepeat: 0, overlapPrev: 0, distinct4: 0.9, metaText: false };
}
const meta = { model: 'fake', rounds: 4, sceneChars: 500, arms: ['harness', 'baseline'], seedChars: 100, startedAt: new Date().toISOString() };

for (const [name, h, b] of [
  ['max1', [0, 1, 0, 0], [0, 0, 0, 0]],
  ['max2', [1, 0, 1, 0], [0, 1, 0, 0]],
  ['max3', [1, 1, 1, 0], [0, 0, 0, 0]],
  ['max5', [2, 1, 1, 1], [1, 0, 0, 0]],
  ['max9', [3, 3, 3, 0], [1, 0, 0, 0]],
] as const) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-b7-'));
  try {
    const results = [...h.map((n, i) => row('harness', i + 1, n)), ...b.map((n, i) => row('baseline', i + 1, n))];
    await writeReport(dir, meta, results);
    const svg = await readFile(join(dir, 'charts', 'issues.svg'), 'utf8');
    const grid = [...svg.matchAll(/<line class="grid"[^>]*y1="([\d.]+)"[^>]*\/><text class="muted"[^>]*>([^<]*)<\/text>/g)]
      .map((m) => ({ py: Number(m[1]), label: m[2]! }));
    const y0 = grid[0]!.py, yTopPx = grid.at(-1)!.py;
    // data dots for harness: cy and value from title
    const dots = [...svg.matchAll(/<circle class="dot-harness"[^>]*cy="([\d.]+)"[^>]*><title>[^<]*：(\d+) 条<\/title>/g)].map((m) => ({ py: Number(m[1]), v: Number(m[2]) }));
    // infer yMax from a nonzero dot
    const nz = dots.find((d) => d.v > 0)!;
    const yMax = nz.v * (y0 - yTopPx) / (y0 - nz.py);
    const ticks = grid.map((g) => ({ label: g.label, actual: +(((y0 - g.py) / (y0 - yTopPx)) * yMax).toFixed(3) }));
    const mism = ticks.filter((t) => Number(t.label) !== t.actual);
    console.log(`${name}: yMax=${yMax.toFixed(3)} ticks=${ticks.map((t) => `${t.label}@${t.actual}`).join(', ')}  mismatched=${mism.length}`);
    // where is the dot whose value equals max, relative to gridline labelled with that value?
    const maxDot = dots.reduce((a, d) => (d.v > a.v ? d : a));
    const sameLabel = grid.filter((g) => g.label === String(maxDot.v)).map((g) => g.py);
    console.log(`   dot value ${maxDot.v} drawn at y=${maxDot.py}; gridline(s) labelled "${maxDot.v}" at y=${sameLabel.join(',')}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
