import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Memory, bigrams, namesIn, recentStart, pick } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';

console.log('--- tokens of names/places ---');
for (const w of ['陈有才', '成都', '王一鸣', '林一', '周和平', '目的地', '十一月', '陈友才', '昆明', '林晚', '周叙', '首都', '一中']) console.log(w, JSON.stringify(bigrams(w)));

const places = ['灯塔', '码头', '仓库', '医院', '车站', '学校', '渔村', '旧厂房'];
const things = ['旧信', '照片', '钥匙', '录音带', '船票', '病历', '火柴盒', '围巾'];

async function run(NAME: string, CITY: string) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-c9-'));
  const book = await Book.create(dir, '测试', { sceneChars: 500 });
  const state: State = { version: 1, scenes: [], characters: [
    { name: '林晚', traits: '姐姐，护士', status: '在找妹妹', firstScene: 1, lastScene: 40 },
    { name: '周叙', traits: '警察，林晚的旧同学', status: '暗中调查', firstScene: 1, lastScene: 40 },
    { name: NAME, traits: '码头老板，嗜赌', status: '失踪', firstScene: 3, lastScene: 3 },
  ], hooks: [], facts: [], relations: [], nextHookId: 1 };
  for (let i = 1; i <= 40; i++) {
    const p = places[i % places.length]!, t = things[i % things.length]!;
    let summary = `林晚和周叙去${p}寻找线索，发现一件${t}。`;
    const facts = [
      { text: `林晚在${p}发现了一件${t}`, scene: i },
      { text: `周叙怀疑${t}和林晓失踪有关`, scene: i },
      { text: `${p}的看门人说那天晚上下着大雨`, scene: i },
    ];
    let text = `林晚推开${p}的门，雨水顺着屋檐往下淌。\n周叙跟在后面，手电筒的光扫过墙角，那里放着一件${t}。\n“这东西以前见过吗？”周叙问。\n林晚摇头，把${t}收进包里，转身看向窗外的海。\n海面上起了雾，远处的航标灯一明一灭，像有人在黑暗里眨眼。她想起小时候和林晓坐在堤岸上数船，数到第七艘就要回家吃饭。\n周叙把车钥匙在手里转了两圈，说今晚先回去，明天再来问看门人。林晚没有回答，盯着那片灰色的水看了很久。\n回去的路上谁也没说话，雨刷一下一下地刮着挡风玻璃，收音机里在放一首很老的歌。`;
    if (i === 3) {
      summary = `林晚得知${NAME}当年在${CITY}欠下赌债，后来带着账本消失。`;
      facts.push({ text: `${NAME}在${CITY}欠下一笔赌债`, scene: 3 });
      facts.push({ text: `${NAME}带着账本离开了码头`, scene: 3 });
      state.hooks.push({ id: `H${state.nextHookId}`, text: `${NAME}的账本藏在哪里`, status: 'open', opened: 3 });
      state.nextHookId++;
      text = `老金压低声音说，${NAME}那年从${CITY}回来，脸色灰败，说欠了赌场一大笔钱。\n“账本他带走了，”老金说，“谁也不知道他藏去哪。”\n屋里的灯泡忽明忽暗，老金点了根烟，烟雾在他脸前散开又聚拢。他说那几年码头上的生意不好做，船老大们都在赌，输了就拿货抵。\n林晚问他后来有没有人去找过，老金摇头，说找的人都空手回来，有人说在北边见过，也有人说早就沉在海里了。\n林晚记下这句话，手指在桌面上轻轻敲着。`;
    } else {
      state.hooks.push({ id: `H${state.nextHookId}`, text: `${t}是谁留在${p}的`, status: 'open', opened: i });
      state.nextHookId++;
    }
    state.facts.push(...facts);
    state.scenes.push({ index: i, source: 'generated', chars: text.length, summary, createdAt: '2026-11-23T00:00:00Z' } as any);
    await book.commit(text, structuredClone(state));
  }
  const st = await book.state();
  const mem = await Memory.load(book, st, { passages: true, passagesBefore: recentStart(st, 2400) });
  const report: Record<string, unknown> = {};
  for (const [label, qtext] of [
    ['plan-direction', `让${NAME}从${CITY}回来`],
    ['ask', `${NAME}后来怎么样了？`],
    ['ask2', `${NAME}去${CITY}干什么`],
  ] as const) {
    const query = mem.query([{ text: qtext, weight: 3 }]);
    const hooks = pick(mem.hooks, { max: LIMITS.hooks, query, newestShare: 0.3 });
    const facts = pick(mem.facts, { max: LIMITS.facts, query, newestShare: 0.35 });
    const sums = pick(mem.summaries, { max: LIMITS.summaries, query, newestShare: 0.6 });
    const pas = pick(mem.passages, { max: LIMITS.passages, query: mem.plotQuery(query), fill: false, minRelative: 0.35 });
    const chars = namesIn(st, qtext);
    report[label] = {
      queryTerms: [...query.keys()],
      pinnedChars: chars,
      hookH3: hooks.lines.some((l) => l.includes(NAME)),
      factsAbout: facts.lines.filter((l) => l.includes(NAME)).length,
      summaryS3: sums.lines.some((l) => l.includes(NAME)),
      passageS3: pas.lines.some((l) => l.includes(NAME)),
      summaryWhy: sums.picks.find((p) => p.key === 'S3'),
    };
  }
  await rm(dir, { recursive: true, force: true });
  return report;
}
console.log('\n=== problem names: 陈有才 / 成都 ===');
console.log(JSON.stringify(await run('陈有才', '成都'), null, 1));
console.log('\n=== control: 陈友才 / 昆明 ===');
console.log(JSON.stringify(await run('陈友才', '昆明'), null, 1));
