import type { SceneMeta, SceneTarget, State } from './book.js';

/** 采纳是作者对某一版正文的选择。它可以晚于已保存的历史快照。 */
export function syncAcceptance(snapshot: SceneMeta, current?: SceneMeta): void {
  if (!current || snapshot.index !== current.index || (snapshot.revision ?? snapshot.createdAt) !== (current.revision ?? current.createdAt)) return;
  if (current.acceptedAt) snapshot.acceptedAt = current.acceptedAt;
  else delete snapshot.acceptedAt;
}

export function markAcceptance(state: State, target: SceneTarget, previous: string | null, accept: boolean): State {
  const scene = state.scenes.find((s) => s.index === target.index);
  if (!scene || (scene.revision ?? scene.createdAt) !== target.revision || (scene.acceptedAt ?? null) !== previous) {
    throw Object.assign(new Error('正文或采纳状态已变化，请重新打开本场。'), { status: 409 });
  }
  if (scene.source !== 'generated') throw Object.assign(new Error('只能标记由写作、润色或扩写生成的场次。'), { status: 400 });
  if (accept) scene.acceptedAt ??= new Date().toISOString();
  else delete scene.acceptedAt;
  return state;
}

export function acceptanceStats(scenes: SceneMeta[]) {
  let accepted = 0;
  let retained = 0;
  let generated = 0;
  let measuredMs = 0;
  for (const [pos, s] of scenes.entries()) {
    if (s.source !== 'generated') continue;
    generated++;
    measuredMs += s.metrics?.generationMs ?? 0;
    if (!s.acceptedAt) continue;
    accepted++;
    if (pos + 5 < scenes.length) retained++;
  }
  return { generated, accepted, retained, measuredMs };
}
