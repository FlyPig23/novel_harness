import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { Book, emptyState, sceneRevision, StateSchema, type SceneMeta, type SceneTarget, type State } from './book.js';
import { LIMITS } from './context.js';
import type { Llm } from './llm.js';
import { applyExtract, extract, relationOptions } from './pipeline.js';
import { matchRemovedHooks, moveRemoved, rebase } from './removed.js';
import { clip, countChars } from './text.js';

export interface ParagraphChange {
  start: number;
  end: number;
  original: string;
  replacement: string;
}

type ManuscriptChange =
  | { kind: 'edit'; paragraph: ParagraphChange }
  | { kind: 'remove' | 'truncate'; expectedLast: SceneTarget };

type RebuildProgress = (index: number, lastIndex: number) => void;

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

function replaceParagraph(raw: string, p: ParagraphChange): string {
  if (!Number.isSafeInteger(p.start) || !Number.isSafeInteger(p.end) || p.start < 0 || p.end <= p.start || p.end > raw.length ||
      typeof p.original !== 'string' || typeof p.replacement !== 'string') {
    fail(400, '请选择一个完整段落，并以文字提交修改。');
  }
  const line = raw.slice(p.start, p.end);
  if (!line.trim() || /[\r\n]/.test(line) || (p.start > 0 && !/[\r\n]/.test(raw[p.start - 1]!)) ||
      (p.end < raw.length && !/[\r\n]/.test(raw[p.end]!))) {
    fail(400, '选择范围必须是一个完整段落。');
  }
  if (line !== p.original) fail(409, '段落原文已变化，请重新打开这一场。');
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
  if (!retained.trim()) fail(400, '这一场只剩这一段正文。要移除整场，请使用“删除本场”。');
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
    if (result.data.scenes.every((scene, j) => isDeepStrictEqual(scene, current.scenes[j]))) {
      return { state: result.data, position: i };
    }
  }
  return { state: emptyState(), position: 0 };
}

/** 超长的一场也要提取到末段。能在段末分开就不拆句，切长行时保留完整的 Unicode 字符。 */
function* extractionChunks(text: string): Generator<string> {
  let start = 0;
  while (text.length - start > LIMITS.scene) {
    const limit = start + LIMITS.scene;
    const newline = text.slice(start, limit).lastIndexOf('\n');
    let end = newline >= 0 ? start + newline + 1 : limit;
    if (end === limit && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
    yield text.slice(start, end);
    start = end;
  }
  yield text.slice(start);
}

async function replayScene(book: Book, llm: Llm, before: State, original: SceneMeta, index: number, raw: string,
    relations: Awaited<ReturnType<typeof relationOptions>>, preserveMeta: boolean): Promise<State> {
  let state = before;
  let meta: SceneMeta | undefined;
  const summaries: string[] = [];
  const removedHook = matchRemovedHooks(before.removed, index);
  for (const chunk of extractionChunks(raw.trim())) {
    const { ex } = await extract(book, llm, state, chunk);
    const { next } = applyExtract(state, ex, chunk, index, original.source, undefined, relations, removedHook);
    meta = next.scenes.pop()!;
    summaries.push(meta.summary);
    state = next;
  }
  // 重放缺快照的前缀时，那里已经发布的场次没有改动；从编辑点起则生成新版本。
  state.scenes.push(preserveMeta ? original : {
    ...meta!, chars: countChars(raw), summary: clip(summaries.join(' '), 160),
    createdAt: original.createdAt, direction: original.direction,
  });
  return state;
}

async function changeManuscript(book: Book, makeLlm: () => Promise<Llm>, target: SceneTarget, change: ManuscriptChange, onRebuild?: RebuildProgress): Promise<void> {
  await book.withWriteLock(async (locked) => {
    const current = await locked.state();
    const pos = current.scenes.findIndex((s) => s.index === target.index);
    if (pos < 0) fail(404, `没有第 ${target.index} 场。`);
    if (sceneRevision(current.scenes[pos]!) !== target.revision) fail(409, '这场正文已变化，请刷新后再试。');
    const last = current.scenes.at(-1)!;
    const scenes = new Map<number, string | null>();
    const history = new Map<number, State | null>();
    if (change.kind === 'edit') {
      const raw = await locked.sceneText(target.index);
      const edited = replaceParagraph(raw, change.paragraph);
      if (edited === raw) return;
      scenes.set(target.index, edited);
    } else {
      if (last.index !== change.expectedLast.index || sceneRevision(last) !== change.expectedLast.revision) {
        fail(409, '书稿结尾已变化，请刷新后重新选择删除范围。');
      }
      const removed = change.kind === 'truncate' ? current.scenes.slice(pos) : [last];
      for (const s of removed) { scenes.set(s.index, null); history.set(s.index, null); }
    }

    const base = await startingState(locked, current, pos);
    // 快照里没有作者后来删掉、放回去的事实和悬念：换成现在的删除记录，场次号按这次改动挪好。
    // 要重新提取的场次，它们的删除记录留着：从同一句原文再提取出来的那一条不收（见 removed.ts 的 removedAgain）
    const gone = change.kind === 'edit' ? current.removed : moveRemoved(current.removed, (scene) => {
      if (change.kind === 'truncate') return scene < target.index ? scene : null;
      if (scene === target.index) return null;
      const at = current.scenes.findIndex((s) => s.index === scene);
      return scene > target.index && at > 0 ? current.scenes[at - 1]!.index : scene;
    });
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
      const text = change.kind === 'edit' && i === pos ? scenes.get(index)! : await locked.sceneText(original.index);
      if (moved) scenes.set(index, text);
      history.set(index, state);
      llm ??= await makeLlm();
      if (relations === undefined) relations = await relationOptions(locked, await locked.config());
      onRebuild?.(index, finalIndex);
      state = await replayScene(locked, llm, state, original, index, text, relations, i < pos);
    }
    await locked.replaceManuscript({ scenes, history, state });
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
