/**
 * 作者删掉的事实和悬念。全部是纯函数，不读写文件，不调用模型。
 *
 * 为什么要有：提取会把正文里写错的东西（“两石≈120斤”）记成事实，之后规划、写作和一致性检查都把它当前文，
 * 一致性检查还会拿它去要求新的场次。作者得能把记错的拿掉。
 *
 * 为什么删掉的要留一份（state.removed），不是从列表里拿掉就完了：
 * - 撤回最后一场、改稿以后重新整理资料，都是从 history/ 里的旧状态出发的，旧状态里还有这一条，不管它就自己回来了；
 * - 改稿会把后面的场次重新提取一遍，正文没变，模型多半又提取出同一条；
 * - 删错了要能放回去。
 *
 * 一条事实按“第几场 + 文字”认，一条悬念按“第几场埋下 + 文字”认：
 * 事实没有编号；悬念的编号在撤回、改稿以后可能换给别的悬念，不能只凭编号认。
 */
import { diagnostic } from './diagnostics.js';
import { completedAnswer, hookQuestions, refreshHook } from './threads.js';
import { checkFact, locate, modality, type Source } from './world.js';
import type { Fact, Hook, Origin, State } from './book.js';
import { longestCopy, ngrams, normalize } from './text.js';

export type Removed = NonNullable<State['removed']>;
export interface FactRef { scene: number; text: string; holder?: string | null; perspective?: string | null }
/** id 是页面上看到的编号，用来确认页面不是旧的 */
export interface HookRef { id: string; opened: number; text: string; evidence?: string | null }

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

const sameFact = (a: Fact, b: Fact) => a.scene === b.scene && a.text === b.text && a.kind === b.kind && a.holder === b.holder;

/** 旧页面只传场号和文字。同文的条目属于不同人物时，要求用户先选择，不能一并删除。 */
function factAt(items: Fact[], ref: FactRef) {
  const view = ref.perspective !== undefined ? ref.perspective : ('kind' in ref && ref.kind !== 'fact' ? ref.kind : undefined);
  const matches = items.filter((f) => f.scene === ref.scene && f.text === ref.text
    && (ref.holder === undefined || (f.holder ?? null) === ref.holder)
    && (view === undefined || (f.kind ?? null) === view));
  if (matches.some((f) => !sameFact(matches[0]!, f))) fail(409, diagnostic('同一场有不同人物的同名记录，请在网页里选择具体一条。',
    `Several characters have records with the same text in this scene. Choose one in the editor.`));
  return matches[0];
}
const sameHook = (a: Omit<HookRef, 'id'>, b: Omit<HookRef, 'id'>) => a.opened === b.opened && a.text === b.text;
const hookNumber = (id: string) => Number(/^H(\d+)$/.exec(id)?.[1] ?? Infinity);

/** 没有删着的东西时不留空的 removed：没删过的书，state.json 和以前一模一样 */
function withRemoved(state: State, removed: Removed): State {
  const { removed: _old, ...rest } = state;
  return removed.facts.length || removed.hooks.length ? { ...rest, removed } : rest;
}

/** 事实按场次排：放到同一场和更早场次的事实后面 */
function insertFact(facts: Fact[], f: Fact): Fact[] {
  let at = facts.length;
  while (at > 0 && facts[at - 1]!.scene > f.scene) at--;
  return [...facts.slice(0, at), f, ...facts.slice(at)];
}

/** 悬念按编号排 */
function insertHook(hooks: Hook[], h: Hook): Hook[] {
  const n = hookNumber(h.id);
  let at = hooks.length;
  while (at > 0 && hookNumber(hooks[at - 1]!.id) > n) at--;
  return [...hooks.slice(0, at), h, ...hooks.slice(at)];
}

/** 删掉一条事实。文字一样、同一场的重复条目一起删，只留一份记录。 */
export function removeFact(state: State, ref: FactRef): State {
  const hit = factAt(state.facts, ref);
  if (!hit) fail(409, diagnostic('这条事实已经不在了，页面可能是旧的。', `This fact has been removed. Refresh the book.`));
  const removed = state.removed ?? { facts: [], hooks: [] };
  return withRemoved({ ...state, facts: state.facts.filter((f) => !sameFact(f, hit)) }, {
    facts: [...removed.facts.filter((f) => !sameFact(f, hit)), hit], hooks: removed.hooks,
  });
}

