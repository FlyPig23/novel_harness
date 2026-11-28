import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(P + '/node_modules/@earendil-works/pi-ai/dist/index.js');
const { Book } = await import(P + '/src/book.ts');
const { Llm } = await import(P + '/src/llm.ts');
const { askBook } = await import(P + '/src/session.ts');

function fake(responses: string[]) {
  const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
  faux.setResponses(responses.map((r: string) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}

async function build(sceneLen: number, n: number, T: number) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-skeptic-'));
  const book = await Book.create(dir, '测试', { sceneChars: sceneLen });
  const state: any = { version: 1, scenes: [], characters: [
    { name: '林晚', traits: '姐姐', status: '在找妹妹', firstScene: 1, lastScene: n },
    { name: '林晓', traits: '妹妹', status: '失踪', firstScene: 1, lastScene: 2 },
  ], hooks: [], facts: [], relations: [], nextHookId: 1 };
  for (let i = 1; i <= n; i++) {
    const paras: string[] = [];
    paras.push(`【场${i}开头】林晚走进屋里。`);
    let k = 0;
    while (paras.join('\n').length < sceneLen) paras.push(`第${i}场的第${++k}段，雨还在下，林晚看着窗外的街灯，没有说话。`);
    if (i === T) paras.splice(3, 0, '周叙说：林晓失踪前一天去过码头。');
    paras.push(`【场${i}结尾】`);
    const text = paras.join('\n');
    await writeFile(book.scenePath(i), text + '\n', 'utf8');
    state.scenes.push({ index: i, chars: text.length, summary: i === T ? '周叙带来卷宗。' : `林晚第${i}次独自出门。`, source: 'generated', createdAt: new Date().toISOString() });
    state.facts.push({ text: i === T ? '林晓失踪前一天去过码头' : `第${i}场的普通事实${i}`, scene: i });
  }
  await writeFile(join(dir, 'state.json'), JSON.stringify(state, null, 2));
  return book;
}

for (const [len, n, T] of [[900, 10, 9], [900, 10, 3], [1500, 10, 9]] as const) {
  const book = await build(len, n, T);
  const llm = fake(['ok']);
  await askBook(book, llm, '林晚是在第几场知道林晓去过码头的？');
  const p: string = llm.calls[0]!.prompt;
  const sec = (a: string, b: string) => p.slice(p.indexOf(a), p.indexOf(b));
  const recent = sec('【最近的原文】', '作者的问题');
  const starts = [...recent.matchAll(/【场(\d+)开头】/g)].map((m) => m[1]);
  const ends = [...recent.matchAll(/【场(\d+)结尾】/g)].map((m) => m[1]);
  const scenesIn = [...new Set([...recent.matchAll(/第(\d+)场的第/g)].map((m) => m[1]))];
  console.log(`\n=== sceneLen ${len}, scenes ${n}, target ${T} ===`);
  console.log('facts:', JSON.stringify(sec('【已经确立的事实】', '【前情摘要】')));
  console.log('summaries:', JSON.stringify(sec('【前情摘要】', '【较早场次')));
  console.log('passages:', JSON.stringify(sec('【较早场次', '【最近的原文】').slice(0, 300)));
  console.log('recent chars', recent.length, 'scenes in recent', scenesIn, 'starts', starts, 'ends', ends, 'has 码头', recent.includes('码头'));
}
