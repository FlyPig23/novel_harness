/**
 * 造一本很长的书，用来测检索：前面几十场里埋下一些具体的细节（“针”），
 * 其余都是用同一批人物、地点、物件拼出来的干扰内容，所以光靠人名找不到针。
 * 不调用模型，结果固定（用固定种子的伪随机数）。
 */
import { writeFile } from 'node:fs/promises';
import { Book, type State } from '../../src/book.js';

export interface Needle {
  /** 埋在第几场 */
  scene: number;
  /** 记在状态里的事实 */
  fact: string;
  /** 写进那一场正文里的一句 */
  passage: string;
  /** 和事实用词有重合的方向 */
  lexical: string;
  /** 意思相关、但换了说法的方向 */
  paraphrase: string;
}

export const NEEDLES: Needle[] = [
  { scene: 3, fact: '林晓左手腕上有一道月牙形的疤', passage: '她记得妹妹左手腕上那道月牙形的疤，是小时候爬灯塔栏杆划的。', lexical: '林晚注意到照片里妹妹手腕上的疤', paraphrase: '林晚想起妹妹手上的旧伤' },
  { scene: 5, fact: '周叙的警号是4027', passage: '周叙的警号是4027，这个数字她在卷宗封面上看过无数次。', lexical: '有人问起周叙当年的警号', paraphrase: '周叙亮出当年的证件' },
  { scene: 8, fact: '灯塔的备用钥匙藏在第三级台阶下面', passage: '父亲说过，灯塔的备用钥匙藏在第三级台阶下面，用油布包着。', lexical: '林晚去灯塔找那把备用钥匙', paraphrase: '林晚想办法进入那座塔' },
  { scene: 11, fact: '老金年轻时在渡轮上当过轮机员', passage: '老金年轻时在渡轮上当过轮机员，手上的老茧就是那时候磨出来的。', lexical: '老金说起他在渡轮上的日子', paraphrase: '老金回忆年轻时的工作' },
  { scene: 14, fact: '录音带的最后十秒被人剪掉了', passage: '她反复听那盘录音带，最后十秒明显被人剪掉了，接口处有一下杂音。', lexical: '林晚重听录音带，发现结尾被剪掉了', paraphrase: '林晚发现录音不完整' },
  { scene: 17, fact: '许医生的诊所在菜市场后面的二楼', passage: '许医生的诊所在菜市场后面的二楼，楼梯口挂着一块褪色的牌子。', lexical: '林晚去许医生的诊所', paraphrase: '林晚去找那位大夫' },
  { scene: 20, fact: '沈姨养了一只叫阿灰的猫', passage: '沈姨养了一只叫阿灰的猫，总趴在窗台上晒太阳。', lexical: '沈姨的猫阿灰不见了', paraphrase: '沈姨家的宠物走丢了' },
  { scene: 23, fact: '林晓失踪那天穿着一双红色雨靴', passage: '那天林晓穿着一双红色雨靴，踩着水坑跑出了门。', lexical: '林晚在仓库里发现一只红色雨靴', paraphrase: '林晚在仓库发现妹妹的鞋' },
  { scene: 26, fact: '陈默的左耳听不见', passage: '陈默的左耳听不见，说话时总是侧过身，用右边对着人。', lexical: '陈默的左耳又疼了起来', paraphrase: '陈默没听清她说的话' },
  { scene: 29, fact: '阿哲骑一辆黑色摩托车，车牌尾号77', passage: '阿哲骑一辆黑色摩托车，车牌尾号77，发动起来声音很响。', lexical: '一辆黑色摩托车停在楼下', paraphrase: '楼下停着阿哲的车' },
];

const PEOPLE = ['林晚', '周叙', '林晓', '陈默', '老金', '许医生', '阿哲', '沈姨'];
const PLACES = ['灯塔', '码头', '旧仓库', '医院', '派出所', '渡轮', '青石湾', '车站', '学校', '菜市场'];
const THINGS = ['信封', '照片', '钥匙', '录音机', '车票', '日记', '怀表', '雨伞', '手机', '围巾'];
const MOODS = ['雨下得很大，街上没有人。', '天色很暗，路灯一盏接一盏亮起来。', '风从海上吹过来，带着咸味。', '屋里很安静，只有钟在走。', '她把外套裹紧了一点。', '远处传来轮船的汽笛声。'];

function rng(seed: number) {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
}

/** 一本 scenes 场的书，针按 NEEDLES 埋好。返回书和针在 state.facts 里的位置。 */
export async function longBook(dir: string, scenes = 200, needles = NEEDLES): Promise<Book> {
  const r = rng(7);
  const one = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const sentence = () => {
    const p = one(PEOPLE);
    const q = one(PEOPLE.filter((x) => x !== p));
    return one([
      `${p}在${one(PLACES)}找到了${one(THINGS)}。`,
      `${p}把${one(THINGS)}交给了${q}。`,
      `${p}在${one(PLACES)}见过${q}。`,
      `${p}弄丢了${one(THINGS)}。`,
      `${p}和${q}在${one(PLACES)}吵了一架。`,
      `${p}一个人去了${one(PLACES)}。`,
    ]);
  };

  const book = await Book.create(dir, '长篇检索测试', { sceneChars: 800 });
  const state: State = {
    version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1,
  };
  PEOPLE.forEach((name, i) => state.characters.push({ name, traits: `第${i + 1}个出场的人`, status: '处境不明', firstScene: 1, lastScene: 1 }));
  let last = '';
  for (let i = 1; i <= scenes; i++) {
    const needle = needles.find((n) => n.scene === i);
    const paras: string[] = [];
    for (let k = 0; k < 10; k++) paras.push(sentence() + one(MOODS) + sentence());
    if (needle) paras.splice(4, 0, needle.passage);
    const text = paras.join('\n');
    await writeFile(book.scenePath(i), text + '\n', 'utf8');
    last = text;
    const facts = [sentence(), sentence(), sentence()].map((t) => t.replace(/。$/, ''));
    if (needle) facts.splice(1, 0, needle.fact);
    for (const f of facts) state.facts.push({ text: f, scene: i });
    if (r() < 0.6) state.hooks.push({ id: `H${state.nextHookId++}`, text: `${one(THINGS)}是谁留在${one(PLACES)}的`, status: 'open', opened: i });
    for (const c of state.characters) if (r() < 0.3) c.lastScene = i;
    state.scenes.push({ index: i, source: 'generated', chars: text.length, summary: `${sentence()}${sentence()}`, createdAt: '2026-11-24T00:00:00Z' });
  }
  await book.commit(last, state);
  await book.setControlDoc('genre', '写实的悬疑故事。不出现超自然现象。');
  return book;
}
