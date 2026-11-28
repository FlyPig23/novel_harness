// C1 impact check: run the real writeNextScene with a faux LLM (no network, temp book).
// Scene 1 (imported) already records 周叙是林晚的男友. Scene 2 is a breakup; extraction returns 前男友 with valid evidence.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf-verify/c1-impact/copy/src/book.ts';
import { Llm } from '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf-verify/c1-impact/copy/src/llm.ts';
import { writeNextScene, applyExtract, type Extract } from '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf-verify/c1-impact/copy/src/pipeline.ts';
import { Memory } from '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf-verify/c1-impact/copy/src/retrieve.ts';

const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const opening = await readFile(join(ROOT, 'test/fixtures/opening.txt'), 'utf8');
const clean = await readFile(join(ROOT, 'test/fixtures/clean.txt'), 'utf8');

function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}

const plan = { goal: '林晚和周叙分手', beats: ['林晚放下手机', '她决定分手'], characters: ['林晚', '周叙'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她合上日记' };

async function run(oldRel: string, newRel: string, breakup: string) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-c1-'));
  try {
    const book = await Book.create(dir, '雨夜来信', {});
    const state: State = {
      version: 1,
      scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
      characters: [
        { name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 },
        { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 },
      ],
      hooks: [], facts: [],
      relations: [{ a: '周叙', b: '林晚', relation: oldRel, since: 1, evidence: '周叙' }],
      nextHookId: 1,
    };
    await book.commit(opening, state);
    await book.setControlDoc('genre', '写实的悬疑故事，基调冷峻压抑。');
    const sceneText = clean.replace('她转身回到客厅。', `她转身回到客厅。${breakup}`);
    const evidence = breakup.replace(/。$/, '');
    const extract: Extract = {
      summary: '林晚和周叙分手了。', characters: [{ name: '林晚', aliases: [], status: '分手了', traits: '' }, { name: '周叙', aliases: [], status: '分手了', traits: '' }],
      newHooks: [], resolvedHooks: [], facts: [], relations: [{ a: '周叙', b: '林晚', relation: newRel, evidence }],
    };
    const { llm, faux } = fakeLlm([JSON.stringify(plan), sceneText, JSON.stringify({ checks: [] }), JSON.stringify(extract)]);
    const report = await writeNextScene(book, llm, { sceneChars: 500 });
    const s = await book.state();
    const relRejected = report.rejected.filter((r) => r.kind === '人物关系');
    const mem = await Memory.load(book, s);
    const lines = new Map(mem.relations.items.map((i) => [i.key, i.line]));
    const pinned = mem.relationPins(['林晚', '周叙']).map((k) => lines.get(k));
    console.log(`${oldRel} -> ${newRel}: saved scene ${report.index}, pending=${faux.getPendingResponseCount()}, ` +
      `state.relations=${JSON.stringify(s.relations.map((r) => [r.relation, r.since, r.until ?? null]))}, ` +
      `relRejected=${JSON.stringify(relRejected)}, nextPromptLines=${JSON.stringify(pinned)}`);
    // Next scene's plan prompt: capture what the model would be told
    const { llm: llm2 } = fakeLlm([JSON.stringify(plan)]);
    try { await writeNextScene(book, llm2, { sceneChars: 500 }); } catch { /* faux runs out after the plan call */ }
    const p = llm2.calls[0]?.prompt ?? '';
    const m = p.match(/【人物关系】\n([^【]*)/);
    console.log(`   scene-3 plan prompt 【人物关系】: ${JSON.stringify(m?.[1]?.trim())}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

await run('男友', '前男友', '从这天起，周叙成了林晚的前男友。');
await run('女友', '前女友', '从这天起，周叙成了林晚的前女友。');
await run('未婚夫', '前未婚夫', '从这天起，周叙成了林晚的前未婚夫。');
await run('朋友', '男朋友', '从这天起，周叙成了林晚的男朋友。');
await run('男朋友', '前男友', '从这天起，周叙成了林晚的前男友。');   // control: no containment
await run('丈夫', '前夫', '从这天起，周叙成了林晚的前夫。');         // control
await run('前男友', '男友', '从这天起，周叙又成了林晚的男友。');     // reconciliation, reverse direction
