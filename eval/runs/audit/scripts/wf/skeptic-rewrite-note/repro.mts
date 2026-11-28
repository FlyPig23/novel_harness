// Fresh reproduction: does a contradiction found in draft 1 vanish from draft 3's rewrite note
// when draft 2 fails a cheap code check (self-repeat)?
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const opening = await readFile(join(ROOT, 'test/fixtures/opening.txt'), 'utf8');
const clean = await readFile(join(ROOT, 'test/fixtures/clean.txt'), 'utf8');
const wrong = clean.replace('思绪飘回了十二年前。', '思绪飘回了十年前。');
if (wrong === clean) throw new Error('fixture changed: no 十二年前 sentence');

const issue = { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头说失踪了十二年', verdict: '矛盾' };
const plan = {
  goal: '林晚在雨夜重新翻看妹妹的东西',
  beats: ['林晚放下电话走到窗边', '林晚回想十年前妹妹失踪的那天', '她翻出林晓的旧日记'],
  characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: ['不要重复电话里的对话'], ending: '她合上日记',
};
const extract = { summary: '林晚在雨夜翻出林晓的旧日记。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
// draft 2: same paragraph looped -> high self-repeat, fails the code check
const loopPara = '雨一直下，窗外的路灯忽明忽暗，她盯着玻璃上自己的倒影，一句话也说不出来。';
const looped = Array(9).fill(loopPara).join('\n');

async function run(label: string, responses: string[], maxRetries = 2) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-skeptic-'));
  try {
    const book = await Book.create(dir, '雨夜', { maxRetries });
    const state: State = {
      version: 1,
      scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
      characters: [
        { name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 },
        { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 },
      ],
      hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
      facts: [], relations: [], nextHookId: 2,
    };
    await book.commit(opening, state);
    await book.setControlDoc('genre', '写实的悬疑故事，不出现超自然现象。');
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
    const llm = new Llm(models, faux.getModel(), true);
    const report = await writeNextScene(book, llm, { sceneChars: 500 });
    console.log(`\n=== ${label} ===`);
    console.log('steps:', llm.calls.map((c) => c.step).join(' '));
    console.log('pending responses:', faux.getPendingResponseCount());
    console.log('problems per attempt:', JSON.stringify(report.attempts.map((a) => a.problems)));
    console.log('chosen attempt:', report.chosenAttempt);
    for (const c of llm.calls.filter((c) => c.step.startsWith('write-'))) {
      const p = c.prompt;
      const noteStart = p.indexOf('【上一版的问题】');
      const note = noteStart >= 0 ? p.slice(noteStart, p.indexOf('\n写作要求', noteStart)).replace(/\n/g, ' ') : '(none)';
      console.log(`${c.step}: beat-with-十年前=${p.includes('林晚回想十年前妹妹失踪的那天')}`
        + ` | note-mentions-十年前=${note.includes('十年前')} | note-has-矛盾=${note.includes('矛盾')}`
        + ` | 以前文为准-line=${p.includes('计划里的情节点如果和前文或题材约定冲突')}`);
      console.log(`   note: ${note.slice(0, 160)}`);
    }
    return report;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Scenario A (the claim): draft1 contradiction, draft2 fails code check, draft3 clean.
await run('A: contradiction -> self-repeat -> clean', [
  JSON.stringify(plan), wrong, JSON.stringify({ checks: [issue] }), looped, clean, JSON.stringify({ checks: [] }), JSON.stringify(extract),
]);
// Scenario B: draft3 repeats the contradiction (as the claim predicts the model may) -> what is saved?
await run('B: contradiction -> self-repeat -> contradiction again', [
  JSON.stringify(plan), wrong, JSON.stringify({ checks: [issue] }), looped, wrong, JSON.stringify({ checks: [issue] }), JSON.stringify(extract),
]);
// Control C: contradiction -> contradiction -> clean (note should carry it each time)
await run('C (control): contradiction twice -> clean', [
  JSON.stringify(plan), wrong, JSON.stringify({ checks: [issue] }), wrong, JSON.stringify({ checks: [issue] }), clean, JSON.stringify({ checks: [] }), JSON.stringify(extract),
]);