/** 删掉一条悬念，未解决的和已解决的都可以删。 */
export function removeHook(state: State, ref: HookRef): State {
  const hit = state.hooks.find((h) => h.id === ref.id && sameHook(h, ref)
    && (ref.evidence === undefined || (h.evidence ?? null) === ref.evidence));
  if (!hit) fail(409, diagnostic(`悬念 ${ref.id} 已经不在或者变了，页面可能是旧的。`, `Thread ${ref.id} changed or was removed. Refresh the book.`));
  const removed = state.removed ?? { facts: [], hooks: [] };
  return withRemoved({ ...state, hooks: state.hooks.filter((h) => h !== hit) }, {
    facts: removed.facts, hooks: [...removed.hooks, hit],
  });
}

/** 把删掉的事实放回去：排在它那一场的事实末尾（原来在这一场里排第几没有记）。 */
export function putBackFact(state: State, ref: FactRef): State {
  const removed = state.removed ?? { facts: [], hooks: [] };
  const hit = factAt(removed.facts, ref);
  if (!hit) fail(409, diagnostic('删掉的记录里没有这条事实，页面可能是旧的。', `This fact is no longer in the removed records. Refresh the book.`));
  return withRemoved({ ...state, facts: insertFact(state.facts, hit) }, {
    facts: removed.facts.filter((f) => f !== hit), hooks: removed.hooks,
  });
}

/**
 * 把一条删掉过的悬念放进悬念表。原来的编号被别的悬念用了，或者还没发到这个号（撤回、改稿以后编号会重新发），
 * 就给它一个新编号：编号不能重复，也不能和以后要发的号撞上。
 */
function reinsertHook(hooks: Hook[], nextHookId: number, h: Hook): { hooks: Hook[]; nextHookId: number; id: string } {
  const taken = hooks.some((x) => x.id === h.id) || hookNumber(h.id) >= nextHookId;
  const hook = taken ? { ...h, id: `H${nextHookId}` } : h;
  return { hooks: insertHook(hooks, hook), nextHookId: taken ? nextHookId + 1 : nextHookId, id: hook.id };
}

/** 把删掉的悬念放回去。返回它现在的编号（可能和删掉时不一样，见 reinsertHook）。 */
export function putBackHook(state: State, ref: HookRef): { state: State; id: string } {
  const removed = state.removed ?? { facts: [], hooks: [] };
  const candidates = removed.hooks.filter((h) => h.id === ref.id && sameHook(h, ref)
    && (ref.evidence === undefined || (h.evidence ?? null) === ref.evidence));
  if (ref.evidence === undefined && new Set(candidates.map((h) => h.evidence)).size > 1) {
    fail(409, diagnostic(`删掉的记录里有多条同名的 ${ref.id}，请从列表选择对应的原文依据。`,
      `Several removed records share ID ${ref.id}. Choose the matching quote in the list.`));
  }
  const hit = candidates[0];
  if (!hit) fail(409, diagnostic(`删掉的记录里没有悬念 ${ref.id}，页面可能是旧的。`,
    `Thread ${ref.id} is no longer in the removed records. Refresh the book.`));
  const { id, ...put } = reinsertHook(state.hooks, state.nextHookId, hit);
  const next = withRemoved({ ...state, ...put }, { facts: removed.facts, hooks: removed.hooks.filter((h) => h !== hit) });
  return { state: next, id };
}

/**
 * 场次号变了（删掉中间一场，后面的往前挪）或者场次没了（撤回、删到书末）以后，删除记录跟着改。
 * move 返回新的场次号，null 表示这一场没有了：那一场的事实和悬念的记录一起丢掉；
 * 悬念是在没了的那一场解决的，改回未解决。
 */
function moveChanges(h: Hook, move: (scene: number) => number | null): Hook {
  const { resolved: was, ...open } = h;
  const resolved = was === undefined ? null : move(was);
  const hook: Hook = resolved === null ? { ...open, status: 'open' } : { ...open, resolved };
  if (h.events?.length) {
    hook.events = h.events.flatMap((e) => {
      const scene = move(e.origin.scene);
      return scene === null ? [] : [{ ...e, origin: { ...e.origin, scene } }];
    });
    refreshHook(hook);
    if (!hook.events.length) delete hook.events;
  }
  return hook;
}

function moveFact(f: Fact, move: (scene: number) => number | null): Fact {
  if (!f.until) return f;
  const scene = move(f.until.scene);
  const { until, ...rest } = f;
  return scene === null ? rest : { ...f, until: { ...until, scene } };
}

