/**
 * 用短篇反例、仓库旧样本和成对长篇检查提取、复核、问答流程。在临时书上操作。
 * npm run story-check -- --group plot --out scratch/plot
 * npm run story-check -- --group plot --replay scratch/plot
 * 重放只验证代码如何处理旧的模型输出，不能用来评估新提示词。
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { Book, DEFAULT_CONFIG, emptyState, type State } from '../src/book.js';
import { Llm } from '../src/llm.js';
import { directionViolations, mentionsCallWindow } from '../src/intent.js';
import { extractSceneState, relationOptions, writeNextScene } from '../src/pipeline.js';
import { askBook } from '../src/session.js';
import { countChars, normalize } from '../src/text.js';
import { activeAnswers } from '../src/threads.js';
import { currentWorld, type Rejection } from '../src/world.js';
import { fake } from '../test/helpers/audit-s.js';
import { dreamVisit, movedBook, movedQuery, moves, twinBook, twins, visitBook, visitQuery, visits } from '../test/helpers/twins.js';

const groups = ['plot', 'genres', 'archive', 'causes', 'chain', 'world', 'ask', 'updates', 'visits', 'writing', 'all'] as const;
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
  genres: z.array(z.object({ id: z.string(), question: z.string(), partial: z.string(), full: z.string(), firstClue: z.string().optional() })),
  writing: z.array(z.object({ id: z.string(), direction: z.string(), ending: z.string() })),
  world: z.array(z.object({ id: z.string(), text: z.string(), address: z.string(), awareness: z.enum(['unaware', 'knows']) })),
  chain: z.array(z.object({ id: z.string(), text: z.string(), cause: z.string().optional(),
    effect: z.string().optional(), from: z.number().int().positive().optional() })),
  causes: z.array(z.object({ id: z.string(), text: z.string(), cause: z.string().optional(), effect: z.string().optional() })),
}).parse(JSON.parse(await readFile(new URL('../test/fixtures/story-cases.json', import.meta.url), 'utf8')));
const cfg = { model: values.model, baseUrl: values.url };
const scores = new Map<string, boolean[]>();
const results = new Map<string, State>();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const SavedStep = z.object({
  step: z.string(), promptHash: digest.optional(), requestHash: digest.optional(),
  stopReason: z.string().min(1).optional(),
});
const recordings = new WeakMap<Llm, { steps?: z.infer<typeof SavedStep>[]; requests: string[] }>();
const hash = (input: string) => createHash('sha256').update(input).digest('hex');
let warnedLegacy = false;

async function loadRecording(dir: string, id: string) {
  const file = z.object({
    id: z.literal(id), outputs: z.array(z.string()), steps: z.array(SavedStep),
  }).parse(JSON.parse(await readFile(join(dir, id + '.json'), 'utf8')));
  if (file.steps.length !== file.outputs.length) throw new Error(id + ' 的调用记录不完整');
  return file;
}

async function client(id: string) {
  if (values.out && existsSync(join(values.out, id + '.json'))) throw new Error('已有记录 ' + id + '，请换一个输出目录');
  const file = values.replay ? await loadRecording(values.replay, id) : undefined;
  const llm = file ? fake(...file.outputs) : await Llm.fromConfig({ ...DEFAULT_CONFIG, ...cfg, title: '合成样本' });
  // 失败的请求不一定出现在 llm.calls，故还要统计实际发起的请求。
  const requests: string[] = [];
  const call = llm.call.bind(llm);
  llm.call = async (options) => {
    const { step, prompt, system, json, maxTokens, temperature } = options;
    const saved = file?.steps[requests.length];
    requests.push(hash(JSON.stringify({ step, prompt, system, json, maxTokens, temperature })));
    if (file && !saved) throw new Error(id + ' 的调用记录缺少 ' + step + '，请重新运行模型');
    if (saved && saved.step !== step) throw new Error(id + ' 的调用顺序与记录不符，请重新运行模型');
    const reply = await call(options);
    // 达到长度上限和普通语法错误会触发不同的解析、重试和选稿逻辑。
    if (saved?.stopReason) reply.stopReason = saved.stopReason;
    return reply;
  };
  recordings.set(llm, { steps: file?.steps, requests });
  return llm;
}

async function report(category: string, id: string, llm: Llm, ok: boolean,
  detail: { rejected?: Rejection[]; [key: string]: unknown }, note: string) {
  const { steps, requests } = recordings.get(llm)!;
  if (requests.length !== llm.calls.length || (steps && steps.length !== requests.length)) {
    throw new Error(id + ' 的调用顺序与记录不符，请重新运行模型');
  }
  const current = llm.calls.map(({ step, ms, prompt, stopReason }, i) =>
    ({ step, ms, stopReason, promptHash: hash(prompt), requestHash: requests[i] }));
  if (steps) {
    for (const [i, saved] of steps.entries()) {
      if (saved.promptHash && saved.promptHash !== current[i]!.promptHash) {
        throw new Error(id + ' 的 ' + saved.step + ' 提示词与记录不符，请重新运行模型');
      }
      if (saved.requestHash && saved.requestHash !== current[i]!.requestHash) {
        throw new Error(id + ' 的 ' + saved.step + ' 请求参数与记录不符，请重新运行模型');
      }
      if (!saved.promptHash && !warnedLegacy) {
        console.warn('部分旧记录未保存提示词校验值，只能核对调用顺序。');
        warnedLegacy = true;
      }
    }
  }
  // 线上复核失败时保留待答，验收不能把这种待答当作模型答对了反例。
  const failed = detail.rejected?.find((r) => r.kind === '证据核对');
  if (failed) {
    ok = false;
    note += '，证据核对失败，' + failed.reason;
  }
  const scoresForGroup = scores.get(category) ?? [];
  scoresForGroup.push(ok);
  scores.set(category, scoresForGroup);
  console.log(ok ? '通过' : '请复查', id, note);
  if (values.out) {
    const record = { category, id, ok, model: values.replay ? undefined : cfg.model, replay: !!values.replay,
      ...detail, outputs: llm.calls.map((c) => c.output),
      // 旧记录没有保存的参数和停止原因不能由重放补签。
      steps: steps ? steps.map((saved, i) => ({ ...saved, ms: current[i]!.ms })) : current };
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
      const { llm, closed, detail, hooks } = await extractOne(id, item[mode], [item.question]);
      const resolved = closed.includes('H1');
      const first = item.firstClue && hooks[0]?.events?.find((e) => e.part === 1 && e.evidence.includes(item.firstClue!));
      const note = item.firstClue && mode === 'partial' ? !first ? '，遗漏第一问线索'
        : first.kind === 'answer' ? '，第一问已答' : '，第一问保留线索' : '';
      await report('genres', id, llm, resolved === (mode === 'full') && (!item.firstClue || !!first), detail, (resolved ? '已解' : '待答') + note);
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
      // 第二、三场的前因必须就是上一场记录的结果，网页才能沿修订号和原文区间一路回溯。
      const linked = changes.every((v) => v.causeAt.scene === i + 1 || next.scenes[i - 1]?.changes?.some(({ effectAt }) =>
        effectAt.scene === v.causeAt.scene && effectAt.revision === v.causeAt.revision
        && effectAt.start === v.causeAt.start && effectAt.end === v.causeAt.end));
      const ok = traceable && linked && (c.from ? changes.some((v) => v.causeAt.scene === c.from && v.effectAt.scene === i + 1
        && v.cause.includes(c.cause!) && v.effect.includes(c.effect!)) : !changes.length);
      await report('chain', c.id, llm, ok, { text: c.text, next, rejected, changes, traceable, linked },
        changes.map((v) => '第' + v.causeAt.scene + '场 ' + v.cause + ' → ' + v.effect).join('，') || '无因果');
    }
  }
  if (run('world')) {
    // 从空白状态开始。地址、梦境和口令都依赖模型实际提取，不预先放入事实卡。
    const book = await Book.create(join(root, 'world'), '人物与现实', cfg);
    const options = await relationOptions(book, await book.config());
    for (const [i, c] of samples.world.entries()) {
      const llm = await client(c.id);
      const { next, rejected } = await extractSceneState(book, llm, await book.state(), c.text, i + 1, 'imported', options);
      await book.commit(c.text, next);
      const facts = next.facts.filter(currentWorld);
      const knows = next.facts.filter((f) => !f.until && f.holder === '林晚' && f.text.includes('口令')
        && (f.kind === 'knows' || f.kind === 'unaware'));
      const checks = {
        address: facts.some((f) => f.text.includes(c.address)) && (i < 2 || next.facts.some((f) =>
          f.scene === 1 && f.text.includes(samples.world[0]!.address) && f.until?.scene === 3)),
        dream: !facts.some((f) => f.text.includes('雾桥路')) && !next.characters.some((p) => p.status.includes('雾桥路'))
          && (i === 0 || next.facts.some((f) => f.kind === 'dream' && f.evidence?.includes('雾桥路'))),
        waking: !next.facts.some((f) => f.kind === 'dream' && f.text.includes('醒来') && !f.text.includes('梦见')),
        subject: !next.characters.some((p) => p.name === '房东' && p.status.includes('她把旧宅的钥匙交还')),
        knowledge: knows.length > 0 && knows.every((f) => f.kind === c.awareness)
          && (i < 3 || next.facts.some((f) => f.kind === 'unaware' && f.until?.scene === 4)),
        source: next.facts.every((f) => [f.origin, f.until].every((at, n) => !at ? n === 1
          : at.revision === next.scenes[at.scene - 1]?.revision
          && samples.world[at.scene - 1]?.text.slice(at.start, at.end) === (n ? f.until!.evidence : f.evidence))),
      };
      const missed = Object.keys(checks).filter((name) => !checks[name as keyof typeof checks]);
      await report('world', c.id, llm, !missed.length, { text: c.text, checks, next, rejected },
        missed.length ? missed.join(' ') : c.address + (c.awareness === 'knows' ? '，知情' : '，不知情'));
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
  if (run('visits')) {
    const seen = new Set<string>();
    for (const visit of visits) {
      const book = await visitBook(join(root, visit.id), visit);
      const llm = await client(visit.id);
      const output = await askBook(book, llm, visitQuery);
      const prompt = llm.calls.find((c) => c.step === 'ask')?.prompt ?? '';
      const source = prompt.split('【较早场次里相关的原文】')[1]?.split('【')[0] ?? '';
      const answer = output.replace(/[\s*]/gu, '');
      const checks = {
        sources: source.includes(moves[2].text) && source.includes(dreamVisit)
          && visits.every((v) => !v.text || source.includes(v.text) === (v.id === visit.id)),
        address: answer.includes('黄鹂巷八号') && answer.includes('第163场'),
        visit: visit.text ? answer.includes('第176场') : /资料里没有|无法判断|无法确定|没有交代|未交代/.test(answer),
        changed: !seen.has(normalize(output)),
      };
      seen.add(normalize(output));
      await report('visits', visit.id, llm, Object.values(checks).every(Boolean),
        { question: visitQuery, output, checks, reference: visit.text || null }, output);
    }
  }
  if (run('ask')) for (const test of twins) {
    let first = '';
    for (const version of [0, 1] as const) {
      const book = await twinBook(join(root, test.id + version), test, version);
      for (const missing of version === 0 ? [false, true] : [false]) {
        const id = test.id + (missing ? '-missing' : '-' + version);
        const llm = await client(id);
        const question = missing ? test.missing : test.question;
        const output = await askBook(book, llm, question);
        const cited = new RegExp('第\\s*' + test.scene + '\\s*场').test(output);
        // 两本书都在同一场给出答案。光引对场号，或两次原样回答同一句话，不能算分清了两个版本。
        const prompt = llm.calls.find((c) => c.step === 'ask')?.prompt ?? '';
        const checks = missing ? { missing: output.includes('资料里没有') } : {
          cited, source: prompt.includes(test.variants[version]),
          isolated: !prompt.includes(test.variants[version === 0 ? 1 : 0]),
          ...(version === 1 ? { changed: normalize(output) !== first } : {}),
        };
        if (!missing && version === 0) first = normalize(output);
        await report('ask', id, llm, Object.values(checks).every(Boolean),
          { question, output, checks, reference: missing ? null : test.variants[version] }, output);
      }
    }
  }
  if (run('writing')) {
    const opening = (await readFile(new URL('../test/fixtures/opening.txt', import.meta.url), 'utf8')).trim();
    for (const { id, direction, ending } of samples.writing) {
      const book = await Book.create(join(root, id), '雨夜来信', { ...cfg, sceneChars: 500 });
      const s = emptyState();
      s.scenes.push({ index: 1, source: 'imported', createdAt: 'r1', chars: countChars(opening),
        summary: '林晚收到一张妹妹的旧照片，拨通了周叙的电话。' });
      for (const [name, traits, status] of [
        ['林晚', '林晓的姐姐', '在家打电话'], ['林晓', '林晚失踪的妹妹', '失踪'], ['周叙', '当年办案的警察', '接起了电话'],
      ]) s.characters.push({ name, traits, status, firstScene: 1, lastScene: 1 });
      s.facts.push({ scene: 1, text: '林晓在十二年前失踪。', evidence: '那是十二年前失踪的妹妹，林晓。' });
      await book.commit(opening, s);
      await book.setControlDoc('genre', '写实悬疑，不出现超自然力量。');
      await book.setControlDoc('intent', '用电话交锋写出林晚对周叙又依赖又怀疑的处境。');
      const llm = await client(id);
      const scene = await writeNextScene(book, llm, { direction }).catch(async (e) => {
        const error = e instanceof Error ? e.message : String(e);
        await report('writing', id, llm, false, { direction, error, saved: (await book.state()).scenes.length > 1 }, error);
      });
      if (!scene) continue;
      const text = (await book.sceneText(2)).trim();
      const checks = {
        ending: text.replace(/[”」』"]+$/u, '').endsWith(ending),
        number: id !== 'number' || /(?<!\d)6042(?!\d)/.test(text),
        hours: id !== 'number' || mentionsCallWindow(text, '夜间'),
        // 末句本身就提到报纸，不能拿它证明前面写过记录号码的动作。
        recording: id !== 'number' || (/报纸|旧报|晚报|日报|晨报|报头|报角|报栏|报刊/u.test(text.slice(0, text.lastIndexOf(ending)))
          && /记下|写|抄|记在|记上|落笔|笔尖|笔画|划下|划出|誊录|记录/u.test(text)),
        topic: id !== 'secret' || /值班|当班|轮班|排班|值守|值勤|交接班|执勤|值夜/u.test(text),
        // 即使提到了值班记录，查阅后再报出内容也不满足拒绝查档的要求。
        refusal: id !== 'secret' || (/(?:拒绝|不肯|别想|不可能|无权|不能|没(?:有)?(?:权限|资格)|不便|没法|无法|不会|不)[^。！？”\n]{0,12}(?:查|调|看|翻|碰|档案|记录)|(?:查|调|拿|翻|看)(?:不了|不到|不着|不出|不成)|(?:档案|记录)[^。！？”\n]{0,15}(?:不行|免谈|办不到|不可能|不能|没法|无权|不准|不让)/u.test(text)
          && !directionViolations(direction, text, s.characters.map((c) => c.name)).length),
        direction: ['plan', 'write-', 'check-'].every((stage) => llm.calls.some((c) => c.step.startsWith(stage) && c.prompt.includes(direction))),
      };
      await report('writing', id, llm, Object.values(checks).every(Boolean), {
        direction, text, checks, ending, next: await book.state(), plan: scene.plan, chosen: scene.chosenAttempt,
        attempts: scene.attempts, rejected: scene.rejected,
      }, '第 ' + scene.chosenAttempt + ' 版，末句“' + ending + '”，信息来源、人物动机和保密情况需读成稿'
        + Object.entries(checks).filter(([, ok]) => !ok).map(([key]) => ' ' + key).join(''));
    }
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
for (const [category, flags] of scores) {
  console.log(category === 'ask' ? '问答出处及缺失信息' : category, flags.filter(Boolean).length + '/' + flags.length);
  if (flags.includes(false)) process.exitCode = 1;
}
