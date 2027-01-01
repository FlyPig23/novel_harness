/** 一本书在磁盘上的样子：配置、控制文档、权威状态、分场正文、运行记录。 */
import { draftFolder } from './originals.js';
import { diagnostic } from './diagnostics.js';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, access, writeFile } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import { z } from 'zod';
import { manuscriptJournal, parseProblem, publishManuscript, recoverManuscript, resolvesInside, writeAtomic } from './manuscript-storage.js';
import { syncAcceptance } from './acceptance.js';
import { AliasClaimSchema } from './entities.js';
import { FactKindSchema } from './world.js';
import { rebase, reopenRemoved } from './removed.js';
export { writeAtomic } from './manuscript-storage.js';

/** UTF-16 半开区间，与网页段落编辑、搜索共用同一份未整理空白的正文。 */
export const OriginSchema = z.object({
  scene: z.number().int().positive(),
  revision: z.string(),
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
});
export type Origin = z.infer<typeof OriginSchema>;
const ProofSchema = z.object({ origin: OriginSchema, evidence: z.string() });
export const CharacterSchema = z.object({
  /** 初次出现时的名字作为身份键。后来改用全名仍沿用原键。 */
  id: z.string().optional(),
  name: z.string().min(1),
  /** 正文里对这个人的其他叫法（“二叔”“老许”）；加入称呼之前写的书没有这一项 */
  aliases: z.array(z.string()).optional(),
  traits: z.string(),
  status: z.string(),
  statusProof: ProofSchema.optional(),
  traitsProof: ProofSchema.optional(),
  firstScene: z.number().int(),
  lastScene: z.number().int(),
});
export const HookEventSchema = z.object({
  kind: z.enum(['progress', 'answer', 'retract']),
  /** 复核只确认了部分内容。这条叙述只能作为待核线索。 */
  tentative: z.boolean().optional(),
  /** 只确认人物作出的答复或对约定称呼的解释。它不能证明回答中提到的事实际发生过。 */
  spoken: z.boolean().optional(),
  /** 从 1 开始。复合问题的每一问有独立的答案，可以单独推翻。 */
  part: z.number().int().positive(),
  text: z.string(),
  evidence: z.string(),
  origin: OriginSchema,
});
export type HookEvent = z.infer<typeof HookEventSchema>;
export const HookSchema = z.object({
  id: z.string(),
  text: z.string(),
  status: z.enum(['open', 'resolved']),
  opened: z.number().int(),
  resolved: z.number().int().optional(),
  /** 原文里能找到的依据 */
  evidence: z.string().optional(),
  origin: OriginSchema.optional(),
  questions: z.array(z.string()).optional(),
  events: z.array(HookEventSchema).optional(),
});
export const FactSchema = z.object({
  text: z.string(), scene: z.number().int(), evidence: z.string().optional(),
  /** 旧书的条目没有分类。人物说法和知情范围不当作客观事实。 */
  kind: FactKindSchema.optional(),
  holder: z.string().optional(),
  origin: OriginSchema.optional(),
  /** 替代事实所在的原文。旧条目仍可用于查历史。 */
  until: OriginSchema.extend({
    evidence: z.string(),
    /** 只有明确的替代才把旧检索词交给新记录，推翻一个答案不代表有新答案。 */
    reason: z.enum(['replaced', 'retracted']).optional(),
  }).optional(),
});
export const TurnSchema = z.object({ choice: z.string(), cost: z.string(), result: z.string() });
export type Turn = z.infer<typeof TurnSchema>;
export const TurnProofSchema = z.object({
  field: z.enum(['choice', 'cost', 'result']), evidence: z.string(), origin: OriginSchema,
});
export const ChangeSchema = z.object({
  cause: z.string(), effect: z.string(), causeAt: OriginSchema, effectAt: OriginSchema,
});
export type Change = z.infer<typeof ChangeSchema>;
/**
 * 人物关系：a 是 b 的 relation（比如 a=周叙，b=林晚，relation=前男友）。
 * 一对人物的关系变了，不改旧的那条，而是给它记上 until，再加一条新的：之前是什么关系也要知道。
 */
export const RelationSchema = z.object({
  a: z.string().min(1),
  b: z.string().min(1),
  relation: z.string().min(1),
  /** 第几场记下的 */
  since: z.number().int(),
  /** 从第几场起被新的关系取代；还成立就没有这一项 */
  until: z.number().int().optional(),
  /** 原文里能找到的依据 */
  evidence: z.string().optional(),
  origin: OriginSchema.optional(),
  /** 同一场另有一条关系时也保留那句原文，不将两条证据拼接。 */
  otherProofs: z.array(ProofSchema).optional(),
});
export const SceneMetaSchema = z.object({
  index: z.number().int().min(1),
  source: z.enum(['imported', 'generated']),
  chars: z.number().int(),
  words: z.number().int().nonnegative().optional(),
  summary: z.string(),
  createdAt: z.string(),
  /** 每次保存一场都换一个标识，供网页识别重写后的同一场。旧书沿用 createdAt。 */
  revision: z.string().optional(),
  /** 直接用外部编辑器改稿不会改变 revision。核对当时用于提取的正文，旧书重建后补齐。 */
  contentHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  /** 写这一场时用户给的方向；重写时沿用。辅助创作的场次里是作者对这一次润色、扩写的要求 */
  direction: z.string().optional(),
  /** 计划与成稿分开存。只有 changes 和悬念的 events 表示正文里的进展。 */
  turn: TurnSchema.optional(),
  performed: z.array(TurnProofSchema).optional(),
  changes: z.array(ChangeSchema).optional(),
  /** A question about a change of viewpoint, or an author's scoped annotation.
   * The passage is verbatim. Neither a suggestion nor an answer is a world fact. */
  knowledgeChecks: z.array(ProofSchema.extend({
    holder: z.string().min(1).max(80), note: z.string().max(180).optional(), manual: z.literal(true).optional(), detached: z.literal(true).optional(),
  })).optional(),
  plannedHooks: z.array(z.string()).optional(),
  /** 规划提示里轮到的旧线索。模型可以不选，轮换时仍给别的线索机会。 */
  suggestedHooks: z.array(z.string()).optional(),
  /** 作者可主动确认采纳。换稿或改动正文后重新确认。 */
  acceptedAt: z.string().optional(),
  /** 初稿的生成耗时和作者手改记录，重建记忆时不和旧稿的质量分数一起清除。 */
  generationMs: z.number().int().nonnegative().optional(),
  manualEdits: z.object({
    count: z.number().int().positive(), touched: z.number().int().nonnegative(),
    /** 仅统计作者勾选保存的编辑用时。不保存每次打开编辑器的时间、按键或中间稿。 */
    timing: z.object({ count: z.number().int().positive(), ms: z.number().int().nonnegative() }).optional(),
  }).optional(),
  /**
   * 辅助创作：这一场是照作者自己写的稿子润色（polish）或者照作者的框架扩写（expand）出来的。
   * draft 是原稿在 drafts/ 里的文件名；重写这一场时还是照这份原稿来。
   */
  assist: z.object({ mode: z.enum(['polish', 'expand']), draft: z.string(), sceneChars: z.number().int().positive().optional() }).optional(),
  /** 同一次“原样收下”的各场共用一个标识，导出时连回作者交来的原文。 */
  keepGroup: z.string().optional(),
  metrics: z.object({
    selfRepeat: z.number(),
    overlapPrev: z.number(),
    /** 和前文连续相同的最长一段有多少字（不算标点）；加入这项检查之前写的场次没有 */
    copyChars: z.number().int().optional(),
    attempts: z.number().int(),
    /** 最终保存的这一版里，一致性检查仍然认为矛盾的条数；没有检查过就没有这一项 */
    issues: z.number().int().optional(),
  }).optional(),
});
export const StateSchema = z.object({
  version: z.literal(1),
  scenes: z.array(SceneMetaSchema),
  characters: z.array(CharacterSchema),
  /** 只保留有出处的旧人物状态。按当时的名字保存，后文改名不改写过去。 */
  priorDescriptions: z.array(ProofSchema.extend({
    name: z.string(), field: z.enum(['traits', 'status']), value: z.string(), until: ProofSchema,
  })).optional(),
  entityLinks: z.array(AliasClaimSchema.extend({ id: z.string(), origin: OriginSchema })).optional(),
  hooks: z.array(HookSchema),
  facts: z.array(FactSchema),
  /** 加入人物关系之前写的书没有这一项 */
  relations: z.array(RelationSchema).default([]),
  nextHookId: z.number().int().min(1),
  /**
   * 作者删掉的事实和悬念（见 removed.ts）。留着才能放回去，撤回和改稿重新整理资料时也靠它不让删掉的回来。
   * 没删过的书没有这一项
   */
  removed: z.object({ facts: z.array(FactSchema), hooks: z.array(HookSchema) }).optional(),
});
export type Character = z.infer<typeof CharacterSchema>;
export type Hook = z.infer<typeof HookSchema>;
export type Fact = z.infer<typeof FactSchema>;
export type Relation = z.infer<typeof RelationSchema>;
export type SceneMeta = z.infer<typeof SceneMetaSchema>;
export const SceneTargetSchema = SceneMetaSchema.pick({ index: true }).extend({ revision: z.string() });
export type SceneTarget = z.infer<typeof SceneTargetSchema>;
export const sceneRevision = (scene: SceneMeta): string => scene.revision ?? scene.createdAt;
export type State = z.infer<typeof StateSchema>;