export function moveRemoved(removed: Removed | undefined, move: (scene: number) => number | null): Removed {
  const facts: Fact[] = [];
  const hooks: Hook[] = [];
  for (const f of removed?.facts ?? []) {
    const scene = move(f.scene);
    if (scene !== null) facts.push({ ...moveFact(f, move), scene, ...(f.origin ? { origin: { ...f.origin, scene } } : {}) });
  }
  for (const h of removed?.hooks ?? []) {
    const opened = move(h.opened);
    if (opened === null) continue;
    hooks.push({ ...moveChanges(h, move), opened, ...(h.origin ? { origin: { ...h.origin, scene: opened } } : {}) });
  }
  return { facts, hooks };
}

/** 改稿不把删着的记录交给模型。对照新稿重新定位出处；答案原句消失就不能再恢复为已解。 */
export function reanchorRemoved(state: State, source: Source): void {
  const removed = state.removed;
  if (!removed) return;
  const locateAgain = (origin: Origin, evidence: string) => {
    if (origin.scene !== source.index) return origin;
    if (source.text.slice(origin.start, origin.end) === evidence) return { ...origin, revision: source.revision };
    return locate(source, evidence)?.origin;
  };
  for (const fact of removed.facts) {
    if (fact.origin && fact.evidence && fact.scene === source.index) {
      fact.origin = locateAgain(fact.origin, fact.evidence);
      const checked = fact.origin && checkFact(state, source, { ...fact, evidence: fact.evidence }, []);
      if (!checked || checked.kind !== (fact.kind ?? 'world')) fact.kind = 'uncertain';
    }
    if (fact.until?.scene === source.index) {
      const until = locateAgain(fact.until, fact.until.evidence);
      if (until && modality(source, until, fact.until.evidence) === 'world') fact.until = { ...fact.until, ...until };
      else delete fact.until;
    }
  }
  for (const h of removed.hooks) {
    if (h.origin && h.evidence) h.origin = locateAgain(h.origin, h.evidence);
    if (!h.events?.length) continue;
    h.events = h.events.flatMap((event) => {
      if (event.origin.scene !== source.index) return [event];
      const origin = locateAgain(event.origin, event.evidence);
      if (!origin) return [];
      const next = { ...event, origin };
      if (event.kind === 'answer' && !completedAnswer(hookQuestions(h)[event.part - 1] ?? h.text, event.text, next, source)) return [];
      if (event.kind === 'retract' && modality(source, origin, event.evidence) !== 'world') return [];
      return [next];
    });
    refreshHook(h);
    if (!h.events.length) delete h.events;
  }
}

/**
 * 从旧状态（history/ 里的快照）出发时用。快照是当时的样子，作者之后删掉、放回去的都不在里面：
 * 现在删着的不让它回来，快照里删着、后来放回去了的放回来。
 *
 * cut：从第几场起要撤回或重新整理。这之前记下的条目按上面处理。
 * 从这一场起的条目本来就不在快照里；它们的删除记录撤回时不留（那一场没有了），
 * 改稿重新提取时留着（keepLater）：重新提取出同一条时，靠它认出来（见 removedAgain）。
 * keepLater 时，这之前的删除记录也原样留着，“第 cut 场以后解决”的悬念不改回未解决：
 * 调用的地方要保证解决它的那一场还在：那一场删掉了、挪了号的，先用 moveRemoved 改好再传进来；
 * 那一场要整场重写的，先用 reopenRemoved。
 */
