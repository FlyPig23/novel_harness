/**
 * 题材检查：按题材约定回头查已经写好的部分，找出超出约定的场次、悬念和事实。
 *
 * 为什么要有：题材约定只管以后的场次。拉回评测里，一本已经跑偏的书加上约定以后，后面的场次不再出现超自然，
 * 但前面写过的怪事没有解释，只是不再提；悬念表里还开着“触须缠住脚踝的原因”，事实里还记着“林晚视力丧失”，
 * 一致性检查甚至会拿这些跑偏时写下的事实去要求新的场次。作者得先知道哪些地方超出了约定，才能决定改正文，
 * 还是把某件旧怪事写进当前重点、让后面的场次给它一个现实的解释。
 *
 * 结果存在书的文件夹里（genre-check.json）。每一场按“题材约定 + 正文 + 提示词”算一个指纹，
 * 再查时指纹没变的场次直接沿用上次的结果；每查完一场就保存一次，中途停下不会白查，
 * 上次查好、这一次还没轮到的结果也都还在（这时文件里带着 partial，表示没查完）。
 */
import { diagnostic, diagnosticText, withDiagnostics } from './diagnostics.js';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { LanguageSchema, sceneRevision, writeAtomic, type Book, type Language, type State } from './book.js';
import { LIMITS, fill, loadPrompt } from './context.js';
import { englishOmittedDenial } from './english-evidence.js';
import { LlmError, type Llm } from './llm.js';
import { ensureGenre, type PipelineEvent } from './pipeline.js';
import { currentWorld, quoteSpan } from './world.js';
import { clip, quoteFound, splitAtSentences } from './text.js';

export interface GenreFinding {
  /** 违反：约定不允许、叙述里当成真实发生的事；存疑：很反常，或者叙述没说清是不是真的 */
  kind: '违反' | '存疑';
  evidence: string;
  reason: string;
}

export interface SceneGenreCheck {
  index: number;
  /** 题材约定、正文和提示词的指纹；三者都没变，再查时就沿用这次的结果 */
  hash: string;
  findings: GenreFinding[];
  /** 引用在正文里找不到、没有计入的条数 */
  dropped: number;
  /** 旧报告只查了正文开头。下次扫描一定重查。 */
  truncated?: boolean;
  /** 连续几次都没拿到合法的结果，这一场没查成 */
  error?: string;
  errorText?: Record<Language, string>;
}

export interface ThreadGenreCheck {
  kind: 'hook' | 'fact';
  /** 悬念的编号（H12）；事实没有编号，用它在事实表里的位置（F3） */
  id: string;
  scene: number;
  text: string;
  reason: string;
  /** 悬念来源的指纹，用来区分同场同名的两条伏笔。早期报告没有这一项。 */
  hookSource?: string;
}

export interface GenreCheck {
  version: 1;
  /** Older reports predate English support and are always Chinese. */
  language?: Language;
  /** 查的时候用的题材约定；之后约定改了，这份结果就过时了 */
  genre: string;
  checkedAt: string;
  scenes: SceneGenreCheck[];
  /** 超出约定的未解决悬念和事实 */
  threads: ThreadGenreCheck[];
  /** 这次一共查了多少条悬念和事实 */
  threadsChecked: number;
  /** 悬念和事实有几批没查成 */
  threadErrors: number;
  /** 展示旧报告时，已略去与当前书稿不符的检查结果 */
  outdated?: boolean;
  /** 检查中途停下时留在文件里：这一次还没查完，没轮到的场次、悬念和事实是上一次的结果。查完就没有这一项 */
  partial?: boolean;
}

const sceneSchema = (en: boolean) => z.object({
  items: z.array(z.object({
    evidence: z.string(), kind: en ? z.enum(['violation', 'uncertain']) : z.enum(['违反', '存疑']), reason: z.string(),
  })),
});
const ThreadSchema = z.object({ items: z.array(z.object({ id: z.string(), reason: z.string() })) });

