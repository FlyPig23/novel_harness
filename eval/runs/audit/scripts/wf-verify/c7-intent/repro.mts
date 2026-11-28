import { mkdtemp, writeFile, readFile, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { Book } = await import(`${P}/src/book.ts`);
const { Memory, chunkParagraphs, pick, recentStart } = await import(`${P}/src/retrieve.ts`);
const { clip } = await import(`${P}/src/text.ts`);
const { LIMITS } = await import(`${P}/src/context.ts`);
const { checkScene } = await import(`${P}/src/pipeline.ts`);

const filler = (n: number, seed: string) => {
  const base = `${seed}海风很冷，码头上的灯一盏一盏亮起来，远处的渡轮慢慢靠岸，水面泛着灰白色的光，`;
  let s = '';
  while (s.length < n - 1) s += base;
  return s.slice(0, n - 1) + '。';
};

const tail = '她把那枚铜纽扣缝进了妹妹的红色雨靴。';
const p195 = filler(195, '林晚站在');
const p320 = filler(300, '周叙记得') .slice(0, -1) + '，后来她把那枚铜纽扣缝进了外套内衬。';

console.log('--- (a) chunkParagraphs + clip, direct ---');
for (const [name, text] of [['195+tail', `${p195}\n${tail}`], ['320 single para', p320]] as const) {
  const chunks = chunkParagraphs(text);
  for (const c of chunks) {
    const shown = clip(c, 200);
    console.log(name, 'chunk len', c.length, 'shown len', shown.length, 'chunk has 纽扣', c.includes('纽扣'), 'shown has 纽扣', shown.includes('纽扣'));
  }
}

// (b) end-to-end: a book where scene 2 holds the button passage; checkScene (real path) with a fake LLM
const dir = await mkdtemp(join(tmpdir(), 'nh-c7-'));
const book = await Book.create(dir, 'c7', { sceneChars: 800 });
const state: any = { version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 };
state.characters.push({ name: '林晚', traits: '主角', status: '在找妹妹', firstScene: 1, lastScene: 1 });
const scenes: string[] = [];
for (let i = 1; i <= 12; i++) {
  let text: string;
  if (i === 2) text = [filler(150, '林晚走过'), filler(180, '周叙说起'), p195, tail].join('\n');
  else if (i === 3) text = [filler(150, '林晚想起'), p320].join('\n');
  else text = [filler(150, `第${i}天林晚`), filler(150, '雨一直下'), filler(150, '她回到家里')].join('\n');
  scenes.push(text);
  await writeFile(book.scenePath(i), text + '\n', 'utf8');
  state.scenes.push({ index: i, source: 'generated', chars: text.length, summary: i === 2 ? '林晚找到一枚铜纽扣。' : `林晚度过第${i}天。`, createdAt: '2026-11-24T00:00:00Z' });
}
state.facts.push({ text: '林晚把铜纽扣缝进了妹妹的红色雨靴', scene: 2 });
state.facts.push({ text: '周叙记得铜纽扣缝进了外套内衬', scene: 3 });
await book.commit(scenes.at(-1)!, state);
const st = await book.state();
console.log('recentStart', recentStart(st, LIMITS.recent));

const calls: any[] = [];
const llm: any = {
  json: async (req: any) => { calls.push(req); return { checks: [] }; },
  text: async (req: any) => { calls.push(req); return ''; },
};
const newScene = '林晚找到了那枚铜纽扣，她想起了妹妹。';
const r = await checkScene(book, llm, st, newScene, 'check');
const passages = r.sections.vars.passages ?? '';
console.log('--- (b) checkScene passages section ---');
console.log(passages);
const tr = r.sections.trace.find((t: any) => t.name === 'passages');
console.log('picks', JSON.stringify(tr?.picks));
console.log('prompt contains tail sentence:', calls[0].prompt.includes(tail));
console.log('prompt contains 外套内衬:', calls[0].prompt.includes('外套内衬'));
console.log('passage lines contain 纽扣:', passages.split('\n').filter((l: string) => l.includes('纽扣')).length);