export const LanguageSchema = z.enum(['zh', 'en']);
export type Language = z.infer<typeof LanguageSchema>;
export const ConfigSchema = z.object({
  /** Language of new prose and story records. Missing in books created before bilingual support. */
  language: LanguageSchema.optional(),
  title: z.string(),
  model: z.string(),
  baseUrl: z.string(),
  /** 用 API 服务时，从这个环境变量读密钥；本地服务留空 */
  apiKeyEnv: z.string().optional(),
  /** 发请求时关闭思考（Qwen 等思考模型写正文时建议关闭） */
  disableThinking: z.boolean(),
  /** 每一场的目标字数 */
  sceneChars: z.number().int().min(200),
  /** 写作时附带多少字最近原文 */
  recentChars: z.number().int().min(500),
  /** 导入旧稿时每块多少字符 */
  importChunk: z.number().int().min(500),
  /** 重复太多时最多重写几次 */
  maxRetries: z.number().int().min(0),
  /** 判定“重复太多”的阈值 */
  selfRepeatMax: z.number(),
  overlapPrevMax: z.number(),
  /** 和前文连续相同的一段（不算标点）超过这么多字也重写：一整句照抄时，占比可能还不到 overlapPrevMax */
  copyCharsMax: z.number().int().min(8),
  /** 写完后让模型对照前文资料检查矛盾，有矛盾就重写（和查重共用 maxRetries） */
  consistencyCheck: z.boolean(),
  /** 按这一场要写的内容去找相关的旧资料和旧原文；关掉就只按新旧挑（用来对比检索的效果） */
  retrieval: z.boolean(),
  /** 可选：在同一个服务上用这个模型补选事实编号。留空不发额外请求。 */
  retrievalModel: z.string().optional(),
  /** 改稿重放时允许复用输入完全一致的提取与证据复核。 */
  extractionCache: z.boolean().optional(),
  /** 记下人物关系，写作和检查时附上出场人物之间的关系；关掉就不记也不附（用来对比效果） */
  relations: z.boolean(),
  /**
   * 称呼检查：模型标出含亲属称呼的对话是谁说的，代码按人物关系看称呼对不对（二叔的女儿不该管父亲叫“二叔”），
   * 不对就带着问题重写。要先打开 relations
   */
  addressCheck: z.boolean(),
  /** 发出请求后，等模型开始回答最多多少秒：本地模型排队、加载、读长提示词都算在里面 */
  firstTokenTimeoutSec: z.number().int().positive().optional(),
  /** 开始回答以后，两段输出之间最多停多少秒 */
  idleTimeoutSec: z.number().int().positive().optional(),
});
export type Config = z.infer<typeof ConfigSchema>;

export const DEFAULT_CONFIG: Omit<Config, 'title'> = {
  language: 'zh',
  model: 'qwen3.8-novel',
  baseUrl: 'http://127.0.0.1:11434/v1',
  disableThinking: true,
  sceneChars: 1200,
  recentChars: 2400,
  importChunk: 3000,
  maxRetries: 2,
  selfRepeatMax: 0.05,
  overlapPrevMax: 0.06,
  copyCharsMax: 20,
  consistencyCheck: true,
  retrieval: true,
  relations: true,
  addressCheck: false,
  firstTokenTimeoutSec: 1200,
  idleTimeoutSec: 300,
};

export const emptyState = (): State => ({ version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 });

const INTENT_TEMPLATE = `# 作者意图

（这本书长期想写成什么：题材、基调、主线、结局方向。写作时每一场都会参考这里。）
`;
const FOCUS_TEMPLATE = `# 当前重点

（最近几场要把注意力放在哪里。随时可以改。）
`;
const GENRE_TEMPLATE = `# 题材约定

（这本书是什么题材，这个题材里不能出现什么。规划、写作和一致性检查都以它为准。留空的话，写下一场之前会根据作者意图和开头自动写一句。）
`;

const RELATIONS_TEMPLATE = `# 人物关系

（作者写定的人物关系，一行一条，比如“周叙是林晚的表哥，林晚还不知道”。规划、写作和一致性检查都以这里为准；这里写到的两个人，写作时不再从正文里记他们的关系。不写也可以：写作时会从正文里记下人物关系。）
`;

const LORE_TEMPLATE = `# 词条

（作者写定的专业词、自造词和情境该怎么写。每条以“## 名称”开头，下面写三行：“触发：”写方向和正文里提到哪些词时要用这一条，用顿号隔开，名称本身不用再写；“写法：”写该怎么写，不超过 150 字；“不能同段出现：”写不该和它写在同一段的词，可以不写。提到触发词的时候，规划、写作和一致性检查都以这里为准。）
`;

