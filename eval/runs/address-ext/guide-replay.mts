// 写作时查出叫错的那几版，按现在的代码，下一版的重写提示里“各人该怎么叫”会写成什么样（不调用模型）
// 在项目根目录运行：npx tsx eval/runs/address-ext/guide-replay.mts
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { buildFamily, callGuide, verdict, type AddressFinding } from '../../../src/address.ts';
import { Book, StateSchema } from '../../../src/book.ts';
import { authoredLines } from '../../../src/relations.ts';
import { namesIn } from '../../../src/retrieve.ts';

for (const name of ['with-check', 'authored-check']) {
  const dir = resolve('eval/runs/address-ext', name);
  const book = new Book(dir);
  const authored = authoredLines(await book.controlDoc('relations'));
  console.log(`== ${name}`);
  for (const run of (await readdir(join(dir, 'runs'))).sort()) {
    const scene = Number(run.match(/scene-(\d+)$/)?.[1]);
    let records: any[];
    try { records = JSON.parse(await readFile(join(dir, 'runs', run, 'address.json'), 'utf8')); } catch { continue; }
    const calls: { step: string; output: string }[] = JSON.parse(await readFile(join(dir, 'runs', run, 'calls.json'), 'utf8'));
    const state = StateSchema.parse(JSON.parse(await readFile(book.historyPath(scene), 'utf8')));
    const info = buildFamily(state, authored);
    const all: Pick<AddressFinding, 'speaker' | 'target' | 'rule'>[] = [];
    for (const rec of records) {
      // 按现在的代码重判这一版
      const now = rec.candidates.flatMap((c: any) => {
        const sp = rec.speakers[c.n];
        const who = c.target ?? rec.referents[`${c.n}:${c.form}`];
        const v = sp && who ? verdict(sp, { ...c, target: who }, info) : undefined;
        return v ? [{ speaker: sp, target: who, ...(c.rule ? { rule: c.rule } : {}), claim: v.claim }] : [];
      });
      if (!now.length) continue;
      all.push(...now);
      const draft = calls.find((c) => c.step === `write-${rec.attempt}`)?.output ?? '';
      const guide = callGuide(info, all, namesIn(state, draft));
      console.log(`  s${scene} v${rec.attempt}：${[...new Set(now.map((f: any) => f.claim))].join('；')}`);
      console.log(`    → ${guide || '（没有可写的）'}（${guide.length} 字）`);
    }
  }
}
