/**
 * 称呼扫描：对已经写好的场次跑一遍称呼检查（src/address.ts），看它能查出多少叫错的亲属称呼。
 * 每一场用写这一场之前的人物资料（history/ 里的快照），和写作时看到的一样。
 *
 *   npm run address-scan -- <输出.json> [--authored <relations.md>] <书的文件夹>[:起-止] ...
 *
 * --authored：用这份作者写定的关系代替书自己的 relations.md（比如拿标准答案测“关系记全了能查出多少”）。
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { addressCheck, buildFamily } from '../src/address.js';
import { Book, StateSchema } from '../src/book.js';
import { loadPrompt } from '../src/context.js';
import { Llm } from '../src/llm.js';
import { authoredLines } from '../src/relations.js';
import { namesIn } from '../src/retrieve.js';

const args = process.argv.slice(2);
const out = args.shift();
let authoredFile: string | undefined;
const books: string[] = [];
while (args.length) {
  const a = args.shift()!;
  if (a === '--authored') authoredFile = args.shift();
  else books.push(a);
}
if (!out || !books.length) {
  console.error('用法：npm run address-scan -- <输出.json> [--authored <relations.md>] <书的文件夹>[:起-止] ...');
  process.exit(1);
}
const override = authoredFile ? authoredLines(await readFile(resolve(authoredFile), 'utf8')).filter((l) => !l.startsWith('#')) : undefined;

const rows: unknown[] = [];
let llm: Llm | undefined;
for (const arg of books) {
  const m = arg.match(/^(.*?)(?::(\d+)-(\d+))?$/)!;
  const book = new Book(resolve(m[1]!));
  const last = await book.state();
  llm ??= Llm.fromConfig(await book.config());
  const template = await loadPrompt(book, 'speakers');
  const authored = override ?? authoredLines(await book.controlDoc('relations'));
  const from = Number(m[2] ?? 1);
  const to = Number(m[3] ?? last.scenes.at(-1)!.index);
  for (let i = from; i <= to; i++) {
    const state = StateSchema.parse(JSON.parse(await readFile(book.historyPath(i), 'utf8')));
    const scene = (await book.sceneText(i)).trim();
    const info = buildFamily(state, authored);
    const r = await addressCheck(llm, template, state, info, scene, namesIn(state, scene), 'address-scan');
    rows.push({ book: m[1], scene: i, viewpoint: info.viewpoint, ...r });
    console.log(`${m[1]} 第 ${i} 场：可能叫错 ${r.candidates.length} 句，查出 ${r.findings.length} 处${r.error ? `（${r.error}）` : ''}`);
    for (const c of r.candidates) {
      const f = r.findings.find((x) => x.n === c.n && x.form === c.form && (c.target === undefined || x.target === c.target));
      const who = c.target ?? r.referents[`${c.n}:${c.form}`] ?? f?.target;
      const ctx = `${c.quote.slice(Math.max(0, c.pos - 15), c.pos)}〖${c.form}〗${c.quote.slice(c.pos + c.form.length, c.pos + c.form.length + 10)}`;
      console.log(`  ${f ? '✗' : '·'} 〔${c.n}〕${r.speakers[c.n] ?? '（没标出）'}说“${ctx}”${c.target === undefined ? `（指${who ?? '？'}）` : ''}${f ? `——${f.claim}` : ''}`);
    }
  }
}
await writeFile(resolve(out), JSON.stringify(rows, null, 2) + '\n', 'utf8');