export type ControlDoc = 'intent' | 'focus' | 'genre' | 'relations' | 'lore' | 'style';
const CONTROL_DOCS: Record<ControlDoc, { file: string; title: string; template: string }> = {
  intent: { file: 'intent.md', title: '# 作者意图', template: INTENT_TEMPLATE },
  focus: { file: 'focus.md', title: '# 当前重点', template: FOCUS_TEMPLATE },
  style: { file: 'style.md', title: '# 本书写法', template: '# 本书写法\n' },
  genre: { file: 'genre.md', title: '# 题材约定', template: GENRE_TEMPLATE },
  relations: { file: 'relations.md', title: '# 人物关系', template: RELATIONS_TEMPLATE },
  lore: { file: 'lore.md', title: '# 词条', template: LORE_TEMPLATE },
};

const EN_DOCS: Record<ControlDoc, string> = {
  intent: 'Describe the story, point of view, voice and long-term direction.',
  style: 'How should this book sound? Enter one preference per line. Current instructions take priority.',
  genre: 'Set the genre and its limits. Leave empty to infer them from the opening.',
  focus: 'What matters next? Use Advance H1 or Hold H1 to guide an open thread.',
  relations: 'Write one relationship per line. Example: Mara is Ben’s sister.',
  lore: 'Use ## Name followed by Triggers:, Description: and optionally Avoid: on separate lines.',
};
const englishDoc = (which: ControlDoc) => '<!-- novel-harness: ' + EN_DOCS[which] + ' -->\n\n';

const templateLines = (t: string): string[] => t.split('\n').map((l) => l.trim()).filter(Boolean);

const exists = (p: string) => access(p).then(() => true, () => false);
const pad = (i: number) => String(i).padStart(4, '0');
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
// 保存时会整理文件尾的换行。行首空格、段落间的换行都会影响引文坐标，必须原样核对。
export const sceneContentHash = (text: string) => sha256(text.trimEnd());
export const sameSceneText = (meta: SceneMeta, raw: string) =>
  !meta.contentHash || meta.contentHash === sceneContentHash(raw);

export class ChangedScene extends Error {
  readonly status = 409;
  constructor(readonly index: number) {
    super(diagnostic('第 ' + index + ' 场原文在程序外改过，记忆仍是旧版。请用 bin/nh rebuild-memory 书目录 更新记忆。',
      `Scene ${index} was edited outside the app. Run bin/nh rebuild-memory <book> to refresh the story records.`));
  }
}
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const tryJson = (s: string): unknown => { try { return JSON.parse(s); } catch { return undefined; } };
/** 恢复时要让作者知道的话写到 stderr：终端里、nh serve 的窗口里都看得到。写不出去（stderr 已经关了）不能反过来让恢复失败 */
const notice = (text: string) => { try { process.stderr.write(text + '\n'); } catch { /* 见上 */ } };

/**
 * 读书里的文件之前调用：解析掉符号链接以后，文件还在书的文件夹里才读。
 * 别人给的书里，lore.md、scenes/0001.txt、prompts/plan.md 都可以是指向 ~/.ssh/… 的符号链接，
 * 读进来就进了提示词，也进了 runs/ 的记录。文件不存在时不报错，照各处原来的逻辑走。
 */
export async function ensureInsideBook(dir: string, path: string): Promise<void> {
  if ((await resolvesInside(dir, path)) === false) {
    throw new Error(diagnostic(`${relative(dir, path)} 指向书的文件夹以外，没有读取。要用这份内容，把它复制进书的文件夹`,
      `${relative(dir, path)} points outside the book. Copy the file into the book folder before using it.`));
  }
}

/** state.json 丢了、坏了时告诉作者去哪找旧的：都是程序平时留下的，要不要拿来用由作者定，程序不自动覆盖 */
const BACKUPS_EN = 'The last history/*.json file predates the final scene. See trash/*.state.json or trash/manuscript-*/state.json for earlier backups.';
const STATE_BACKUPS = 'history/ 里编号最大的 .json 是写最后一场之前的状态；trash/ 下的 *.state.json 和 trash/manuscript-*/state.json 是历次撤回、改稿之前的状态';

const REWRITE_MARK = '.nh-rewrite.json';
/**
 * 重写标记：重写时撤回了哪一场，它的正文和两份备份在 trash/ 里叫什么。
 * 标记是磁盘上的文件，内容不能全信：文件名不带目录，只认“字母数字、下划线、连字符 + 固定后缀”，被改过的标记指不到书外面。
 */
const RewriteMarkSchema = z.object({
  index: z.number().int().min(1),
  trashed: z.string().regex(/^[\w-]+\.txt$/),
  backups: z.tuple([z.string().regex(/^[\w-]+\.state\.json$/), z.string().regex(/^[\w-]+\.history\.json$/)]),
  /** 撤回后写下的 state.json 的 sha256（按文件字节算）：书还停在这个样子才往回放 */
  after: z.string().regex(/^[0-9a-f]{64}$/),
  /** 被撤回的正文的 sha256：正文已经回到 scenes/ 里时，靠它确认那一份就是原稿，不是没存完的新稿 */
  text: z.string().regex(/^[0-9a-f]{64}$/),
});
type RewriteMark = z.infer<typeof RewriteMarkSchema>;

export interface ManuscriptChanges {
  scenes: Map<number, string | null>;
  /** 整书重建时逐份读取已经备好的快照，避免同时驻留所有历史版本。 */
  history: ReadonlyMap<number, State | null | (() => Promise<State>)>;
  state: State;
}

/** 撤回了哪一场，和把它放回去要用的东西（见 Book.restore） */
export interface Undone {
  index: number;
  /** 正文移到了哪里 */
  trashed: string;
  /** 撤回前的 state.json */
  before: string;
  /** 撤回后写下的 state.json：放回去之前用它确认书没被别的改动过 */
  after: string;
  /** 这一场的撤回记录（history/NNNN.json） */
  snapshot: string;
  /** trash/ 里撤回前的 state.json 和撤回记录的备份 */
  backups: string[];
  /** 撤回时这一场的正文文件本来就不在 scenes/ 里：只恢复了状态，trashed 那个位置没有文件 */
  textMissing?: true;
}

export class Book {
  // Locked views can reuse this book's in-process retrieval index.
  private indexKey = {};
  get indexOwner() { return this.indexKey; }
  /** Per-process model choices for the local editor. Never persisted to book.json. */
  constructor(readonly dir: string, private readonly runtimeModels: Readonly<{
    model?: string; retrievalModel?: string;
  }> = {}) {}
  private holdsWriteLock = false;

