import { applyExtract } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
const state: any = {
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: 20, summary: '林晚收到照片。', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '', status: '', firstScene: 1, lastScene: 1 }],
  hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
  facts: [], relations: [], nextHookId: 2,
};
const scene = '林晚打开抽屉，看见一把生锈的钥匙。她不知道这把钥匙能打开哪扇门。';
const ex: any = {
  summary: '林晚发现一把钥匙。', characters: [],
  newHooks: [{ text: '钥匙能打开哪扇门', evidence: '她不知道这把钥匙能打开哪扇门' }],
  resolvedHooks: ['H2'], facts: [], relations: [],
};
const { next, rejected } = applyExtract(state, ex, scene, 2, 'generated');
console.log(JSON.stringify(next.hooks), JSON.stringify(rejected), next.nextHookId);
// control: H3 (not existing) is rejected
const r2 = applyExtract(state, { ...ex, resolvedHooks: ['H3'] }, scene, 2, 'generated');
console.log('control', JSON.stringify(r2.next.hooks), JSON.stringify(r2.rejected));
