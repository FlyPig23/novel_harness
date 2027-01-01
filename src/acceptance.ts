import { diagnostic } from './diagnostics.js';
import type { SceneMeta, SceneTarget, State } from './book.js';

/** 采纳是作者对某一版正文的选择。它可以晚于已保存的历史快照。 */
export function syncAcceptance(snapshot: SceneMeta, current?: SceneMeta): void {
  if (!current || snapshot.index !== current.index || (snapshot.revision ?? snapshot.createdAt) !== (current.revision ?? current.createdAt)) return;
  // These annotations, like acceptance, may be newer than the undo snapshot.
  if (current.knowledgeChecks) snapshot.knowledgeChecks = structuredClone(current.knowledgeChecks);
  else delete snapshot.knowledgeChecks;
  if (current.acceptedAt) snapshot.acceptedAt = current.acceptedAt;
  else delete snapshot.acceptedAt;
}

export function markAcceptance(state: State, target: SceneTarget, previous: string | null, accept: boolean): State {
  const scene = state.scenes.find((s) => s.index === target.index);
  if (!scene || (scene.revision ?? scene.createdAt) !== target.revision || (scene.acceptedAt ?? null) !== previous) {
    throw Object.assign(new Error(diagnostic('正文或采纳状态已变化，请重新打开本场。',
      `The scene or its acceptance status changed. Reopen the scene.`)), { status: 409 });
  }
  if (scene.source !== 'generated') throw Object.assign(new Error(diagnostic('只能标记由写作、润色或扩写生成的场次。',
    `Only generated, polished or expanded scenes can be marked as accepted.`)), { status: 400 });
  if (accept) scene.acceptedAt ??= new Date().toISOString();
  else delete scene.acceptedAt;
  return state;
}

/** 每次提交按去掉共同前后缀后较长的一侧计数，按码点计。两处同时改，计入它们之间的文字。 */
export function recordParagraphEdit(scene: SceneMeta, original: string, replacement: string, focusMs?: number) {
  if (scene.source !== 'generated' || original === replacement) return;
  const a = Array.from(original);
  const b = Array.from(replacement);
  let left = 0;
  let right = 0;
  const limit = Math.min(a.length, b.length);
  while (left < limit && a[left] === b[left]) left++;
  while (left + right < limit && a[a.length - 1 - right] === b[b.length - 1 - right]) right++;
  const previous = scene.manualEdits?.timing;
  const timing = focusMs === undefined ? previous
    : { count: (previous?.count ?? 0) + 1, ms: (previous?.ms ?? 0) + focusMs };
  scene.manualEdits = {
    count: (scene.manualEdits?.count ?? 0) + 1,
    touched: (scene.manualEdits?.touched ?? 0) + Math.max(a.length, b.length) - left - right,
    ...(timing ? { timing } : {}),
  };
}

export function acceptanceStats(scenes: SceneMeta[]) {
  let accepted = 0;
  let retained = 0;
  let generated = 0;
  let measuredMs = 0;
  let measured = 0;
  let revisions = 0;
  let touched = 0;
  let timedEdits = 0;
  let editMs = 0;
  for (const [pos, s] of scenes.entries()) {
    if (s.source !== 'generated') continue;
    generated++;
    if (s.generationMs !== undefined) {
      measuredMs += s.generationMs;
      measured++;
    }
    revisions += s.manualEdits?.count ?? 0;
    touched += s.manualEdits?.touched ?? 0;
    timedEdits += s.manualEdits?.timing?.count ?? 0;
    editMs += s.manualEdits?.timing?.ms ?? 0;
    if (!s.acceptedAt) continue;
    accepted++;
    if (pos + 5 < scenes.length) retained++;
  }
  return { generated, accepted, retained, measured, measuredMs, revisions, touched, ...(timedEdits ? { timedEdits, editMs } : {}) };
}
