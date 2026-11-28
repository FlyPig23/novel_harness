// 写作时每一版存下的说话人和指的人（runs/*/address.json），按现在的代码重新判断（不调用模型）
// 在项目根目录运行：npx tsx eval/runs/address-ext/replay-writes.mts
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { buildFamily, verdict } from '../../../src/address.ts';
import { Book, StateSchema } from '../../../src/book.ts';
import { authoredLines } from '../../../src/relations.ts';

for (const name of ['with-check', 'authored-check']) {
  const dir = resolve('eval/runs/address-ext', name);
  const book = new Book(dir);
  const authored = authoredLines(await book.controlDoc('relations'));
  console.log(`== ${name}`);
  let same = 0, gone = 0, added = 0, changed = 0;
  for (const run of (await readdir(join(dir, 'runs'))).sort()) {
    const scene = Number(run.match(/scene-(\d+)$/)?.[1]);
    let records: any[];
    try { records = JSON.parse(await readFile(join(dir, 'runs', run, 'address.json'), 'utf8')); } catch { continue; }
    const state = StateSchema.parse(JSON.parse(await readFile(book.historyPath(scene), 'utf8')));
    const info = buildFamily(state, authored);
    for (const d of info.dropped) console.log(`  s${scene} 不进家谱：${d.x}是${d.e}的${d.term}（${d.reason}）`);
    for (const rec of records) {
      for (const c of rec.candidates) {
        const sp = rec.speakers[c.n];
        const who = c.target ?? rec.referents[`${c.n}:${c.form}`];
        const old = rec.findings.find((f: any) => f.n === c.n && f.form === c.form && f.pos === c.pos);
        const now = sp && who ? verdict(sp, { ...c, target: who }, info) : undefined;
        const tag = `s${scene} v${rec.attempt} ${sp}“${c.form}”→${who}`;
        if (old && now) {
          if (old.claim === now.claim) same++;
          else { changed++; console.log(`  ~ ${tag}：${old.claim} ⇒ ${now.claim}`); }
        } else if (old) { gone++; console.log(`  - ${tag}：${old.claim}`); }
        else if (now) { added++; console.log(`  + ${tag}：${now.claim}`); }
      }
    }
  }
  console.log(`  不变 ${same}，改法变了 ${changed}，不再算错 ${gone}，新算错 ${added}`);
}