export function rebase(snapshot: State, removed: Removed | undefined, cut: number, keepLater = false): State {
  const resolvedLater = (h: Hook) => h.resolved !== undefined && h.resolved >= cut;
  if (!snapshot.removed && !removed && !snapshot.hooks.some((h) => resolvedLater(h) || h.events?.some((e) => e.origin.scene >= cut))
    && !snapshot.facts.some((f) => f.until && f.until.scene >= cut)) return snapshot;
  // 旧版可能已把未来的解决场次写进快照的活动表，即使现在已经没有删除记录。
  const active = snapshot.hooks.map((h) => moveChanges(h, (n) => n < cut ? n : null));
  const now = removed ?? { facts: [], hooks: [] };
  // 快照里第 cut 场之前的全部条目：没删的，加上当时删着的。
  // 快照的删除记录里也可能有第 cut 场以后的（上一次改稿留下来比对用的），那些不属于这份快照
  // 现在删着的、第 cut 场之前记下的。撤回时，记录里写着“第 cut 场以后解决”的悬念改回未解决（那一场没有了）。
  // 改稿时（keepLater）不改：解决它的那一场还在，只是要重新提取；删着的悬念不在悬念表里，模型看不到，
  // 改回未解决就再也标不回去，放回去会多出一条其实早就交代过的待解悬念。
  // 那一场真的删掉了、挪了号的，改稿在调用之前已经按场次改好（见 manuscript.ts 的 moveScene）
  const beforeCut = (s: number) => s < cut ? s : null;
  const gone = keepLater
    ? { facts: now.facts.filter((f) => f.scene < cut), hooks: now.hooks.filter((h) => h.opened < cut) }
    : moveRemoved(now, beforeCut);
  const historical = moveRemoved(snapshot.removed, beforeCut);
  let facts = snapshot.facts.map((f) => moveFact(f, beforeCut));
  for (const f of historical.facts) facts = insertFact(facts, f);

  // 一条删除记录只对应一个旧悬念。同场同文的两条可以引用不同原句，重排后编号也可能换过。
  const available = [...historical.hooks, ...active];
  const hidden = new Set<Hook>();
  for (const removedHook of gone.hooks) {
    const candidates = available.filter((h) => !hidden.has(h) && sameHook(h, removedHook));
    const sameEvidence = candidates.filter((h) => h.evidence === removedHook.evidence);
    const hit = sameEvidence.find((h) => h.id === removedHook.id) ?? sameEvidence[0]
      ?? candidates.find((h) => h.id === removedHook.id && (!h.evidence || !removedHook.evidence));
    if (hit) hidden.add(hit);
  }
  let all = { hooks: active.filter((h) => !hidden.has(h)), nextHookId: snapshot.nextHookId };
  for (const h of historical.hooks) if (!hidden.has(h)) all = reinsertHook(all.hooks, all.nextHookId, h);
  const later: Removed = keepLater
    ? { facts: now.facts.filter((f) => f.scene >= cut), hooks: now.hooks.filter((h) => h.opened >= cut) }
    : { facts: [], hooks: [] };
  return withRemoved({
    ...snapshot,
    facts: facts.filter((f) => !gone.facts.some((g) => sameFact(f, g))),
    hooks: all.hooks,
    nextHookId: all.nextHookId,
  }, { facts: [...gone.facts, ...later.facts], hooks: [...gone.hooks, ...later.hooks] });
}

/**
 * 重写第 cut 场之前，删除记录先过一遍这里再交给 rebase：记着“在第 cut 场或以后解决”的悬念改回未解决，别的原样留着。
 * rebase 在 keepLater 时不动解决状态，那是给改稿用的：解决它的那一场还在，只是重新提取。
 * 重写不一样：旧的那一场整场不要了，新稿里有没有交代，没有人判断过（删着的悬念不在悬念表里，模型看不到），
 * 留着“已解决”，放回去就是一条指着新稿、其实没人核对过的记录。
 */
export function reopenRemoved(removed: Removed | undefined, cut: number): Removed | undefined {
  if (!removed || (!removed.hooks.some((h) => (h.resolved !== undefined && h.resolved >= cut)
    || h.events?.some((e) => e.origin.scene >= cut)) && !removed.facts.some((f) => f.until && f.until.scene >= cut))) return removed;
  const keep = (scene: number) => scene < cut ? scene : null;
  return { facts: removed.facts.map((f) => moveFact(f, keep)), hooks: removed.hooks.map((h) => moveChanges(h, keep)) };
}

export type Found = { kind: 'fact'; item: Fact } | { kind: 'hook'; item: Hook };

/**
 * 在对话里指一条事实或悬念。事实没有编号，只能靠文字：
 * - 写悬念编号（H3）：只找这个编号的悬念；
 * - 写文字：整条一样的优先，没有再找带这几个字的（标点和空格不算）。
 * 同一场里文字一样的重复事实只算一条：删的时候本来就一起删。
 */
export function findRecords(records: { facts: Fact[]; hooks: Hook[] }, query: string): Found[] {
  const hooks = records.hooks.map((item): Found => ({ kind: 'hook', item }));
  const id = /^H\d+$/i.test(query.trim()) ? query.trim().toUpperCase() : null;
  if (id) return records.hooks.filter((h) => h.id === id).map((item): Found => ({ kind: 'hook', item }));
  const searchKey = (s: string) => normalize(s).toLowerCase();
  const q = searchKey(query);
  if (!q) return [];
  const facts = records.facts.filter((f, i, list) => list.findIndex((x) => sameFact(x, f)) === i).map((item): Found => ({ kind: 'fact', item }));
  const all = [...facts, ...hooks];
  const exact = all.filter((x) => searchKey(x.item.text) === q);
  return exact.length ? exact : all.filter((x) => searchKey(x.item.text).includes(q));
}

