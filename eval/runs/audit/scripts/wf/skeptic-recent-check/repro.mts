// Fresh reproduction: does the consistency check ever see the raw text of the most recent scenes?
// Runs the real writeNextScene with a routing fake LLM (no real model).
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const OUT = '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf/skeptic-recent-check/out';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(P + '/node_modules/@earendil-works/pi-ai/dist/index.js');
const { Book } = await import(P + '/src/book.ts');
const { Llm } = await import(P + '/src/llm.ts');
const { writeNextScene } = await import(P + '/src/pipeline.ts');
const { Memory, recentStart } = await import(P + '/src/retrieve.ts');
const { LIMITS } = await import(P + '/src/context.ts');

const GENRE = '写实的家庭悬疑故事，不出现鬼魂和超能力。';
const KEY = '连夜赶回省城';
const DEPART = '周叙看了一眼手表，说今晚必须连夜赶回省城，这一走就不会再回来了。他拎起旧帆布包，推门走进雨里。';
const FACT_QUOTE = '说今晚必须连夜赶回省城，这一走就不会再回来了';
const EVIDENCE = '周叙在沙发上坐了一整夜';

const S1 = [
  '林晚是在下午四点接到那个电话的。听筒里先是一阵电流声，然后是一个很久没听过的嗓音。',
  '“是我，周叙。”对方停了一下，“卷宗的事，我想当面跟你说。”',
  '她握着话筒站在阳台上，楼下的梧桐叶子被风翻过来，露出发白的背面。她答应了，说晚上七点以后都在家。',
  '挂断以后，她在厨房里烧了一壶水，却忘了关火，直到壶盖被顶得叮当作响才回过神。',
].join('\n');
const S2 = [
  '周叙来的时候雨已经下大了。他的裤脚湿透，站在门口的脚垫上不肯进来，说怕弄脏地板。',
  '林晚给他找了一双父亲留下的旧拖鞋。他换上以后在客厅里转了一圈，目光停在电视柜上那张全家福上。',
  '“这张照片我见过，”他说，“那年你妹妹还扎着两个小辫。”',
  '林晚没有接话，转身去倒茶。茶叶是去年的，泡出来有一股陈味，周叙却一口气喝了半杯。',
].join('\n');
const S3 = [
  '牛皮纸袋放在茶几上，封口用细绳缠了好几道。周叙解开绳子，把里面的笔录一页一页摊开。',
  '“当年有个目击者，说看见她上了一辆蓝色的货车。后来那人改了口，再也找不到了。”',
  '林晚盯着那几行潦草的字，手指压在纸边上，指甲都泛了白。窗外的雨声忽大忽小。',
  DEPART,
].join('\n');

// filler for long scenes: unrelated mood paragraphs, no character names
const MOODS = ['巷子口的路灯闪了两下又亮起来', '楼上有人在拖动椅子，声音断断续续', '远处工地的塔吊亮着一盏红灯', '自来水管里传来咕噜咕噜的响动',
  '对面阳台晾着的床单被风鼓起来', '楼道里的声控灯灭了又亮', '一辆洒水车唱着歌从街上开过', '厨房的窗玻璃上蒙了一层水汽',
  '冰箱压缩机嗡的一声停了', '隔壁电视里在播天气预报', '一只野猫从垃圾桶后面窜出去', '墙上的挂钟慢了七分钟'];
function filler(seed: number, chars: number): string {
  let s = seed; const r = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const out: string[] = []; let n = 0; let k = 0;
  while (n < chars) {
    const a = MOODS[Math.floor(r() * MOODS.length)]!; const b = MOODS[Math.floor(r() * MOODS.length)]!;
    const p = `第${seed}${k++}回，${a}，${b}。`; out.push(p); n += p.length + 1;
  }
  return out.join('\n');
}

