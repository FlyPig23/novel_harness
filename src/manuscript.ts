import { previewEdit, type EditFeedback } from './selection.js';
import { diagnostic, diagnosticText } from './diagnostics.js';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import { restoreViewpoints } from './viewpoint.js';
import { recordParagraphEdit, syncAcceptance } from './acceptance.js';
import { Book, emptyState, sameSceneText, sceneRevision, StateSchema, type SceneMeta, type SceneTarget, type State } from './book.js';
import type { Llm } from './llm.js';
import { resolvesInside } from './manuscript-storage.js';
import { extractSceneState, relationOptions } from './pipeline.js';
import { reanchorRemoved, moveRemoved, rebase, sameHookReextracted } from './removed.js';

export interface ParagraphChange {
  start: number;
  end: number;
  original: string;
  replacement: string;
  focusMs?: number;
}

type ManuscriptChange =
  | { kind: 'edit'; paragraph: ParagraphChange }
  | { kind: 'rebuild' }
  | { kind: 'remove' | 'truncate'; expectedLast: SceneTarget };

type RebuildProgress = (index: number, lastIndex: number) => void;

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

/**
 * 缺失的文件仍能随删除操作移出目录。要重读的正文缺失时，sceneTextOf 用场号提示作者，避免显示本机完整路径。
 */
async function readIfPresent(book: Book, index: number): Promise<string | null> {
  try {
    return await book.sceneText(index);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    return null;
  }
}

async function sceneTextOf(book: Book, index: number): Promise<string> {
  const text = await readIfPresent(book, index);
  if (text === null) {
    fail(409, diagnostic(`第 ${index} 场的正文文件不见了（scenes/${basename(book.scenePath(index))}），这次没有改动任何文件。请先核对原稿。`,
      `Scene ${index} is missing (scenes/${basename(book.scenePath(index))}). Check the original manuscript. No files were changed.`));
  }
  return text;
}

/** A preview uses only local context, without taking a write lock, extracting
 * new facts or placing proposed prose in the manuscript. Save checks again. */
export async function previewParagraph(book: Book, makeLlm: () => Promise<Llm>, target: SceneTarget,
  p: ParagraphChange, from: number, to: number, note: string, feedback?: EditFeedback, careful = false) {
  const { raw, language } = await book.readConsistent(async () => {
    const meta = (await book.state()).scenes.find(s => s.index === target.index);
    if (!meta || sceneRevision(meta) !== target.revision) fail(409,
      diagnostic('这场正文已变化，请重新打开。', 'The scene has changed. Reopen it.'));
    const raw = await sceneTextOf(book, target.index);
    validateParagraph(raw, p);
    return { raw, language: (await book.config()).language ?? 'zh' };
  });
  if (from < 0 || to > p.replacement.length || from >= to || !p.replacement.slice(from, to).trim()) {
    fail(400, diagnostic('请选择要试改的文字。', 'Select some text to edit.'));
  }
  const before = raw.slice(0, p.start);
  const after = raw.slice(p.end);
  const edit = await previewEdit(book, makeLlm, p.replacement, from, to, note, language, {
    before, after, scope: { scene: target.index, revision: target.revision, through: p.start + (p.original === p.replacement ? to : 0) },
  }, feedback, careful);
  const suggestion = p.replacement.slice(0, edit.start) + edit.replacement + p.replacement.slice(edit.end);
  return { suggestion, ...edit };
}

function validateParagraph(raw: string, p: ParagraphChange): void {
  if (!Number.isSafeInteger(p.start) || !Number.isSafeInteger(p.end) || p.start < 0 || p.end <= p.start || p.end > raw.length ||
      typeof p.original !== 'string' || typeof p.replacement !== 'string') {
    fail(400, diagnostic('请选择一个完整段落，并以文字提交修改。', `Select one complete paragraph and submit the replacement as text.`));
  }
  const line = raw.slice(p.start, p.end);
  if (!line.trim() || /[\r\n]/.test(line) || (p.start > 0 && !/[\r\n]/.test(raw[p.start - 1]!)) ||
      (p.end < raw.length && !/[\r\n]/.test(raw[p.end]!))) {
    fail(400, diagnostic('选择范围必须是一个完整段落。', `Select exactly one whole paragraph.`));
  }
  if (line !== p.original) fail(409, diagnostic('段落原文已变化，请重新打开这一场。', `The paragraph changed. Reopen the scene before editing it.`));
}