/** 两句话说的像不像同一件事：短的那句有一半以上的两字片段在另一句里 */
function alike(a: string, b: string): boolean {
  const x = new Set(ngrams(a, 2));
  const y = new Set(ngrams(b, 2));
  const small = Math.min(x.size, y.size);
  if (!small) return false;
  let hit = 0;
  for (const g of x) if (y.has(g)) hit++;
  return hit / small >= 0.5;
}

/** 两条依据是不是出自同一句原文：有 6 个字以上连着相同（依据本身不到 6 个字的，整条相同） */
function samePassage(a: string, b: string): boolean {
  const short = Math.min(normalize(a).length, normalize(b).length);
  return short >= 4 && longestCopy(a, b).length >= Math.min(6, short);
}

/**
 * 改稿重建时，重新提取出来的悬念 now 是不是改稿前的那一条 was（两条埋在同一场，由调用的地方先对好）。
 * 和 removedAgain 一样不能只认一字不差的，但认得比它宽：文字或依据一样、依据出自同一句原文、说法相近，有一样就算。
 * 这里认出来只是把它固定放进提取提示词，解决没解决仍由模型按正文判断：认错了多放一条；
 * 认不出来，原来解决了的悬念重建以后就可能变回未解决。
 */
export function sameHookReextracted(was: { text: string; evidence?: string }, now: { text: string; evidence?: string }): boolean {
  if (normalize(was.text) === normalize(now.text)) return true;
  if (was.evidence && now.evidence && (was.evidence === now.evidence || samePassage(was.evidence, now.evidence))) return true;
  return alike(was.text, now.text);
}

/**
 * 改稿以后重新提取一场时，提取出来的这一条是不是作者在这一场删掉过的。
 *
 * 不能只认一字不差的：真模型对同一场提取两次，说的是同一件事，字句却几乎每次都不一样
 * （同一场提取 4 次，第 1 次的 3 条事实在后 3 次里一字不差再出现的只有 0–1 条）。认的办法：
 * - 去掉标点以后一字不差；或者
 * - 依据出自同一句原文，而且说法相近（见 samePassage、alike）。
 * 依据不是同一句原文的不算：别处再写到类似的事，是新的事实。
 * 这一场的正文改过、删掉的那条的依据已经不在正文里了，也不算：那句原文没有了，重新提取出来的按新的收。
 *
 * 会错的方向是有意选的：模型上次把这句原文读错了、这次读对了，读对的那条也会被当成删掉过的而不收。
 * 少记一条事实只是提示词里少一行；删掉的错事实自己回来，一致性检查会拿它去要求新的场次。
 */
export function removedAgain(
  removed: Removed | undefined, kind: 'fact' | 'hook', scene: number, claim: { text: string; evidence: string; holder?: string; kind?: string }, sceneText: string,
): boolean {
  if (!removed) return false;
  const items: { text: string; evidence?: string }[] = kind === 'fact'
    ? removed.facts.filter((f) => f.scene === scene
      && (!f.holder || !claim.holder || f.holder === claim.holder)
      && (!f.kind || !claim.kind || f.kind === 'uncertain' || f.kind === claim.kind))
    : removed.hooks.filter((h) => h.opened === scene);
  return items.some((it) => matchesClaim(kind, it, claim, sceneText));
}

type Claim = { text: string; evidence: string };
function matchesClaim(kind: 'fact' | 'hook', item: { text: string; evidence?: string }, claim: Claim, sceneText: string): boolean {
  const text = normalize(claim.text);
  if (!text) return false;
  const sameText = text === normalize(item.text);
  if (sameText && (kind === 'fact' || !item.evidence || normalize(item.evidence) === normalize(claim.evidence))) return true;
  // 改稿前的依据仍须在这一段正文里；同名却引用不同原句的伏笔可以各自保留。
  if (!item.evidence || !normalize(sceneText).includes(normalize(item.evidence))) return false;
  return samePassage(item.evidence, claim.evidence) && (sameText || alike(item.text, claim.text));
}

/** 一场可能分块重放；每条删掉的悬念在整个场次中只抵消一条提取结果。 */
export function matchRemovedHooks(removed: Removed | undefined, index: number) {
  const pending = removed?.hooks.filter((h) => h.opened === index) ?? [];
  return (claim: Claim, sceneText: string): boolean => {
    const at = pending.findIndex((h) => matchesClaim('hook', h, claim, sceneText));
    if (at < 0) return false;
    pending.splice(at, 1);
    return true;
  };
}
