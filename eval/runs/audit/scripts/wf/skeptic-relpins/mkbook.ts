/**
 * Synthetic long-book builder (richer than test/helpers/longbook.ts):
 * growing cast, ~2.5 new hooks/scene with ~1 resolved/scene, ~3.4 facts/scene with evidence quotes,
 * 1-2 relations/scene, summaries ~85 chars, ~3% paragraphs > 200 chars. Rates match eval/runs books.
 * Deterministic (seeded). Never calls a model.
 */
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';

/** mulberry32: the float LCG used by test/helpers/longbook.ts loses precision and can fall into short cycles over long runs. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SUR = '赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳';
const GIV = '安柏辰丹恩帆归海航洁君凯岚雷敏宁琪然蓉森桐蔚曦行瑶颖哲知舟远涛松梅竹兰菊石泉川秋冬春夏雪霜云雨风';
export const PLACES = ['灯塔', '码头', '旧仓库', '医院', '派出所', '渡轮', '青石湾', '车站', '学校', '菜市场', '钟楼', '水塔', '造船厂', '盐田', '礁石滩', '老街', '茶馆', '邮局', '图书馆', '教堂', '废弃工厂', '海堤', '鱼市', '旅馆', '照相馆', '电报局', '面馆', '修车铺', '理发店', '药铺'];
export const THINGS = ['信封', '照片', '钥匙', '录音机', '车票', '日记', '怀表', '雨伞', '手机', '围巾', '铜纽扣', '地图', '账本', '胶卷', '戒指', '药瓶', '烟盒', '火柴', '船票', '旧报纸', '口琴', '手电筒', '铁盒', '发卡', '名片', '收据', '磁带', '望远镜', '指南针', '玻璃瓶'];
const MOODS = ['雨下得很大，街上没有人。', '天色很暗，路灯一盏接一盏亮起来。', '风从海上吹过来，带着咸味。', '屋里很安静，只有钟在走。', '她把外套裹紧了一点。', '远处传来轮船的汽笛声。', '潮水退得很远，露出黑色的礁石。', '玻璃上蒙着一层厚重的水汽。', '墙角的缝隙里长出了青苔。', '灯泡闪了两下，又亮了。'];

export interface Built { book: Book; state: State; dir: string; protagonist: string; }

export async function buildLongBook(scenes: number, opts: { seed?: number; dir?: string; longParaRate?: number } = {}): Promise<Built> {
  const r = rng(opts.seed ?? 11);
  const one = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const dir = opts.dir ?? await mkdtemp(join(tmpdir(), 'nh-lb-'));
  const book = await Book.create(dir, '长篇', { sceneChars: 800 });
  const state: State = { version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 };
  const used = new Set<string>();
  const newName = (): string => {
    for (;;) {
      const n = one([...SUR]) + one([...GIV]) + (r() < 0.5 ? one([...GIV]) : '');
      if (!used.has(n) && n.length >= 2) { used.add(n); return n; }
    }
  };
  const protagonist = '林晚';
  used.add(protagonist);
  state.characters.push({ name: protagonist, traits: '主角，三十岁，调查妹妹失踪的旧案', status: '刚收到照片', firstScene: 1, lastScene: 1 });
  for (let i = 0; i < 4; i++) state.characters.push({ name: newName(), traits: `开头就出场的人`, status: '处境不明', firstScene: 1, lastScene: 1 });

  for (let i = 1; i <= scenes; i++) {
    if (r() < 0.65) state.characters.push({ name: newName(), traits: `第${i}场出场，${one(PLACES)}的常客，性格谨慎`, status: '刚出场', firstScene: i, lastScene: i });
    const cast = [state.characters[0]!, ...Array.from({ length: 4 }, () => one(state.characters))];
    const people = [...new Set(cast.map((c) => c.name))];
    const sentence = () => {
      const p = one(people); const q = one(people.filter((x) => x !== p).concat(protagonist));
      return one([
        `${p}在${one(PLACES)}找到了${one(THINGS)}。`, `${p}把${one(THINGS)}交给了${q}。`, `${p}在${one(PLACES)}见过${q}。`,
        `${p}弄丢了${one(THINGS)}。`, `${p}和${q}在${one(PLACES)}吵了一架。`, `${p}一个人去了${one(PLACES)}。`,
      ]);
    };
    const paras: string[] = [];
    for (let k = 0; k < 12; k++) {
      let p = sentence() + one(MOODS) + sentence();
      if (r() < (opts.longParaRate ?? 0.03)) while (p.length < 260) p += one(MOODS) + sentence();
      paras.push(p);
    }
    const text = paras.join('\n');
    await writeFile(book.scenePath(i), text + '\n', 'utf8');
    // facts with evidence quoted from the text
    const nf = 3 + (r() < 0.4 ? 1 : 0);
    for (let k = 0; k < nf; k++) {
      const ev = one(paras).split('。')[0]! + '。';
      state.facts.push({ text: ev.replace(/。$/, ''), scene: i, evidence: ev });
    }
    // hooks: ~2.5 new per scene, ~1 resolved per scene
    const nh = r() < 0.5 ? 2 : 3;
    for (let k = 0; k < nh; k++) {
      const ev = one(paras).split('。')[0]! + '。';
      state.hooks.push({ id: `H${state.nextHookId++}`, text: `${one(THINGS)}为什么会出现在${one(PLACES)}，${one(people)}隐瞒了什么`, status: 'open', opened: i, evidence: ev });
    }
    const open = state.hooks.filter((h) => h.status === 'open' && h.opened < i);
    // resolve mostly recent hooks (models resolve what they just wrote about)
    const nres = Math.min(open.length, r() < 0.5 ? 1 : 2) - (r() < 0.3 ? 1 : 0);
    for (let k = 0; k < nres; k++) {
      const recent = open.filter((h) => h.status === 'open' && h.opened >= i - 10);
      const pool = recent.length ? recent : open.filter((h) => h.status === 'open');
      if (!pool.length) break;
      const h = one(pool); h.status = 'resolved'; h.resolved = i;
    }
    for (const c of state.characters) if (people.includes(c.name)) { c.lastScene = i; c.status = `在第${i}场之后去了${one(PLACES)}`; }
    if (people.length >= 2 && r() < 0.8) state.relations.push({ a: people[1]!, b: protagonist, relation: one(['邻居', '老同学', '房东', '同事', '线人', '远房表亲']), since: i, evidence: paras[0]!.slice(0, 20) });
    state.scenes.push({ index: i, source: 'generated', chars: text.replace(/\s/g, '').length, summary: `${sentence()}${sentence()}${sentence()}`.slice(0, 90), createdAt: '2026-11-24T00:00:00Z' });
  }
  await book.commit((await readFile(book.scenePath(scenes), 'utf8')).trim(), state);
  await book.setControlDoc('genre', '写实的悬疑故事。不出现超自然现象。');
  return { book, state, dir, protagonist };
}

export function fakeLlm(responses: string[]): Llm {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((x) => fauxAssistantMessage(x)));
  return new Llm(models, faux.getModel(), true);
}

/** Fake Llm that answers by step name (plan / write-N / check-N / extract / speakers-N / ask …) and records prompts. */
export class StepLlm {
  readonly calls: { step: string; prompt: string; output: string; stopReason: string; inputTokens: number; cachedTokens: number; outputTokens: number; ms: number; firstTokenMs: number | null }[] = [];
  constructor(private readonly answer: (step: string, prompt: string) => string) {}
  async call(o: { step: string; prompt: string; onDelta?: (d: string) => void }) {
    const output = this.answer(o.step.replace(/-retry\d+$/, ''), o.prompt);
    const rec = { step: o.step, prompt: o.prompt, output, stopReason: 'stop', inputTokens: 0, cachedTokens: 0, outputTokens: 0, ms: 0, firstTokenMs: 0 };
    this.calls.push(rec);
    return rec;
  }
  async json<T>(o: { step: string; prompt: string }, schema: { parse: (x: unknown) => T }): Promise<T> {
    const r = await this.call(o);
    return schema.parse(JSON.parse(r.output));
  }
}
