/** 一本书在磁盘上的样子：配置、控制文档、权威状态、分场正文、运行记录。 */
import { mkdir, readdir, readFile, rename, rm, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

export const CharacterSchema = z.object({
  name: z.string().min(1),
  traits: z.string(),
  status: z.string(),
  firstScene: z.number().int(),
  lastScene: z.number().int(),
});
export const HookSchema = z.object({
  id: z.string(),
  text: z.string(),
  status: z.enum(['open', 'resolved']),
  opened: z.number().int(),
  resolved: z.number().int().optional(),
  /** 原文里能找到的依据 */
  evidence: z.string().optional(),
});
export const FactSchema = z.object({ text: z.string(), scene: z.number().int(), evidence: z.string().optional() });
export const SceneMetaSchema = z.object({
  index: z.number().int().min(1),
  source: z.enum(['imported', 'generated']),
  chars: z.number().int(),
  summary: z.string(),
  createdAt: z.string(),
  /** 写这一场时用户给的方向；重写时沿用 */
  direction: z.string().optional(),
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
  hooks: z.array(HookSchema),
  facts: z.array(FactSchema),
  nextHookId: z.number().int().min(1),
});
export type Character = z.infer<typeof CharacterSchema>;
export type Hook = z.infer<typeof HookSchema>;
export type SceneMeta = z.infer<typeof SceneMetaSchema>;
export type State = z.infer<typeof StateSchema>;

export const ConfigSchema = z.object({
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
});
export type Config = z.infer<typeof ConfigSchema>;

export const DEFAULT_CONFIG: Omit<Config, 'title'> = {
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
};

export const emptyState = (): State => ({ version: 1, scenes: [], characters: [], hooks: [], facts: [], nextHookId: 1 });

const INTENT_TEMPLATE = `# 作者意图

（这本书长期想写成什么：题材、基调、主线、结局方向。写作时每一场都会参考这里。）
`;
const FOCUS_TEMPLATE = `# 当前重点

（最近几场要把注意力放在哪里。随时可以改。）
`;

const exists = (p: string) => access(p).then(() => true, () => false);
const pad = (i: number) => String(i).padStart(4, '0');

/** 先写临时文件再改名，写到一半出错也不会留下半个文件。 */
export async function writeAtomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, data, 'utf8');
  await rename(tmp, path);
}

export class Book {
  constructor(readonly dir: string) {}

  get configPath() { return join(this.dir, 'book.json'); }
  get statePath() { return join(this.dir, 'state.json'); }
  get intentPath() { return join(this.dir, 'intent.md'); }
  get focusPath() { return join(this.dir, 'focus.md'); }
  scenePath(i: number) { return join(this.dir, 'scenes', `${pad(i)}.txt`); }
  /** 写入第 i 场之前的状态，撤回时恢复 */
  historyPath(i: number) { return join(this.dir, 'history', `${pad(i)}.json`); }

  static async create(dir: string, title: string, overrides: Partial<Config> = {}): Promise<Book> {
    if (await exists(join(dir, 'book.json'))) throw new Error(`这里已经有一本书了：${dir}`);
    await mkdir(join(dir, 'scenes'), { recursive: true });
    await mkdir(join(dir, 'runs'), { recursive: true });
    const book = new Book(dir);
    const config = ConfigSchema.parse({ ...DEFAULT_CONFIG, ...overrides, title });
    await writeAtomic(book.configPath, JSON.stringify(config, null, 2) + '\n');
    await writeAtomic(book.statePath, JSON.stringify(emptyState(), null, 2) + '\n');
    if (!(await exists(book.intentPath))) await writeAtomic(book.intentPath, INTENT_TEMPLATE);
    if (!(await exists(book.focusPath))) await writeAtomic(book.focusPath, FOCUS_TEMPLATE);
    return book;
  }

  async config(): Promise<Config> {
    if (!(await exists(this.configPath))) throw new Error(`不是一本书的文件夹（找不到 book.json）：${this.dir}`);
    const raw = JSON.parse(await readFile(this.configPath, 'utf8'));
    return ConfigSchema.parse({ ...DEFAULT_CONFIG, ...raw });
  }

  async state(): Promise<State> {
    return StateSchema.parse(JSON.parse(await readFile(this.statePath, 'utf8')));
  }

