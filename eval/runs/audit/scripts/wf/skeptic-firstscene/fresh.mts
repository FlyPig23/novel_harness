import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(P + '/node_modules/@earendil-works/pi-ai/dist/index.js');
const { Book } = await import(P + '/src/book.ts');
const { Llm } = await import(P + '/src/llm.ts');
const { writeNextScene } = await import(P + '/src/pipeline.ts');

const OUT = '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf/skeptic-firstscene/out';
await (await import('node:fs/promises')).mkdir(OUT, { recursive: true });

const variant = process.argv[2] ?? 'nodir';
const dir = await mkdtemp(join(tmpdir(), 'nh-skeptic-'));
const book = await Book.create(dir, '新书');
await book.setControlDoc('intent', '一个在海边小城开旧书店的女人，收到失散多年的弟弟寄来的一本书，书里夹着一张旧船票。写实的家庭故事，节奏慢，第一人称。');
if (variant === 'focus') await book.setControlDoc('focus', '第一场写她在书店里拆开包裹。');

const scene = '清晨六点，我照例拉开书店的卷帘门。海风从巷口吹进来，带着咸腥味。门口放着一个牛皮纸包裹，邮戳是三个月前的。寄件人那一栏只写了一个字：远。我在门槛上坐了很久，才把封口的胶带一点点撕开。里面是一本旧版的《海上书简》，书页泛黄，扉页上有一行铅笔字，我认得那是弟弟的笔迹。我把书翻过来，一张船票从书页间滑落，落在我的脚边。船票上的日期是十七年前的九月，目的地那一栏被水洇开了，看不清楚。我捡起船票，夹回书里，起身去烧水。';
const genre = '写实的家庭故事，不出现超自然现象。';
const plan = { goal: '她在书店门口收到包裹并拆开', beats: ['清晨开店发现包裹', '拆开看到旧书和船票'], characters: [], newCharacter: '我', advanceHooks: [], mustAvoid: [], ending: '她把船票夹回书里' };
const extract = { summary: '我在书店门口收到弟弟寄来的旧书，书里夹着一张十七年前的船票。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
const faux = fauxProvider();
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses([genre, JSON.stringify(plan), scene, JSON.stringify({ checks: [] }), JSON.stringify(extract), JSON.stringify(extract)].map((r) => fauxAssistantMessage(r)));
const llm = new Llm(models, faux.getModel(), true);
let err: unknown;
try {
  const opts: any = { sceneChars: 400 };
  if (variant === 'dir') opts.direction = '开篇：她收到包裹。';
  await writeNextScene(book, llm, opts);
} catch (e) { err = e; }
console.log('variant', variant, 'error:', err ? String(err) : 'none');
console.log('steps', llm.calls.map((c: any) => c.step).join(','));
for (const c of llm.calls as any[]) {
  const f = join(OUT, `${variant}-${c.step}.txt`);
  await writeFile(f, c.prompt, 'utf8');
  const n = (c.prompt.match(/（暂无）/g) ?? []).length;
  console.log(`${c.step}: 暂无=${n} 根据前文合理发挥=${c.prompt.includes('根据前文合理发挥')} len=${c.prompt.length}`);
}