  /** 锁从读取写作状态一直持有到提交或回滚。只有传给 work 的 Book 能复用这把锁。 */
  async withWriteLock<T>(work: (locked: Book) => Promise<T>): Promise<T> {
    if (this.holdsWriteLock) return work(this);
    const { DatabaseSync } = await import('node:sqlite');
    // SQLite 的写事务只用来锁住这个文件。进程退出会自动解锁，原稿仍然存放在原来的文件里。
    const lock = new DatabaseSync(join(this.dir, '.nh-write.lock'));
    const locked = new Book(this.dir, this.runtimeModels);
    locked.indexKey = this.indexKey;
    try {
      try {
        lock.exec('BEGIN IMMEDIATE');
      } catch (e) {
        if ((e as { errcode?: number }).errcode === 5) { // SQLITE_BUSY
          throw Object.assign(new Error(diagnostic('这本书正在写入，等当前操作完成后再试。',
            `This book is being updated. Wait for the current operation to finish and retry.`)), { status: 409 });
        }
        throw e;
      }
      locked.holdsWriteLock = true;
      await recoverManuscript(this.dir);
      // 只在真正取得锁的这条路上做：重写全程持锁，嵌套进来的调用（上面第一行就返回了）不会把刚撤回的一场放回去
      await locked.recoverRewrite();
      return await work(locked);
    } finally {
      locked.holdsWriteLock = false;
      lock.close();
    }
  }

  get configPath() { return join(this.dir, 'book.json'); }
  get statePath() { return join(this.dir, 'state.json'); }
  get intentPath() { return join(this.dir, 'intent.md'); }
  get focusPath() { return join(this.dir, 'focus.md'); }
  /** 重写进行中的标记（见 undo、recoverRewrite）。放在书的根目录：trash/ 和 scenes/ 里只放稿子和备份 */
  get rewriteMarkPath() { return join(this.dir, REWRITE_MARK); }
  docPath(which: ControlDoc) { return join(this.dir, CONTROL_DOCS[which].file); }
  scenePath(i: number) { return join(this.dir, 'scenes', `${pad(i)}.txt`); }
  /** 写入第 i 场之前的状态，撤回时恢复 */
  historyPath(i: number) { return join(this.dir, 'history', `${pad(i)}.json`); }

  static async create(dir: string, title: string, overrides: Partial<Config> = {}): Promise<Book> {
    await mkdir(dir, { recursive: true });
    const book = new Book(dir);
    await book.withWriteLock(async () => {
      if (await exists(book.configPath)) throw new Error(diagnostic(`这里已经有一本书了：${dir}`, `A book already exists in ${dir}.`));
      const config = ConfigSchema.parse({ ...DEFAULT_CONFIG, ...overrides, title });
      // book.json 是最后写的，它不在有两种可能：上次建书做到一半（state.json 还没有，或者是空的）；
      // 或者一本写了很久的书丢了 book.json。后一种不能当成新书把 state.json 清空：每一场记了什么全在里面。
      // 所以先看清楚再动手，下面的报错都发生在写任何文件之前
      let old: string | undefined;
      try {
        old = await readFile(book.statePath, 'utf8');
      } catch (e) {
        if (!missing(e)) throw new Error(diagnostic(`这里的 state.json 读不了（${errorText(e)}），没有改动任何文件：${dir}`,
          `Cannot read state.json in ${dir} (${errorText(e)}). No files were changed.`));
      }
      const texts = (await readdir(join(dir, 'scenes')).catch(() => [] as string[])).filter((f) => /^\d{4,}\.txt$/.test(f));
      if (old === undefined) {
        if (texts.length) {
          throw new Error(diagnostic(`这里有一本书的正文（scenes/ 里有 ${texts.length} 个场次文件），但缺 book.json 和 state.json，没有改动任何文件：${dir}\n`
            + `每一场的概括、人物、悬念和事实都记在 state.json 里，不能补一份空的。先把它找回来，再重新 init：${STATE_BACKUPS}。`,
            `Found ${texts.length} scene files in ${dir}, but both book.json and state.json are missing. No files were changed. Restore state.json before initializing. ${BACKUPS_EN}`));
        }
      } else {
        try {
          StateSchema.parse(JSON.parse(old));
        } catch (e) {
          // 一场正文都没有时多说一句：建书做到一半断了电，留下的可能就是一份写坏的空状态，这时没有旧状态可换，删掉重来就行。
          // 有正文时不提“删掉”：那份 state.json 哪怕只剩半截，也可能是找回各场记录的唯一线索
          throw new Error(diagnostic(`这里的 state.json 在，但读不出来（${parseProblem(e, 'zh')}），没有改动任何文件：${dir}\n`
            + `可以先拿旧的状态换掉它，再重新 init：${STATE_BACKUPS}。`
            + (texts.length ? '' : 'scenes/ 里一场正文都没有：这要是一本还没开始写的新书（上次建书做到一半），删掉 state.json 再 init 就行。'),
            `Cannot read state.json in ${dir} (${parseProblem(e, 'en')}). No files were changed. Restore a valid copy before initializing. ${BACKUPS_EN}`));
        }
      }
      await mkdir(join(dir, 'scenes'), { recursive: true });
      await mkdir(join(dir, 'runs'), { recursive: true });
      // 已经有 state.json 就原样留着（空的也好，写了很多场的也好），下面只补 book.json 和缺的控制文档
      if (old === undefined) await writeAtomic(book.statePath, JSON.stringify(emptyState(), null, 2) + '\n');
      for (const which of Object.keys(CONTROL_DOCS) as ControlDoc[]) {
        if (which === 'style') continue; // Opt in when the author saves the first rule.
        if (!(await exists(book.docPath(which)))) await writeAtomic(book.docPath(which), config.language === 'en' ? englishDoc(which) : CONTROL_DOCS[which].template);
      }
      await writeAtomic(book.configPath, JSON.stringify(config, null, 2) + '\n');
    });
    return book;
  }

