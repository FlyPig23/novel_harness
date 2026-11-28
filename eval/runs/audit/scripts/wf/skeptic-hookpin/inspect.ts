import { readFileSync } from 'node:fs';
import { Index, pick, buildQuery, hookLine } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
// re-read the book state from the most recent tmp book is complex; instead rebuild: scene + hooks from argv-json
const { scene, hooks, target } = JSON.parse(readFileSync(process.argv[2]!, 'utf8'));
const items = hooks.map((h: any) => ({ key: h.id, line: hookLine(h), text: [h.text, h.evidence ?? ''].join(' '), order: h.opened * 10000 + Number(h.id.slice(1)) }));
const idx = new Index(items); const q = buildQuery([{ text: scene, weight: 1 }]);
const sc = idx.score(q).map((s, i) => ({ ...s, key: items[i].key, text: hooks[i].text }));
const sorted = [...sc].sort((a, b) => b.score - a.score);
const r = pick(idx, { max: LIMITS.hooks, query: q, newestShare: 0.3 });
console.log('picked:', r.picks.map((p) => `${p.key}:${p.why}`).join(' '));
sorted.slice(0, 8).forEach((s, i) => console.log(i + 1, s.key, s.score.toFixed(1), s.terms.join('/'), s.text.slice(0, 30)));
const t = sorted.findIndex((s) => s.key === target);
console.log('target rank', t + 1, sorted[t].score.toFixed(1), sorted[t].terms.join('/'), sorted[t].text.slice(0, 30));
