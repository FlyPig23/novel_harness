// Read-only replay of real extraction outputs recorded in the project's eval runs against current mergeCharacters.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { mergeCharacters, findCharacter, type MergeNote, type RelationReject } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/relations.ts';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const books: string[] = [];
const walk = (d: string, depth = 0) => {
  if (depth > 4 || d.includes('xiaoyi')) return;
  if (existsSync(join(d, 'state.json')) && existsSync(join(d, 'runs'))) books.push(d);
  for (const e of readdirSync(d, { withFileTypes: true })) if (e.isDirectory() && !['runs', 'history', 'scenes', 'trash'].includes(e.name)) walk(join(d, e.name), depth + 1);
};
walk(ROOT);
let extracts = 0, merges = 0, crossAliasHits = 0;
const pad = (n: number) => String(n).padStart(4, '0');
for (const b of books) {
  for (const run of readdirSync(join(b, 'runs'))) {
    const m = run.match(/scene-(\d+)$/);
    if (!m) continue;
    const idx = Number(m[1]);
    const exPath = join(b, 'runs', run, 'extract.json');
    const hist = join(b, 'history', `${pad(idx)}.json`);
    const scene = join(b, 'scenes', `${pad(idx)}.txt`);
    if (!existsSync(exPath) || !existsSync(hist) || !existsSync(scene)) continue;
    let ex: any; try { ex = JSON.parse(readFileSync(exPath, 'utf8')); } catch { continue; }
    if (!ex?.characters) continue;
    const pre = JSON.parse(readFileSync(hist, 'utf8'));
    const text = readFileSync(scene, 'utf8');
    extracts++;
    // condition: a listed alias, present in the scene, equal to another known character's name/alias
    for (const c of ex.characters) {
      for (const a of c.aliases ?? []) {
        const o = findCharacter(pre.characters, a);
        const self = findCharacter(pre.characters, c.name);
        if (o && o !== self && text.includes(a) && a !== c.name) { crossAliasHits++; console.log('HIT', b.replace(ROOT, ''), idx, `${c.name} alias ${a} -> existing ${o.name}`); }
      }
    }
    const next = structuredClone(pre);
    const rejected: RelationReject[] = []; const merged: MergeNote[] = [];
    mergeCharacters(next, ex.characters.map((c: any) => ({ aliases: [], status: '', traits: '', ...c })), text, idx, rejected, merged);
    if (merged.length) { merges += merged.length; console.log('MERGE', b.replace(ROOT, ''), idx, JSON.stringify(merged)); }
  }
}
console.log({ books: books.length, extracts, crossAliasHits, merges });