  /** 控制文档，去掉模板里的标题和括号说明。 */
  async controlDoc(which: 'intent' | 'focus'): Promise<string> {
    const p = which === 'intent' ? this.intentPath : this.focusPath;
    if (!(await exists(p))) return '';
    return (await readFile(p, 'utf8'))
      .split('\n')
      .filter((l) => !l.startsWith('#') && !/^（.*）$/.test(l.trim()))
      .join('\n')
      .trim();
  }

  async sceneText(i: number): Promise<string> {
    return readFile(this.scenePath(i), 'utf8');
  }

  /** 从最后一场往前读，凑够 maxChars 个字符为止。 */
  async recentText(state: State, maxChars: number): Promise<string> {
    const parts: string[] = [];
    let total = 0;
    for (let k = state.scenes.length - 1; k >= 0 && total < maxChars; k--) {
      const t = (await this.sceneText(state.scenes[k]!.index)).trim();
      parts.unshift(t);
      total += t.length + 1;
    }
    const joined = parts.join('\n');
    return joined.length > maxChars ? joined.slice(joined.length - maxChars) : joined;
  }

  async fullText(state: State): Promise<string> {
    const parts: string[] = [];
    for (const s of state.scenes) parts.push((await this.sceneText(s.index)).trim());
    return parts.join('\n') + (parts.length ? '\n' : '');
  }

  /**
   * 先存一份提交前的状态（撤回用），再写正文，最后写状态。
   * 状态是权威：状态里没登记的场景文件会被当成未完成的残留。
   */
  async commit(sceneText: string, next: State): Promise<void> {
    StateSchema.parse(next);
    const index = next.scenes.at(-1)!.index;
    await mkdir(join(this.dir, 'history'), { recursive: true });
    await writeAtomic(this.historyPath(index), await readFile(this.statePath, 'utf8'));
    await writeAtomic(this.scenePath(index), sceneText.trim() + '\n');
    await writeAtomic(this.statePath, JSON.stringify(next, null, 2) + '\n');
  }

  /**
   * 撤回最后一场：状态恢复到写这一场之前，正文移到 trash/，不直接删除。
   * 先改状态再移文件：中途出错，最多留下一个会被 orphanScenes 发现的残留文件。
   */
  async undo(): Promise<{ index: number; trashed: string }> {
    const state = await this.state();
    const last = state.scenes.at(-1);
    if (!last) throw new Error('这本书还没有任何一场，没有可以撤回的');
    const snap = this.historyPath(last.index);
    if (!(await exists(snap))) throw new Error(`第 ${last.index} 场没有撤回记录（可能是加入撤回功能之前写的），没法安全撤回`);
    const prev = StateSchema.parse(JSON.parse(await readFile(snap, 'utf8')));
    if (prev.scenes.length !== state.scenes.length - 1 || prev.scenes.at(-1)?.index !== state.scenes.at(-2)?.index) {
      throw new Error(`第 ${last.index} 场的撤回记录和当前状态对不上，没有改动任何文件`);
    }
    await writeAtomic(this.statePath, JSON.stringify(prev, null, 2) + '\n');
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '');
    await mkdir(join(this.dir, 'trash'), { recursive: true });
    const trashed = join(this.dir, 'trash', `${stamp}-${pad(last.index)}.txt`);
    await rename(this.scenePath(last.index), trashed);
    await rm(snap);
    return { index: last.index, trashed };
  }

  /** 改写作者意图或当前重点，保留标题行。 */
  async setControlDoc(which: 'intent' | 'focus', text: string): Promise<void> {
    const title = which === 'intent' ? '# 作者意图' : '# 当前重点';
    await writeAtomic(which === 'intent' ? this.intentPath : this.focusPath, `${title}\n\n${text.trim()}\n`);
  }

  /** 找出上次中断留下的、状态里没登记的场景文件。 */
  async orphanScenes(state: State): Promise<string[]> {
    const known = new Set(state.scenes.map((s) => `${pad(s.index)}.txt`));
    const files = await readdir(join(this.dir, 'scenes')).catch(() => [] as string[]);
    return files.filter((f) => /^\d{4}\.txt$/.test(f) && !known.has(f));
  }

  async newRunDir(label: string): Promise<string> {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '');
    const dir = join(this.dir, 'runs', `${stamp}-${label}`);
    await mkdir(dir, { recursive: true });
    return dir;
  }
}