function replaceParagraph(raw: string, p: ParagraphChange): string {
  validateParagraph(raw, p);
  const before = raw.slice(0, p.start);
  const after = raw.slice(p.end);
  const following = after.match(/^(\r\n|[\r\n])/)?.[0] ?? '';
  const preceding = before.match(/(\r\n|[\r\n])$/)?.[0] ?? '';
  if (p.replacement.trim()) {
    const replacement = p.replacement.replace(/\r\n|[\r\n]/g, following || preceding || '\n');
    return before + replacement + after;
  }
  // 删段落时只拿走一个分隔符，无行尾的末段使用行前的；相邻空白段仍在原处。
  const retained = following ? before + after.slice(following.length) : before.slice(0, before.length - preceding.length);
  if (!retained.trim()) fail(400, diagnostic('这一场只剩这一段正文。要移除整场，请使用“删除本场”。',
    `This is the last paragraph. Use Delete scene to remove the entire scene.`));
  return retained;
}

/** 找到目标之前最近的、仍然属于这份稿子的状态。早期版本的书可能没有撤回快照。 */
async function startingState(book: Book, current: State, position: number) {
  for (let i = position; i >= 0; i--) {
    let data: string;
    try {
      data = await readFile(book.historyPath(current.scenes[i]!.index), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw e;
    }
    let parsed: unknown;
    try { parsed = JSON.parse(data); } catch { continue; }
    const result = StateSchema.safeParse(parsed);
    if (!result.success || result.data.scenes.length !== i) continue;
    result.data.scenes.forEach((scene, j) => syncAcceptance(scene, current.scenes[j]));
    if (result.data.scenes.every((scene, j) => isDeepStrictEqual(scene, current.scenes[j]))) {
      return { state: result.data, position: i };
    }
  }
  return { state: emptyState(), position: 0 };
}

/** pins：固定放进提取提示词的悬念编号（见 changeManuscript） */
async function replayScene(book: Book, llm: Llm, before: State, original: SceneMeta, index: number, raw: string,
    relations: Awaited<ReturnType<typeof relationOptions>>, preserveMeta: boolean, sameText: boolean, pins: string[],
    priorPlan: Pick<SceneMeta, 'plannedHooks' | 'suggestedHooks'>,
    pendingScenes: ReadonlyMap<number, string | null>, rebuild: boolean): Promise<State> {
  const { next, rejected } = await extractSceneState(book, llm, before, raw, index, original.source, relations, undefined, pins, {
    revision: preserveMeta ? sceneRevision(original) : undefined, replay: true, pendingScenes,
  });
  const failed = rejected.find((r) => r.kind === '证据核对');
  if (failed) throw new Error(diagnostic(`第 ${index} 场证据核对失败，保留旧记忆。${diagnosticText(failed.reason, 'zh')}`,
    `Evidence review failed for scene ${index}. The previous records are intact. ${diagnosticText(failed.reason, 'en')}`));
  // 重放缺快照的前缀时，那里已经发布的场次没有改动；从编辑点起则生成新版本。
  const meta = next.scenes.at(-1)!;
  if (preserveMeta) next.scenes[next.scenes.length - 1] = original;
  else {
    meta.createdAt = original.createdAt;
    meta.direction = original.direction;
    if (rebuild && sameText && original.metrics) meta.metrics = original.metrics;
    if (original.turn) meta.turn = original.turn;
    if (sameText && original.performed) meta.performed = original.performed.flatMap((proof) =>
      raw.slice(proof.origin.start, proof.origin.end) === proof.evidence
        ? [{ ...proof, origin: { ...proof.origin, scene: index, revision: sceneRevision(meta) } }] : []);
    Object.assign(meta, priorPlan);
    // 编辑点以后的场次也会换版本，但段落没动时作者对原文的采纳依然有效。
    if (sameText && original.acceptedAt) meta.acceptedAt = original.acceptedAt;
    restoreViewpoints(meta, original, raw);
    if (original.generationMs !== undefined) meta.generationMs = original.generationMs;
    if (original.manualEdits) meta.manualEdits = original.manualEdits;
    if (original.assist) meta.assist = original.assist;
    if (original.keepGroup) meta.keepGroup = original.keepGroup;
  }
  reanchorRemoved(next, { text: raw, index, offset: 0, revision: sceneRevision(next.scenes.at(-1)!) });
  return next;
}

const compress = promisify(gzip);
const decompress = promisify(gunzip);
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
type Stage = (index: number, state: State) => Promise<() => Promise<State>>;

/** 每个快照都包括此前的全部场次。逐个暂存，提交时逐个核对，避免改开头时同时持有整本书的所有版本。 */
async function withHistory(book: Book, work: (stage: Stage) => Promise<void>) {
  let dir: string | undefined;
  try {
    await work(async (index, state) => {
      dir ??= await mkdtemp(join(book.dir, '.nh-rebuild-'));
      const path = join(dir, index + '.json.gz');
      const data = await compress(JSON.stringify(state), { level: 1 });
      const checksum = digest(data);
      await writeFile(path, data, { flag: 'wx', mode: 0o600 });
      return async () => {
        const bytes = await resolvesInside(book.dir, path) ? await readFile(path) : null;
        if (!bytes || digest(bytes) !== checksum) throw new Error(diagnostic('第 ' + index + ' 场的临时快照缺失或已损坏，未采用此次改动。',
          `The temporary snapshot for scene ${index} is missing or damaged. No changes were applied.`));
        return JSON.parse((await decompress(bytes)).toString('utf8')) as State;
      };
    });
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

async function changeManuscript(book: Book, makeLlm: () => Promise<Llm>, target: SceneTarget, change: ManuscriptChange, onRebuild?: RebuildProgress): Promise<void> {
  await book.withWriteLock((locked) => withHistory(locked, async (stage) => {
    const current = await locked.state();
    const pos = current.scenes.findIndex((s) => s.index === target.index);
    if (pos < 0) fail(404, diagnostic(`没有第 ${target.index} 场。`, `Scene ${target.index} does not exist.`));
    if (sceneRevision(current.scenes[pos]!) !== target.revision) fail(409, diagnostic('这场正文已变化，请刷新后再试。',
      `This scene changed. Refresh and try again.`));
    const last = current.scenes.at(-1)!;
    const scenes = new Map<number, string | null>();
    const originals = new Map<number, string | null>();
    const history = new Map<number, null | (() => Promise<State>)>();
    if (change.kind === 'edit') {
      const raw = await sceneTextOf(locked, target.index);
      const edited = replaceParagraph(raw, change.paragraph);
      if (edited === raw) return;
      originals.set(target.index, raw);
      scenes.set(target.index, edited);
    } else if (change.kind !== 'rebuild') {
      if (last.index !== change.expectedLast.index || sceneRevision(last) !== change.expectedLast.revision) {
        fail(409, diagnostic('书稿结尾已变化，请刷新后重新选择删除范围。', `The last scene changed. Refresh and select the range to delete again.`));
      }
      const removed = change.kind === 'truncate' ? current.scenes.slice(pos) : [last];
      for (const s of removed) { scenes.set(s.index, null); history.set(s.index, null); }
      // 删除中间一场时被覆盖的是目标，移除的文件却是最末场。两份原文都要核对。
      for (const s of change.kind === 'remove' ? [current.scenes[pos]!] : removed) {
        originals.set(s.index, await readIfPresent(locked, s.index));
      }
    }

    const base = change.kind === 'rebuild' ? { position: 0, state: emptyState() } : await startingState(locked, current, pos);
    /** 这次改动以后，原来的第 scene 场是第几场；那一场不在了返回 null */
    const moveScene = (scene: number): number | null => {
      if (change.kind === 'edit' || change.kind === 'rebuild') return scene;
      if (change.kind === 'truncate') return scene < target.index ? scene : null;
      if (scene === target.index) return null;
      const at = current.scenes.findIndex((s) => s.index === scene);
      return scene > target.index && at > 0 ? current.scenes[at - 1]!.index : scene;
    };
    // 快照里没有作者后来删掉、放回去的事实和悬念：换成现在的删除记录，场次号按这次改动挪好。
    // 要重新提取的场次，它们的删除记录留着：从同一句原文再提取出来的那一条不收（见 removed.ts 的 removedAgain）
    const gone = change.kind === 'edit' || change.kind === 'rebuild' ? current.removed : moveRemoved(current.removed, moveScene);
    let state = rebase(base.state, gone, current.scenes[base.position]!.index, true);
    const end = change.kind === 'truncate' ? pos : current.scenes.length;
    const keptCount = change.kind === 'remove' ? end - 1 : end;
    const finalIndex = current.scenes[keptCount - 1]?.index ?? 0;
    let llm: Llm | undefined;
    let relations: Awaited<ReturnType<typeof relationOptions>> | undefined;
    for (let i = base.position; i < end; i++) {
      if (change.kind === 'remove' && i === pos) continue;
      const original = current.scenes[i]!;
      const moved = change.kind === 'remove' && i > pos;
      const index = moved ? current.scenes[i - 1]!.index : original.index;
      const text = change.kind === 'edit' && i === pos ? scenes.get(index)! : await sceneTextOf(locked, original.index);
      if (!originals.has(original.index)) originals.set(original.index, text);
      if (moved) scenes.set(index, text);
      history.set(index, await stage(index, state));
      llm ??= await makeLlm();
      if (relations === undefined) relations = await relationOptions(locked, await locked.config());
      onRebuild?.(index, finalIndex);
      // 改动之前在这一场解决的悬念，固定放进这一场的提取提示词（和写作时规划的 advanceHooks 一样）：
      // 未解决的悬念多到悬念段放不下以后，只靠检索常常找不回来，模型看不到就标不成已解决，重建完它悄悄变回未解决。
      // 按“埋下的场次 + 文字或依据”认，不按编号：重建以后编号可能重新发过。解决没解决仍由模型按正文判断
      const answered = current.hooks.filter((h) => (h.status === 'resolved' && h.resolved === original.index)
        || h.events?.some((e) => e.origin.scene === original.index) || original.plannedHooks?.includes(h.id))
        .map((h) => ({ ...h, opened: moveScene(h.opened) }));
      const pins = state.hooks
        .filter((h) => answered.some((r) => r.opened === h.opened && sameHookReextracted(r, h)))
        .map((h) => h.id);
      // 轮换建议只用于下一次排队，不给本场提取额外的暗示。旧编号若已换给别的线索就不能直接沿用。
      const priorPlan: Pick<SceneMeta, 'plannedHooks' | 'suggestedHooks'> = {};
      for (const field of ['plannedHooks', 'suggestedHooks'] as const) {
        const ids = original[field];
        if (!ids?.length) continue;
        const old = current.hooks.filter((h) => ids.includes(h.id));
        const kept = state.hooks.filter((h) => old.some((r) => moveScene(r.opened) === h.opened && sameHookReextracted(r, h)));
        if (kept.length) priorPlan[field] = kept.map((h) => h.id);
      }
      state = await replayScene(locked, llm, state, original, index, text, relations, i < pos,
        (i !== pos || change.kind === 'rebuild') && sameSceneText(original, text), pins, priorPlan, scenes, change.kind === 'rebuild');
      if (change.kind === 'edit' && i === pos) {
        const { original: prior, replacement, focusMs } = change.paragraph;
        recordParagraphEdit(state.scenes.at(-1)!, prior, replacement, focusMs);
      }
    }
    // 写锁拦不住外部编辑器。改动前文也要重读后面的场次，发布前确认引文仍然有效。
    if (!isDeepStrictEqual(current, await locked.state())) fail(409, diagnostic('重建期间书的状态发生了变化，未覆盖已有记忆。',
      `The book changed during the rebuild. The previous records are intact.`));
    for (const [index, original] of originals) {
      if (await readIfPresent(locked, index) !== original) fail(409, diagnostic(`重建期间第 ${index} 场的原文发生了变化，未覆盖已有记忆。`,
        `Scene ${index} changed during the rebuild. The previous records are intact.`));
    }
    await locked.replaceManuscript({ scenes, history, state });
  }));
}

/** 只替换记忆和撤回快照。正文文件不参与写入，完整验证以后才通过改稿事务发布。 */
export function rebuildMemory(book: Book, makeLlm: () => Promise<Llm>, onRebuild?: RebuildProgress): Promise<number> {
  return book.withWriteLock(async (locked) => {
    const { scenes } = await locked.state();
    const first = scenes[0];
    if (!first) return 0;
    await locked.assertControlDocsReadable();
    const target = { index: first.index, revision: sceneRevision(first) };
    await changeManuscript(locked, makeLlm, target, { kind: 'rebuild' }, onRebuild);
    return scenes.length;
  });
}

export function editParagraph(book: Book, makeLlm: () => Promise<Llm>, target: SceneTarget, change: ParagraphChange, onRebuild?: RebuildProgress): Promise<void> {
  return changeManuscript(book, makeLlm, target, { kind: 'edit', paragraph: change }, onRebuild);
}

export function truncateScenes(book: Book, makeLlm: () => Promise<Llm>, target: SceneTarget, expectedLast: SceneTarget, onRebuild?: RebuildProgress): Promise<void> {
  return changeManuscript(book, makeLlm, target, { kind: 'truncate', expectedLast }, onRebuild);
}

export function removeScene(book: Book, makeLlm: () => Promise<Llm>, target: SceneTarget, expectedLast: SceneTarget, onRebuild?: RebuildProgress): Promise<void> {
  return changeManuscript(book, makeLlm, target, { kind: 'remove', expectedLast }, onRebuild);
}
