// 用 scan-own.json、scan-truth.json 存下的说话人和指的人，按现在的代码重新判断（不调用模型）
// 在项目根目录运行：npx tsx eval/runs/address-ext/replay.mts
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildFamily, findCandidates, verdict } from '../../../src/address.ts';
import { Book, StateSchema } from '../../../src/book.ts';
import { authoredLines } from '../../../src/relations.ts';
import { namesIn } from '../../../src/retrieve.ts';
for (const [file, authoredFile] of [['eval/runs/address-ext/scan-own.json', undefined], ['eval/runs/address-ext/scan-truth.json', 'eval/shen/relations.md']] as const) {
  console.log(`== ${file}`);
  const rows = JSON.parse(await readFile(file, 'utf8'));
  const override = authoredFile ? authoredLines(await readFile(authoredFile, 'utf8')).filter((l) => !l.startsWith('#')) : undefined;
  let n = 0, unlabeled = 0;
  for (const r of rows) {
    const book = new Book(resolve(r.book));
    const state = StateSchema.parse(JSON.parse(await readFile(book.historyPath(r.scene), 'utf8')));
    const info = buildFamily(state, override ?? authoredLines(await book.controlDoc('relations')));
    const scene = (await book.sceneText(r.scene)).trim();
    const names = namesIn(state, scene);
    const members = info.family.named().filter((m) => state.characters.some((c) => c.name === m));
    const cands = findCandidates(scene, state, info).filter((c) => c.target !== undefined ? names.some((s) => verdict(s, c, info)) : names.some((s) => members.some((x) => verdict(s, { ...c, target: x }, info))));
    for (const c of cands) {
      const old = r.candidates.find((o: any) => o.at === c.at && o.pos === c.pos && o.form === c.form);
      if (!old) { unlabeled++; console.log(`  ? ${r.book.split('/').pop()} s${r.scene} 新候选“${c.form}”没有标注`); continue; }
      const sp = r.speakers[old.n];
      const who = c.target ?? r.referents[`${old.n}:${c.form}`];
      if (!sp || !who) continue;
      const v = verdict(sp, { ...c, target: who }, info);
      if (v) { n++; console.log(`  ✗ ${r.book.split('/').pop()} s${r.scene} ${sp}“${c.form}”→${who}：${v.claim}`); }
    }
  }
  console.log(`  共 ${n} 处，没有标注的新候选 ${unlabeled}`);
}
