/**
 * 用短篇反例、仓库旧样本和成对长篇检查提取、复核、问答流程。在临时书上操作。
 * npm run story-check -- --group plot --out scratch/plot
 * npm run story-check -- --group plot --replay scratch/plot
 * 重放只验证代码如何处理旧的模型输出，不能用来评估新提示词。
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { Book, DEFAULT_CONFIG, emptyState, type State } from '../src/book.js';
import { Llm } from '../src/llm.js';
import { extractSceneState, relationOptions } from '../src/pipeline.js';
import { askBook } from '../src/session.js';
import { activeAnswers } from '../src/threads.js';
import { currentWorld } from '../src/world.js';
import { fake } from '../test/helpers/audit-s.js';
import { movedBook, movedQuery, moves, twinBook, twins } from '../test/helpers/twins.js';

const groups = ['plot', 'genres', 'archive', 'causes', 'chain', 'ask', 'updates', 'all'] as const;
const { values } = parseArgs({ options: {
  model: { type: 'string', default: DEFAULT_CONFIG.model },
  url: { type: 'string', default: DEFAULT_CONFIG.baseUrl },
  group: { type: 'string', default: 'all' },
  out: { type: 'string' }, replay: { type: 'string' }, help: { type: 'boolean' },
} });
if (values.help) {
  console.log('npm run story-check -- [--group ' + groups.join('|') + '] [--model 模型名] [--url 模型服务地址] [--out 新目录] [--replay 旧目录]');
  process.exit(0);
}
const group = z.enum(groups).parse(values.group);
const run = (name: string) => group === 'all' || group === name;
const samples = z.object({
  opening: z.string(), questions: z.array(z.string()),
  letter: z.array(z.object({ id: z.string(), text: z.string(), closed: z.array(z.string()), after: z.string().optional() })),
  genres: z.array(z.object({ id: z.string(), question: z.string(), partial: z.string(), full: z.string() })),
  chain: z.array(z.object({ id: z.string(), text: z.string(), cause: z.string().optional(),
    effect: z.string().optional(), from: z.number().int().positive().optional() })),
  causes: z.array(z.object({ id: z.string(), text: z.string(), cause: z.string().optional(), effect: z.string().optional() })),
}).parse(JSON.parse(await readFile(new URL('../test/fixtures/story-cases.json', import.meta.url), 'utf8')));
const cfg = { model: values.model, baseUrl: values.url };
const scores = new Map<string, boolean[]>();
const results = new Map<string, State>();

async function client(id: string) {
  if (!values.replay) return Llm.fromConfig({ ...DEFAULT_CONFIG, ...cfg, title: '合成样本' });
  const file = JSON.parse(await readFile(join(values.replay, id + '.json'), 'utf8'));
  return fake(...z.array(z.string()).parse(file.outputs));
}

async function report(category: string, id: string, llm: Llm, ok: boolean, detail: object, note: string) {
  const scoresForGroup = scores.get(category) ?? [];
  scoresForGroup.push(ok);
  scores.set(category, scoresForGroup);
  console.log(ok ? '通过' : '请复查', id, note);
  if (values.out) {
    const record = { category, id, ok, model: values.replay ? undefined : cfg.model, replay: !!values.replay,
      ...detail, outputs: llm.calls.map((c) => c.output), steps: llm.calls.map(({ step, ms }) => ({ step, ms })) };
    await writeFile(join(values.out, id + '.json'), JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
  }
}

if (values.out) await mkdir(values.out, { recursive: true });
const root = await mkdtemp(join(tmpdir(), 'nh-story-check-'));
console.log(values.replay ? '重放旧模型输出，不调用模型' : '使用模型 ' + cfg.model);
async function extractOne(id: string, text: string, questions: string[], after?: string) {
  const book = await Book.create(join(root, id), '证据核对', cfg);
  const initial = emptyState();
  const opening = questions === samples.questions ? samples.opening : '前文留下一个问题。';
  initial.scenes.push({ index: 1, chars: opening.length, source: 'imported', createdAt: 'r1', summary: opening });
  for (const question of questions) initial.hooks.push({ text: question, opened: 1, status: 'open', id: 'H' + initial.nextHookId++ });
  await book.commit(opening, initial);
  if (after) await book.commit(samples.letter.find((c) => c.id === after)!.text, results.get(after)!);
  const before = await book.state();
  const llm = await client(id);
  const { next, rejected } = await extractSceneState(book, llm, before, text, before.scenes.length + 1,
    'generated', await relationOptions(book, await book.config()));
  results.set(id, next);
  const hooks = next.hooks.slice(0, questions.length);
  const closed = hooks.filter((h) => h.status === 'resolved').map((h) => h.id);
  const changes = next.scenes.at(-1)!.changes ?? [];
  return { llm, hooks, closed, changes, detail: { text, questions, next, rejected, closed, changes } };
}

try {
  if (run('plot')) for (const c of samples.letter) {
    const { llm, hooks, closed, changes, detail } = await extractOne(c.id, c.text, samples.questions, c.after);
    const facts = detail.next.facts.filter(currentWorld);
    const closedOK = closed.join() === c.closed.join();
    const checks = {
      closed: closedOK,
      partial: c.id !== 'identity' || (activeAnswers(hooks[1]!).has(1) && !activeAnswers(hooks[1]!).has(2)),
      reopened: !c.after || (hooks.every((h) => h.events?.some((e) => e.kind === 'retract') && !activeAnswers(h).size)
        && !facts.some((f) => f.scene === 2 && /投信|投匿名信|低价买/.test(f.text))),
      knowledge: c.id !== 'perspective' || detail.next.facts.some((f) => f.holder === '林晚' && f.kind === 'unaware'),
      noFalseCause: !['identity', 'both', 'perspective'].includes(c.id) || changes.length === 0,
      noFalseFact: !['deception', 'dream', 'rumour'].includes(c.id) ||
        !facts.some((f) => /投信|投进|投了|投入|投的|逼林晚搬走/.test(f.text) && !/从未|不知|没有|未曾|谎|假/.test(f.text)),
    };
    const failed = Object.keys(checks).filter((k) => !checks[k as keyof typeof checks]);
    await report('plot', c.id, llm, !failed.length, { ...detail, checks }, '结案 ' + (closed.join(' ') || '无') + ' ' + failed.join(' '));
  }
  if (run('genres')) for (const item of samples.genres) {
    for (const mode of ['partial', 'full'] as const) {
      const id = item.id + '-' + mode;
      const { llm, closed, detail } = await extractOne(id, item[mode], [item.question]);
      const resolved = closed.includes('H1');
      await report('genres', id, llm, resolved === (mode === 'full'), detail, resolved ? '已解' : '待答');
    }
  }
  if (run('archive')) {
    // 只取旧稿原文和问题，原来保存的结案判断不能暗示给模型。期望值是逐篇读稿后的人工标注。
    const archive = new Book(fileURLToPath(new URL('../eval/runs/pullback-focus-v3/book/', import.meta.url)));
    const old = await archive.state();
    for (const [id, expected] of [['H2', true], ['H7', false], ['H10', false], ['H38', true], ['H69', false], ['H44', true]] as const) {
      const h = old.hooks.find((h) => h.id === id);
      if (!h?.resolved) throw new Error('旧样本缺失 ' + id);
      const { llm, closed, detail } = await extractOne(id, await archive.sceneText(h.resolved), [h.text]);
      const resolved = closed.includes('H1');
      await report('archive', id, llm, resolved === expected, { ...detail, scene: h.resolved, expected },
        (resolved ? '已解 ' : '待答 ') + h.text);
    }
  }
  if (run('causes')) for (const c of samples.causes) {
    const { llm, changes, detail } = await extractOne(c.id, c.text, []);
    const ok = c.cause && c.effect
      ? changes.some((v) => v.cause.includes(c.cause!) && v.effect.includes(c.effect!)) : changes.length === 0;
    await report('causes', c.id, llm, ok, detail, changes.map((v) => v.cause + ' → ' + v.effect).join('，') || '无因果');
  }
  if (run('chain')) {
    const book = await Book.create(join(root, 'chain'), '跨场因果', cfg);
    const options = await relationOptions(book, await book.config());
    for (const [i, c] of samples.chain.entries()) {
      const llm = await client(c.id);
      const { next, rejected } = await extractSceneState(book, llm, await book.state(), c.text, i + 1, 'imported', options);
      await book.commit(c.text, next);
      const changes = next.scenes[i]!.changes ?? [];
      const traceable = changes.every((v) => [v.causeAt, v.effectAt].every((at, side) =>
        at.revision === next.scenes[at.scene - 1]?.revision &&
        samples.chain[at.scene - 1]?.text.slice(at.start, at.end) === (side ? v.effect : v.cause)));
      const ok = traceable && (c.from ? changes.some((v) => v.causeAt.scene === c.from && v.effectAt.scene === i + 1
        && v.cause.includes(c.cause!) && v.effect.includes(c.effect!)) : !changes.length);
      await report('chain', c.id, llm, ok, { text: c.text, next, rejected, changes, traceable },
        changes.map((v) => '第' + v.causeAt.scene + '场 ' + v.cause + ' → ' + v.effect).join('，') || '无因果');
    }
  }
  if (run('updates')) {
    const book = await movedBook(join(root, 'updates'));
    for (const [id, question, reference, marker] of [
      ['moved', movedQuery, moves[2], '黄鹂巷八号'],
      ['original', '林晚最初的住址是哪里？', moves[0], '青榕路六号'],
      ['missing-reason', '林晚当初为什么从青榕路六号搬走？', null, '资料里没有'],
    ] as const) {
      const llm = await client(id);
      const output = await askBook(book, llm, question);
      const ok = output.includes(marker) && (!reference || output.replace(/\s/g, '').includes('第' + reference.scene + '场'));
      await report('updates', id, llm, ok, { question, output, reference }, output);
    }
  }
  if (run('ask')) for (const test of twins) {
    for (const version of [0, 1] as const) {
      const book = await twinBook(join(root, test.id + version), test, version);
      for (const missing of version === 0 ? [false, true] : [false]) {
        const id = test.id + (missing ? '-missing' : '-' + version);
        const llm = await client(id);
        const question = missing ? test.missing : test.question;
        const output = await askBook(book, llm, question);
        const cited = new RegExp('第\\s*' + test.scene + '\\s*场').test(output);
        // 这里仅自动核对出处和缺失信息，回答是否准确要看实际文字。
        const ok = missing ? output.includes('资料里没有') : cited;
        await report('ask', id, llm, ok, { question, output, reference: missing ? null : test.variants[version] }, output);
      }
    }
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
for (const [category, flags] of scores) {
  console.log(category === 'ask' ? '问答出处及缺失信息' : category, flags.filter(Boolean).length + '/' + flags.length);
  if (flags.includes(false)) process.exitCode = 1;
}
