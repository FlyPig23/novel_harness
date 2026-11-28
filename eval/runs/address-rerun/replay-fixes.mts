// 修了两处以后，用存下的记录看会改变什么（不调用模型）
// 一、改口：所有测试书写过的每一版里，对话中“称呼＋省略号或破折号＋另一种亲戚的叫法”的地方，现在都当改口不查。全部列出来，逐个判断该不该算改口；
//     两本重新写的书，再拿现在的代码重找一遍可能叫错的称呼，和当时存下的比，看哪些查出的叫错不再报。
// 二、补查：所有测试书的每一场，保存的那一版没查过称呼和矛盾、分数却最低的（现在保存前会补查），和每一版都没过代码检查的（现在也会补查）。
// 在项目根目录运行：npx tsx eval/runs/address-rerun/replay-fixes.mts
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { buildFamily, findCandidates, kinPaths, verdict } from '../../../src/address.ts';
import { Book, StateSchema } from '../../../src/book.ts';
import { authoredLines, findCharacter } from '../../../src/relations.ts';
import { namesIn } from '../../../src/retrieve.ts';
import { singleSpaced } from '../../../src/text.ts';

const RUNS = 'eval/runs';
const books: string[] = [];
for (const group of (await readdir(RUNS, { withFileTypes: true })).filter((d) => d.isDirectory())) {
  for (const b of await readdir(join(RUNS, group.name), { withFileTypes: true })) {
    if (b.isDirectory() && (await readdir(join(RUNS, group.name, b.name))).includes('runs')) books.push(join(RUNS, group.name, b.name));
  }
}
books.sort();
const sceneRuns = async (dir: string) => (await readdir(join(dir, 'runs'))).filter((r) => r.includes('scene-')).sort();

/** 写作时保存进 report 的正文：去掉多余空行，写到长度上限的截到最后一个句末 */
function draftText(c: { output: string; stopReason?: string }): string {
  let text = singleSpaced(c.output);
  if (c.stopReason === 'length') {
    const end = Math.max(text.lastIndexOf('。'), text.lastIndexOf('！'), text.lastIndexOf('？'), text.lastIndexOf('”'));
    if (end > 0) text = text.slice(0, end + 1);
  }
  return text;
}
const termEndingAt = (s: string, i: number) => [4, 3, 2, 1].map((n) => s.slice(Math.max(0, i - n), i)).find((t) => t && kinPaths(t));
const termStartingAt = (s: string, i: number) => [4, 3, 2, 1].map((n) => s.slice(i, i + n)).find((t) => t && kinPaths(t));

console.log('== 一、对话里“称呼＋省略号或破折号＋另一种亲戚的叫法”');
const seen = new Set<string>();
let drafts = 0;
for (const dir of books) {
  for (const run of await sceneRuns(dir)) {
    const calls: { step: string; output: string; stopReason?: string }[] = JSON.parse(await readFile(join(dir, 'runs', run, 'calls.json'), 'utf8'));
    for (const c of calls.filter((x) => /^write-\d+$/.test(x.step))) {
      const text = draftText(c);
      drafts++;
      // 引号里的话；收尾引号后面隔着一小段叙述又开口的，接起来看
      for (const m of text.matchAll(/(?:…|\.{2,}|—|－|-)+(?:”[^“”]{0,20}“)?[，,\s]*/g)) {
        const before = termEndingAt(text, m.index);
        const after = termStartingAt(text, m.index + m[0].length);
        if (!before || !after || kinPaths(before)!.join() === kinPaths(after)!.join()) continue;
        const open = text.lastIndexOf('“', m.index), close = text.lastIndexOf('”', m.index - 1);
        if (open < 0 || close > open) continue;            // 不在对话里
        const where = `${dir.replace(`${RUNS}/`, '')} s${Number(run.match(/scene-(\d+)/)![1])} ${c.step.replace('write-', 'v')}`;
        const snippet = text.slice(Math.max(0, m.index - 30), m.index + m[0].length + 20).replace(/\n/g, '／');
        const key = `${before}|${after}|${snippet}`;
        if (seen.has(key)) continue;                       // 照抄前文的版本会重复出现同一句
        seen.add(key);
        console.log(`  ${where}：“${before}”→“${after}”｜${snippet}`);
      }
    }
  }
}
console.log(`  看了 ${drafts} 版，列出 ${seen.size} 处`);