export const genreCheckPath = (book: Book) => join(book.dir, 'genre-check.json');

/**
 * genre-check.json 的结构，和上面的 GenreCheck 一一对应。不加默认值：读回来的要和存下去的一样。
 * zod 会丢掉这里没写的键，给 GenreCheck 加字段时这里要同步加。
 */
const CacheSchema = z.object({
  version: z.literal(1),
  language: LanguageSchema.optional(),
  genre: z.string(),
  checkedAt: z.string(),
  scenes: z.array(z.object({
    index: z.number().int(),
    hash: z.string(),
    findings: z.array(z.object({ kind: z.enum(['违反', '存疑']), evidence: z.string(), reason: z.string() })),
    dropped: z.number().int(),
    truncated: z.boolean().optional(),
    error: z.string().optional(),
    errorText: z.object({ zh: z.string(), en: z.string() }).optional(),
  })),
  threads: z.array(z.object({
    kind: z.enum(['hook', 'fact']), id: z.string(), scene: z.number().int(), text: z.string(), reason: z.string(),
    hookSource: z.string().optional(),
  })),
  threadsChecked: z.number().int(),
  threadErrors: z.number().int(),
  outdated: z.boolean().optional(),
  partial: z.boolean().optional(),
});

/**
 * 这个文件只是一份随时可以重算的结果：读不出来、不是 JSON、结构不对（被手工改坏了）都当成没查过，
 * 不能因为它让整本书在网页和 status 里打不开。坏文件留在原处，下一次检查会重写。
 */