const DRAFT = [
  '天刚蒙蒙亮，林晚就醒了。她披上外套走出卧室，发现客厅的台灯还亮着。',
  '周叙在沙发上坐了一整夜，烟灰缸里堆满了烟头，那几页笔录被他按顺序码成一摞，压在茶杯底下。',
  '“你没睡？”她问。',
  '他揉了揉通红的眼睛，嗓子哑得厉害：“睡不着。那辆蓝色货车，我总觉得在哪儿见过车牌。”',
  '林晚走到窗边拉开帘子。雨停了，地上积着一洼一洼的水，映着灰白的天。',
  '她回头看他，他正弯腰系鞋带，动作很慢，像是每一下都要想很久。',
  '“我陪你去一趟城西的旧车场。”她说完，自己都愣了一下。',
].join('\n');

const PLAN = { goal: '第二天清晨林晚和周叙商量去旧车场', beats: ['林晚醒来看到客厅灯亮着', '两人谈起蓝色货车'], characters: ['林晚', '周叙'],
  newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '林晚决定陪他去旧车场' };
const EXTRACT = { summary: '清晨林晚发现周叙一夜没睡，决定陪他去旧车场。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };

type Mode = 'oracle' | 'omniscient';
interface Seen { write: string[]; check: string[] }

function routerLlm(mode: Mode, seen: Seen) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const route = (ctx: any) => {
    const msg = ctx.messages.at(-1);
    const prompt: string = typeof msg.content === 'string' ? msg.content : msg.content.map((c: any) => c.text ?? '').join('');
    let out: string;
    if (prompt.startsWith('你是这部小说的作者，正在规划')) out = JSON.stringify(PLAN);
    else if (prompt.startsWith('你是这部小说的作者。根据下面的资料')) { seen.write.push(prompt); out = DRAFT; }
    else if (prompt.startsWith('你是这部小说的编辑')) {
      seen.check.push(prompt);
      // reference = everything before 【新写的一场】
      const reference = prompt.slice(0, prompt.indexOf('【新写的一场】'));
      // an ideal checker quotes the reference line that actually carries the departure; an omniscient one quotes scene 3
      const line = reference.split('\n').find((l) => l.includes(KEY));
      const fact = mode === 'oracle' && line ? line.slice(Math.max(0, line.indexOf(KEY) - 10), line.indexOf(KEY) + 20) : FACT_QUOTE;
      const issue = { fact, evidence: EVIDENCE, reason: '资料里周叙连夜离开，正文却写他整夜在沙发上', verdict: '矛盾' };
      const report = mode === 'omniscient' || reference.includes(KEY);
      out = JSON.stringify({ checks: report ? [issue] : [] });
    } else if (prompt.startsWith('下面是小说的一段正文')) out = JSON.stringify(EXTRACT);
    else throw new Error('unrouted prompt: ' + prompt.slice(0, 40));
    return fauxAssistantMessage(out);
  };
  faux.setResponses(Array.from({ length: 40 }, () => route));
  return new Llm(models, faux.getModel(), true);
}

interface Variant { name: string; scenes: string[]; summaries: string[]; zhouStatus: string }

async function buildBook(v: Variant) {
  const dir = await mkdtemp(join(tmpdir(), 'nh-skeptic-'));
  const book = await Book.create(dir, '旧卷宗', { sceneChars: 400 });
  await book.setControlDoc('genre', GENRE);
  let state: any = { version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 };
  for (const [i, text] of v.scenes.entries()) {
    const idx = i + 1;
    state = structuredClone(state);
    state.scenes.push({ index: idx, source: 'generated', chars: text.trim().length, summary: v.summaries[i]!, createdAt: '2026-11-01T00:00:00Z' });
    state.characters = [
      { name: '林晚', traits: '冷静，独居', status: '在等周叙的消息', firstScene: 1, lastScene: idx },
      ...(idx >= 1 ? [{ name: '周叙', traits: '当年办案的警察', status: v.zhouStatus, firstScene: 1, lastScene: idx }] : []),
    ];
    await book.commit(text, state);
  }
  return book;
}

