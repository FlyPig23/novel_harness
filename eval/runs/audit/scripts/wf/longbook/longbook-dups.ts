/** How many scenes of test/helpers/longbook.ts longBook(dir, 200) are exact repeats of an earlier scene? */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { longBook } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/helpers/longbook.ts';
const book = await longBook(await mkdtemp(join(tmpdir(), 'nh-dup-')), 200);
const st = await book.state();
const seen = new Map<string, number>(); let dup = 0; let first = 0;
for (const s of st.scenes) { const t = (await book.sceneText(s.index)).trim(); if (seen.has(t)) { dup++; if (!first) first = s.index; } else seen.set(t, s.index); }
const facts = new Set(st.facts.map((f) => f.text)).size;
console.log(`longBook(200): ${dup} scenes are exact copies of an earlier scene (first at scene ${first}); distinct facts ${facts}/${st.facts.length}`);