async function loadGenreCache(book: Book): Promise<GenreCheck | null> {
  try {
    const parsed = CacheSchema.safeParse(JSON.parse(await readFile(genreCheckPath(book), 'utf8')));
    // A shared custom template can have the same fingerprint in either language.
    if (!parsed.success || (parsed.data.language ?? 'zh') !== ((await book.config()).language ?? 'zh')) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

const save = (book: Book, r: GenreCheck) => writeAtomic(genreCheckPath(book), JSON.stringify(r, null, 2) + '\n');
const fingerprint = (...parts: string[]) => createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 16);

type ThreadItem = Omit<ThreadGenreCheck, 'reason'>;
interface StoredThread { item: ThreadItem; status: 'open' | 'resolved' | 'removed' }

function threadRecords(state: State): StoredThread[] {
  const revisions = new Map(state.scenes.map((s) => [s.index, sceneRevision(s)]));
  const hooks = [
    ...state.hooks.map((h) => ({ h, status: h.status })),
    ...(state.removed?.hooks ?? []).map((h) => ({ h, status: 'removed' as const })),
  ].map(({ h, status }) => ({ h, status, source: fingerprint(String(h.opened), revisions.get(h.opened) ?? '', h.text, h.evidence ?? '') }));
  const indistinguishable = new Map<string, string>();
  for (const [source, siblings] of Map.groupBy(hooks, (x) => x.source)) {
    if (siblings.length > 1) indistinguishable.set(source, fingerprint(JSON.stringify(siblings.map(({ h }) => h.id).sort())));
  }
  return [
    ...hooks.map(({ h, status, source }) => ({
      status, item: { kind: 'hook' as const, id: h.id, scene: h.opened, text: h.text,
        // 来源完全一样的兄弟只能用原编号区分，放回时若换了号就让旧结果失效。
        hookSource: indistinguishable.has(source) ? fingerprint(source, indistinguishable.get(source)!, h.id) : source },
    })),
    ...state.facts.map((f, i) => ({ status: currentWorld(f) ? 'open' as const : 'removed' as const, item: { kind: 'fact' as const, id: `F${i + 1}`, scene: f.scene, text: f.text } })),
    ...(state.removed?.facts ?? []).map((f) => ({ status: 'removed' as const, item: { kind: 'fact' as const, id: '', scene: f.scene, text: f.text } })),
  ];
}

/** 撤回后场次号、悬念编号和事实位置都可能复用。只展示仍对应当前书稿的结果。 */
export async function readGenreCheck(book: Book, state?: State): Promise<GenreCheck | null> {
  const cached = await loadGenreCache(book);
  if (!cached) return null;
  const current = state ?? await book.state();
  const indexes = new Set(current.scenes.map((s) => s.index));
  const sceneTpl = await loadPrompt(book, 'genre-check');
  const scenes: SceneGenreCheck[] = [];
  for (const s of cached.scenes) {
    if (!indexes.has(s.index)) continue;
    try {
      const text = (await book.sceneText(s.index)).trim();
      if (s.hash === fingerprint(cached.genre, text, sceneTpl)) scenes.push(s);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  const key = (t: ThreadItem) => JSON.stringify([t.kind, t.scene, t.text]);
  const groups = Map.groupBy(threadRecords(current), (r) => key(r.item));
  const checkedGroups = Map.groupBy(cached.threads, key);
  const checkedScenes = new Set(scenes.map((s) => s.index));
  const shown = new Set<string>();
  let stale = cached.scenes.length - scenes.length;
  let moved = false;
  const threads = cached.threads.flatMap((t) => {
    const group = groups.get(key(t)) ?? [];
    const unique = group.length === 1 && checkedGroups.get(key(t))!.length === 1;
    let matches: StoredThread[];
    if (t.kind === 'hook' && t.hookSource) {
      matches = group.filter((r) => r.item.hookSource === t.hookSource);
    } else if (t.kind === 'hook') {
      // 旧报告没有引用指纹；仅当原场正文仍相同、编号也对得上且无同名项时采用。
      matches = unique && checkedScenes.has(t.scene) && group[0]!.item.id === t.id ? group : [];
    } else {
      // 事实编号是数组位置，删去前面的条目以后会移动。
      // 同场同文的重复事实一起删除，只保留一份回收记录。
      if (group.length && group.every((r) => r.status === 'removed')) return [];
      matches = unique ? group : group.filter((r) => r.item.id === t.id);
    }
    const now = matches.length === 1 ? matches[0] : undefined;
    if (now?.status === 'removed') return [];
    if (now?.status !== 'open' || shown.has(now.item.id)) {
      stale++;
      return [];
    }
    shown.add(now.item.id);
    if (now.item.id !== t.id) moved = true;
    return [{ ...t, id: now.item.id }];
  });
  if (!stale && !moved && threads.length === cached.threads.length) return cached;
  return { ...cached, threads, scenes, ...(stale ? { outdated: true } : {}) };
}

/** 一场有没有超出约定：违反的条数（存疑另算）。 */
export const violations = (s: SceneGenreCheck) => s.findings.filter((f) => f.kind === '违反').length;

export interface GenreCheckOptions {
  /** 只查这几场（含两端）；不给就查全书 */
  from?: number;
  to?: number;
  emit?: (e: PipelineEvent) => void;
}

/** 按题材约定检查已经写好的场次、未解决的悬念和全部事实。 */
export async function checkGenre(book: Book, llm: Llm, opts: GenreCheckOptions = {}): Promise<GenreCheck> {
  return book.withWriteLock((locked) => checkGenreLocked(locked, llm, opts));
}

async function checkGenreLocked(book: Book, llm: Llm, opts: GenreCheckOptions): Promise<GenreCheck> {
  const emit = opts.emit ?? (() => {});
  const state = await book.state();
  const language = (await book.config()).language ?? 'zh';
  const en = language === 'en';
  const message = (zh: string, english: string) => diagnostic(zh, english, language);
  if (!state.scenes.length) throw new Error(message('书里还没有任何一场，没有可以检查的', 'Add a scene before checking the genre.'));
  const genre = genreUsed(await ensureGenre(book, llm, state, emit));
  if (!genre) throw new Error(message('还没有题材约定：先写 genre.md，或者在网页右边的“意图与重点”里写', 'Set the genre rules in genre.md or the web editor first.'));

  const from = opts.from ?? state.scenes[0]!.index;
  const to = opts.to ?? state.scenes.at(-1)!.index;
  const inRange = state.scenes.filter((s) => s.index >= from && s.index <= to);
  if (!inRange.length) throw new Error(message(`第 ${from}–${to} 场不存在，这本书是第 ${state.scenes[0]!.index}–${state.scenes.at(-1)!.index} 场`, `No scenes in range ${from}–${to}. This book contains scenes ${state.scenes[0]!.index}–${state.scenes.at(-1)!.index}.`));

  const sceneTpl = await loadPrompt(book, 'genre-check');
  const prev = await loadGenreCache(book);
  const prevByIndex = new Map((prev?.scenes ?? []).map((s) => [s.index, s]));
  const texts = new Map<number, string>();
  const hashes = new Map<number, string>();
  // 每一场的正文只读一次：先留下的和后面沿用的，按同一份正文定
  const hashOf = async (index: number) => {
    if (!hashes.has(index)) {
      const text = (await book.sceneText(index)).trim();
      texts.set(index, text);
      hashes.set(index, fingerprint(genre, text, sceneTpl));
    }
    return hashes.get(index)!;
  };

  // 上次的结果先留着，查到哪一场换哪一场：每查完一场就保存一次，中途停下时还没轮到的不会从文件里消失。
  // 场次：正文和约定都没变、上次也查成了的都留着，不分范围内外（范围以外的本来就只沿用、不重查）。
  // 悬念和事实没有指纹，约定没变才留；等这一次全部查完再整批换掉。partial 到最后一次保存才去掉。
  const kept = prev?.genre === genre ? prev : undefined;
  const result: GenreCheck = {
    version: 1, genre, checkedAt: new Date().toISOString(), scenes: [],
    ...(en ? { language: 'en' } : {}),
    threads: kept?.threads ?? [], threadsChecked: kept?.threadsChecked ?? 0, threadErrors: kept?.threadErrors ?? 0,
    partial: true,
  };
  for (const s of state.scenes) {
    const old = prevByIndex.get(s.index);
    if (old && !old.error && !old.truncated && old.hash === await hashOf(s.index)) result.scenes.push(old);
  }
  result.scenes.sort((a, b) => a.index - b.index);

  emit({ type: 'step', text: message(`按题材约定检查第 ${from}–${to} 场（${inRange.length} 场）：${genre}`,
      `Checking scenes ${from}–${to} against the genre rules. ${genre}`) });
  let reused = 0;
  for (const [n, s] of inRange.entries()) {
    const hash = await hashOf(s.index);
    const old = prevByIndex.get(s.index);
    let r: SceneGenreCheck;
    if (old && !old.error && !old.truncated && old.hash === hash) {
      r = old;                                     // 上面已经留在 result 里了
      reused++;
    } else {
      r = await withDiagnostics(language, () => checkScene(llm, sceneTpl, genre, s.index, texts.get(s.index)!, hash, en), true);
      result.scenes.push(r);
      result.scenes.sort((a, b) => a.index - b.index);
    }
    await save(book, result);
    emit({ type: 'step', text: message(`第 ${s.index} 场（${n + 1}/${inRange.length}）：${describeScene(r)}${r === old ? '（没变，沿用上次的结果）' : ''}`,
      `Scene ${s.index} (${n + 1}/${inRange.length}) — ${describeScene(r, true)}${r === old ? ' (reused)' : ''}`) });
  }

  emit({ type: 'step', text: message('检查未解决的悬念和已经确立的事实',
      'Checking open questions and established facts') });
  const items = threadRecords(state).filter((r) => r.status === 'open').map((r) => r.item);
  const threadTpl = await loadPrompt(book, 'genre-threads');
  // 各批的结果先收在这里，全部查完再换掉 result 里上次的
  const threads: ThreadGenreCheck[] = [];
  let threadsChecked = 0;
  let threadErrors = 0;
  const earlier = [...(kept?.threads ?? [])];
  for (const batch of batches(items, LIMITS.threads, en)) {
    const known = new Map(batch.map((it) => [it.id, it]));
    try {
      const out = await llm.json({
        step: 'genre-threads',
        prompt: fill(threadTpl, { genre, threads: batch.map((it) => line(it, LIMITS.threads, en)).join('\n') }),
        temperature: 0.1,
        maxTokens: 1500,
      }, ThreadSchema);
      for (const x of out.items) {
        const it = known.get(x.id.trim());
        if (!it) continue;                         // 编号对不上的不算
        known.delete(it.id);                       // 同一条只记一次
        threads.push({ ...it, reason: clip(x.reason, en ? 160 : 60) });
      }
    } catch (e) {
      if (!(e instanceof LlmError)) throw e;
      threadErrors++;
      // 这一批没查成：这一批条目上次查出的结果留着，条目本身用现在的（事实的编号会挪）。
      // 一条旧结果只留给一条；编号没变的优先，同场同文的两条事实只能靠编号分
      const pending = new Set(batch);
      for (const sameId of [true, false]) {
        for (const it of pending) {
          const at = earlier.findIndex((t) => sameThread(t, it) && (!sameId || t.id === it.id));
          if (at < 0) continue;
          pending.delete(it);
          threads.push({ ...it, reason: earlier.splice(at, 1)[0]!.reason });
        }
      }
      emit({ type: 'step', text: message(`有一批悬念和事实没查成（${diagnosticText(e.message, 'zh')}）`,
        `One batch of questions and facts could not be checked (${diagnosticText(e.message, 'en')})`) });
    }
    threadsChecked += batch.length;
  }
  result.threads = threads;
  result.threadsChecked = threadsChecked;
  result.threadErrors = threadErrors;
  delete result.partial;
  result.checkedAt = new Date().toISOString();
  await save(book, result);
  emit({ type: 'step', text: message(summarize({ ...result, language: 'zh' }, reused), summarize({ ...result, language: 'en' }, reused)) });
  return result;
}

/** 是不是同一条悬念或事实。不比编号：事实的编号是它在事实表里的位置，会挪。旧报告里的悬念没有来源指纹，认不出来，不算同一条 */
const sameThread = (a: ThreadItem, b: ThreadItem): boolean =>
  a.kind === b.kind && a.scene === b.scene && a.text === b.text && a.hookSource === b.hookSource;

async function checkScene(llm: Llm, tpl: string, genre: string, index: number, text: string, hash: string, en: boolean): Promise<SceneGenreCheck> {
  const result: SceneGenreCheck = { index, hash, findings: [], dropped: 0 };
  const schema = sceneSchema(en);
  const parts = splitAtSentences(text, LIMITS.scene);
  const errors: Record<Language, string[]> = { zh: [], en: [] };
  const seen = new Set<string>();
  for (const [i, scene] of parts.entries()) {
    try {
      const out = await llm.json({
        step: 'genre-check', prompt: fill(tpl, { genre, scene }), temperature: 0.1, maxTokens: 1500,
      }, schema);
      // 每一段只认自己看到的引文，合并时整场去重。
      for (const x of out.items) {
        const span = en && quoteSpan(scene, x.evidence, 0);
        const evidence = span ? scene.slice(span.start, span.end) : x.evidence;
        const found = en ? span && !englishOmittedDenial.test(scene.slice(Math.max(0, span.start - 80), span.start)) : quoteFound(evidence, scene);
        if (!found || seen.has(evidence)) { result.dropped++; continue; }
        seen.add(evidence);
        const kind = x.kind === 'violation' ? '违反' : x.kind === 'uncertain' ? '存疑' : x.kind;
        result.findings.push({ kind, evidence: en ? evidence : clip(evidence, 60), reason: clip(x.reason, en ? 160 : 60) });
      }
    } catch (e) {
      if (!(e instanceof LlmError)) throw e;
      errors.zh.push((parts.length > 1 ? `第 ${i + 1}/${parts.length} 段：` : '') + diagnosticText(e.message, 'zh'));
      errors.en.push((parts.length > 1 ? `Part ${i + 1}/${parts.length} — ` : '') + diagnosticText(e.message, 'en'));
    }
  }
  if (errors.zh.length) {
    const pair = { zh: errors.zh.join('；'), en: errors.en.join(' / ') };
    result.error = en ? pair.en : pair.zh;
    if (pair.en !== pair.zh) result.errorText = pair;
  }
  return result;
}

function line(it: ThreadItem, max: number, en: boolean): string {
  const label = en ? `${it.id} (${it.kind === 'hook' ? 'open question' : 'fact'}, scene ${it.scene}) — `
    : `${it.id}（${it.kind === 'hook' ? '悬念' : '事实'}，第 ${it.scene} 场）：`;
  return label + (label.length + it.text.length + 1 > max ? clip(it.text, max - Math.max(40, label.length + 2)) : it.text);
}

/** 按字数分批，每批不超过 max 字；单条太长的截断后自成一批。 */
function batches<T extends ThreadItem>(items: T[], max: number, en: boolean): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let n = 0;
  for (const it of items) {
    const len = line(it, Infinity, en).length + 1;
    if (cur.length && n + len > max) { out.push(cur); cur = []; n = 0; }
    cur.push(it);
    n += len;
  }
  if (cur.length) out.push(cur);
  return out;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

export function describeScene(r: SceneGenreCheck, en = false): string {
  if (r.error) return en ? `Check failed (${r.errorText?.en ?? r.error})` : `没查成（${r.errorText?.zh ?? r.error}）`;
  const v = violations(r);
  const d = r.findings.length - v;
  if (en) return ([v ? count(v, 'violation') : '', d ? `${d} uncertain` : ''].filter(Boolean).join(', ') || 'No violations found')
    + (r.dropped ? ` (discarded ${count(r.dropped, 'duplicate or unsupported quote')})` : '')
    + (r.truncated ? ' (only the opening was checked)' : '');
  const parts = [v ? `超出约定 ${v} 处` : '', d ? `存疑 ${d} 处` : ''].filter(Boolean);
  // 没计入的也要说：小模型常常转述而不是照抄原句，不说的话，被模型指出问题的一场和干净的一场看起来一模一样
  return (parts.join('，') || '没有超出约定')
    + (r.dropped > 0 ? `（模型另提了 ${r.dropped} 条，引用在正文里找不到或者重复，没有计入）` : '')
    + (r.truncated ? '（正文太长，只查了前面的部分）' : '');
}

/** 一句话的总结，命令行、对话和状态共用。 */
export function summarize(r: GenreCheck, reused = 0): string {
  const bad = r.scenes.filter((s) => violations(s));
  const failed = r.scenes.filter((s) => s.error);
  const clipped = r.scenes.filter((s) => s.truncated);
  const incomplete = r.outdated || r.partial || failed.length || clipped.length;
  const hooks = r.threads.filter((t) => t.kind === 'hook').length;
  const facts = r.threads.filter((t) => t.kind === 'fact').length;
  if (r.language === 'en') return [
    `Genre check across ${count(r.scenes.length, 'scene')}`,
    bad.length ? `Violations in ${bad.length === 1 ? 'scene' : 'scenes'} ${bad.map((s) => s.index).join(', ')}`
      : incomplete ? 'No violations in the sections checked' : 'No scene violations',
    clipped.length ? `Only the opening of ${count(clipped.length, 'scene')} was checked` : '',
    failed.length ? `Could not check ${count(failed.length, 'scene')}` : '',
    `Flagged ${count(hooks, 'open question')} and ${count(facts, 'fact')} out of ${r.threadsChecked} entries`,
    r.threadErrors ? `${r.threadErrors} of the question and fact batches failed` : '',
    reused ? `Reused results for ${count(reused, 'unchanged scene')}` : '',
    r.outdated ? 'The manuscript changed. Run the check again to replace outdated results' : '',
    r.partial ? 'The previous check stopped early. Run it again to resume' : '',
  ].filter(Boolean).join('. ') + '.';
  return [
    `题材检查：查过 ${r.scenes.length} 场，${bad.length ? `${bad.length} 场超出约定（第 ${bad.map((s) => s.index).join('、')} 场）` : incomplete ? '已检查部分未见超出约定' : '没有场次超出约定'}`,
    clipped.length ? clipped.length + ' 场只查了开头，需重新检查' : '',
    failed.length ? `${failed.length} 场没查成` : '',
    `未解决的悬念 ${hooks} 条、事实 ${facts} 条超出约定（共查了 ${r.threadsChecked} 条${r.threadErrors ? `，${r.threadErrors} 批没查成` : ''}）`,
    reused ? `${reused} 场没变，沿用了上次的结果` : '',
    r.outdated ? '书稿改过，已略去失效的结果，请重新检查' : '',
    r.partial ? '上次检查没有查完，再查一次会接着查' : '',
  ].filter(Boolean).join('；') + '。';
}

/** 检查时实际用的题材约定：genre.md 超过上限时只用得上前面一截，存下来、拿来比的都是这一截 */
export const genreUsed = (doc: string): string => clip(doc, LIMITS.genre);

/** 查完以后题材约定改没改过。genre.md 比上限长时也拿截过的比，不然每次都会被当成“改过” */
export const genreChanged = (r: GenreCheck, currentGenre: string): boolean => r.genre !== genreUsed(currentGenre);

/** 详细的文字版：每一场的引用、每一条悬念和事实。 */
export function genreCheckText(r: GenreCheck, currentGenre: string): string {
  const out = [summarize(r)];
  const en = r.language === 'en';
  if (genreChanged(r, currentGenre)) out.push(en ? 'The genre rules have changed. Run the check again.' : '注意：查完以后题材约定改过，这份结果可能过时了，再查一次就好。');
  for (const s of r.scenes) {
    if (!s.findings.length && !s.error && !s.truncated && !(s.dropped > 0)) continue;
    out.push(en ? `\nScene ${s.index} — ${describeScene(s, true)}` : `\n第 ${s.index} 场：${describeScene(s)}`);
    for (const f of s.findings) out.push(`  ${f.kind === '违反' ? '✗' : '?'} “${f.evidence}”${en ? ' — ' : '——'}${f.reason}`);
  }
  const hooks = r.threads.filter((t) => t.kind === 'hook');
  const facts = r.threads.filter((t) => t.kind === 'fact');
  if (hooks.length) {
    out.push(en ? '\nOpen questions that need an explanation within the genre rules' : '\n超出约定的未解决悬念（可以写进当前重点，让后面的场次给它一个符合题材约定的解释）：');
    for (const t of hooks) out.push(en ? `  ${line(t, Infinity, en)} — ${t.reason}` : `  ${t.id}（第 ${t.scene} 场）：${t.text}——${t.reason}`);
  }
  if (facts.length) {
    out.push(en ? '\nFacts outside the genre rules still used in planning and consistency checks' : '\n超出约定的事实（规划和一致性检查还会把它们当成前文）：');
    for (const t of facts) out.push(en ? `  ${line(t, Infinity, en)} — ${t.reason}` : `  第 ${t.scene} 场：${t.text}——${t.reason}`);
  }
  return out.join('\n');
}
