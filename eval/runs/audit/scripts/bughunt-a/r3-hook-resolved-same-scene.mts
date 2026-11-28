/**
 * R3：applyExtract 先加新悬念、再处理 resolvedHooks，
 * 模型在 resolvedHooks 里写了一个还不存在的编号（正好是下一个要发的编号）时，刚记下的新悬念当场被标成已解决。
 */
import { applyExtract, type Extract } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import type { State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { clean } from './lib.mts';

const state: State = {
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到照片。', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '冷静', status: '', firstScene: 1, lastScene: 1 }],
  hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
  facts: [], relations: [], nextHookId: 2,
};
const ex: Extract = {
  summary: '林晚翻出林晓的旧日记。',
  characters: [],
  newHooks: [{ text: '日记第一页那行字是谁写的', evidence: '这行字究竟是何时写下的？又是谁写上去的？' }],
  resolvedHooks: ['H2'],            // 提示词里只有 H1；H2 是模型编的
  facts: [], relations: [],
};
const { next, rejected } = applyExtract(state, ex, clean, 2, 'generated');
console.log('hooks：', next.hooks);
console.log('rejected：', rejected);