  /** Reading the interface preference must not prevent undo, export or repair
   * when the rest of book.json is missing or invalid. Never follow an external link. */
  async languageHint(): Promise<Language> {
    try {
      await ensureInsideBook(this.dir, this.configPath);
      const raw = await readFile(this.configPath, 'utf8');
      try { return JSON.parse(raw)?.language === 'en' ? 'en' : 'zh'; }
      catch { return /(?:^|,)\s*"language"\s*:\s*"en"/m.test(raw.replace(/^\s*\{/, '')) ? 'en' : 'zh'; }
    } catch { return 'zh'; }
  }

  async config(): Promise<Config> {
    if (!(await exists(this.configPath))) throw new Error(diagnostic(`不是一本书的文件夹（找不到 book.json）：${this.dir}`,
      `Missing book.json in ${this.dir}. Open a book folder or run bin/nh init first.`));
    await ensureInsideBook(this.dir, this.configPath);
    const text = await readFile(this.configPath, 'utf8');
    try {
      const config = ConfigSchema.parse({ ...DEFAULT_CONFIG, ...JSON.parse(text) });
      if (this.runtimeModels.model) config.model = this.runtimeModels.model;
      if (this.runtimeModels.retrievalModel) config.retrievalModel = this.runtimeModels.retrievalModel;
      return config;
    } catch (e) {
      throw new Error(diagnostic(`book.json 读不出来（${parseProblem(e, 'zh')}）：${this.configPath}\n`
        + '可能是手改时写错了，或者写到一半时断电。书稿（state.json、scenes/）没有动。'
        + '改好它；实在改不好就删掉它再重新 init：已有的 state.json 和正文不会动，配置要重新填。',
        `Cannot read ${this.configPath} (${parseProblem(e, 'en')}). Check the configuration and repair the JSON. The manuscript and state.json are unchanged.`), { cause: e });
    }
  }

  /** Keep custom book.json properties and all existing prose intact. */
  async setLanguage(language: Language, base?: Language): Promise<void> {
    if (!this.holdsWriteLock) return this.withWriteLock((locked) => locked.setLanguage(language, base));
    await ensureInsideBook(this.dir, this.configPath);
    const current = (await this.config()).language ?? 'zh';
    if (base !== undefined && current !== base) {
      throw Object.assign(new Error(diagnostic('书稿语言已改变，请刷新后再保存。', 'Book language changed. Refresh before saving.')), { status: 409 });
    }
    if (current === LanguageSchema.parse(language)) return;
    const raw = JSON.parse(await readFile(this.configPath, 'utf8'));
    await writeAtomic(this.configPath, JSON.stringify({ ...raw, language }, null, 2) + '\n');
  }

  async state(): Promise<State> {
    // 报错放在 work 里面：readConsistent 发现读的过程中书稿换了版本时会重读，“正在写入”的 409 也照旧从它那里出来
    return this.readConsistent(async () => {
      const text = await readFile(this.statePath, 'utf8');
      try {
        return StateSchema.parse(JSON.parse(text));
      } catch (e) {
        throw new Error(diagnostic(`state.json 读不出来（${parseProblem(e, 'zh')}）：${this.statePath}\n`
          + `可能是写到一半时断电或者磁盘满了。正文（scenes/）没有动，程序也不会自动拿旧的状态覆盖它；可以自己换回一份旧的：${STATE_BACKUPS}。`,
          `Cannot read ${this.statePath} (${parseProblem(e, 'en')}). The manuscript is unchanged. Restore a valid state if needed. ${BACKUPS_EN}`), { cause: e });
      }
    });
  }

  /** 读一次完整的编辑版本。work 只读，若读取期间提交或恢复了另一版本，可重新执行。 */
  async readConsistent<T>(work: () => Promise<T>): Promise<T> {
    if (this.holdsWriteLock) return work();
    for (;;) {
      const before = await manuscriptJournal(this.dir);
      if (before && before.phase !== 'idle') {
        // withWriteLock 在进入回调前恢复中断的事务；若另一个写入者还在发布则返回 409。
        await this.withWriteLock(async () => {});
        continue;
      }
      const result = await Promise.resolve().then(work).then(
        (value) => ({ ok: true, value } as const), (error: unknown) => ({ ok: false, error } as const),
      );
      const after = await manuscriptJournal(this.dir);
      if (before?.id !== after?.id || before?.phase !== after?.phase) continue;
      if (!result.ok) throw result.error;
      return result.value;
    }
  }

  /** 控制文档，去掉模板里的标题和括号说明。旧书没有这个文件时当作空的。 */
  async controlDoc(which: ControlDoc): Promise<string> {
    const p = this.docPath(which);
    if (!(await exists(p))) return '';
    await ensureInsideBook(this.dir, p);
    // 只去掉模板自带的标题和说明行；作者自己写的行，哪怕是 # 开头或者整行括号，都要保留
    const skip = new Set(templateLines(CONTROL_DOCS[which].template));
    skip.add(englishDoc(which).trim());
    return (await readFile(p, 'utf8'))
      .split('\n')
      .filter((l) => !skip.has(l.trim()))
      .join('\n')
      .trim();
  }

  /**
   * 写作、导入之前查一遍控制文档的编码。这几个文件是作者用自己的编辑器改的：中文 Windows 上另存成 GBK、
   * 或者用 PowerShell 的 > 写成 UTF-16 的，按 UTF-8 读是满篇“�”，照样进提示词，模型对着乱码写，作者看不出原因。
   * 只查不改：controlDoc 照旧宽松地读，网页和 /status 还能把内容显示出来，作者看得到、也能在网页里重写一遍。
   */
  async assertControlDocsReadable(): Promise<void> {
    for (const which of Object.keys(CONTROL_DOCS) as ControlDoc[]) {
      const p = this.docPath(which);
      if (!(await exists(p))) continue;
      await ensureInsideBook(this.dir, p);
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(await readFile(p));
      } catch (e) {
        if (!(e instanceof TypeError)) throw e;
        throw new Error(diagnostic(`${basename(p)} 不是 UTF-8 编码的文本，读进提示词会是乱码，没有往下做。用编辑器把它另存为 UTF-8 再试；或者在网页里把这一栏重新写一遍再保存。`,
          `${basename(p)} is not valid UTF-8. Save a UTF-8 copy or enter the text again in the editor.`));
      }
    }
  }

  async sceneText(i: number): Promise<string> {
    return this.readConsistent(async () => {
      await ensureInsideBook(this.dir, this.scenePath(i));
      return readFile(this.scenePath(i), 'utf8');
    });
  }

  /** 批量保存编辑过的正文及撤回快照，null 表示移入备份，正文原样落盘。 */
  async replaceManuscript(changes: ManuscriptChanges): Promise<void> {
    if (!this.holdsWriteLock) return this.withWriteLock((book) => book.replaceManuscript(changes));
    const files = new Map<string, string | null | (() => Promise<string>)>();
    const state = StateSchema.parse(changes.state);
    const indexes = new Set(state.scenes.map((s) => s.index));
    const slot = (i: number) => {
      if (!Number.isSafeInteger(i) || i < 1) throw new Error(diagnostic(`场号无效：${i}`, `Invalid scene number ${i}.`));
      return pad(i);
    };
    for (const [i, text] of changes.scenes) {
      if (indexes.has(i) !== (text !== null)) throw new Error(diagnostic(`第 ${i} 场的正文变更与新状态不符`,
        `Scene ${i} does not match the proposed state.`));
      files.set(`scenes/${slot(i)}.txt`, text);
    }
    const previous = new Set((await this.state()).scenes.map((s) => s.index));
    for (const i of new Set([...indexes, ...previous])) {
      if (indexes.has(i) !== previous.has(i) && !changes.scenes.has(i)) throw new Error(diagnostic(`缺少第 ${i} 场的正文变更`,
        `Missing manuscript change for scene ${i}.`));
      if (!previous.has(i) && await exists(this.scenePath(i))) throw new Error(diagnostic(`第 ${i} 场已有未登记的正文，请先核对原稿。`,
        `Scene ${i} already has an unregistered file. Check the original before continuing.`));
    }
    const serialize = (snapshot: State) => JSON.stringify(StateSchema.parse(snapshot), null, 2) + '\n';
    for (const [i, snapshot] of changes.history) {
      files.set(`history/${slot(i)}.json`, typeof snapshot === 'function'
        ? async () => serialize(await snapshot()) : snapshot === null ? null : serialize(snapshot));
    }
    files.set('state.json', JSON.stringify(state, null, 2) + '\n');
    await publishManuscript(this.dir, files);
  }

  /** 从最后一场往前读，凑够 maxChars 个字符为止。 */
  async recentText(state: State, maxChars: number): Promise<string> {
    return (await this.recentExcerpt(state, maxChars)).text;
  }

