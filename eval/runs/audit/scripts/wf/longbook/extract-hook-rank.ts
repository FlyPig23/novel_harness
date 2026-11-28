/** Why the plan-advanced hook misses the extract prompt at 500 scenes: its BM25 rank among open hooks. */
import { readFile } from 'node:fs/promises';
import { Memory } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { buildLongBook, PLACES, THINGS } from './mkbook.ts';

const clean = await readFile('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/clean.txt', 'utf8');
for (const N of [20, 100, 300, 500]) {
  const { book, state } = await buildLongBook(N, { seed: 11 });
  const open = state.hooks.filter((h) => h.status === 'open').sort((a, b) => a.opened - b.opened);
  const target = open[0]!;
  const m = target.text.match(/^(.+?)为什么会出现在(.+?)，(.+?)隐瞒了什么$/)!;
  const answer = `${m[3]}终于承认，${m[1]}会出现在${m[2]}，是他自己放的，他隐瞒的就是这件事。`;
  const recentCast = state.characters.filter((c) => c.lastScene >= N - 3).map((c) => c.name).slice(0, 4);
  const body = clean.trim().split('\n');
  body.splice(2, 0, ...recentCast.map((n, k) => `${n}提起了${THINGS[(k * 7 + N) % THINGS.length]}，说前几天傍晚在${PLACES[(k * 5 + N) % PLACES.length]}附近看见过一个陌生人。`));
  body.splice(5, 0, answer);
  const mem = await Memory.load(book, state);
  const q = mem.query([{ text: body.join('\n'), weight: 1 }]);
  const scores = mem.hooks.score(q);
  const ranked = mem.hooks.items.map((c, i) => ({ key: c.key, s: scores[i]!.score, terms: scores[i]!.terms })).sort((a, b) => b.s - a.s);
  const r = ranked.findIndex((x) => x.key === target.id);
  const sameWords = open.filter((h) => h.text.includes(m[1]!) && h.text.includes(m[2]!)).length;
  console.log(`N=${N}: target ${target.id} "${m[1]}/${m[2]}/${m[3]}" rank ${r + 1}/${ranked.length}, score ${ranked[r]!.s.toFixed(1)} vs top ${ranked[0]!.s.toFixed(1)} (${ranked[0]!.key} terms ${ranked[0]!.terms}); open hooks sharing thing+place: ${sameWords}; extract budget leaves ~11 slots after 6 newest`);
}
