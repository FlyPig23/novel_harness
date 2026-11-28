import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { writeNextScene, type Plan, type Extract } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { buildFamily, findCandidates, verdict } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';

const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/';
const opening = await readFile(P + 'opening.txt', 'utf8');
const clean = await readFile(P + 'clean.txt', 'utf8');
const noIssues = JSON.stringify({ checks: [] });
const plan: Plan = { goal: '林晚在雨夜重新翻看妹妹的东西', beats: ['林晚放下电话走到窗边', '她翻出林晓的旧日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她合上日记' };
const extract: Extract = { summary: '林晚在雨夜翻出林晓的旧日记。', characters: [{ name: '林晚', aliases: [], status: '翻日记', traits: '' }], newHooks: [], resolvedHooks: [], facts: [], relations: [] };

function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}

async function book(aliasOwner: string, alias: string, rel: string) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-c4-'));
  const b = await Book.create(dir, '雨夜来信', { addressCheck: true, maxRetries: 2 });
  const state: State = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到照片。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [
      { name: '林晚', traits: '', status: '', firstScene: 1, lastScene: 1 },
      { name: aliasOwner, aliases: [alias], traits: '', status: '', firstScene: 1, lastScene: 1 },
    ],
    hooks: [], facts: [], relations: [], nextHookId: 1,
  };
  await b.commit(opening, state);
  await b.setControlDoc('genre', '写实的悬疑故事。');
  await b.setControlDoc('relations', rel);
  return { b, dir };
}

// Case A: 周岚 is 林晚's mother; other people call her 小姑. 林晚 says “那个小姑娘是谁？”
for (const [owner, alias, rel, line] of [
  ['周岚', '小姑', '周岚是林晚的母亲', '“那个小姑娘是谁？”林晚问。'],
  ['周叙', '二叔', '周叙是林晚的父亲', '“二叔公昨天来过。”林晚说。'],
] as const) {
  const { b, dir } = await book(owner, alias, rel);
  const s = await b.state();
  const info = buildFamily(s, [rel]);
  const draft = `${clean}\n${line}`;
  const cands = findCandidates(draft, s, info);
  console.log('\n===', line, '===');
  console.log('candidates:', JSON.stringify(cands.map((c) => ({ form: c.form, target: c.target, quote: c.quote }))));
  for (const c of cands) if (c.target) console.log('verdict(林晚):', verdict('林晚', c, info)?.claim ?? '(ok)');
  // speakers model correctly says 林晚 spoke the quote; draft 2 is the same text (model keeps the natural phrase)
  const qs = [...new Set(cands.map((c) => c.at))];
  const n = qs.length; // last quote is ours
  const sp = JSON.stringify({ lines: Array.from({ length: n }, (_, i) => ({ n: i + 1, speaker: i + 1 === n ? '林晚' : '不确定', refers: [] })) });
  const { llm, faux } = fakeLlm([JSON.stringify(plan), draft, sp, noIssues, draft, sp, noIssues, draft, sp, noIssues, JSON.stringify(extract)]);
  const report = await writeNextScene(b, llm, { sceneChars: 500 });
  console.log('steps:', llm.calls.map((c) => c.step).join(','), 'pending:', faux.getPendingResponseCount());
  console.log('attempt problems:', report.attempts.map((a) => a.problems));
  const w2 = llm.calls.find((c) => c.step === 'write-2');
  const m = w2?.prompt.match(/【上一版的问题】[^\n]*/);
  console.log('retry note to model:', m?.[0]);
  console.log('report.issues:', JSON.stringify(report.issues));
  const st = await b.state();
  console.log('scene meta:', JSON.stringify(st.scenes.at(-1)));
  console.log('saved text same as draft:', (await readFile(join(dir, 'scenes', '0002.txt'), 'utf8')).trim() === draft.trim());
  await rm(dir, { recursive: true, force: true });
}
