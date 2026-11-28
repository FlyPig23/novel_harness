// 每一场提取新记下的亲属关系，按现在的代码（kinGuard）会不会不收。不调用模型。
// 在项目根目录运行：npx tsx eval/runs/address-ext/guard-replay.mts
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { kinGuard } from '../../../src/address.ts';
import { Book, StateSchema, type State } from '../../../src/book.ts';
import { authoredLines } from '../../../src/relations.ts';

const books = ['relations/with', 'relations/without', 'relations/authored', 'address/with-check', 'address/authored-check', 'address-ext/with-check', 'address-ext/authored-check'];
for (const name of books) {
  const dir = resolve('eval/runs', name);
  const book = new Book(dir);
  const authored = authoredLines(await book.controlDoc('relations'));
  const load = async (f: string): Promise<State> => StateSchema.parse(JSON.parse(await readFile(f, 'utf8')));
  const idx = (await readdir(join(dir, 'history'))).map((f) => Number(f.slice(0, 4))).sort((a, b) => a - b);
  let added = 0, refused = 0;
  const lines: string[] = [];
  for (const i of idx) {
    const before = await load(book.historyPath(i));
    const afterFile = existsSync(book.historyPath(i + 1)) ? book.historyPath(i + 1) : join(dir, 'state.json');
    const after = await load(afterFile);
    const guard = kinGuard({ ...before, characters: after.characters }, authored);
    for (const r of after.relations.filter((x) => x.since === i)) {
      added++;
      const why = guard(r.a, r.b, r.relation);
      if (why) { refused++; lines.push(`  s${i} 不收：${r.a}是${r.b}的${r.relation}（${why}）`); }
    }
  }
  console.log(`== ${name}：新记 ${added} 条，不收 ${refused} 条`);
  for (const l of lines) console.log(l);
}
