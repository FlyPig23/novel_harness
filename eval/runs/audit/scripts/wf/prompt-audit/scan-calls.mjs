// Scan eval/runs/**/calls.json (read-only) for retry notes and clipped sections in recorded prompts.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const files = [];
const walk = (d) => { for (const n of readdirSync(d)) { if (/xiaoyi/i.test(n)) continue; const p = join(d, n); const s = statSync(p); if (s.isDirectory()) walk(p); else if (n === 'calls.json') files.push(p); } };
walk(root);
let notes = 0, clippedNotes = 0, notesWithIssuesClippedList = 0;
const examples = [];
const sectionClip = {};
let writePrompts = 0;
for (const f of files) {
  let calls; try { calls = JSON.parse(readFileSync(f, 'utf8')); } catch { continue; }
  for (const c of calls) {
    const step = c.step;
    // section clipping: look for '……\n\n【' i.e. a section ending in clip marker
    const re = /【([^】\n]+)】\n([\s\S]*?)(?=\n\n【|\n\n请|\n\n写作要求|\n\n按 JSON|\n\n作者的问题|$)/g;
    for (const m of c.prompt.matchAll(re)) {
      const body = m[2];
      if (/……$/.test(body.trimEnd())) { const k = `${step.replace(/-\d+(-retry\d+)?$/, '')}:${m[1]}`; sectionClip[k] = (sectionClip[k] ?? 0) + 1; }
    }
    if (/^write-\d+$/.test(step)) writePrompts++;
    const m = c.prompt.match(/\n【上一版的问题】([\s\S]*?)\n写作要求/);
    if (!m) continue;
    notes++;
    const note = m[1].trimEnd();
    if (/……$/.test(note)) {
      clippedNotes++;
      const hasIssueLead = note.includes('和前文有矛盾');
      const hasList = note.includes('矛盾的地方：正文');
      if (hasIssueLead && !hasList) notesWithIssuesClippedList++;
      if (examples.length < 6) examples.push({ file: f.replace(root + '/', ''), step, len: note.length, hasIssueLead, hasList, tail: note.slice(-80) });
    }
  }
}
console.log({ files: files.length, writePrompts, retryNotes: notes, clippedNotes, issueLeadButListDropped: notesWithIssuesClippedList });
console.log('sections ending in …… (clipped) by step:section ->', sectionClip);
for (const e of examples) console.log(JSON.stringify(e));
