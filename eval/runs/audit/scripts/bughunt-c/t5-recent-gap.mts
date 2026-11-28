// recentStart / passagesBefore: which scenes' text can reach a prompt at all?
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { checkScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { Memory, pick, recentStart } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { tailParagraphs } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

function fake(responses: string[]) {
  const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);   // in-process fake, no network
}
const N = 12;
const book = await Book.create(await mkdtemp(join('/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/bughunt-c/tmp', 'bh-gap-')), 't', {});
await book.setControlDoc('genre', '写实的悬疑故事。');
const state: State = { version: 1, scenes: [], characters: [{ name: '林晚', traits: '', status: '', firstScene: 1, lastScene: N }], hooks: [], facts: [{ text: '林晚有一枚铜纽扣', scene: 1 }], relations: [], nextHookId: 1 };
const detail = (i: number) => `第${i}场里，林晚把铜纽扣藏在了${['灯塔', '码头', '仓库', '诊所', '车站', '学校', '渡轮', '菜场', '阁楼', '井边', '柴房', '邮局'][i - 1]}。`;
for (let i = 1; i <= N; i++) {
  // ~1100 chars per scene (default target is 1200); the detail is the 2nd paragraph
  const paras = Array.from({ length: 10 }, (_, k) => `${'雨风浪雾雪云霜露烟尘'[k]!.repeat(104)}。`);
  paras.splice(1, 0, detail(i));
  const text = paras.join('\n');
  await writeFile(book.scenePath(i), text + '\n', 'utf8');
  state.scenes.push({ index: i, source: 'generated', chars: text.replace(/\s/g, '').length, summary: `第 ${i} 场：林晚独自出门。`, createdAt: '2026-11-28T00:00:00Z' });
}
await writeFile(book.statePath, JSON.stringify(state), 'utf8');

const from = recentStart(state, LIMITS.recent);
const recent = tailParagraphs(await book.recentText(state, LIMITS.recent * 2), LIMITS.recent);
const mem = await Memory.load(book, state, { passages: true, passagesBefore: from });
console.log(`scene length ${state.scenes[0]!.chars}; recentStart = ${from}`);
for (let i = N - 4; i <= N; i++) {
  console.log(`scene ${i}: detail in the recent window: ${recent.includes(detail(i))} | in the passages index: ${mem.passages.items.some((c) => c.text.includes(detail(i)))}`);
}
// write/plan/ask prompt: recent window + retrieved passages
const q = mem.query([{ text: '林晚去找那枚铜纽扣', weight: 3 }]);
const p = pick(mem.passages, { max: LIMITS.passages, query: mem.plotQuery(q), fill: false, minRelative: 0.35, display: 'oldest' });
console.log('passages picked for “林晚去找那枚铜纽扣”:', p.picks.map((x) => x.key).join(' '));

// consistency check prompt (prompts/check.md has no {{recent}})
const llm = fake([JSON.stringify({ checks: [] })]);
await checkScene(book, llm, state, '林晚从邮局出来，口袋里的铜纽扣还在。她记得上一次是把铜纽扣藏在了井边。', 'check', ['林晚']);
const prompt = llm.calls[0]!.prompt;
console.log('check prompt contains the text of scene:', Array.from({ length: N }, (_, k) => k + 1).filter((i) => prompt.includes(detail(i))).join(', ') || '(none)');
console.log('check prompt mentions 【最近的原文】:', prompt.includes('最近的原文'));
