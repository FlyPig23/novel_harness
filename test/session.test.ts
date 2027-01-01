import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { afterEach, describe, expect, it } from 'vitest';
import { Book, type State } from '../src/book.js';
import { Llm } from '../src/llm.js';
import { serve } from '../src/server.js';
import { parseInput, runAction, type ChatEvent } from '../src/session.js';

const opening = await readFile(new URL('./fixtures/opening.txt', import.meta.url), 'utf8');
const clean = await readFile(new URL('./fixtures/clean.txt', import.meta.url), 'utf8');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
const json = (x: unknown) => JSON.stringify(x);

function fake(responses: string[]): Llm {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}

const plan = json({ goal: '林晚回想往事', beats: ['翻看照片', '找到日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' });
const extract = json({ summary: '林晚找到林晓的日记。', characters: [{ name: '林晚', status: '决定不睡', traits: '' }], newHooks: [], resolvedHooks: [], facts: [] });
const noIssues = json({ checks: [] });
/** 写一场需要的四次回复：规划、正文、一致性检查、提取 */
const oneScene = [plan, clean, noIssues, extract];

async function seededBook(): Promise<Book> {
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-chat-')), '雨夜来信', { sceneChars: 500 });
  const state: State = {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [],
    relations: [],
    nextHookId: 2,
  };
  await book.commit(opening, state);
  await book.setControlDoc('genre', GENRE);
  return book;
}

describe('parseInput：一句话变成一个固定动作', () => {
  it('命令、方向和问题', () => {
    expect(parseInput('让林晚去灯塔')).toEqual({ type: 'next', direction: '让林晚去灯塔' });
    expect(parseInput('林晚现在知道哪些事？')).toEqual({ type: 'ask', question: '林晚现在知道哪些事？' });
    expect(parseInput('/next')).toEqual({ type: 'next', direction: '' });
    expect(parseInput('/重写 结尾让她没接电话')).toEqual({ type: 'rewrite', direction: '结尾让她没接电话' });
    expect(parseInput('／撤回')).toEqual({ type: 'undo' });
    expect(parseInput('/focus 先别揭开灯塔的秘密')).toEqual({ type: 'focus', text: '先别揭开灯塔的秘密' });
    expect(parseInput('/ask 周叙是谁')).toEqual({ type: 'ask', question: '周叙是谁' });
    expect(parseInput('/STATUS')).toEqual({ type: 'status' });
  });
  it('不认识的命令和空输入不执行', () => {
    expect(parseInput('/delete-all').type).toBe('error');
    expect(parseInput('/focus').type).toBe('error');
    expect(parseInput('   ').type).toBe('error');
  });
});

describe('撤回', () => {
  it('状态恢复到写这一场之前，正文移到 trash/', async () => {
    const book = await seededBook();
    const before = await readFile(book.statePath, 'utf8');
    await runAction(book, async () => fake(oneScene), { type: 'next', direction: '翻出旧日记' }, () => {});
    const after = await book.state();
    expect(after.scenes.map((s) => s.index)).toEqual([1, 2]);
    expect(after.scenes[1]!.direction).toBe('翻出旧日记');

    const r = await book.undo();
    expect(r.index).toBe(2);
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    expect(await readFile(r.trashed, 'utf8')).toBe(clean.trim() + '\n');
    expect(await book.orphanScenes(await book.state())).toEqual([]);
    // 撤回前的状态和撤回记录也在 trash/ 留了一份
    const trash = (await readdir(join(book.dir, 'trash'))).sort();
    expect(trash.map((f) => f.replace(/^\d{8}T\d{6}-/, ''))).toEqual(['0002.history.json', '0002.state.json', '0002.txt']);
    expect(await readFile(r.backups[0]!, 'utf8')).toBe(r.before);
    expect(await readFile(r.backups[1]!, 'utf8')).toBe(r.snapshot);
  });

  it('没有撤回记录时不动任何文件', async () => {
    const book = await seededBook();
    await book.undo();                                  // 撤回导入的开头，书变成空的
    await expect(book.undo()).rejects.toThrow('还没有任何一场');
  });

  it('重写：撤回最后一场，沿用原来的方向再写', async () => {
    const book = await seededBook();
    await runAction(book, async () => fake(oneScene), { type: 'next', direction: '翻出旧日记' }, () => {});
    const llm = fake(oneScene);
    const events: ChatEvent[] = [];
    await runAction(book, async () => llm, { type: 'rewrite', direction: '' }, (e) => events.push(e));
    expect(llm.calls[0]!.prompt).toContain('翻出旧日记');
    expect((await book.state()).scenes.map((s) => s.index)).toEqual([1, 2]);
    expect(events.find((e) => e.type === 'scene')).toMatchObject({ scene: { index: 2, chosenAttempt: 1 } });
    expect((await readdir(join(book.dir, 'trash'))).filter((f) => f.endsWith('.txt'))).toHaveLength(1);
  });

  it('重写没写成（模型出错）：撤回的那一场放回去，书和重写之前一样，还能正常撤回', async () => {
    const book = await seededBook();
    await runAction(book, async () => fake(oneScene), { type: 'next', direction: '翻出旧日记' }, () => {});
    const before = await readFile(book.statePath, 'utf8');
    const text = await book.sceneText(2);
    const events: ChatEvent[] = [];
    const llm = fake([]);
    llm.call = async () => {
      expect((await book.state()).scenes.at(-1)?.index).toBe(1);
      await expect(book.undo()).rejects.toThrow('这本书正在写入');
      throw new Error('模型调用中断');
    };
    await expect(runAction(book, async () => llm, { type: 'rewrite', direction: '' }, (e) => events.push(e))).rejects.toThrow('模型调用中断');
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    expect(await book.sceneText(2)).toBe(text);
    expect(await readdir(join(book.dir, 'trash'))).toEqual([]);
    expect(events.some((e) => e.type === 'info' && e.text === '没有写成，第 2 场已经放回去了')).toBe(true);
    // 撤回记录也放回去了：再撤回一次正常
    await runAction(book, async () => fake([]), { type: 'undo' }, () => {});
    expect((await book.state()).scenes.map((s) => s.index)).toEqual([1]);
  });

  it('重写时模型都准备不好（比如环境变量没设）：什么都不撤回', async () => {
    const book = await seededBook();
    await runAction(book, async () => fake(oneScene), { type: 'next', direction: '翻出旧日记' }, () => {});
    const before = await readFile(book.statePath, 'utf8');
    await expect(runAction(book, async () => { throw new Error('环境变量 KEY 没有设置'); }, { type: 'rewrite', direction: '' }, () => {})).rejects.toThrow('环境变量');
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    expect(await readdir(book.dir)).not.toContain('trash');
  });

  it('撤回以后书又被改过，就不往回放', async () => {
    const book = await seededBook();
    await runAction(book, async () => fake(oneScene), { type: 'next', direction: '翻出旧日记' }, () => {});
    const u = await book.undo();
    await book.setControlDoc('focus', '无关的改动不影响');
    const st = await book.state();
    await writeFile(book.statePath, JSON.stringify({ ...st, nextHookId: st.nextHookId + 1 }), 'utf8');
    expect(await book.restore(u)).toEqual({ restored: false, reason: '书在撤回以后又被改过' });
    expect((await book.state()).scenes.map((s) => s.index)).toEqual([1]);
  });

  it('重写自己没存完（正文写了、状态没写成）：新稿挪进 trash/，原来的一场照样放回去', async () => {
    const book = await seededBook();
    await runAction(book, async () => fake(oneScene), { type: 'next', direction: '翻出旧日记' }, () => {});
    const before = await readFile(book.statePath, 'utf8');
    const text = await book.sceneText(2);
    const u = await book.undo();
    await writeFile(book.scenePath(2), '没存完的新稿\n', 'utf8');
    const r = await book.restore(u);
    expect(r.restored).toBe(true);
    expect(await readFile(r.leftover!, 'utf8')).toBe('没存完的新稿\n');
    expect(await book.sceneText(2)).toBe(text);
    expect(await readFile(book.statePath, 'utf8')).toBe(before);
    expect((await readdir(join(book.dir, 'trash'))).map((f) => f.replace(/^\d{8}T\d{6}-/, ''))).toEqual(['0002.failed.txt']);
  });

  it('重写已经存好、只是运行记录写不下来：不当成失败，也不去放回旧的那一场', async () => {
    const book = await seededBook();
    await runAction(book, async () => fake(oneScene), { type: 'next', direction: '翻出旧日记' }, () => {});
    const { rm } = await import('node:fs/promises');
    await rm(join(book.dir, 'runs'), { recursive: true });
    await writeFile(join(book.dir, 'runs'), '不是文件夹', 'utf8');
    const events: ChatEvent[] = [];
    await runAction(book, async () => fake(oneScene), { type: 'rewrite', direction: '' }, (e) => events.push(e));
    expect(events.some((e) => e.type === 'info' && e.text.startsWith('没有写成'))).toBe(false);
    expect(events.some((e) => e.type === 'step' && e.text.startsWith('第 2 场已经保存，但这次运行的记录没能写下来'))).toBe(true);
    expect(events.find((e) => e.type === 'scene')).toMatchObject({ scene: { index: 2 } });
    expect((await book.state()).scenes.map((s) => s.index)).toEqual([1, 2]);
  });

  it('/focus 原样保存作者写的字，超出上限时说清楚', async () => {
    const book = await seededBook();
    const text = '让林晚去码头找老船工问那年的事。'.repeat(30);
    const events: ChatEvent[] = [];
    await runAction(book, async () => fake([]), { type: 'focus', text }, (e) => events.push(e));
    expect(await book.controlDoc('focus')).toBe(text);
    expect(events.find((e) => e.type === 'info')).toMatchObject({ text: expect.stringContaining(`有 ${text.length} 字，超过 400 字`) });
  });

  it('放回去时最后一步（写状态）失败：正文挪回 trash/，书还是“这一场已撤回”的样子', async () => {
    const book = await seededBook();
    await runAction(book, async () => fake(oneScene), { type: 'next', direction: '翻出旧日记' }, () => {});
    const u = await book.undo();
    const after = await readFile(book.statePath, 'utf8');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(`${book.statePath}.${process.pid}.tmp`);          // 让写 state.json 失败
    await expect(book.restore(u)).rejects.toThrow();
    expect(await readFile(book.statePath, 'utf8')).toBe(after);
    expect(await readFile(u.trashed, 'utf8')).toBe(clean.trim() + '\n');
    expect(await book.orphanScenes(await book.state())).toEqual([]);
  });

  it('撤回的正文不在 trash/ 了：提示只列还在的文件，不自相矛盾', async () => {
    const book = await seededBook();
    await runAction(book, async () => fake(oneScene), { type: 'next', direction: '翻出旧日记' }, () => {});
    const events: ChatEvent[] = [];
    const { rm } = await import('node:fs/promises');
    let removed = false;
    await expect(runAction(book, async () => fake([]), { type: 'rewrite', direction: '' }, (e) => {
      events.push(e);
      // 撤回以后、放回去之前，把 trash/ 里的正文删掉
      if (!removed && e.type === 'info' && e.text.startsWith('已撤回')) {
        removed = true;
        void readdir(join(book.dir, 'trash')).then((fs) => Promise.all(fs.filter((f) => f.endsWith('.txt')).map((f) => rm(join(book.dir, 'trash', f)))));
      }
    })).rejects.toThrow();
    const msg = events.filter((e) => e.type === 'info').map((e) => (e as { text: string }).text).at(-1)!;
    expect(msg).toContain('撤回的正文已经不在 trash/ 里了');
    expect(msg).not.toContain('原来的正文在');
    expect(msg).toContain('撤回前的状态在 trash/');
  });

  it('导入的开头不能重写', async () => {
    const book = await seededBook();
    await expect(runAction(book, async () => fake([]), { type: 'rewrite', direction: '' }, () => {})).rejects.toThrow('不是写出来的');
  });
});

describe('空书上什么都没交代', () => {
  const blank = async () => Book.create(await mkdtemp(join(tmpdir(), 'nh-chat-')), '空书', { sceneChars: 500 });
  const first = [json({ goal: '开篇', beats: ['翻开日记'], characters: [], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' }),
    clean, noIssues, json({ summary: '她找到了日记。', characters: [], newHooks: [], resolvedHooks: [], facts: [] })];
  /** 执行一句话，返回事件和有没有去准备模型 */
  async function say(book: Book, line: string, responses: string[] = first) {
    const events: ChatEvent[] = [];
    let made = 0;
    await runAction(book, async () => { made++; return fake(responses); }, parseInput(line) as never, (e) => events.push(e));
    return { events, made, info: events.filter((e) => e.type === 'info').map((e) => (e as { text: string }).text).join('\n') };
  }

  it('/next 不带方向：只提醒，不准备模型，不当成出错', async () => {
    const book = await blank();
    const r = await say(book, '/next');
    expect(r.info).toContain('这本书还没有正文，作者意图和当前重点都没写，这一场也没给方向');
    expect(r.info).toContain('所以没有写');
    expect(r.made).toBe(0);
    expect(r.events.map((e) => e.type)).toEqual(['info']);
    expect((await book.state()).scenes).toEqual([]);
  });

  it('给了方向就写；写了作者意图以后 /next 也写', async () => {
    const a = await blank();
    expect((await say(a, '她在阁楼里翻出一本日记')).events.find((e) => e.type === 'scene')).toMatchObject({ scene: { index: 1 } });
    const b = await blank();
    await b.setControlDoc('intent', '一个发生在海边小城的悬疑故事。');
    // 写了作者意图：先写题材约定，再写第一场
    expect((await say(b, '/next', [GENRE, ...first])).events.find((e) => e.type === 'scene')).toMatchObject({ scene: { index: 1 } });
  });

  it('重写全书唯一的一场，原来和这次都没给方向：提醒，不撤回，这一场原样留着', async () => {
    const book = await blank();
    await book.setControlDoc('intent', '一个发生在海边小城的悬疑故事。');
    await say(book, '/next', [GENRE, ...first]);
    // 作者后来把意图删空了
    await book.setControlDoc('intent', '');
    const before = await readFile(join(book.dir, 'state.json'), 'utf8');
    const r = await say(book, '/rewrite');
    expect(r.info).toContain('要重写的是全书的第一场');
    expect(r.info).toContain('所以没有重写，第 1 场没有动');
    expect(r.made).toBe(0);
    expect(await readFile(join(book.dir, 'state.json'), 'utf8')).toBe(before);
    expect((await book.sceneText(1)).trim()).toBe(clean.trim());
    expect((await readdir(join(book.dir, 'trash')).catch(() => [])).filter((f) => f.endsWith('.txt'))).toEqual([]);
    // 这次给了方向：照常撤回再写
    const again = await say(book, '/rewrite 她在阁楼里翻出一本日记');
    expect(again.events.find((e) => e.type === 'scene')).toMatchObject({ scene: { index: 1 } });
    expect(again.made).toBe(1);
  });

  it('重写全书唯一的一场，原来给过方向：沿用原来的方向照常重写', async () => {
    const book = await blank();
    await say(book, '她在阁楼里翻出一本日记');
    const llm = fake(first);
    const events: ChatEvent[] = [];
    await runAction(book, async () => llm, { type: 'rewrite', direction: '' }, (e) => events.push(e));
    expect(llm.calls[0]!.prompt).toContain('她在阁楼里翻出一本日记');
    expect(events.find((e) => e.type === 'scene')).toMatchObject({ scene: { index: 1 } });
  });

  it('网页的对话框：返回提醒，最后是 done，不是 error', async () => {
    const book = await blank();
    let made = 0;
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => { made++; return fake(first); } });
    try {
      const res = await fetch(`${url}api/act`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input: '/next' }) });
      const events = (await res.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));
      expect(events.map((e) => e.type)).toEqual(['action', 'info', 'done']);
      expect(events[1].text).toContain('这本书还没有正文');
      expect(made).toBe(0);
    } finally { server.close(); }
  });
});