console.log('\n== 两本重新写的书：现在的代码找出的、要问模型的称呼，和当时存下的比');
for (const name of ['with-check', 'authored-check']) {
  const dir = resolve('eval/runs/address-rerun', name);
  const book = new Book(dir);
  const authored = authoredLines(await book.controlDoc('relations'));
  let gone = 0, added = 0, total = 0;
  for (const run of await sceneRuns(dir)) {
    const scene = Number(run.match(/scene-(\d+)$/)![1]);
    let records: any[];
    try { records = JSON.parse(await readFile(join(dir, 'runs', run, 'address.json'), 'utf8')); } catch { continue; }
    const calls: { step: string; output: string; stopReason?: string }[] = JSON.parse(await readFile(join(dir, 'runs', run, 'calls.json'), 'utf8'));
    const state = StateSchema.parse(JSON.parse(await readFile(book.historyPath(scene), 'utf8')));
    const info = buildFamily(state, authored);
    for (const rec of records) {
      const text = draftText(calls.find((c) => c.step === `write-${rec.attempt}`)!);
      // 和 addressCheck 一样：出场的人里至少有一个人这么说会算错，才问
      const names = namesIn(state, text);
      const members = info.family.named().filter((n) => findCharacter(state.characters, n)?.name === n);
      const now = findCandidates(text, state, info).filter((c) => c.target !== undefined
        ? names.some((s) => verdict(s, c, info))
        : names.some((s) => members.some((x) => verdict(s, { ...c, target: x }, info))));
      const key = (c: any) => `${c.at}:${c.pos}:${c.form}`;
      const nowKeys = new Set(now.map(key));
      const oldKeys = new Set(rec.candidates.map(key));
      total += rec.candidates.length;
      for (const c of rec.candidates.filter((x: any) => !nowKeys.has(key(x)))) {
        gone++;
        const f = rec.findings.find((x: any) => key(x) === key(c));
        console.log(`  ${name} s${scene} v${rec.attempt} 不再找“${c.form}”：“${c.quote.slice(Math.max(0, c.pos - 10), c.pos + 15)}”${f ? `｜当时查出：${f.claim}` : ''}`);
      }
      for (const c of now.filter((x) => !oldKeys.has(key(x)))) {
        added++;
        console.log(`  ${name} s${scene} v${rec.attempt} 新找出“${c.form}”：“${c.quote.slice(Math.max(0, c.pos - 10), c.pos + 15)}”`);
      }
    }
  }
  console.log(`  ${name}：当时找出 ${total} 处，现在不再找 ${gone} 处，新找出 ${added} 处`);
}

console.log('\n== 二、现在保存前要补查的场次');
let scenes = 0, unchecked = 0, allFailed = 0;
for (const dir of books) {
  const cfg = JSON.parse(await readFile(join(dir, 'book.json'), 'utf8'));
  if (cfg.consistencyCheck === false && !cfg.addressCheck) continue;
  for (const run of await sceneRuns(dir)) {
    const rep = JSON.parse(await readFile(join(dir, 'runs', run, 'report.json'), 'utf8'));
    scenes++;
    const chosen = rep.attempts.find((a: any) => a.attempt === rep.chosenAttempt);
    if (chosen.issues) continue;
    const where = `${dir.replace(`${RUNS}/`, '')} s${rep.index}`;
    const list = rep.attempts.map((a: any) => `v${a.attempt}${a.attempt === rep.chosenAttempt ? '*' : ''} ${a.issues ? `查过，${a.issues.length} 处` : `没查（${a.problems.join('、')}）`}`).join('；');
    if (rep.attempts.some((a: any) => a.issues)) { unchecked++; console.log(`  保存的版本没查，别的版本查过：${where}｜${list}`); }
    else if (rep.attempts.every((a: any) => a.problems.length)) { allFailed++; console.log(`  每一版都没过代码检查：${where}｜${list}`); }
  }
}
console.log(`  ${books.length} 本书 ${scenes} 场：保存的版本没查、别的版本查过 ${unchecked} 场；每一版都没过代码检查 ${allFailed} 场`);
