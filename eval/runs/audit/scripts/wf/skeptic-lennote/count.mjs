import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
const files = execSync("find . -path '*/runs/*/report.json'", { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
let trunc = 0, truncOnly = 0, short = 0, shortOnly = 0, total = 0, retried = 0;
for (const f of files) {
  const r = JSON.parse(readFileSync(f, 'utf8'));
  if (!r.attempts) continue;
  total++;
  r.attempts.forEach((a, i) => {
    const p = a.problems || [];
    const hasNext = i < r.attempts.length - 1;
    if (p.some((x) => x.includes('截断'))) { trunc++; if (p.length === 1) truncOnly++; if (hasNext) retried++; }
    if (p.some((x) => /^只有 \d+ 字/.test(x))) { short++; if (p.length === 1) shortOnly++; }
  });
}
console.log({ reports: total, truncAttempts: trunc, truncOnly, truncFollowedByRetry: retried, shortAttempts: short, shortOnly });
