import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(P + '/node_modules/@earendil-works/pi-ai/dist/index.js');
const { applyExtract, writeNextScene } = await import(P + '/src/pipeline.ts');
const { emptyState, Book } = await import(P + '/src/book.ts');
const { relationItems } = await import(P + '/src/relations.ts');
const { Memory } = await import(P + '/src/retrieve.ts');
const { Llm } = await import(P + '/src/llm.ts');

// ---------- Part 1: pure applyExtract, scene 2 then scene 9 ----------
const S2 = '雨下了一整夜。周叙是林晚的男友，这件事林晚没告诉任何人。周叙把伞递给林晚。';
const S9 = '三年后，林晚在车站又见到了周叙。她现在只当他是前男友，点了点头就走开了。周叙站在原地。';
const ex = (a: string, b: string, relation: string, evidence: string) => ({
  summary: '一场戏。', characters: [{ name: '林晚', aliases: [], status: '', traits: '' }, { name: '周叙', aliases: [], status: '', traits: '' }],
  newHooks: [], resolvedHooks: [], facts: [], relations: [{ a, b, relation, evidence }],
});
function base() {
  const s = emptyState();
  s.characters.push({ name: '林晚', traits: '', status: '', firstScene: 1, lastScene: 1 });
  s.characters.push({ name: '周叙', traits: '', status: '', firstScene: 1, lastScene: 1 });
  s.scenes.push({ index: 1, source: 'imported', chars: 10, summary: 'x', createdAt: '2026-01-01T00:00:00Z' });
  return s;
}
const cases: [string, string, string][] = [
  ['男友', '前男友', 'bug?'], ['同事', '前同事', 'bug?'], ['未婚夫', '前未婚夫', 'bug?'], ['朋友', '女朋友', 'bug?'],
  ['前男友', '男友', 'bug? (reconcile)'], ['男朋友', '前男友', 'control-ish'], ['妻子', '前妻', 'control'], ['表哥', '前男友', 'control'],
];
console.log('=== Part 1: applyExtract scene2 old -> scene9 new ===');
for (const [oldR, newR, tag] of cases) {
  const s2text = `雨下了一整夜。周叙是林晚的${oldR}，这件事林晚没告诉任何人。周叙把伞递给林晚。`;
  const s9text = `三年后，林晚在车站又见到了周叙。她现在只当他是${newR}，点了点头就走开了。周叙站在原地。`;
  const r2 = applyExtract(base(), ex('周叙', '林晚', oldR, `周叙是林晚的${oldR}`), s2text, 2, 'generated', undefined, { authored: [] });
  for (let i = 3; i <= 8; i++) r2.next.scenes.push({ index: i, source: 'generated', chars: 1, summary: 'x', createdAt: '2026-01-01T00:00:00Z' });
  const r9 = applyExtract(r2.next, ex('周叙', '林晚', newR, `她现在只当他是${newR}`), s9text, 9, 'generated', undefined, { authored: [] });
  const rels = r9.next.relations.map((r: any) => `${r.relation}[${r.since}${r.until ? '-' + r.until : ''}]`).join(' | ');
  const rej = r9.rejected.filter((x: any) => x.kind === '人物关系').map((x: any) => x.reason);
  const lines = relationItems(r9.next, []).map((i: any) => i.line);
  console.log(`${tag.padEnd(18)} ${oldR}->${newR}: relations=${rels}  rejected=${JSON.stringify(rej)}  prompt=${JSON.stringify(lines)}`);
}

// ---------- Part 2: full writeNextScene with faux LLM on a temp book ----------
console.log('\n=== Part 2: writeNextScene end-to-end (faux LLM, temp book) ===');
const opening = await readFile(P + '/test/fixtures/opening.txt', 'utf8');
const clean = await readFile(P + '/test/fixtures/clean.txt', 'utf8');
const evidence = '周叙在电话里说，明天他会过来';
console.log('evidence in clean fixture:', clean.includes(evidence));
const dir = await mkdtemp(join(tmpdir(), 'nh-c1-'));
try {
  const book = await Book.create(dir, '测试书', {});
  const state = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [
      { name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 },
      { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 },
    ],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [], relations: [{ a: '周叙', b: '林晚', relation: '男友', since: 1, evidence: '周叙' }], nextHookId: 2,
  };
  await book.commit(opening, state);
  await book.setControlDoc('genre', '写实的悬疑故事。');
  const plan = { goal: '林晚翻看旧物', beats: ['林晚走到窗边', '她翻出旧日记'], characters: ['林晚', '周叙'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' };
  const extract = {
    summary: '林晚在雨夜翻出旧日记。', characters: [{ name: '林晚', aliases: [], status: '回想往事', traits: '' }],
    newHooks: [], resolvedHooks: [], facts: [],
    relations: [{ a: '周叙', b: '林晚', relation: '是林晚的前男友', evidence }],
  };
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses([JSON.stringify(plan), clean, JSON.stringify({ checks: [] }), JSON.stringify(extract)].map((r: string) => fauxAssistantMessage(r)));
  const llm = new Llm(models, faux.getModel(), true);
  const report = await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('pending faux responses:', faux.getPendingResponseCount(), ' saved scene index:', report.index);
  console.log('rejected (人物关系):', JSON.stringify(report.rejected.filter((r: any) => r.kind === '人物关系')));
  const s = await book.state();
  console.log('state.relations after scene 2:', JSON.stringify(s.relations));
  const mem = await Memory.load(book, s);
  const lines = new Map(mem.relations.items.map((i: any) => [i.key, i.line]));
  console.log('relation lines pinned for 林晚/周叙:', JSON.stringify(mem.relationPins(['林晚', '周叙']).map((k: string) => lines.get(k))));
  // also confirm the scene text clearly says nothing contradicting -- the extraction claimed 前男友 with valid evidence
} finally {
  await rm(dir, { recursive: true, force: true });
}