describe('提问', () => {
  it('只把状态和最近的原文发给模型，回答流式返回', async () => {
    const book = await seededBook();
    const llm = fake(['林晚刚收到照片（第 1 场）。']);
    const events: ChatEvent[] = [];
    await runAction(book, async () => llm, { type: 'ask', question: '林晚现在知道哪些事？' }, (e) => events.push(e));
    expect(llm.calls[0]!.step).toBe('ask');
    expect(llm.calls[0]!.prompt).toContain('照片是谁寄来的');
    expect(llm.calls[0]!.prompt).toContain('林晚现在知道哪些事？');
    expect(events.at(-1)).toEqual({ type: 'answer', text: '林晚刚收到照片（第 1 场）。' });
  });
});

describe('本地网页的服务', () => {
  let close: (() => void) | undefined;
  afterEach(() => close?.());

  async function start(responses: string[], gate?: Promise<void>) {
    const book = await seededBook();
    const { server, url } = await serve(book, { port: 0, makeLlm: async () => { await gate; return fake(responses); } });
    close = () => server.close();
    return { book, url };
  }
  const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const lines = async (r: Response) => (await r.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l));

  it('页面、书的状态、单场正文', async () => {
    const { url } = await start([]);
    expect(await (await fetch(url)).text()).toContain('<title>novel-harness</title>');
    const info = await (await fetch(`${url}api/book`)).json();
    expect(info).toMatchObject({ title: '雨夜来信', busy: null, totalChars: 387, consistencyCheck: true });
    const scene = await (await fetch(`${url}api/scenes/1`)).json();
    expect(scene.text).toContain('雨夜来信');
    expect((await fetch(`${url}api/scenes/9`)).status).toBe(404);
  });

  it('写一场：进度按行返回，最后是 done', async () => {
    const { book, url } = await start(oneScene);
    const events = await lines(await post(`${url}api/act`, { input: '翻出旧日记' }));
    const types = events.map((e) => e.type);
    expect(types[0]).toBe('action');
    expect(types).toContain('draft');
    expect(types).toContain('delta');
    expect(types).toContain('check');
    expect(types.at(-1)).toBe('done');
    expect(events.find((e) => e.type === 'scene').scene).toMatchObject({ index: 2, issues: [] });
    expect((await book.state()).scenes).toHaveLength(2);
  });

  it('出错时返回 error 事件，书不变', async () => {
    const { book, url } = await start([]);
    const events = await lines(await post(`${url}api/act`, { input: '/rewrite' }));
    expect(events.at(-1)).toMatchObject({ type: 'error' });
    expect((await book.state()).scenes).toHaveLength(1);
  });

  it('同一时间只执行一个动作', async () => {
    let release!: () => void;
    const { url } = await start(oneScene, new Promise<void>((r) => { release = r; }));
    const first = await post(`${url}api/act`, { input: '翻出旧日记' });     // 响应头已经回来，模型还在等
    const second = await post(`${url}api/act`, { input: '/status' });
    expect(second.status).toBe(409);
    expect((await second.json()).error).toContain('写下一场');
    expect((await (await fetch(`${url}api/book`)).json()).busy).toBe('写下一场：翻出旧日记');
    release();
    expect((await lines(first)).at(-1)).toEqual({ type: 'done' });
    expect((await post(`${url}api/act`, { input: '/status' })).status).toBe(200);
  });

  it('改当前重点', async () => {
    const { book, url } = await start([]);
    expect((await post(`${url}api/doc`, { which: 'focus', text: '先别揭开灯塔的秘密' })).status).toBe(200);
    expect(await book.controlDoc('focus')).toBe('先别揭开灯塔的秘密');
    expect((await post(`${url}api/doc`, { which: 'book.json', text: 'x' })).status).toBe(400);
  });

  it('在网页里写作者意图：新书是空的，写的每一行都原样保留，并告诉页面字数上限', async () => {
    const { book, url } = await start([]);
    const before = await (await fetch(`${url}api/book`)).json();
    expect(before.intent).toBe('');                       // 模板里的说明行不算作者写的
    expect(before.limits).toEqual({ draft: 6000, intent: 600, style: 600, genre: 200, focus: 400, relations: 500, direction: 500, lore: 600, loreText: 150, question: 200, request: 6000, excerpt: 3000 });
    const text = '写实悬疑，基调克制。\n（不要出现超自然的东西）\n# 结局\n揭开真相，但留一点遗憾。';
    expect((await post(`${url}api/doc`, { which: 'intent', text })).status).toBe(200);
    expect(await book.controlDoc('intent')).toBe(text);
    expect((await (await fetch(`${url}api/book`)).json()).intent).toBe(text);

    // 题材约定也在这里改
    const genre = '民国背景的志怪故事，允许狐仙，但不出现现代科技。';
    expect((await post(`${url}api/doc`, { which: 'genre', text: genre })).status).toBe(200);
    expect((await (await fetch(`${url}api/book`)).json()).genre).toBe(genre);
    expect((await post(`${url}api/doc`, { which: 'state', text: 'x' })).status).toBe(400);
  });

  it('在网页里写词条：保存以后告诉页面解析出了哪几条、哪些地方没用上', async () => {
    const { book, url } = await start([]);
    const before = await (await fetch(`${url}api/book`)).json();
    expect(before.lore).toBe('');
    expect(before.loreInfo).toEqual({ entries: [], problems: [] });
    const text = '## 老丛水仙\n触发：老枞水仙\n写法：武夷岩茶，干仓存放。\n不能同段出现：湿仓\n\n## 石\n写法：旧制单位。';
    expect((await post(`${url}api/doc`, { which: 'lore', text })).status).toBe(200);
    expect(await book.controlDoc('lore')).toBe(text);
    const after = await (await fetch(`${url}api/book`)).json();
    expect(after.lore).toBe(text);
    expect(after.loreInfo.entries).toEqual([{ name: '老丛水仙', triggers: ['老丛水仙', '老枞水仙'], text: '武夷岩茶，干仓存放。', avoid: ['湿仓'] }]);
    expect(after.loreInfo.problems).toEqual(['“石”没有能用的触发词（“石”只有一个字，太容易误中），不会用：在“触发：”里写两个字以上的叫法']);
    // 加入词条之前建的书没有 lore.md：当作空的，保存时才写这个文件
    const old = await start([]);
    await rm(old.book.docPath('lore'));
    expect((await (await fetch(`${old.url}api/book`)).json()).loreInfo).toEqual({ entries: [], problems: [] });
    expect((await post(`${old.url}api/doc`, { which: 'lore', text })).status).toBe(200);
    expect(await old.book.controlDoc('lore')).toBe(text);
  });

  it('整份词条超过 64 KiB 时仍可在网页上保存和修改', async () => {
    const { book, url } = await start([]);
    const text = Array.from({ length: 160 }, (_, i) => `## 术语${i}\n写法：${'镇上的登记簿每天归档一次。'.repeat(10)}`).join('\n\n');
    expect(Buffer.byteLength(text)).toBeGreaterThan(64 * 1024);
    await book.setControlDoc('lore', text);
    const doc = await (await fetch(`${url}api/book`)).json();
    expect(doc.loreInfo.entries).toHaveLength(160);
    const updated = doc.lore.replace('术语159', '最后一条');
    expect((await post(`${url}api/doc`, { which: 'lore', text: updated })).status).toBe(200);
    expect(await book.controlDoc('lore')).toBe(updated);
  });

  it('词条保存过程中继续打字，网页重画时保留新草稿，下一次保存才清空', async () => {
    const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');
    const source = html.match(/^async function saveDoc\([^\n]*\) \{[\s\S]*?^\}/m)![0];
    const input = { value: '## 灯塔\n写法：凌晨熄灯。' };
    const docDrafts: { lore: string | null } = { lore: input.value };
    const docNotes = { lore: '' };
    const button = { disabled: false };
    const gate = Promise.withResolvers<void>();
    const received: string[] = [];
    const rendered: string[] = [];
    const language = html.match(/<script id="language">([\s\S]*?)<\/script>/)![1]!;
    const save = runInNewContext(language + `\n(${source})`, {
      docDrafts, docNotes, savingDocs: new Set(), book: {}, $: () => button,
      post: async (_url: string, body: { text: string }) => {
        received.push(body.text);
        await gate.promise;
        return { ok: true };
      },
      refresh: () => { rendered.push(docDrafts.lore ?? received.at(-1)!); },
    });
    const first = input.value;
    const pending = save('lore', input, {}, button);
    input.value += '\n\n## 暗礁\n写法：退潮时可见。';
    docDrafts.lore = input.value;
    gate.resolve();
    await pending;
    expect(received).toEqual([first]);
    expect(rendered).toEqual([input.value]);
    expect(docDrafts.lore).toBe(input.value);
    expect(docNotes.lore).toBe('');
    await save('lore', input, {}, button);
    expect(received).toEqual([first, input.value]);
    expect(docDrafts.lore).toBeNull();
    expect(docNotes.lore).toContain('已保存');
  });

  it('/status 里列出词条和没用上的地方', async () => {
    const book = await seededBook();
    await book.setControlDoc('lore', '## 金花\n写法：茯砖茶上长的益生菌。\n## 空的');
    const events: ChatEvent[] = [];
    await runAction(book, async () => fake([]), { type: 'status' }, (e) => events.push(e));
    const text = events.map((e) => ('text' in e ? e.text : '')).join('\n');
    expect(text).toContain('词条（1 条，提到时才放进提示词）：金花');
    expect(text).toContain('注意：“空的”没有写法，不会用');
  });

  it('正在写的时候不能改意图和重点，提示写完再保存', async () => {
    let release!: () => void;
    const { book, url } = await start(oneScene, new Promise<void>((r) => { release = r; }));
    const first = await post(`${url}api/act`, { input: '翻出旧日记' });
    const doc = await post(`${url}api/doc`, { which: 'focus', text: '改主意了' });
    expect(doc.status).toBe(409);
    expect((await doc.json()).error).toContain('处理完再保存');
    release();
    await lines(first);
    expect(await book.controlDoc('focus')).toBe('');
  });

  it('挡住跨站请求和非本机地址', async () => {
    const { url } = await start([]);
    // 别的网站能直接发的“简单请求”（不是 JSON）
    const form = await fetch(`${url}api/act`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"input":"/undo"}' });
    expect(form.status).toBe(415);
    expect((await post(`${url}api/act`, { input: '/undo' }, { origin: 'https://evil.example' })).status).toBe(403);
    // 借别的域名指向本机
    const status = await new Promise<number>((resolve, reject) => {
      const u = new URL(url);
      request({ host: u.hostname, port: u.port, path: '/api/book', headers: { host: `evil.example:${u.port}` } }, (res) => { res.resume(); resolve(res.statusCode!); })
        .on('error', reject).end();
    });
    expect(status).toBe(403);
  });
});
