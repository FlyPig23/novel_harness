import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { Book } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const clean = await readFile(join(ROOT, 'test/fixtures/clean.txt'), 'utf8');
function llmFor(resp: Record<string,string>) {
  const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
  const step = (ctx: any) => { const last = ctx.messages.at(-1); const p = typeof last.content === 'string' ? last.content : last.content.map((c: any) => c.text ?? '').join('');
    const k = p.startsWith('你是这部小说的作者，正在规划') ? 'plan' : p.startsWith('你是这部小说的作者。根据') ? 'write' : p.startsWith('你是这部小说的编辑，负责检查') ? 'check' : p.startsWith('下面是小说的一段正文') ? 'extract' : p.startsWith('下面是一部小说的作者意图') ? 'genre' : 'other';
    return fauxAssistantMessage(resp[k] ?? '{}'); };
  faux.setResponses(Array.from({ length: 100 }, () => step));
  return new Llm(models as any, faux.getModel() as any, true);
}
const plan = JSON.stringify({ goal: '林晚收到一张旧照片', beats: ['林晚在门口发现信封', '照片上是林晓'], characters: [], newCharacter: '林晚', advanceHooks: [], mustAvoid: [], ending: '她拨通了周叙的电话' });
const extract = JSON.stringify({ summary: '林晚收到照片', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] });
for (const direction of [undefined, '林晚在雨夜收到一封没有寄件人的信']) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-skep-'));
  const book = await Book.create(dir, '新书');
  await book.setControlDoc('intent', '写实悬疑。林晚追查妹妹十二年前的失踪。');
  const llm = llmFor({ genre: '写实悬疑，不出现超自然。', plan, write: clean, check: JSON.stringify({ checks: [] }), extract });
  const r = await writeNextScene(book, llm, direction ? { direction } : {});
  console.log('=== direction:', direction ?? '(none)', 'saved scene', r.index, 'steps', llm.calls.map(c => c.step).join(','));
  for (const c of llm.calls) {
    if (c.step !== 'plan' && c.step !== 'write') continue;
    const n = (c.prompt.match(/（暂无）/g) ?? []).length;
    const lines = c.prompt.split('\n').filter(l => /最近的原文|前文|原文的基调|本次方向/.test(l) && !l.startsWith('【'));
    console.log(`-- ${c.step}: 暂无 x${n}`); lines.forEach(l => console.log('   ', l.slice(0, 70)));
    const dirLine = c.prompt.split('\n').findIndex(l => l === '【本次方向】'); if (dirLine >= 0) console.log('    direction line:', c.prompt.split('\n')[dirLine + 1]);
  }
}
{
  const dir = await mkdtemp(join(tmpdir(), 'nh-skep-'));
  const book = await Book.create(dir, '新书');
  await book.setControlDoc('intent', '写实悬疑。林晚追查妹妹十二年前的失踪。');
  const llm = llmFor({ genre: '写实悬疑，不出现超自然。', plan, write: clean, check: JSON.stringify({ checks: [] }), extract });
  const r = await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('500-target attempts:', JSON.stringify(r.attempts.map((a: any) => a.problems)));
  const w = llm.calls.find(c => c.step === 'write-1')!.prompt.split('\n');
  console.log('write 暂无 x', (w.join('\n').match(/（暂无）/g) ?? []).length, '|', w.find(l => l.startsWith('1. 从')));
}
