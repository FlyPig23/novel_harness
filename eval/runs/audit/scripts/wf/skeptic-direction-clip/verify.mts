// Fresh, independent reproduction of the "direction silently clipped" claim. No real model: faux provider only.
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { writeNextScene, type PipelineEvent } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';

const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const opening = await readFile(join(P, 'test/fixtures/opening.txt'), 'utf8');
const clean = await readFile(join(P, 'test/fixtures/clean.txt'), 'utf8');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
const J = (x: unknown) => JSON.stringify(x);

const plan = J({ goal: '林晚夜探码头', beats: ['躲在渔船后', '拍照惊动人'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '快门声响起' });
const extract = J({ summary: '林晚夜探码头。', characters: [{ name: '林晚', status: '被发现', traits: '' }], newHooks: [], resolvedHooks: [], facts: [] });
const noIssues = J({ checks: [] });

function fake(): Llm {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const one = [plan, clean, noIssues, extract];
  faux.setResponses([...one, ...one, ...one].map((r) => fauxAssistantMessage(r)));
  return new Llm(models as any, faux.getModel(), true);
}

async function seeded(): Promise<Book> {
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-skeptic-dir-')), '雨夜来信', { sceneChars: 500 });
  const state: State = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [], relations: [], nextHookId: 2,
  };
  await book.commit(opening, state);
  await book.setControlDoc('genre', GENRE);
  return book;
}

const EXPLAIN = '注意：这里的“走水”是本地黑话，意思是走私、偷运货物，不是着火，写的时候不要写成失火。';
const BODY = '林晚跟着老金去码头，夜里十一点前后到达三号仓库外面。她不能让老金发现自己在跟踪，要躲在废弃的渔船后面观察。'
  + '仓库门口停着一辆没有牌照的面包车，有两个人往车上搬木箱，箱子很沉，看起来像是装着铁器。'
  + '老金和其中一个人低声说话，提到“今晚走水”，还说“过了初八就收手”。林晚听不清后面的话，只看见老金递过去一个信封。'
  + '这一场结束时她要拍下车尾的照片，但手机快门声惊动了搬箱子的人。';
const SHORT_BODY = '林晚躲在渔船后面看老金和人搬木箱，听见老金说“今晚走水”。结尾手机快门声惊动了搬箱子的人。';

async function run(label: string, direction: string) {
  const book = await seeded();
  const llm = fake();
  const events: PipelineEvent[] = [];
  await writeNextScene(book, llm, { direction, sceneChars: 500, onEvent: (e) => events.push(e) });
  const planCall = llm.calls.find((c) => c.step === 'plan')!;
  const writeCalls = llm.calls.filter((c) => c.step.startsWith('write'));
  const m = planCall.prompt.match(/【本次方向】\n([\s\S]*?)\n\n请规划/);
  const seen = m?.[1] ?? '';
  const st = await book.state();
  const stored = st.scenes.at(-1)!.direction ?? '';
  const runsDir = join(book.dir ?? (book as any).root ?? '', 'runs');
  const stepTexts = events.filter((e) => e.type === 'step').map((e: any) => e.text as string);
  const warn = stepTexts.filter((t) => /方向|截|超出|太长|上限|字数/.test(t));
  console.log(`== ${label}`);
  console.log('LIMITS.direction =', LIMITS.direction);
  console.log('direction length =', direction.length);
  console.log('plan prompt 【本次方向】 length =', seen.length, '| ends with:', JSON.stringify(seen.slice(-12)));
  console.log('plan prompt has 走私 explanation =', planCall.prompt.includes('走私'));
  console.log('plan prompt has 今晚走水 =', planCall.prompt.includes('今晚走水'));
  console.log('write calls =', writeCalls.length, '| any write prompt has 走私 =', writeCalls.some((c) => c.prompt.includes('走私')),
    '| any write prompt contains the direction body verbatim (first 20 chars) =', writeCalls.some((c) => c.prompt.includes(direction.slice(0, 20))));
  console.log('stored state.scenes[-1].direction length =', stored.length, '| equals plan-seen =', stored === seen, '| has 走私 =', stored.includes('走私'));
  console.log('warning-like step events =', J(warn));
  console.log('all step events =', J(stepTexts));
  console.log('event types =', J([...new Set(events.map((e) => e.type))]));
  // Does the full direction survive anywhere on disk in the book (e.g. run records)?
  const bookDir: string = (book as any).dir ?? (book as any).root;
  const found: string[] = [];
  async function walk(d: string) {
    for (const ent of await readdir(d, { withFileTypes: true })) {
      const f = join(d, ent.name);
      if (ent.isDirectory()) await walk(f);
      else if ((await readFile(f, 'utf8')).includes('偷运货物')) found.push(f.slice(bookDir.length));
    }
  }
  if (bookDir) await walk(bookDir);
  console.log('files in book containing the explanation text (偷运货物) =', J(found));
  void runsDir;
}

await run('A: long direction, explanation last', BODY + EXPLAIN);
await run('B: control, short direction with explanation', SHORT_BODY + EXPLAIN);
