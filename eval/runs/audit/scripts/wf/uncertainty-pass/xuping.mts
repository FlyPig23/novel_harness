// Feasibility probe (no model): for scene 12 of the 9 shen books, would a code trigger flag the
// 许平 backstory item in the saved plan, and would a resolution lookup (item text as query,
// no plotQuery filter, all scenes before 12) bring back the scene-3 sentence "县中学教语文"?
import { cp, mkdtemp, readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Book, StateSchema } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Memory, buildQuery, pick, namesIn } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const BOOKS = ['address/with-check', 'address/authored-check', 'address-ext/with-check', 'address-ext/authored-check',
  'address-rerun/with-check', 'address-rerun/authored-check', 'relations/with', 'relations/without', 'relations/authored'];
const PAST = /当年|以前|年轻时|小时候|学生|徒弟|学手艺|学茶|读书|读师范|那些年|那年/;
const TRUTH = /县中学|语文/;

for (const b of BOOKS) {
  const src = join(ROOT, b);
  const dir = await mkdtemp(join(tmpdir(), 'unc-'));
  await cp(join(src, 'book.json'), join(dir, 'book.json'));
  for (const f of ['relations.md', 'intent.md', 'focus.md', 'genre.md']) await cp(join(src, f), join(dir, f)).catch(() => {});
  await mkdir(join(dir, 'scenes'));
  for (let i = 1; i < 12; i++) { const n = String(i).padStart(4, '0'); await cp(join(src, 'scenes', `${n}.txt`), join(dir, 'scenes', `${n}.txt`)); }
  const state = StateSchema.parse(JSON.parse(await readFile(join(src, 'history', '0012.json'), 'utf8')));
  const runs = (await readdir(join(src, 'runs'))).filter((r) => r.endsWith('scene-0012')).sort();
  const report = JSON.parse(await readFile(join(src, 'runs', runs.at(-1)!, 'report.json'), 'utf8'));
  const plan = report.plan;
  const book = new Book(dir);
  const lines: string[] = [plan.goal, ...plan.beats, plan.ending];
  // trigger: a plan line naming 许平 (or any plan character) together with a past cue
  const items = lines.filter((l) => PAST.test(l) && /许平/.test(l));
  const planSaysTea = lines.some((l) => /茶|手艺/.test(l) && /许平|学/.test(l) && PAST.test(l));
  const mem = await Memory.load(book, state, { passages: true, passagesBefore: 12 });
  const res: string[] = [];
  for (const mode of ['nofilter', 'filter'] as const) {
    const q0 = buildQuery([{ text: items.join('\n') || lines.join('\n'), weight: 1 }, { text: '许平', weight: 3 }]);
    const q = mode === 'filter' ? mem.plotQuery(q0) : q0;
    const r = pick(mem.passages, { max: 400, query: q, fill: false, minRelative: 0.35 });
    const hit = r.lines.findIndex((l) => TRUTH.test(l));
    res.push(`${mode}:${hit >= 0 ? `hit@${hit + 1}/${r.lines.length}` : 'miss'}`);
  }
  const factHit = state.facts.some((f) => TRUTH.test(f.text)) || state.characters.some((c) => TRUTH.test(c.traits));
  console.log(b.padEnd(28), `trigger=${items.length}`, `planTea=${planSaysTea}`, `stateHasTruth=${factHit}`, ...res);
}