function section(prompt: string, title: string): string {
  const i = prompt.indexOf(title);
  if (i < 0) return '<<no such section>>';
  const rest = prompt.slice(i + title.length);
  const j = rest.indexOf('\n【');
  return (j < 0 ? rest : rest.slice(0, j)).trim();
}

async function run(v: Variant, mode: Mode) {
  const book = await buildBook(v);
  const state = await book.state();
  const seen: Seen = { write: [], check: [] };
  const llm = routerLlm(mode, seen);
  const report = await writeNextScene(book, llm);
  const after = await book.state();
  const saved = await book.sceneText(report.index);
  const w = seen.write[0]!; const c = seen.check[0]!;
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, `${v.name}-${mode}-write.txt`), w);
  await writeFile(join(OUT, `${v.name}-${mode}-check.txt`), c);
  const mem = await Memory.load(book, state, { passages: true, passagesBefore: recentStart(state, LIMITS.recent) });
  const passageScenes = [...new Set(mem.passages.items.map((x: any) => x.key.split('-')[0]))];
  return {
    variant: v.name, mode,
    sceneChars: state.scenes.map((s: any) => s.chars),
    recentStart: recentStart(state, LIMITS.recent),
    passageCandidatesFromScenes: passageScenes,
    writeHasKey: w.includes(KEY),
    checkHasKey: c.includes(KEY),
    checkHasRecentSection: c.includes('【最近的原文】'),
    checkPassages: section(c, '【较早场次里相关的原文】').slice(0, 80),
    checkOpeningHasScene3: section(c, '【开头片段】').includes('牛皮纸袋'),
    checkCalls: seen.check.length,
    writeCalls: seen.write.length,
    attempts: report.attempts.map((a: any) => ({ attempt: a.attempt, problems: a.problems, issues: a.issues?.length ?? null })),
    savedIssues: report.issues?.length ?? null,
    savedHasSofaAllNight: saved.includes(EVIDENCE),
    savedMetrics: after.scenes.at(-1).metrics,
    bookDir: book.dir,
  };
}

const SUM = ['林晚接到周叙的电话，约好晚上见面。', '周叙冒雨来到林晚家，看着全家福说起林晓。', '周叙拿出旧笔录，说起改口的目击者和蓝色货车。'];
const variants: Variant[] = [
  // V1: finder's scenario: short 3-scene book, departure only at the end of scene 3, summary/status silent on it
  { name: 'V1-short', scenes: [S1, S2, S3], summaries: SUM, zhouStatus: '把旧卷宗交给了林晚' },
  // V2: realistic scene length (~1300 chars each), same departure at end of scene 3
  { name: 'V2-long', scenes: [S1 + '\n' + filler(1, 1000), S2 + '\n' + filler(2, 1000), filler(3, 1000) + '\n' + S3], summaries: SUM, zhouStatus: '把旧卷宗交给了林晚' },
  // V3 control: same departure, but in an old scene outside the recent window (scene 2 of 5; scenes 3-5 long)
  { name: 'V3-control-old', scenes: [S1, S2 + '\n' + DEPART, filler(3, 1300), filler(4, 1300), filler(5, 1300)],
    summaries: [SUM[0]!, SUM[1]!, '雨夜里街上很安静。', '第二天也在下雨。', '又过了一天。'], zhouStatus: '把旧卷宗交给了林晚' },
  // V4 mitigation: V1 but extracted status records the departure
  { name: 'V4-status-records', scenes: [S1, S2, S3], summaries: SUM, zhouStatus: '连夜赶回省城，不会再回来' },
];

const results = [];
for (const v of variants) for (const mode of ['oracle', 'omniscient'] as Mode[]) results.push(await run(v, mode));
for (const r of results) console.log(JSON.stringify({ ...r, bookDir: undefined, savedMetrics: undefined, attempts: r.attempts.map((a: any) => `${a.attempt}:${a.issues}`).join(' ') }));