  /** Keep actual offsets in the trimmed files. SceneMeta.chars counts
   * characters for authors, not UTF-16 positions in the joined prompt. */
  async recentExcerpt(state: State, maxChars: number) {
    const parts: string[] = [];
    const sources: { index: number; length: number }[] = [];
    let total = 0;
    for (let k = state.scenes.length - 1; k >= 0 && total < maxChars; k--) {
      const t = (await this.sceneText(state.scenes[k]!.index)).trim();
      parts.unshift(t);
      sources.push({ index: state.scenes[k]!.index, length: t.length });
      total += t.length + 1;
    }
    const joined = parts.join('\n');
    if (joined.length <= maxChars) return { text: joined, sources };
    const tail = joined.slice(joined.length - maxChars);
    // 按码元切，可能正好切在一个占两个码元的字（生僻字、表情）中间：开头剩下的后半个去掉，不然提示词里是一个坏字
    const first = tail.charCodeAt(0);
    return { text: first >= 0xdc00 && first <= 0xdfff ? tail.slice(1) : tail, sources };
  }

  async fullText(state: State): Promise<string> {
    const parts: string[] = [];
    let previousGroup: string | undefined;
    for (const s of state.scenes) {
      const raw = await this.sceneText(s.index);
      if (previousGroup && previousGroup !== s.keepGroup && !/[\r\n]$/.test(parts.at(-1)!)) parts.push('\n');
      parts.push(s.keepGroup ? raw : raw.trim() + '\n');
      previousGroup = s.keepGroup;
    }
    return parts.join('');
  }

  /**
   * 先存一份提交前的状态（撤回用），再写正文，最后写状态。
   * 状态是权威：状态里没登记的场景文件会被当成未完成的残留。
   */
  async commit(sceneText: string, next: State): Promise<void> {
    if (!this.holdsWriteLock) return this.withWriteLock((book) => book.commit(sceneText, next));
    StateSchema.parse(next);
    const index = next.scenes.at(-1)!.index;
    // scenes/ 可能不在：空文件夹不会跟着 git、网盘、压缩包走。放在写撤回记录之前，建不出来就什么都还没写
    await mkdir(join(this.dir, 'scenes'), { recursive: true });
    await mkdir(join(this.dir, 'history'), { recursive: true });
    await writeAtomic(this.historyPath(index), await readFile(this.statePath, 'utf8'));
    const raw = next.scenes.at(-1)!.contentHash ? sceneText.trimEnd() : sceneText.trim();
    await writeAtomic(this.scenePath(index), raw + '\n');
    await writeAtomic(this.statePath, JSON.stringify(next, null, 2) + '\n');
  }

  /**
   * 撤回最后一场：状态恢复到写这一场之前，正文移到 trash/，不直接删除；撤回前的状态和撤回记录也在 trash/ 留一份。
   * 先改状态再移文件：中途出错，最多留下一个会被 orphanScenes 发现的残留文件。
   *
   * rewriting：这次撤回是重写的第一步，新稿还要写上几分钟。这期间程序没了（Ctrl-C、关终端、断电），
   * 内存里的 Undone 就没了，所以先在书的根目录留一个标记，下次拿到写锁时据此把这一场放回去（见 recoverRewrite）。
   * 普通撤回不留标记：作者有意撤回的一场不能自己回来。
   */
  async undo(opts: { rewriting?: boolean } = {}): Promise<Undone> {
    if (!this.holdsWriteLock) return this.withWriteLock((book) => book.undo(opts));
    const state = await this.state();
    const last = state.scenes.at(-1);
    if (!last) throw new Error(diagnostic('这本书还没有任何一场，没有可以撤回的', `No scenes to undo.`));
    const snap = this.historyPath(last.index);
    if (!(await exists(snap))) throw new Error(diagnostic(`第 ${last.index} 场没有撤回记录（可能是加入撤回功能之前写的），没法安全撤回`,
      `Scene ${last.index} has no undo snapshot. It cannot be undone safely.`));
    const snapshot = await readFile(snap, 'utf8');
    let was: State;
    try {
      was = StateSchema.parse(JSON.parse(snapshot));
    } catch (e) {
      throw new Error(diagnostic(`第 ${last.index} 场的撤回记录（history/${pad(last.index)}.json）读不出来（${parseProblem(e, 'zh')}），没法撤回，没有改动任何文件`,
        `Cannot read the undo snapshot for scene ${last.index} (history/${pad(last.index)}.json, ${parseProblem(e, 'en')}). No files were changed.`), { cause: e });
    }
    // 快照是写这一场之前的样子：作者后来删掉的事实和悬念不能跟着回来。
    // 重写时这一场的删除记录也留着：新稿里从同一句原文再提取出来的那一条靠它挡住（见 removed.ts 的 removedAgain），
    // 新的一场存好以后由调用方去掉依据已经不在新正文里的（见 session.ts）。普通撤回不留：那一场没有了。
    // 留着的记录里“在这一场解决”的悬念先改回未解决：旧的那一场整场不要了，新稿里有没有交代没人判断过
    //（rebase 在留着记录时不改这一项，那是给改稿用的：改稿时解决它的那一场还在）
    const removed = opts.rewriting ? reopenRemoved(state.removed, last.index) : state.removed;
    const prev = rebase(was, removed, last.index, !!opts.rewriting);
    prev.scenes.forEach((scene, i) => syncAcceptance(scene, state.scenes[i]));
    if (prev.scenes.length !== state.scenes.length - 1 || prev.scenes.at(-1)?.index !== state.scenes.at(-2)?.index) {
      throw new Error(diagnostic(`第 ${last.index} 场的撤回记录和当前状态对不上，没有改动任何文件`,
        `The undo snapshot for scene ${last.index} does not match the current book. No files were changed.`));
    }
    // 正文文件在不在，要在改任何东西之前弄清楚：以前是状态改完了才发现挪不动，报了错，书却已经少了一场。
    // 不在也照常撤回（拒绝的话，写下一场和撤回都走不通，书就卡住了），只是没有正文可挪，返回里说明。
    // 用 lstat：只要 scenes/ 里有这一项（哪怕是指不到东西的符号链接）就挪走，留在原地会被当成上次中断的残留
    const textPath = this.scenePath(last.index);
    const hasText = await lstat(textPath).then(() => true, (e) => { if (missing(e)) return false; throw e; });
    const before = await readFile(this.statePath, 'utf8');
    const after = JSON.stringify(prev, null, 2) + '\n';
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '');
    const trash = join(this.dir, 'trash');
    await mkdir(trash, { recursive: true });
    const name = `${stamp}-${pad(last.index)}`;
    const used = (await readdir(trash)).some((file) => file.startsWith(name + '.'));
    const base = join(trash, used ? `${name}-${randomUUID()}` : name);
    // 撤回前的状态和撤回记录也留一份：程序在重写中途被关掉，也能手动放回去
    const backups = [`${base}.state.json`, `${base}.history.json`];
    await writeAtomic(backups[0]!, before);
    await writeAtomic(backups[1]!, snapshot);
    const trashed = `${base}.txt`;
    // 正文不在（或者是指到书外面的符号链接）时不留标记：没有能自动放回去的东西
    if (opts.rewriting && hasText && (await resolvesInside(this.dir, textPath))) {
      // 标记要在两份备份之后、改状态之前写：这两步之间中断，状态对不上标记里的指纹，标记作废，书没动；
      // 反过来写的话，会有一段“状态已经改了、标记还没有”的时间
      const mark: RewriteMark = {
        index: last.index, trashed: basename(trashed), backups: [basename(backups[0]!), basename(backups[1]!)],
        after: sha256(after), text: sha256(await readFile(textPath)),
      };
      await writeAtomic(this.rewriteMarkPath, JSON.stringify(mark) + '\n');
    }
    await writeAtomic(this.statePath, after);
    if (hasText) await rename(textPath, trashed);
    // 状态和正文都已经撤回了；撤回记录收不走不算撤回失败（留下的那份下次写这一场时会被覆盖）
    await rm(snap, { force: true }).catch(() => {});
    return { index: last.index, trashed, before, after, snapshot, backups, ...(hasText ? {} : { textMissing: true as const }) };
  }

  /**
   * 把 undo 撤回的那一场原样放回去：重写没写成时用，免得一次失败就丢掉一场。
   * 撤回以后状态又被改过（不是撤回时写的那份），或者撤回的正文不见了，就不动，说明原因。
   * 状态没变、那一场的位置却有了正文：是重写自己没存完的新稿（正文写了，状态没写成），先挪进 trash/ 再放回去。
   * 和 commit 一样先放撤回记录，再放正文，最后改状态；放回去以后才清理 trash/ 里的备份，清理失败不算放回失败。
   */
  async restore(u: Undone): Promise<{ restored: boolean; reason?: string; leftover?: string }> {
    if (!this.holdsWriteLock) return this.withWriteLock((book) => book.restore(u));
    const now = await readFile(this.statePath, 'utf8').catch(() => '');
    if (now !== u.after) return { restored: false, reason: diagnostic('书在撤回以后又被改过', `The book changed after undo`) };
    if (!(await exists(u.trashed))) return { restored: false, reason: diagnostic(`撤回的正文已经不在 trash/ 里了`, `The original scene is no longer in trash/`) };
    let leftover: string | undefined;
    if (await exists(this.scenePath(u.index))) {
      leftover = u.trashed.replace(/\.txt$/, '.failed.txt');
      await rename(this.scenePath(u.index), leftover);
    }
    await mkdir(join(this.dir, 'scenes'), { recursive: true });
    await mkdir(join(this.dir, 'history'), { recursive: true });
    await writeAtomic(this.historyPath(u.index), u.snapshot);
    await rename(u.trashed, this.scenePath(u.index));
    try {
      await writeAtomic(this.statePath, u.before);
    } catch (e) {
      // 状态没写成：正文挪回 trash/，书还是“这一场已撤回”的样子，和提示说的一致
      await rename(this.scenePath(u.index), u.trashed).catch(() => {});
      throw e;
    }
    await Promise.all(u.backups.map((b) => rm(b, { force: true }).catch(() => {})));
    return { restored: true, ...(leftover ? { leftover } : {}) };
  }

  /**
   * 重写有了结果（新的一场存好了；或者旧的一场放回去了，或者已经告诉作者为什么没放回）：去掉标记。调用方持有写锁。
   * 删不掉不抛错：不能把已经保存的重写报成失败，留下的标记下次拿锁时会因为状态对不上而作废。
   */
  async clearRewriteMark(): Promise<void> {
    await rm(this.rewriteMarkPath, { force: true }).catch(() => {});
  }

  /**
   * 上次重写途中程序没了：标记还在。书还停在“这一场已撤回”的样子，就把那一场放回去，和重写没写成时一样。
   * 只在真正取得写锁时由 withWriteLock 调用；读（state、readConsistent）不做这件事，重写进行中别人照常读到少一场的书。
   * 自己出什么错都不往外抛：放不回去，书也得打得开。
   */
  private async recoverRewrite(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.rewriteMarkPath, 'utf8');
    } catch (e) {
      if (!missing(e)) notice(diagnostic(`重写标记 ${REWRITE_MARK} 读不了（${errorText(e)}），这次没有处理它。`,
        `Cannot read rewrite marker ${REWRITE_MARK} (${errorText(e)}). Recovery skipped.`));
      return;
    }
    // 写到一半的、被改过的标记都按内容不对处理
    const mark = RewriteMarkSchema.safeParse(tryJson(raw));
    if (!mark.success) {
      notice(diagnostic(`重写标记 ${REWRITE_MARK} 的内容不对，没有照它做任何事，已经删掉；书没有改动。`,
        `Removed an invalid rewrite marker (${REWRITE_MARK}). The book is unchanged.`));
      await this.clearRewriteMark();
      return;
    }
    try {
      const said = await this.putBackRewritten(mark.data);
      if (said) notice(said);
      await this.clearRewriteMark();
    } catch (e) {
      // 标记留着：这多半是一时的读写错误，下次拿到锁再试。
      // 但这次加锁要做的事照常进行：它要是改了 state.json（写了新的一场、删了一条事实），标记里的指纹就对不上，
      // 下次只会把标记删掉，不再放回。所以这里要把这一点和原稿在哪说清楚，不能只说“会再试”
      const n = mark.data.index;
      const kept = await exists(join(this.dir, 'trash', mark.data.trashed)).catch(() => false);
      notice(diagnostic(`上次重写第 ${n} 场没有写完，把原来的第 ${n} 场放回去时出错了（${errorText(e)}）。书还停在撤回以后的样子（少第 ${n} 场），下次打开时会再试；`
        + `在放回之前写了新的一场、撤回或者删改了资料，就不会再自动放回了。${kept ? `原来的正文在 trash/${mark.data.trashed}。` : ''}`,
        `Could not restore scene ${n} after an interrupted rewrite (${errorText(e)}). Scene ${n} is still missing. Reopen the book before making changes to retry recovery.${kept ? ' Original in trash/' + mark.data.trashed : ''}`));
    }
  }

  /** 按标记把重写时撤回的那一场放回去。返回要告诉作者的话；书已经往下走了（标记作废）返回空串 */
  private async putBackRewritten(mark: RewriteMark): Promise<string> {
    // 一时读不了状态（不是文件不在）就往外抛：标记留着，下次再试，不能当成“书已经往下走了”把标记删掉
    const now = await readFile(this.statePath).catch((e: unknown) => { if (missing(e)) return undefined; throw e; });
    // 状态不是撤回时写下的那份：新的一场已经提交，或者书又被改过。旧的一场不能盖回来
    if (!now || sha256(now) !== mark.after) return '';
    const n = mark.index;
    const trash = join(this.dir, 'trash');
    const trashed = join(trash, mark.trashed);
    const backups = mark.backups.map((b) => join(trash, b));
    /** 不猜：别的文件都不动，说清楚东西在哪 */
    const giveUp = async (why: string) => {
      const parts: string[] = [];
      for (const [p, what] of [[trashed, '原来的正文'], [backups[0]!, '撤回前的状态'], [backups[1]!, '撤回记录']] as const) {
        if (await exists(p)) parts.push(diagnostic(`${what}在 ${relative(this.dir, p)}`,
          `${what === '原来的正文' ? 'Original' : what === '撤回前的状态' ? 'State' : 'Undo snapshot'} in ${relative(this.dir, p)}`));
      }
      return diagnostic(`上次重写第 ${n} 场没有写完，${why}，没有自动放回，书没有改动。${parts.length ? `${parts.join('；')}。` : ''}`,
        `An interrupted rewrite left scene ${n} unrestored. ${why}. No files were changed. ${parts.join('. ')}`);
    };
    /** 只读书里的文件；不存在返回 undefined */
    const read = async (p: string): Promise<Buffer | undefined | 'outside'> => {
      const inside = await resolvesInside(this.dir, p);
      if (inside === undefined) return undefined;
      return inside ? readFile(p) : 'outside';
    };
    const [before, snapshot] = [await read(backups[0]!), await read(backups[1]!)];
    if (before === 'outside' || snapshot === 'outside') return giveUp(diagnostic('撤回时留的备份指向书的文件夹以外', `The undo backup points outside the book`));
    if (!before || !snapshot) return giveUp(diagnostic('撤回时留的两份备份不全', `An undo backup is missing`));
    const prior = StateSchema.safeParse(tryJson(before.toString('utf8')));
    if (!prior.success || prior.data.scenes.at(-1)?.index !== n || !StateSchema.safeParse(tryJson(snapshot.toString('utf8'))).success) {
      return giveUp(diagnostic('撤回时留的备份和这一场对不上', `The undo backup does not match this scene`));
    }
    const u: Undone = { index: n, trashed, before: before.toString('utf8'), after: now.toString('utf8'), snapshot: snapshot.toString('utf8'), backups };
    const old = await resolvesInside(this.dir, trashed);
    if (old === false) return giveUp(diagnostic('trash/ 里的正文指向书的文件夹以外', `The archived scene points outside the book`));
    if (old) {
      // 原稿还在 trash/：走 restore，它会把没存完的新稿挪成 .failed.txt
      const r = await this.restore(u);
      if (!r.restored) return giveUp(r.reason ?? diagnostic('放不回去', `Could not restore the scene`));
      return diagnostic(`上次重写没有写完，已把第 ${n} 场原样放回${r.leftover ? `；没存完的新稿移到了 ${relative(this.dir, r.leftover)}` : ''}。`,
        `Restored scene ${n} after an interrupted rewrite.${r.leftover ? ' Incomplete new draft moved to ' + relative(this.dir, r.leftover) : ''}`);
    }
    // 原稿不在 trash/：撤回或放回只做了一半（状态改了，正文还在 scenes/ 里）时，补上状态就是完整的一场。
    // 要确认 scenes/ 里那份就是原稿，撤回记录也是原来的：位置上也可能是没存完的新稿，不能把旧状态套上去
    const text = await read(this.scenePath(n));
    const history = await read(this.historyPath(n));
    const original = Buffer.isBuffer(text) && sha256(text) === mark.text;
    if (original && Buffer.isBuffer(history) && history.equals(snapshot)) {
      await writeAtomic(this.statePath, u.before);
      await Promise.all(backups.map((b) => rm(b, { force: true }).catch(() => {})));
      return diagnostic(`上次重写没有写完，已把第 ${n} 场原样放回。`, `Restored scene ${n} after an interrupted rewrite.`);
    }
    return giveUp(text === undefined ? diagnostic('被撤回的正文已经不在 trash/ 里了', `The original scene is no longer in trash/`)
      : original ? diagnostic(`scenes/${pad(n)}.txt 是原来的正文，但撤回记录 history/${pad(n)}.json 不在或者对不上`, `The snapshot history/${pad(n)}.json is missing or does not match scenes/${pad(n)}.txt`)
        : diagnostic(`被撤回的正文不在 trash/ 里，scenes/${pad(n)}.txt 也不是那一份`, `Neither trash/ nor scenes/${pad(n)}.txt contains the original`));
  }

  /**
   * 只改资料、不动正文的修改（删掉或放回一条事实、悬念）：读出状态，交给 change，把结果写回去。
   * 和写作、撤回、改稿共用一把锁，所以不会改到写了一半的状态。
   */
  async updateState(change: (state: State, locked: Book) => State | Promise<State>): Promise<State> {
    if (!this.holdsWriteLock) return this.withWriteLock((book) => book.updateState(change));
    const next = StateSchema.parse(await change(await this.state(), this));
    await writeAtomic(this.statePath, JSON.stringify(next, null, 2) + '\n');
    return next;
  }

  /** 改写控制文档，保留标题行。 */
  async setControlDoc(which: ControlDoc, text: string): Promise<void> {
    if (!this.holdsWriteLock) return this.withWriteLock((book) => book.setControlDoc(which, text));
    if ((await this.config()).language === 'en') return writeAtomic(this.docPath(which), englishDoc(which) + text.trim() + '\n');
    await writeAtomic(this.docPath(which), `${CONTROL_DOCS[which].title}\n\n${text.trim()}\n`);
  }

  /** 找出上次中断留下的、状态里没登记的场景文件。 */
  async orphanScenes(state: State): Promise<string[]> {
    const known = new Set(state.scenes.map((s) => `${pad(s.index)}.txt`));
    const files = await readdir(join(this.dir, 'scenes')).catch(() => [] as string[]);
    return files.filter((f) => /^\d{4,}\.txt$/.test(f) && !known.has(f));
  }

  /**
   * 辅助创作：把作者交来的原稿存进 drafts/，返回文件名。只存不删：撤回、重写、改稿都不动它，作者写的东西不会因为模型改过就找不到。
   * 文件名带时间不带场号以外的含义：后面删掉一场、场号往前挪了，场次里记的文件名照样对得上。
   */
  async saveDraft(index: number, text: string): Promise<string> {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '');
    await draftFolder(this.dir, true);
    for (let n = 0; ; n++) {
      const name = `${stamp}-${pad(index)}${n ? `-${n}` : ''}.txt`;
      try {
        await writeFile(join(this.dir, 'drafts', name), text, { encoding: 'utf8', flag: 'wx' });
        return name;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
  }

  /** 读回 drafts/ 里的一份原稿；name 是 saveDraft 返回的文件名 */
  async readDraft(name: string): Promise<string> {
    if (!/^[\w-]+\.txt$/.test(name)) throw new Error(diagnostic(`原稿的文件名不对：${name}`, `Invalid draft file name ${name}.`));
    const path = join(this.dir, 'drafts', name);
    await ensureInsideBook(this.dir, path);
    return readFile(path, 'utf8');
  }

  async newRunDir(label: string): Promise<string> {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '');
    const dir = join(this.dir, 'runs', `${stamp}-${label}`);
    await mkdir(join(this.dir, 'runs'), { recursive: true });
    try {
      await mkdir(dir);
      return dir;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      return mkdtemp(dir + '-');
    }
  }
}
