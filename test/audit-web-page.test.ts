/**
 * 网页（web/index.html）这一侧的回归测试。
 * 仓库没有 DOM 测试设施：照 session.test.ts、web-drafts.test.ts 的办法，把页面脚本里顶格写的函数按名字抽出来，
 * 放进 vm，周围的东西（fetch、节点、别的函数）用桩代替。测的是页面里真实的那段代码，不是抄了一份。
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { authoredLines } from '../src/relations.js';
import { parseInput } from '../src/session.js';

const page = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');

// 沙箱里的东西没有类型可言
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

/** 页面脚本里顶格写的函数或类，按名字取源码（一行写完的和多行的都认） */
function source(name: string): string {
  const m = page.match(new RegExp(`^(?:async )?function\\*? ${name}\\([^\\n]*\\) \\{(?:[^\\n]*\\}$|[\\s\\S]*?^\\})`, 'm'))
    ?? page.match(new RegExp(`^class ${name} \\{[\\s\\S]*?^\\}`, 'm'));
  if (!m) throw new Error(`页面里没有顶格的函数或类 ${name}`);
  return m[0];
}
/** 顶格的一行常量（const NAME = …;） */
function constant(name: string): string {
  const m = page.match(new RegExp(`^const ${name} = [^\\n]*;$`, 'm'));
  if (!m) throw new Error(`页面里没有顶格的常量 ${name}`);
  return m[0];
}

/** 把几个页面函数放进同一个沙箱：globals 里是它们用到的变量和桩，页面里对变量的赋值也落在这个对象上 */
function load(names: string[], globals: Record<string, unknown>, constants: string[] = []): Loose {
  const sandbox = { ...globals };
  const language = page.match(/<script id="language">([\s\S]*?)<\/script>/)![1]!;
  runInNewContext([language, ...constants.map(constant), ...names.map(source)].join('\n'), sandbox);
  return sandbox;
}

/** 假节点：只记下页面往上面放了什么 */
function fakeNode(extra: Record<string, unknown> = {}): Loose {
  const classes = new Set<string>();
  return {
    textContent: '', title: '', hidden: false, disabled: false, value: '', className: '', style: {}, children: [] as unknown[],
    classList: {
      toggle: (c: string, on?: boolean) => { if (on ?? !classes.has(c)) classes.add(c); else classes.delete(c); },
      add: (c: string) => { classes.add(c); }, remove: (c: string) => { classes.delete(c); }, contains: (c: string) => classes.has(c),
    },
    append(...xs: unknown[]) { this.children.push(...xs); },
    replaceChildren(...xs: unknown[]) { this.children = xs; },
    setAttribute() {}, focus() {}, scrollIntoView() {}, remove() {},
    ...extra,
  };
}
function fakeDom() {
  const nodes: Record<string, Loose> = {};
  return { nodes, $: (id: string) => (nodes[id] ??= fakeNode()) };
}

/**
 * 页面的 el() 的替身：不建真的节点，留下标签、属性和子节点，测试里可以找按钮、读文字、触发事件。
 * on 开头的属性留在 attrs 里；fire('click') 先调 addEventListener 挂的，再调 attrs.onclick，返回后者的结果（异步的可以 await）
 */
function el(tag: string, attrs: Record<string, unknown> = {}, ...children: unknown[]): Loose {
  const clean = (xs: unknown[]) => xs.flat().filter((c) => c !== null && c !== undefined && c !== false);
  const classes = new Set(String(attrs.class ?? '').split(' ').filter(Boolean));
  const listeners: Record<string, ((e: unknown) => unknown)[]> = {};
  const node: Loose = {
    tag, attrs, children: clean(children), value: '', title: '', style: {},
    hidden: attrs.hidden === true, disabled: attrs.disabled === true, focused: 0, scrolled: 0,
    classList: {
      toggle: (c: string, on?: boolean) => { if (on ?? !classes.has(c)) classes.add(c); else classes.delete(c); },
      add: (c: string) => { classes.add(c); }, remove: (c: string) => { classes.delete(c); }, contains: (c: string) => classes.has(c),
    },
    append(...xs: unknown[]) { node.children.push(...clean(xs)); },
    prepend(...xs: unknown[]) { node.children.unshift(...clean(xs)); },
    replaceChildren(...xs: unknown[]) { node.children = clean(xs); },
    get firstChild() { return node.children[0]; },
    addEventListener(type: string, fn: (e: unknown) => unknown) { (listeners[type] ??= []).push(fn); },
    fire(type: string, e: unknown = {}) {
      for (const fn of listeners[type] ?? []) fn(e);
      return (attrs[`on${type}`] as ((e: unknown) => unknown) | undefined)?.(e);
    },
    click() { return node.fire('click', { detail: 0 }); },
    setAttribute(k: string, v: unknown) { attrs[k] = v; },
    focus() { node.focused++; }, scrollIntoView() { node.scrolled++; }, remove() {},
  };
  Object.defineProperty(node, 'textContent', { get: () => textOf(node.children), set: (t: unknown) => { node.children = [String(t)]; } });
  Object.defineProperty(node, 'className', { get: () => [...classes].join(' '), set: (c: string) => { classes.clear(); for (const x of String(c).split(' ').filter(Boolean)) classes.add(x); } });
  return node;
}
/** 一棵 el() 树（或者假节点）里的全部文字 */
function textOf(node: Loose): string {
  if (node === null || node === undefined || node === false) return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node !== 'object') return String(node);
  return node.tag ? textOf(node.children) : String(node.textContent ?? '');
}
/** 一棵 el() 树里满足条件的节点 */
function findAll(node: Loose, test: (n: Loose) => boolean, out: Loose[] = []): Loose[] {
  if (Array.isArray(node)) { for (const c of node) findAll(c, test, out); return out; }
  if (!node || typeof node !== 'object' || !node.tag) return out;
  if (test(node)) out.push(node);
  findAll(node.children, test, out);
  return out;
}
const buttonNamed = (tree: Loose, label: string) => findAll(tree, (n) => n.tag === 'button' && textOf(n) === label)[0];
const byId = (tree: Loose, id: string) => findAll(tree, (n) => n.attrs.id === id)[0];

describe('reading a suggestion in context', () => {
  const reader = () => load(['readThrough'], { el }).readThrough;

  it('switches just the selected occurrence, and reflects manual edits and version changes immediately', () => {
    const input = 'Rain. Rain. Rain.';
    const preview = reader()(input, 6, 11);
    const passage = findAll(preview.panel, n => n.attrs.class === 'passage')[0];
    preview.update('Fog.');
    expect(textOf(passage)).toBe('Rain. Fog. Rain.');
    buttonNamed(preview.panel, '读原句').click();
    expect(textOf(passage)).toBe(input);
    preview.update('Fog.');
    expect(textOf(passage)).toBe(input);
    buttonNamed(preview.panel, '读改句').click();
    expect(textOf(passage)).toBe('Rain. Fog. Rain.');
    buttonNamed(preview.panel, '读原句').click();
    preview.update('<new>');
    expect(textOf(passage)).toBe('Rain. <new> Rain.');
    expect(findAll(passage, n => n.tag === 'mark')).toHaveLength(1);
    preview.update('Rain.');
    expect(buttonNamed(preview.panel, '读原句').hidden).toBe(true);
  });

  it('keeps reading feedback editable and in the manuscript language, with one copy per version', () => {
    const ctx = load(['readThrough', 'candidates', 'correctionFor', 'reviewHint'], {
      el, candidateCount: 0, busy: false, otherBook: false, book: { language: 'en' }, Event: class {},
    });
    const panel = el('div'), field = { value: 'She put it down. She turned.' }, refine = vi.fn();
    ctx.candidates(panel, field, field.value, { start: 0, end: 16, replacement: 'She dropped it.' }, 'A small movement.', refine);
    const ask = findAll(panel, n => n.attrs.class === 'edit-request')[0];
    ask.dispatchEvent = () => ask.oninput();
    ask.parentElement = { scrollIntoView: () => {} };
    ask.maxLength = 500;
    ask.value = 'Use her sleeve.';
    const action = buttonNamed(panel, '+ 动作不通');
    action.click();
    action.click();
    expect(ask.value).toMatch(/^Use her sleeve\. Check where/);
    expect(ask.value.match(/Check where/g)).toHaveLength(1);
    expect(field.value).toBe('She put it down. She turned.');
    expect(refine).not.toHaveBeenCalled();
  });

  it('keeps optional dialogue roles in the editable request until the author chooses to refine', () => {
    const ctx = load(['readThrough', 'candidates', 'correctionFor', 'reviewHint'], {
      el, candidateCount: 0, busy: false, otherBook: false, book: { language: 'zh' }, Event: class {},
    });
    const panel = el('div'), field = { value: '她低声问。' }, refine = vi.fn();
    ctx.candidates(panel, field, field.value, { start: 0, end: 5, replacement: '“是他吗？”' }, '说句对白', refine);
    const inputs = findAll(panel, n => n.tag === 'input');
    const ask = findAll(panel, n => n.attrs.class === 'edit-request')[0];
    ask.dispatchEvent = () => ask.oninput();
    ask.parentElement = { scrollIntoView: () => {} };
    ask.maxLength = 500;
    ask.value = '声音低一点。';
    inputs[0].value = '阿芸'; inputs[1].value = '小丁'; inputs[2].value = '老马。';
    buttonNamed(panel, '加入追改要求').click();
    expect(ask.value).toBe('声音低一点。 说话人是阿芸。听话人是小丁。提到的是老马。');
    inputs[1].value = '小明';
    buttonNamed(panel, '加入追改要求').click();
    expect(ask.value).toBe('声音低一点。 说话人是阿芸。听话人是小明。提到的是老马。');
    expect(field.value).toBe('她低声问。');
    expect(refine).not.toHaveBeenCalled();
  });

  it('only retries an unchanged suggestion on request and uses the original range, note and draft', async () => {
    const ctx = load(['readThrough', 'candidates', 'correctionFor', 'reviewHint'], {
      el, candidateCount: 0, busy: false, otherBook: false, book: { language: 'zh' },
    });
    const panel = el('div');
    panel.querySelector = () => null;
    const field = { value: '他说：“得走了。”' };
    const source = field.value;
    const calls: unknown[] = [];
    const refine = async (body: unknown) => { calls.push(body); return { start: 3, end: 9, replacement: '“到点了。”' }; };
    const first = { start: 3, end: 9, replacement: '“得走了。”', hints: ['unchanged'], careful: false };
    ctx.candidates(panel, field, source, first, '换个说法', refine);
    const slow = buttonNamed(panel, '按原要求慢改一次');
    expect(slow.hidden).toBe(false);
    const ask = findAll(panel, n => n.attrs.class === 'edit-request')[0];
    ask.value = '改成问句';
    ask.oninput();
    expect(slow.hidden).toBe(true);
    await slow.click();
    ask.value = '';
    ask.oninput();
    field.value = '作者已经改了。';
    await slow.click();
    expect(calls).toEqual([]);
    field.value = source;
    await slow.click();
    expect(calls).toEqual([{ from: 3, to: 9, note: '换个说法', careful: true }]);
    expect(slow.hidden).toBe(true);
    expect(field.value).toBe(source);
    expect(findAll(panel, n => n.attrs.class === 'candidate')[0].value).toBe('“到点了。”');
    ctx.candidates(panel, field, source, { ...first, replacement: '“咱走吧。”', hints: [] }, '换个说法', refine);
    expect(buttonNamed(panel, '按原要求慢改一次').hidden).toBe(false);
    const suggestion = findAll(panel, n => n.attrs.class === 'candidate')[0];
    suggestion.value = '“走。”';
    suggestion.oninput();
    expect(buttonNamed(panel, '按原要求慢改一次').hidden).toBe(true);
    ctx.candidates(panel, field, source, { ...first, direct: true }, '换个说法', refine);
    expect(buttonNamed(panel, '按原要求慢改一次').hidden).toBe(true);
    ctx.candidates(panel, field, source, { ...first, careful: true }, '换个说法', refine);
    expect(buttonNamed(panel, '按原要求慢改一次').hidden).toBe(true);
  });

  it('shows neighboring paragraphs around a whole paragraph edit and omits a redundant preview', () => {
    const read = reader();
    expect(read('原句。', 0, 3)).toBeUndefined();
    const preview = read('原句。', 0, 3, { before: '上文。\r\n', after: '\r\n下文。' });
    preview.update('改过了。');
    expect(textOf(preview.panel)).toContain('上文。\r\n改过了。\r\n下文。');
  });

  it('clips a long passage without cutting an emoji or dropping a space next to the selection', () => {
    const left = '边'.repeat(1000) + '🌙' + 'a'.repeat(158) + ' ';
    const right = ' ' + 'b'.repeat(158) + '🌙' + '边'.repeat(1000);
    const preview = reader()(left + 'x' + right, left.length, left.length + 1);
    preview.update('y');
    const excerpt = textOf(preview.panel);
    expect(excerpt).toContain('a y b');
    expect(excerpt).not.toMatch(/[\uD800-\uDFFF]|边/u);
    expect(excerpt.length).toBeLessThan(370);
  });
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const DOCS = ['intent', 'genre', 'focus', 'relations', 'lore'] as const;
const emptyDocs = <T>(v: T) => Object.fromEntries(DOCS.map((w) => [w, v])) as Record<(typeof DOCS)[number], T>;

/** /api/book 的返回值，够页面用的那几项 */
function bookInfo(over: Record<string, unknown> = {}): Loose {
  return {
    bookId: 'book-a', title: '甲书', model: 'm', sceneChars: 500, consistencyCheck: true, totalChars: 0, busy: null, orphans: [],
    intent: '甲书的意图', genre: '', focus: '', relations: '', lore: '', genreCheck: null,
    limits: { intent: 600, genre: 200, focus: 400, relations: 500, direction: 500, draft: 6000, lore: 600, loreText: 150 },
    state: { scenes: [], characters: [], hooks: [], facts: [], relations: [] },
    ...over,
  };
}

/**
 * 读书稿和发请求的那一组函数（refresh、api、post、状态栏）连同它们的变量。
 * serve 决定 fetch 的回答；发出去的请求记在 requests 里。
 */
function bookPage(serve: (url: string, init: Loose) => Response | Promise<Response>, over: Record<string, unknown> = {}, more: string[] = [], constants: string[] = []) {
  const dom = fakeDom();
  const requests: { url: string; init: Loose }[] = [];
  const drawn: string[] = [];
  const cards: { label: string; card: Loose }[] = [];
  const timers: { fn: () => unknown; ms: number }[] = [];
  const ctx = load(
    ['bookHeader', 'api', 'post', 'otherBookText', 'enterOtherBook', 'showStatus', 'showBusy', 'setBusy', 'sameBook', 'pollBook', 'redrawSide', 'refresh', 'sceneTarget', ...more],
    {
      book: null, pageBookId: undefined, otherBook: null, busy: false, localBusy: false, busyLabel: '', busyTimer: undefined, bookRequest: 0,
      searchedTerm: '', redrawOwed: false, composing: null, paneOwed: false, bookError: '',
      docDrafts: emptyDocs<string | null>(null), docBases: emptyDocs<string | null>(null),
      $: dom.$, document: { title: '', hidden: false, activeElement: null, body: null, querySelectorAll: () => [] },
      fetch: async (url: string, init: Loose = {}) => { requests.push({ url, init }); return serve(url, init); },
      Response, JSON, Object, String, Boolean,
      setTimeout: (fn: () => unknown, ms: number) => timers.push({ fn, ms }), clearTimeout: () => {},
      renderTabs: () => { drawn.push('tabs'); }, renderPane: () => { drawn.push('pane'); },
      activateDraftBook: () => { drawn.push('draftBook'); }, updateSceneActions: () => {}, resetBookSearch: () => {},
      addCard: (label: string) => { const card = el('div', { class: 'card' }, el('div', { class: 'label' }, label)); cards.push({ label, card }); return card; },
      el, num: (x: number) => String(x),
      ...over,
    },
    constants,
  );
  return { ctx, dom, requests, drawn, cards, timers };
}

describe('旧页面不能写进同一地址上后来打开的另一本书（#1、#9、#83）', () => {
  it('每个 POST 和读场次、搜索的 GET 都带着这一页加载时的书的标识', async () => {
    const { ctx, requests } = bookPage((url) => (url === '/api/book' ? json(200, bookInfo()) : json(200, { ok: true })));
    // 还没读到书稿（或者旧版服务端不给标识）：不带书稿标识头
    await ctx.post('/api/doc', { which: 'intent', text: 'x' });
    expect(requests.at(-1)!.init.headers).toEqual({ 'x-nh-ui-language': 'zh', 'content-type': 'application/json' });

    expect(await ctx.refresh()).toBe(true);
    expect(ctx.pageBookId).toBe('book-a');
    // 读书稿本身不带：旧页面要靠它知道地址上现在是哪本书
    expect(requests.at(-1)!.url).toBe('/api/book');
    expect(requests.at(-1)!.init.headers).toEqual({ 'x-nh-ui-language': 'zh' });

    await ctx.post('/api/doc', { which: 'intent', text: 'x' });
    expect(requests.at(-1)!.init).toMatchObject({ method: 'POST', body: '{"which":"intent","text":"x"}' });
    expect(requests.at(-1)!.init.headers).toEqual({ 'x-nh-ui-language': 'zh', 'content-type': 'application/json', 'x-nh-book': 'book-a' });
    await ctx.post('/api/scenes/2/paragraph', {}, { accept: 'application/x-ndjson' });
    expect(requests.at(-1)!.init.headers).toEqual({ 'x-nh-ui-language': 'zh', 'content-type': 'application/json', accept: 'application/x-ndjson', 'x-nh-book': 'book-a' });
    await ctx.api('/api/scenes/3');
    expect(requests.at(-1)!.init.headers).toEqual({ 'x-nh-ui-language': 'zh', 'x-nh-book': 'book-a' });
  });

  it('读场次和搜索走的是带标识的那条路', () => {
    expect(source('readScene')).toContain('await api(`/api/scenes/${index}`)');
    expect(source('searchBook')).toContain('await api(`/api/scenes/search?q=${encodeURIComponent(term)}`)');
    // 页面里直接调 fetch 的只剩读书稿和统一发请求的那一处
    const script = page.slice(page.indexOf("'use strict';"));
    expect([...script.matchAll(/\bfetch\(([^,)]*)/g)].map((m) => m[1])).toEqual(["'/api/book'", 'url']);
  });

  it('读书稿时发现地址上换了书：不采用，留着这一页的内容和没保存的修改，之后的请求不再发出去', async () => {
    let serving = bookInfo();
    const { ctx, dom, requests, drawn } = bookPage((url) => (url === '/api/book' ? json(200, serving) : json(200, { ok: true })));
    await ctx.refresh();
    const mine = ctx.book;
    ctx.docDrafts.intent = '甲书的意图，改了一半';
    ctx.docBases.intent = '甲书的意图';
    drawn.length = 0;

    serving = bookInfo({ bookId: 'book-b', title: '乙书', intent: '乙书的意图' });
    expect(await ctx.refresh()).toBe(false);          // changeRecord、addToFocus 靠这个返回值
    expect(ctx.book).toBe(mine);
    expect(ctx.pageBookId).toBe('book-a');
    expect(ctx.docDrafts.intent).toBe('甲书的意图，改了一半');
    expect(drawn).toEqual([]);                        // 不换草稿箱，不重画成另一本书
    const said = '这个地址现在打开的是《乙书》，这一页还是《甲书》的内容。没保存的修改还在这一页，可以先复制出来；刷新页面后看到的是《乙书》。';
    expect(dom.nodes.statusText.textContent).toBe(said);
    expect(dom.nodes.statusText.title).toBe(said);
    expect(dom.nodes.otherBook.textContent).toBe(said);
    expect(dom.nodes.otherBook.hidden).toBe(false);
    expect(ctx.busy).toBe(false);

    // 保存、命令、改段、删场、删记录都从 post() 走：只再读一次书稿确认，不把请求发给另一本书
    requests.length = 0;
    for (const [url, body] of [['/api/doc', { which: 'intent', text: '甲书的意图，改了一半' }], ['/api/act', { input: '/undo' }],
      ['/api/removed', { op: 'remove' }], ['/api/scenes/1/paragraph', {}], ['/api/scenes/1/truncate', {}]] as const) {
      const r = await ctx.post(url, body);
      expect(r.status).toBe(409);
      expect(await r.json()).toEqual({ error: said, otherBook: true, i18n: {
        zh: { error: said },
        en: { error: 'This address now serves “乙书”. This tab still shows “甲书”. Copy any unsaved edits before you refresh to open “乙书”.' },
      } });
    }
    const read = await ctx.api('/api/scenes/1');
    expect(read.status).toBe(409);
    expect(requests.map((q) => q.url)).toEqual(Array(6).fill('/api/book'));
  });

  it('服务端回 409 otherBook：进入同样的状态，说的是页面自己的那句话', async () => {
    let swapped = false;
    const { ctx, dom, requests } = bookPage((url) => {
      if (url === '/api/book') return json(200, swapped ? bookInfo({ bookId: 'book-b', title: '乙书' }) : bookInfo());
      return swapped ? json(409, { error: '这个地址现在打开的是另一本书，这一步没有执行。', otherBook: true }) : json(200, { ok: true });
    });
    await ctx.refresh();
    swapped = true;
    const r = await ctx.post('/api/doc', { which: 'intent', text: 'x' });
    expect(r.status).toBe(409);
    const body = await r.json();
    expect(body.otherBook).toBe(true);
    expect(body.error).toContain('这个地址现在打开的是《乙书》，这一页还是《甲书》的内容');
    expect(ctx.otherBook).toEqual({ title: '乙书' });
    expect(ctx.book.title).toBe('甲书');
    expect(dom.nodes.otherBook.hidden).toBe(false);
    // 之后不再把写请求发出去
    requests.length = 0;
    await ctx.post('/api/act', { input: '/undo' });
    expect(requests.map((q) => q.url)).toEqual(['/api/book']);
  });

  it('409 otherBook 以后读不到书稿：书名不知道也照样拦住', async () => {
    let down = false;
    const { ctx } = bookPage((url) => {
      if (url === '/api/book') { if (down) throw new TypeError('Failed to fetch'); return json(200, bookInfo()); }
      return json(409, { error: '另一本书', otherBook: true });
    });
    await ctx.refresh();
    down = true;
    const r = await ctx.post('/api/doc', { which: 'intent', text: 'x' });
    expect((await r.json()).error).toBe('这个地址现在打开的是另一本书，这一页还是《甲书》的内容。没保存的修改还在这一页，可以先复制出来；刷新页面后看到的是另一本书。');
    expect(ctx.otherBook).toEqual({ title: undefined });
  });

  it('别的 409（服务端忙，或者回的根本不是一个对象）原样交回去，不当成换了书', async () => {
    let answer: () => Response = () => json(409, { error: '正在处理：写下一场' });
    const { ctx, dom } = bookPage((url) => (url === '/api/book' ? json(200, bookInfo()) : answer()));
    await ctx.refresh();
    const busy = await ctx.post('/api/act', { input: '/next' });
    expect(busy.status).toBe(409);
    expect(await busy.json()).toEqual({ error: '正在处理：写下一场' });
    for (const body of ['null', '"conflict"', '<html>Conflict</html>']) {
      answer = () => new Response(body, { status: 409 });
      const r = await ctx.post('/api/act', { input: '/next' });
      expect(r.status).toBe(409);
      expect(await r.text()).toBe(body);                // 响应没被读掉，调用的地方照常读
    }
    expect(ctx.otherBook).toBeNull();
    expect(dom.nodes.otherBook?.hidden ?? true).toBe(true);   // 提示条没有被碰过
  });

  it('另一本书和这一页的书同名时说清楚', async () => {
    let serving = bookInfo({ title: 'untitled' });
    const { ctx, dom } = bookPage((url) => (url === '/api/book' ? json(200, serving) : json(200, { ok: true })));
    await ctx.refresh();
    serving = bookInfo({ bookId: 'book-b', title: 'untitled' });
    await ctx.refresh();
    expect(dom.nodes.otherBook.textContent).toContain('这个地址现在打开的是另一本同名的《untitled》，这一页还是《untitled》的内容');
  });

  it('不是 otherBook 的 409（服务端在忙、文档冲突）原样交给调用的地方', async () => {
    const { ctx } = bookPage((url) => (url === '/api/book' ? json(200, bookInfo()) : json(409, { error: '正在处理：写下一场' })));
    await ctx.refresh();
    const r = await ctx.post('/api/act', { input: '/status' });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: '正在处理：写下一场' });
    expect(ctx.otherBook).toBeNull();
  });

  it('原来那本书又回到这个地址：这一页恢复正常，请求照常发', async () => {
    let serving = bookInfo();
    const { ctx, dom, requests, drawn } = bookPage((url) => (url === '/api/book' ? json(200, serving) : json(200, { ok: true })));
    await ctx.refresh();
    serving = bookInfo({ bookId: 'book-b', title: '乙书' });
    await ctx.refresh();
    expect(ctx.otherBook).toEqual({ title: '乙书' });

    serving = bookInfo({ intent: '甲书的意图' });
    requests.length = 0;
    drawn.length = 0;
    const r = await ctx.post('/api/doc', { which: 'intent', text: 'x' });
    expect(r.status).toBe(200);
    expect(requests.map((q) => q.url)).toEqual(['/api/book', '/api/doc']);
    expect(requests[1]!.init.headers['x-nh-book']).toBe('book-a');
    expect(ctx.otherBook).toBeNull();
    expect(dom.nodes.otherBook.hidden).toBe(true);
    expect(dom.nodes.statusText.textContent).toBe('空闲');
    expect(drawn).toContain('pane');
  });

  it('换了书以后删场：不先问“确认删除”，直接说明', async () => {
    const said: unknown[][] = [];
    let asked = 0;
    let posted = 0;
    const view = { index: 2, revision: 'r2', last: { index: 3, revision: 'r3' }, pending: false, paragraphs: [], edit: null };
    const ctx = load(['deleteScenes'], {
      readerView: view, busy: false, otherBook: { title: '乙书' },
      refresh: async () => false, otherBookText: () => '这个地址现在打开的是《乙书》……',
      readerNote: (...a: unknown[]) => { said.push(a); }, confirm: () => { asked++; return true; },
      paragraphDirty: () => false, setBusy: () => {}, postScene: async () => { posted++; }, $: fakeDom().$, addCard: () => fakeNode(), el,
    }, ['sceneRange']);
    await ctx.deleteScenes(true);
    expect(said).toEqual([['这个地址现在打开的是《乙书》……', true]]);
    expect([asked, posted]).toEqual([0, 0]);
    // 再读书稿时原来那本书回来了：照常问、照常删
    ctx.refresh = async () => { ctx.otherBook = null; return true; };
    await ctx.deleteScenes(true);
    expect([asked, posted]).toEqual([1, 1]);
  });

  it('编辑计时不含后台、离开编辑框和重建等待，默认不随稿件发送', () => {
    const input = el('textarea');
    const enabled = { checked: false };
    const doc = { hidden: false, hasFocus: () => true, activeElement: input };
    let ms = 0;
    const clock = load(['editTiming'], { document: doc }).editTiming(input, enabled, () => ms);
    input.fire('focus');
    ms = 300; doc.hidden = true; clock.sync();
    ms = 1300; doc.hidden = false; clock.sync();
    ms = 1450; doc.activeElement = null; input.fire('blur');
    ms = 2040; expect(clock.result()).toEqual({});
    enabled.checked = true;
    expect(clock.result()).toEqual({ focusMs: 450 });
    doc.activeElement = input; input.fire('focus');
    ms = 2050; input.readOnly = true; clock.sync();
    ms = 8811; expect(clock.result()).toEqual({ focusMs: 460 });
  });

  it('换了书以后保存改段、删场被拒：原因自己带句号，提示里不连着两个句号', async () => {
    const said: unknown[][] = [];
    const why = '这个地址现在打开的是《乙书》，这一页还是《甲书》的内容。刷新页面后看到的是《乙书》。';
    const view = {
      index: 2, revision: 'r2', last: { index: 2, revision: 'r2' }, pending: false, paragraphs: [],
      edit: { paragraph: { start: 0, end: 3, original: '原文', number: 1 }, input: fakeNode({ value: '改过的' }), save: fakeNode(), form: fakeNode() },
    };
    const ctx = load(['saveParagraph', 'deleteScenes'], {
      readerView: view, busy: false, otherBook: null, setBusy: () => {}, refresh: async () => true, $: fakeDom().$, el, confirm: () => true, paragraphDirty: () => false,
      readerNote: (...a: unknown[]) => { said.push(a.map((text) => typeof text === 'function' ? text() : text)); }, postScene: async () => { throw new Error(why); },
    }, ['sceneRange']);
    await ctx.saveParagraph();
    expect(said.at(-1)).toEqual([`未能确认保存：${why}修改仍在编辑框中。`, true]);
    expect(view.edit.input.value).toBe('改过的');
    await ctx.deleteScenes(true);
    expect(said.at(-1)).toEqual([`未能确认删除：${why}请核对最新场次后再操作。`, true]);
    // 原因不带句号的照旧补上
    ctx.postScene = async () => { throw new Error('连接中断，请核对书中最新正文'); };
    await ctx.saveParagraph();
    expect(said.at(-1)).toEqual(['未能确认保存：连接中断，请核对书中最新正文。修改仍在编辑框中。', true]);
  });

  it('旧版服务端不给书的标识：照旧采用读到的书稿，不带书稿标识头', async () => {
    let serving = bookInfo({ bookId: undefined });
    const { ctx, requests } = bookPage((url) => (url === '/api/book' ? json(200, serving) : json(200, { ok: true })));
    await ctx.refresh();
    serving = bookInfo({ bookId: undefined, title: '改了名' });
    expect(await ctx.refresh()).toBe(true);
    expect(ctx.book.title).toBe('改了名');
    await ctx.post('/api/doc', {});
    expect(requests.at(-1)!.init.headers).toEqual({ 'x-nh-ui-language': 'zh', 'content-type': 'application/json' });
  });
});

/**
 * “意图与重点”那一页：真的 docEditor、saveDoc、refresh，服务端是假的。
 * serving() 是 /api/book 现在的回答；respond 决定 POST /api/doc 的回答，收到的请求体记在 saves 里。
 */
function docsPage(serving: () => Loose, respond: (body: Loose) => Response | Promise<Response> = () => json(200, { ok: true }), over: Record<string, unknown> = {}) {
  const saves: Loose[] = [];
  const opened: string[] = [];
  const p = bookPage(async (url, init) => {
    if (url === '/api/book') return json(200, serving());
    if (url !== '/api/doc') return json(200, { ok: true });
    const body = JSON.parse(init.body);
    saves.push(body);
    return respond(body);
  }, {
    DOC_EXAMPLES: {}, docNotes: emptyDocs(''), savingDocs: new Set<string>(), confirm: () => true,
    openDocs: (which: string) => { opened.push(which); },
    ...over,
  }, ['setDocDraft', 'docConflict', 'docConflictBox', 'docEditor', 'saveDoc', 'addToRelations', 'addToFocus', 'focusDoneNote']);
  const editor = (which: string) => p.ctx.docEditor(which, '标签', '说明');
  /** 在编辑框里打字 */
  const type = (ed: Loose, which: string, text: string) => { const ta = byId(ed, `doc-${which}`); ta.value = text; ta.fire('input'); };
  return { ...p, saves, opened, editor, type };
}
/** 让已经排上的异步步骤走完（页面里没有被 await 的那些） */
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
/** 编辑框右下角那一小行字（“未保存”“已保存”“没保存：…”） */
const barNote = (ed: Loose) => findAll(ed, (n) => n.attrs.class === 'bar')[0].children.at(-2);
const CONFLICT = '这份文档在别处改过，没有保存';

describe('保存控制文档不盖掉别处的修改（#2、#13）', () => {
  it('草稿从无到有的那一刻记下当时的已保存内容：输入、写定关系、加到当前重点、从草稿里删掉', async () => {
    const hook = { id: 'H1', status: 'resolved', opened: 1, resolved: 2, text: '阁楼里的旧皮箱是谁的' };
    const thread = { kind: 'hook', id: 'H9', scene: 1, text: '井里的声音', reason: '' };
    const serving = bookInfo({
      intent: '意图甲', relations: '周叙是林晚的表哥', focus: '先写：阁楼里的旧皮箱是谁的\n再写别的',
      state: { scenes: [], characters: [], hooks: [hook], facts: [], relations: [] }, genreCheck: { threads: [thread], scenes: [] },
    });
    const fresh = async () => { const p = docsPage(() => serving); await p.ctx.refresh(); return p; };

    let p = await fresh();
    expect(p.ctx.docBases).toEqual(emptyDocs(null));
    const ed = p.editor('intent');
    p.type(ed, 'intent', '意图甲，加一句');
    expect(p.ctx.docBases.intent).toBe('意图甲');
    expect(p.ctx.docDrafts.intent).toBe('意图甲，加一句');
    // 草稿已经开始了：页面后来读到的内容不算基准
    p.ctx.book = { ...p.ctx.book, intent: '别处改的' };
    p.type(ed, 'intent', '意图甲，加两句');
    expect(p.ctx.docBases.intent).toBe('意图甲');

    p.ctx.addToRelations('许医生是林晚母亲的老同学');
    expect(p.ctx.docBases.relations).toBe('周叙是林晚的表哥');
    expect(p.ctx.docDrafts.relations).toBe('周叙是林晚的表哥\n许医生是林晚母亲的老同学');

    await p.ctx.addToFocus(thread);
    expect(p.ctx.docBases.focus).toBe(serving.focus);
    expect(p.ctx.docDrafts.focus).toBe(`${serving.focus}\n给这件旧事一个符合题材约定的解释：井里的声音`);
    expect(p.opened).toEqual(['focus']);

    p = await fresh();
    buttonNamed(p.ctx.focusDoneNote(), '从草稿里删掉').click();
    expect(p.ctx.docBases.focus).toBe(serving.focus);
    expect(p.ctx.docDrafts.focus).toBe('再写别的');
  });

  it('保存带上基准；别处没改过就存上，草稿和基准一起清掉', async () => {
    let serving = bookInfo({ intent: '意图甲' });
    const p = docsPage(() => serving, (body) => { serving = bookInfo({ intent: body.text.trim() }); return json(200, { ok: true }); });
    await p.ctx.refresh();
    const ed = p.editor('intent');
    p.type(ed, 'intent', '意图甲，加一句');
    await buttonNamed(ed, '保存').click();
    expect(p.saves).toEqual([{ which: 'intent', text: '意图甲，加一句', base: '意图甲' }]);
    expect(p.ctx.docDrafts.intent).toBeNull();
    expect(p.ctx.docBases.intent).toBeNull();
    expect(p.ctx.docNotes.intent).toContain('已保存');
    expect(p.ctx.book.intent).toBe('意图甲，加一句');
    // 没改就点保存：基准是页面上显示的那份
    await buttonNamed(p.editor('intent'), '保存').click();
    expect(p.saves[1]).toEqual({ which: 'intent', text: '意图甲，加一句', base: '意图甲，加一句' });
  });

  it('基准不是保存那一刻才取的：服务端回 conflict，草稿留着，编辑框旁边说明并给出两个选择', async () => {
    let serving = bookInfo({ focus: '重点甲' });
    const p = docsPage(() => serving, (body) => (body.base === serving.focus
      ? json(200, { ok: true })
      : json(409, { error: '这份文档在别处改过，页面上的不是最新的。已保存的内容没有动。', conflict: true, current: serving.focus })));
    await p.ctx.refresh();
    const ed = p.editor('focus');
    p.type(ed, 'focus', '重点甲\n我加的一行');
    // 另一个标签页、/focus、自动写的题材约定……这一页读到了，但编辑框还是原来那个（比如正在用输入法，重画推迟了）
    serving = bookInfo({ focus: '重点乙（别处改的）' });
    await p.ctx.refresh();
    expect(p.ctx.book.focus).toBe('重点乙（别处改的）');
    p.drawn.length = 0;
    await buttonNamed(ed, '保存').click();
    expect(p.saves).toEqual([{ which: 'focus', text: '重点甲\n我加的一行', base: '重点甲' }]);
    expect(p.ctx.docDrafts.focus).toBe('重点甲\n我加的一行');
    expect(p.ctx.book.focus).toBe('重点乙（别处改的）');
    expect(p.drawn).toContain('pane');

    const again = p.editor('focus');
    expect(byId(again, 'doc-focus').value).toBe('重点甲\n我加的一行');
    expect(textOf(again)).toContain(CONFLICT);
    expect(textOf(again)).toContain('重点乙（别处改的）');      // 看得到现在保存的是什么
    expect(buttonNamed(again, '用我的覆盖')).toBeDefined();
    expect(buttonNamed(again, '放弃我的修改，看现在保存的')).toBeDefined();
    // 照旧保存只会再被拒一次：按钮收起来，Cmd/Ctrl+Enter 也不发请求
    expect(buttonNamed(again, '保存').hidden).toBe(true);
    let prevented = 0;
    byId(again, 'doc-focus').fire('keydown', { key: 'Enter', metaKey: true, preventDefault() { prevented++; } });
    await settle();
    expect(prevented).toBe(1);
    expect(p.saves).toHaveLength(1);
  });

  it('用我的覆盖：以现在保存的内容作基准再存一次', async () => {
    let serving = bookInfo({ focus: '重点甲' });
    const p = docsPage(() => serving, (body) => {
      if (body.base !== serving.focus) return json(409, { error: '别处改过', conflict: true, current: serving.focus });
      serving = bookInfo({ focus: body.text.trim() });
      return json(200, { ok: true });
    });
    await p.ctx.refresh();
    const ed = p.editor('focus');
    p.type(ed, 'focus', '我的重点');
    serving = bookInfo({ focus: '重点乙' });
    await buttonNamed(ed, '保存').click();
    await buttonNamed(p.editor('focus'), '用我的覆盖').click();
    expect(p.saves[1]).toEqual({ which: 'focus', text: '我的重点', base: '重点乙' });
    expect(p.ctx.book.focus).toBe('我的重点');
    expect(p.ctx.docDrafts.focus).toBeNull();
    expect(p.ctx.docBases.focus).toBeNull();
    expect(textOf(p.editor('focus'))).not.toContain(CONFLICT);
  });

  it('冲突以后重画出来的面板：“用我的覆盖”点得了（保存还没收尾时画的按钮，收尾时要放开）', async () => {
    let serving = bookInfo({ focus: '重点甲' });
    // 面板是活的：每次重画都换成新的一组节点，$ 按 id 找的是现在画着的那一组，和浏览器里一样
    let shown: Loose = null;
    const dom = fakeDom();
    const p: ReturnType<typeof docsPage> = docsPage(() => serving, (body) => {
      if (body.base !== serving.focus) return json(409, { error: '别处改过', conflict: true, current: serving.focus });
      serving = bookInfo({ focus: body.text.trim() });
      return json(200, { ok: true });
    }, {
      renderPane: () => { shown = p.editor('focus'); },
      $: (id: string) => (shown && byId(shown, id)) ?? dom.$(id),
    });
    await p.ctx.refresh();
    p.type(shown, 'focus', '我的重点');
    serving = bookInfo({ focus: '重点乙' });
    const first = shown;
    await buttonNamed(first, '保存').click();
    expect(shown).not.toBe(first);                           // 冲突以后面板重画过
    expect(textOf(shown)).toContain(CONFLICT);
    // 这一组是保存还没收尾时画出来的：收尾以后两个按钮都不能是灰的
    expect(buttonNamed(shown, '用我的覆盖').disabled).toBe(false);
    expect(buttonNamed(shown, '放弃我的修改，看现在保存的').disabled).toBe(false);
    expect(byId(shown, 'save-focus').disabled).toBe(false);

    // 覆盖时又被别处抢先改了一次：再拦下来，重画出来的按钮照样点得了
    serving = bookInfo({ focus: '重点丙' });
    const second = shown;
    await buttonNamed(second, '用我的覆盖').click();
    expect(p.saves.at(-1)).toEqual({ which: 'focus', text: '我的重点', base: '重点乙' });
    expect(shown).not.toBe(second);
    expect(textOf(shown)).toContain('重点丙');
    expect(buttonNamed(shown, '用我的覆盖').disabled).toBe(false);
    await buttonNamed(shown, '用我的覆盖').click();
    expect(p.saves.at(-1)).toEqual({ which: 'focus', text: '我的重点', base: '重点丙' });
    expect(p.ctx.book.focus).toBe('我的重点');
    expect(textOf(shown)).not.toContain(CONFLICT);
    expect(byId(shown, 'save-focus').disabled).toBe(false);
  });

  it('用我的覆盖：基准是提示里给作者看过的那一份，不是点的那一刻页面刚读到、还没画出来的', async () => {
    let serving = bookInfo({ focus: '重点甲' });
    const p = docsPage(() => serving, (body) => {
      if (body.base !== serving.focus) return json(409, { error: '别处改过', conflict: true, current: serving.focus });
      serving = bookInfo({ focus: body.text.trim() });
      return json(200, { ok: true });
    });
    await p.ctx.refresh();
    const ed = p.editor('focus');
    p.type(ed, 'focus', '我的重点');
    serving = bookInfo({ focus: '重点乙' });
    await buttonNamed(ed, '保存').click();
    const box = p.editor('focus');
    expect(textOf(findAll(box, (n) => n.attrs.class === 'saved-now')[0])).toBe('重点乙');
    // 别处又改了一次，页面读到了，但这块提示还没重画（比如正在用输入法，重画推迟了）
    serving = bookInfo({ focus: '重点丁（作者还没见过）' });
    p.ctx.book = { ...p.ctx.book, focus: '重点丁（作者还没见过）' };
    await buttonNamed(box, '用我的覆盖').click();
    expect(p.saves.at(-1)).toEqual({ which: 'focus', text: '我的重点', base: '重点乙' });
    // 没有盖掉没见过的那一份：又被拦下来，草稿还在，新的提示里是最新的内容
    expect(serving.focus).toBe('重点丁（作者还没见过）');
    expect(p.ctx.docDrafts.focus).toBe('我的重点');
    expect(textOf(findAll(p.editor('focus'), (n) => n.attrs.class === 'saved-now')[0])).toBe('重点丁（作者还没见过）');
  });

  it('被拦下以后读书稿没读成：照服务端回的 current 提示，“用我的覆盖”拿它当基准', async () => {
    let serving = bookInfo({ focus: '重点甲' });
    let down = false;
    const p = docsPage(() => { if (down) throw new TypeError('Failed to fetch'); return serving; }, (body) => {
      if (body.base !== serving.focus) { down = true; return json(409, { error: '别处改过', conflict: true, current: serving.focus }); }
      serving = bookInfo({ focus: body.text.trim() });
      return json(200, { ok: true });
    });
    await p.ctx.refresh();
    const ed = p.editor('focus');
    p.type(ed, 'focus', '我的重点');
    serving = bookInfo({ focus: '重点乙' });
    p.drawn.length = 0;
    await buttonNamed(ed, '保存').click();
    expect(p.drawn).toEqual(['pane']);                       // 书稿没读成，面板也要重画，提示才出得来
    expect(p.ctx.book.focus).toBe('重点乙');
    const box = p.editor('focus');
    expect(textOf(box)).toContain(CONFLICT);
    expect(textOf(findAll(box, (n) => n.attrs.class === 'saved-now')[0])).toBe('重点乙');
    down = false;
    await buttonNamed(box, '用我的覆盖').click();
    expect(p.saves.at(-1)).toEqual({ which: 'focus', text: '我的重点', base: '重点乙' });
    expect(serving.focus).toBe('我的重点');
    expect(p.ctx.docDrafts.focus).toBeNull();
  });

  it('放弃我的修改：问过以后才清掉草稿，再读一次书稿', async () => {
    let serving = bookInfo({ focus: '重点甲' });
    let answer = false;
    const asked: string[] = [];
    const p = docsPage(() => serving, () => json(409, { error: '别处改过', conflict: true, current: serving.focus }),
      { confirm: (q: string) => { asked.push(q); return answer; } });
    await p.ctx.refresh();
    const ed = p.editor('focus');
    p.type(ed, 'focus', '我的重点');
    serving = bookInfo({ focus: '重点乙' });
    await buttonNamed(ed, '保存').click();

    await buttonNamed(p.editor('focus'), '放弃我的修改，看现在保存的').click();
    expect(asked).toHaveLength(1);
    expect(p.ctx.docDrafts.focus).toBe('我的重点');           // 没点确定：一个字都不动

    answer = true;
    const before = p.requests.length;
    await buttonNamed(p.editor('focus'), '放弃我的修改，看现在保存的').click();
    expect(p.ctx.docDrafts.focus).toBeNull();
    expect(p.ctx.docBases.focus).toBeNull();
    expect(p.requests.slice(before).map((q) => q.url)).toEqual(['/api/book']);
    const shown = p.editor('focus');
    expect(byId(shown, 'doc-focus').value).toBe('重点乙');
    expect(textOf(shown)).not.toContain(CONFLICT);
    expect(p.saves).toHaveLength(1);
  });

  it('读书稿时发现别处改过、这一页还有没保存的草稿：同样的提示，不只是“未保存”', async () => {
    let serving = bookInfo({ genre: '' });
    const p = docsPage(() => serving);
    await p.ctx.refresh();
    p.type(p.editor('genre'), 'genre', '写实悬疑，不出现鬼魂');
    // 写下一场之前服务端自动写了一句题材约定
    serving = bookInfo({ genre: '都市言情，轻松' });
    await p.ctx.refresh();
    expect(p.ctx.docBases.genre).toBe('');
    const ed = p.editor('genre');
    expect(byId(ed, 'doc-genre').value).toBe('写实悬疑，不出现鬼魂');
    expect(textOf(ed)).toContain(CONFLICT);
    expect(textOf(ed)).toContain('都市言情，轻松');
    expect(barNote(ed).textContent).toBe('未保存');
    // 把草稿改回和现在保存的一样：没有可盖掉的东西了，提示收起来
    p.type(ed, 'genre', '都市言情，轻松');
    expect(findAll(ed, (n) => n.attrs.class === 'doc-conflict')[0].hidden).toBe(true);
    expect(buttonNamed(ed, '保存').hidden).toBe(false);
    // 没有草稿的文档跟着读到的走，不提示
    expect(textOf(p.editor('intent'))).not.toContain(CONFLICT);
  });

  it('别处存成了和草稿一样的内容：不算冲突，之后再改以读到的为基准', async () => {
    let serving = bookInfo({ focus: '重点甲' });
    const p = docsPage(() => serving);
    await p.ctx.refresh();
    p.type(p.editor('focus'), 'focus', '重点乙');
    serving = bookInfo({ focus: '重点乙' });
    await p.ctx.refresh();
    const ed = p.editor('focus');
    expect(textOf(ed)).not.toContain(CONFLICT);
    p.type(ed, 'focus', '重点乙，再加一句');
    expect(p.ctx.docBases.focus).toBe('重点乙');
    expect(p.ctx.docConflict('focus')).toBe(false);
  });

  it('服务端在忙的 409 没有 conflict：照旧显示原因，草稿和基准不动', async () => {
    const serving = bookInfo({ intent: '意图甲' });
    const p = docsPage(() => serving, () => json(409, { error: '正在处理：写下一场' }));
    await p.ctx.refresh();
    const ed = p.editor('intent');
    p.type(ed, 'intent', '意图乙');
    await buttonNamed(ed, '保存').click();
    expect(barNote(ed).textContent).toBe('没保存：正在处理：写下一场');
    expect(p.ctx.docDrafts.intent).toBe('意图乙');
    expect(p.ctx.docBases.intent).toBe('意图甲');
    expect(textOf(p.editor('intent'))).not.toContain(CONFLICT);
  });

  it('没改就点保存却发现别处改过：显示现在保存的内容，并说明', async () => {
    let serving = bookInfo({ intent: '意图甲' });
    const p = docsPage(() => serving, () => json(409, { error: '别处改过', conflict: true, current: serving.intent }));
    await p.ctx.refresh();
    const ed = p.editor('intent');
    serving = bookInfo({ intent: '意图乙' });
    await buttonNamed(ed, '保存').click();
    expect(p.saves).toEqual([{ which: 'intent', text: '意图甲', base: '意图甲' }]);
    const shown = p.editor('intent');
    expect(byId(shown, 'doc-intent').value).toBe('意图乙');
    expect(textOf(shown)).not.toContain(CONFLICT);
    expect(barNote(shown).textContent).toBe('这份文档在别处改过，上面是现在保存的内容');
  });

  it('保存途中又改了几个字：存上以后以刚存的内容作基准，不把自己当成“别处”', async () => {
    let serving = bookInfo({ lore: '' });
    const gate = Promise.withResolvers<void>();
    const p = docsPage(() => serving, async (body) => {
      await gate.promise;
      serving = bookInfo({ lore: body.text.trim() });
      return json(200, { ok: true });
    });
    await p.ctx.refresh();
    const ed = p.editor('lore');
    p.type(ed, 'lore', '## 灯塔\n写法：凌晨熄灯。');
    const pending = buttonNamed(ed, '保存').click();
    p.type(ed, 'lore', '## 灯塔\n写法：凌晨熄灯。\n\n## 暗礁\n写法：退潮时可见。');
    gate.resolve();
    await pending;
    expect(p.ctx.docDrafts.lore).toBe('## 灯塔\n写法：凌晨熄灯。\n\n## 暗礁\n写法：退潮时可见。');
    expect(p.ctx.docBases.lore).toBe('## 灯塔\n写法：凌晨熄灯。');
    const again = p.editor('lore');
    expect(textOf(again)).not.toContain(CONFLICT);
    expect(barNote(again).textContent).toBe('未保存');
    await buttonNamed(again, '保存').click();
    expect(p.saves[1]!.base).toBe('## 灯塔\n写法：凌晨熄灯。');
    expect(p.ctx.docDrafts.lore).toBeNull();
  });

  it('存上以后没读到书稿：基准先空着，下一次保存不带基准，不误报冲突；读到以后补上', async () => {
    let serving = bookInfo({ intent: '意图甲' });
    let down = false;
    const gate = Promise.withResolvers<void>();
    const p = docsPage(() => { if (down) throw new TypeError('Failed to fetch'); return serving; }, async (body) => {
      await gate.promise;
      // 第一次存上以后，读书稿的那一下正好连不上
      down = serving.intent === '意图甲';
      serving = bookInfo({ intent: body.text.trim() });
      return json(200, { ok: true });
    });
    await p.ctx.refresh();
    const ed = p.editor('intent');
    p.type(ed, 'intent', '意图乙');
    const pending = buttonNamed(ed, '保存').click();
    p.type(ed, 'intent', '意图乙，又加一句');
    gate.resolve();
    await pending;
    expect(p.ctx.docBases.intent).toBeNull();
    expect(p.ctx.docConflict('intent')).toBe(false);
    const stale = p.editor('intent');
    down = false;
    await buttonNamed(stale, '保存').click();
    expect(Object.keys(p.saves[1]!)).toEqual(['which', 'text']);
    // 这一次存上并读到了
    expect(p.ctx.docDrafts.intent).toBeNull();
    expect(p.ctx.book.intent).toBe('意图乙，又加一句');
  });

  it('存上以后没读到书稿，后来读到了：还在的草稿以读到的内容为基准', async () => {
    let serving = bookInfo({ intent: '意图甲' });
    let down = false;
    const gate = Promise.withResolvers<void>();
    const p = docsPage(() => { if (down) throw new TypeError('Failed to fetch'); return serving; }, async (body) => {
      await gate.promise;
      down = true;
      serving = bookInfo({ intent: body.text.trim() });
      return json(200, { ok: true });
    });
    await p.ctx.refresh();
    const ed = p.editor('intent');
    p.type(ed, 'intent', '意图乙');
    const pending = buttonNamed(ed, '保存').click();
    p.type(ed, 'intent', '意图乙，又加一句');
    gate.resolve();
    await pending;
    expect(p.ctx.docBases.intent).toBeNull();
    down = false;
    expect(await p.ctx.refresh()).toBe(true);
    expect(p.ctx.docBases.intent).toBe('意图乙');
    expect(p.ctx.docConflict('intent')).toBe(false);
  });
});

/** 服务端按行回的进度 */
const stream = (...events: unknown[]) => new Response(events.map((e) => `${JSON.stringify(e)}\n`).join(''), { status: 200, headers: { 'content-type': 'application/x-ndjson' } });

/**
 * 对话这一侧：真的 act、quickAct、Turn 和读进度的 jsonLines，服务端是假的。
 * answer 决定 POST /api/act 的回答（不给就回一个什么都没做的 done）；发出去的请求体在 acts 里。now 是页面看到的时钟
 */
function actPage(serving: () => Loose, answer: (body: Loose) => Response | Promise<Response> = () => stream({ type: 'done' }), over: Record<string, unknown> = {}) {
  const acts: Loose[] = [];
  const said: string[] = [];
  const clock = { now: 1000 };
  const sized = { n: 0 };
  const p = bookPage(async (url, init) => {
    if (url === '/api/book') return json(200, serving());
    if (url !== '/api/act') return json(200, { ok: true });
    const body = JSON.parse(init.body);
    acts.push(body);
    return answer(body);
  }, {
    addUser: (text: string) => { said.push(text); }, scrollDown: () => {}, TextDecoder, AbortController, performance: { now: () => clock.now }, Date,
    quickQuietUntil: 0, draftStore: null, displayDraft: () => {}, showAssist: () => {}, updateSubmitted: () => {}, confirm: () => true,
    pct: (x: number) => `${x}`, sceneActions: () => null, readScene: async () => ({}), compareButton: () => null,
    input: fakeNode(), autosize: () => { sized.n++; }, lengthNote: () => {},
    ...over,
  }, ['lastSceneTarget', 'act', 'notSubmitted', 'quickAct', 'submitInput', 'jsonLines', 'Turn'], ['LAST_SCENE_COMMAND', 'ASSIST_LABEL', 'countChars']);
  /** 对话里的卡片：标题和里面的字 */
  const cardTexts = () => p.cards.map((c) => `${textOf(c.card.children[0])}｜${textOf(c.card.children.slice(1))}`);
  /** 在对话框里打一句，按回车 */
  const submit = (text: string) => { p.ctx.input.value = text; return p.ctx.submitInput({ preventDefault() {} }); };
  return { ...p, acts, said, clock, sized, cardTexts, submit };
}
const scenes = (...xs: [number, string][]) => xs.map(([index, revision]) => ({ index, revision, chars: 100, summary: `第 ${index} 场`, source: 'generated' }));
const withScenes = (...xs: [number, string][]) => bookInfo({ state: { scenes: scenes(...xs), characters: [], hooks: [], facts: [], relations: [] } });

describe('讨论与明确动笔', () => {
  it('offers corrections in the book language, including the missing unit', () => {
    const p = load(['correctionFor'], {});
    expect(p.correctionFor('unit', ['寸'], false)).toContain('寸');
    expect(p.correctionFor('unit', ['inches'], true)).toContain('inches');
    expect(p.correctionFor('dialogue', [], true)).toContain('quotes');
    expect(p.correctionFor('unchanged', [], false)).toBeUndefined();
  });

  it('anchors a reply to the exact occurrence, keeping indentation, line breaks and repeated lines', () => {
    const p = load(['discussionTarget'], { });
    const source = '  开门。  \n  开门。  \n';
    expect(p.discussionTarget(source, 8, 16, 'book')).toEqual({ source, start: 10, end: 13, bookId: 'book' });
    expect(p.discussionTarget(source, 1, 1, 'book')).toBeUndefined();
    expect(p.discussionTarget('  试试。\n', 3, 3, 'book')).toMatchObject({ start: 2, end: 5 });
  });

  it('retains the last four turns in this tab and stops passing them after /end', async () => {
    const p = actPage(() => withScenes([1, 'r1']), ({input}) => input === '/end'
      ? stream({type:'action', action:{type:'end'}, label:'结束讨论'}, {type:'done'})
      : stream({type:'action', action:{type:'discuss', request:input}, label:'讨论'},
        {type:'answer', text:'建议' + input}, {type:'done'}));
    p.ctx.input.dataset = { zhPlaceholder: '下一场', enPlaceholder: 'Next' };
    await p.ctx.refresh();
    for (const message of ['先聊聊', '1', '2', '3', '4', '5']) await p.submit(message);
    expect(p.acts.at(-1).discussion).toHaveLength(4);
    expect(p.acts.at(-1).discussion[0]).toEqual({ request:'1', reply:'建议1' });
    await p.submit('/end');
    await p.submit('新方向');
    expect(p.acts.at(-1)).not.toHaveProperty('discussion');
  });

  it('stages a skipped question for author review without updating the book or replacing pending notes', () => {
    const book = { language: 'en', focus: 'Saved focus' };
    const docDrafts = { focus: 'Notes still being edited' };
    const ctx = load([], { book, docDrafts, busy: false, otherBook: null, openDocs: () => {},
      setDocDraft: (_: string, text: string) => { docDrafts.focus = text; } });
    ctx.stageOpenQuestion('Who rang?');
    ctx.stageOpenQuestion('Who rang?');
    expect(book.focus).toBe('Saved focus');
    expect(docDrafts.focus).toBe('Notes still being edited\nUnverified question to revisit — Who rang?');
  });

  it('passes what the author typed when they click Next scene', async () => {
    const p = actPage(() => withScenes([1, 'r1']));
    await p.ctx.refresh();
    p.ctx.input.value = '她决定放下手机。';
    await p.ctx.quickAct('/next', { detail: 1, preventDefault() {} });
    expect(p.acts.at(-1).input).toBe('/next 她决定放下手机。');
    expect(p.ctx.input.value).toBe('');
  });
});

describe('撤回和重写针对页面看到的最后一场，快捷栏不能连点（#3、#10）', () => {
  it('撤回、重写（快捷栏和手打的一样）带上页面看到的最后一场；别的输入不带', async () => {
    const p = actPage(() => withScenes([4, 'r4'], [5, 'r5']));
    await p.ctx.refresh();
    const carried = async (input: string) => { await p.ctx.act(input); return p.acts.at(-1)!; };
    for (const input of ['/undo', '/撤回', '／撤回', '/UNDO', '/rewrite', '/rewrite 换成雨夜', '/重写 换成雨夜', '/Rewrite\n换成雨夜']) {
      expect(await carried(input), input).toEqual({ input, expectedScene: { index: 5, revision: 'r5' } });
      // 和服务端认命令的办法一致
      expect(['undo', 'rewrite'], input).toContain(parseInput(input).type);
    }
    for (const input of ['/next', '/next 撤回那封信', '/写', '/续写 重写开头', '/help', '/status', '/undoo', '/undo-all', '/重写一下', '撤回', '重写这一场好不好？', '/focus 重写开头', '/genre-check', '/find 撤回']) {
      expect(await carried(input), input).toEqual({ input });
      expect(['undo', 'rewrite'], input).not.toContain(parseInput(input).type);
    }
    // 斜杠后面带空格的也是命令（服务端的 parseInput 随后会这样认）
    expect(await carried('/ undo')).toEqual({ input: '/ undo', expectedScene: { index: 5, revision: 'r5' } });
    // 卡片上的按钮自己带了场次：用它的
    await p.ctx.act('/undo', { index: 4, revision: 'r4' });
    expect(p.acts.at(-1)).toEqual({ input: '/undo', expectedScene: { index: 4, revision: 'r4' } });
    // 辅助创作不带
    await p.ctx.act('/polish', undefined, { mode: 'polish', draft: '我写的', bookId: 'book-a', store: { clear() {}, mark() {} }, snapshot: {} });
    expect(p.acts.at(-1)).toEqual({ input: '/polish', draft: '我写的', bookId: 'book-a' });
  });

  it('书里还没有场次：不带，照旧由服务端说“还没有任何一场”', async () => {
    const p = actPage(() => bookInfo());
    await p.ctx.refresh();
    await p.ctx.act('/undo');
    expect(p.acts).toEqual([{ input: '/undo' }]);
  });

  it('页面上一场都没有、别处已经写了：撤回和重写先读一次书稿，读到了场次就不发', async () => {
    let serving = bookInfo();
    const p = actPage(() => serving);
    await p.ctx.refresh();
    // 另一个标签页写了第 1 场；这一页空闲时不轮询，还以为是空书
    serving = withScenes([1, 'r1']);
    let before = p.requests.length;
    expect(await p.ctx.act('/undo')).toBe(false);
    expect(p.acts).toEqual([]);
    expect(p.requests.slice(before).map((q) => q.url)).toEqual(['/api/book']);
    expect(p.said).toEqual(['/undo']);
    expect(p.cardTexts()).toEqual(['没有执行｜这一页打开时书里还没有场次，现在读到别处已经写了 1 场，右边“各场”已经更新。先看一眼，再发一次。']);
    expect(p.ctx.book.state.scenes.map((x: Loose) => x.index)).toEqual([1]);
    expect(p.ctx.busy).toBe(false);
    // 看过以后再发：带上现在看到的这一场
    await p.ctx.act('/undo');
    expect(p.acts).toEqual([{ input: '/undo', expectedScene: { index: 1, revision: 'r1' } }]);

    // 手打的“/重写 方向”同样不发，方向回到输入框
    serving = bookInfo();
    await p.ctx.refresh();
    serving = withScenes([1, 'r1b']);
    p.acts.length = 0;
    await p.submit('/重写 换成雨夜');
    expect(p.acts).toEqual([]);
    expect(p.ctx.input.value).toBe('/重写 换成雨夜');

    // 别的输入不多读这一次；书真是空的，读过以后照旧发出去
    serving = bookInfo();
    await p.ctx.refresh();
    p.ctx.input.value = '';
    before = p.requests.length;
    await p.ctx.act('让林晚去灯塔');
    expect(p.requests.slice(before).map((q) => q.url)).toEqual(['/api/act', '/api/book']);
    before = p.requests.length;
    await p.ctx.act('/撤回');
    expect(p.requests.slice(before).map((q) => q.url)).toEqual(['/api/book', '/api/act', '/api/book']);
    expect(p.acts.at(-1)).toEqual({ input: '/撤回' });
  });

  it('没刷新的页面：带的是它看到的那一场，服务端的拒绝照常显示出来', async () => {
    // 页面看到 5 场；另一个标签页已经撤回了第 5 场
    let serving = withScenes([4, 'r4'], [5, 'r5']);
    const p = actPage(() => serving, (body) => stream(
      { type: 'action', action: { type: 'undo', expectedScene: body.expectedScene }, label: '撤回第 5 场' },
      { type: 'error', message: '第 5 场的这个版本已撤回、已重写，或后面已有新场次，这一步没有执行。请先在各场列表里看一下现在的最后一场，再来一次。' }));
    await p.ctx.refresh();
    serving = withScenes([4, 'r4']);
    await p.ctx.quickAct('/undo', { detail: 1 });
    expect(p.acts).toEqual([{ input: '/undo', expectedScene: { index: 5, revision: 'r5' } }]);
    expect(p.cardTexts()).toEqual(['撤回第 5 场｜出错：第 5 场的这个版本已撤回、已重写，或后面已有新场次，这一步没有执行。请先在各场列表里看一下现在的最后一场，再来一次。']);
    // 动作结束后页面读到了最新的书稿
    expect(p.ctx.book.state.scenes.map((x: Loose) => x.index)).toEqual([4]);
    expect(p.ctx.busy).toBe(false);
  });

  it('一发出去就置忙，不等服务端的 action 事件；被拒或者连不上都复位', async () => {
    let gate = Promise.withResolvers<void>();
    let reply: () => Response = () => stream({ type: 'done' });
    const p = actPage(() => withScenes([1, 'r1']), async () => { await gate.promise; return reply(); });
    await p.ctx.refresh();

    let pending = p.ctx.act('/undo');
    await settle();
    expect(p.ctx.busy).toBe(true);
    expect(p.dom.nodes.statusText.textContent).toBe('正在处理：/undo');
    expect(p.dom.nodes.send.disabled).toBe(true);
    await p.ctx.act('/undo');                       // 忙的时候再来一次：不发
    expect(p.acts).toHaveLength(1);
    gate.resolve();
    await pending;
    expect(p.ctx.busy).toBe(false);
    expect(p.dom.nodes.statusText.textContent).toBe('空闲');

    gate = Promise.withResolvers<void>();
    reply = () => json(400, { error: '不认识的命令：/undoo。输入 /help 查看可用的命令。' });
    pending = p.ctx.act('/undoo');
    await settle();
    expect(p.ctx.busy).toBe(true);
    gate.resolve();
    await pending;
    expect([p.ctx.busy, p.ctx.localBusy, p.dom.nodes.send.disabled]).toEqual([false, false, false]);
    expect(p.cardTexts().at(-1)).toBe('没有执行｜不认识的命令：/undoo。输入 /help 查看可用的命令。');

    gate = Promise.withResolvers<void>();
    reply = () => { throw new TypeError('Failed to fetch'); };
    pending = p.ctx.act('/undo');
    await settle();
    expect(p.ctx.busy).toBe(true);
    gate.resolve();
    await pending;
    expect([p.ctx.busy, p.ctx.localBusy, p.dom.nodes.send.disabled]).toEqual([false, false, false]);
    expect(p.cardTexts().at(-1)).toBe('没有执行｜连不上服务，确认 nh serve 还在运行。');
  });

  it('快捷栏：双击的第二下、动作刚结束 600 毫秒里的点击都不算；键盘触发的和隔开的点击照常', async () => {
    let n = 3;
    const p = actPage(() => withScenes(...Array.from({ length: n }, (_, i) => [i + 1, `r${i + 1}`] as [number, string])), () => { n--; return stream({ type: 'done' }); });
    await p.ctx.refresh();

    await p.ctx.quickAct('/undo', { detail: 1 });
    expect(p.acts).toHaveLength(1);
    // 人手的双击：第二下隔 150 毫秒，这时第一次撤回早就做完、按钮也恢复了
    p.clock.now += 150;
    await p.ctx.quickAct('/undo', { detail: 2 });
    // 两次单独的点击但挨得很近（detail 没有累加）：靠静默期
    await p.ctx.quickAct('/undo', { detail: 1 });
    p.clock.now += 449;
    await p.ctx.quickAct('/undo', { detail: 1 });
    expect(p.acts).toHaveLength(1);
    expect(n).toBe(2);

    // 隔了 0.6 秒：有意接着撤回下一场
    p.clock.now += 1;
    await p.ctx.quickAct('/undo', { detail: 1 });
    expect(p.acts).toHaveLength(2);
    expect(p.acts[1]).toEqual({ input: '/undo', expectedScene: { index: 2, revision: 'r2' } });
    // 键盘触发的点击 detail 是 0
    p.clock.now += 600;
    await p.ctx.quickAct('/help', { detail: 0 });
    expect(p.acts).toHaveLength(3);
    // 任何时候 detail 大于 1 都不算
    p.clock.now += 5000;
    await p.ctx.quickAct('/undo', { detail: 3 });
    expect(p.acts).toHaveLength(3);
  });

  it('快捷栏：上一次动作还没结束时的点击不算', async () => {
    const gate = Promise.withResolvers<void>();
    const p = actPage(() => withScenes([1, 'r1'], [2, 'r2']), async () => { await gate.promise; return stream({ type: 'done' }); });
    await p.ctx.refresh();
    const first = p.ctx.quickAct('/undo', { detail: 1 });
    p.clock.now += 5;
    await p.ctx.quickAct('/undo', { detail: 1 });
    gate.resolve();
    await first;
    expect(p.acts).toHaveLength(1);
  });

  it('快捷栏：撤回已经做完、按钮也恢复了，可收尾的那次读书稿还没回来：这时的点击也不算', async () => {
    let n = 3;
    const p = actPage(() => withScenes(...Array.from({ length: n }, (_, i) => [i + 1, `r${i + 1}`] as [number, string])), () => { n--; return stream({ type: 'done' }); });
    await p.ctx.refresh();
    // 之后读书稿都慢一拍（服务端正好在忙别的）
    const gate = Promise.withResolvers<void>();
    const send = p.ctx.fetch;
    p.ctx.fetch = async (url: string, init: Loose) => { if (url === '/api/book') await gate.promise; return send(url, init); };
    const ticks = async (until: () => boolean) => { for (let i = 0; i < 200 && !until(); i++) await new Promise((r) => setImmediate(r)); };

    const first = p.ctx.quickAct('/undo', { detail: 1 });
    await ticks(() => p.acts.length === 1 && !p.ctx.busy);
    expect(p.ctx.busy).toBe(false);                     // 撤回做完了，按钮是亮的；act() 还在等收尾的读书稿
    p.clock.now += 80;
    const second = p.ctx.quickAct('/undo', { detail: 1 });
    await ticks(() => p.acts.length > 1);
    expect(p.acts).toHaveLength(1);                     // 页面上的“最后一场”还是撤回前的那一场，这一下不能发出去
    gate.resolve();
    await Promise.all([first, second]);
    expect(p.acts).toHaveLength(1);
    expect(n).toBe(2);
  });

  it('快捷栏的按钮接在 quickAct 上', () => {
    expect(page).toContain("for (const b of document.querySelectorAll('.quick button[data-cmd]')) b.addEventListener('click', (e) => quickAct(b.dataset.cmd, e));");
  });
});

describe('抽出来跑的函数碰不到的接线，和几条原来没有测到的分支', () => {
  it('顶层的接线都在：面板听输入法组字；换了书以后回到这一页再读一次书稿', () => {
    expect(page).toContain("\nwatchComposition($('pane'));\n");
    expect(page).toContain("\ndocument.addEventListener('visibilitychange', () => { if (otherBook && !document.hidden) refresh(); });\n");
  });

  it('“关系”标签上数作者写了几行：和服务端的 authoredLines 是同一个结果', () => {
    const pageLines = runInNewContext(`${constant('authoredLines')}\nauthoredLines`) as (doc: string) => string[];
    const doc = ['- 减号', '+ 加号', '* 星号', '**二叔**沈立言', '陆衡的**二叔**', '• 圆点', '· 间隔号', '1. 一', '2、二', '3) 三', '4）四', '5．五', '① 圈一', '⑳ 圈二十',
      '  12.缩进的', '', '   ', '2024 年认识的', '-- 两个减号', '\t- 制表符缩进'].join('\n');
    expect([...pageLines(doc)]).toEqual(authoredLines(doc));
    // 两边一起退回旧写法也要露出来：加粗的星号留着，加号、全角括号、全角点、带圈数字是列表符号
    expect([...pageLines(doc)]).toEqual(expect.arrayContaining(['加号', '星号', '**二叔**沈立言', '四', '五', '圈一', '圈二十', '缩进的']));
    expect(pageLines('\n  \n')).toHaveLength(0);
  });

  it('服务端正忙、这一页没在做事的时候地址换了书：按钮放开，书名带着悬停提示', async () => {
    let serving = bookInfo({ busy: '写下一场' });
    const { ctx, dom } = bookPage((url) => (url === '/api/book' ? json(200, serving) : json(200, { ok: true })));
    await ctx.refresh();
    expect([dom.nodes.title.textContent, dom.nodes.title.title]).toEqual([serving.title, serving.title]);
    expect([ctx.busy, ctx.localBusy, dom.nodes.send.disabled]).toEqual([true, false, true]);
    serving = bookInfo({ bookId: 'book-b', title: '乙书' });
    await ctx.refresh();
    expect(ctx.otherBook.title).toBe('乙书');
    // 原来那本书忙不忙已经无从知道：不再等它，点了得到的是说明
    expect([ctx.busy, dom.nodes.send.disabled]).toEqual([false, false]);
    expect(dom.nodes.statusText.textContent).toContain('这个地址现在打开的是《乙书》');
    // 这一页自己正做着事：不放开，等它做完
    ctx.setBusy(true, '写下一场');
    ctx.enterOtherBook('乙书');
    expect([ctx.busy, ctx.localBusy, dom.nodes.send.disabled]).toEqual([true, true, true]);
  });

  it('快捷栏的动作抛了错：静默期照样结束，过后还能再点', async () => {
    let calls = 0;
    const clock = { now: 1000 };
    const ctx = load(['quickAct'], { quickQuietUntil: 0, performance: { now: () => clock.now }, act: async () => { calls++; throw new Error('读回来的不是 JSON'); } });
    await expect(ctx.quickAct('/undo', { detail: 1 })).rejects.toThrow('读回来的不是 JSON');
    expect(ctx.quickQuietUntil).toBe(1600);
    clock.now += 601;
    await ctx.quickAct('/undo', { detail: 1 }).catch(() => {});
    expect(calls).toBe(2);
  });

  it('放弃我的修改时读书稿没读成（服务正好连不上）：面板照样重画，不留着已经清掉的那份', async () => {
    let serving = bookInfo({ focus: '重点甲' });
    let down = false;
    const p = docsPage(() => { if (down) throw new TypeError('Failed to fetch'); return serving; },
      () => json(409, { error: '别处改过', conflict: true, current: serving.focus }));
    await p.ctx.refresh();
    const ed = p.editor('focus');
    p.type(ed, 'focus', '我的重点');
    serving = bookInfo({ focus: '重点乙' });
    await buttonNamed(ed, '保存').click();
    down = true;
    p.drawn.length = 0;
    await buttonNamed(p.editor('focus'), '放弃我的修改，看现在保存的').click();
    expect(p.ctx.docDrafts.focus).toBeNull();
    expect(p.drawn).toContain('pane');
  });

  it('换了书以后删场，再读时原来那本书回来了、可页面已经在忙别的：不问也不删', async () => {
    const said: unknown[][] = [];
    let asked = 0;
    let posted = 0;
    const view = { index: 2, revision: 'r2', last: { index: 3, revision: 'r3' }, pending: false, paragraphs: [], edit: null };
    const ctx = load(['deleteScenes'], {
      readerView: view, busy: false, otherBook: { title: '乙书' }, otherBookText: () => '这个地址现在打开的是《乙书》……',
      refresh: async () => { ctx.otherBook = null; ctx.busy = true; return true; },
      readerNote: (...a: unknown[]) => { said.push(a); }, confirm: () => { asked++; return true; },
      paragraphDirty: () => false, setBusy: () => {}, postScene: async () => { posted++; }, $: fakeDom().$, addCard: () => fakeNode(), el,
    }, ['sceneRange']);
    await ctx.deleteScenes(true);
    expect([asked, posted, said.length]).toEqual([0, 0, 0]);
    // 读的这一会儿阅读器换成了别的场次：同样不动
    ctx.otherBook = { title: '乙书' };
    ctx.refresh = async () => { ctx.otherBook = null; ctx.busy = false; ctx.readerView = { ...view, index: 3 }; return true; };
    await ctx.deleteScenes(true);
    expect([asked, posted, said.length]).toEqual([0, 0, 0]);
  });
});

/** 右边画了什么（标签、面板），不算换草稿箱 */
const painted = (p: { drawn: string[] }) => p.drawn.filter((d) => d !== 'draftBook');

describe('重画右边的面板不打断正在打的字（#5、#11）', () => {
  /** 面板和里面的输入框都是假的：draw 把面板里的节点换成 next 里的新节点，焦点掉到 body，和浏览器里一样 */
  function paneWorld() {
    const body = { id: '' };
    const inside = new Set<Loose>();
    const byIdNow: Record<string, Loose> = {};
    const next: Loose[] = [];
    const pane = { scrollTop: 0, contains: (n: Loose) => inside.has(n) };
    const document: Loose = { activeElement: body, body };
    const field = (id: string, over: Record<string, unknown> = {}) => {
      const calls: unknown[][] = [];
      const node: Loose = {
        id, value: '', selectionStart: 0, selectionEnd: 0, selectionDirection: 'none', scrollTop: 0, style: { height: '' }, calls,
        focus(o: unknown) { calls.push(['focus', o]); document.activeElement = node; },
        setSelectionRange(...a: unknown[]) { calls.push(['select', ...a]); },
        ...over,
      };
      return node;
    };
    /** 现在就在面板里的节点 */
    const put = (node: Loose) => { inside.add(node); if (node.id) byIdNow[node.id] = node; return node; };
    /** 重画以后面板里的节点 */
    const after = (node: Loose) => { next.push(node); return node; };
    const draw = () => {
      // 有焦点的节点被换掉，焦点才掉到 body；面板外面的焦点不受影响
      if (inside.has(document.activeElement)) document.activeElement = body;
      inside.clear();
      for (const k of Object.keys(byIdNow)) delete byIdNow[k];
      for (const n of next) put(n);
      pane.scrollTop = 0;
    };
    const ctx = load(['keepFocus'], { document, $: (id: string) => byIdNow[id] ?? null, Math });
    return { ctx, pane, field, put, after, document, body, draw };
  }
  const button = { selectionStart: undefined, selectionEnd: undefined, selectionDirection: undefined };

  it('焦点在面板的编辑框里：重画后还给同一个 id 的新节点，光标、滚动位置和拖过的高度照旧', () => {
    const w = paneWorld();
    const old = w.put(w.field('doc-lore', { value: 'x'.repeat(3000), selectionStart: 500, selectionEnd: 520, selectionDirection: 'backward', scrollTop: 600, style: { height: '500px' } }));
    const fresh = w.after(w.field('doc-lore', { value: 'x'.repeat(3000) }));
    w.document.activeElement = old;
    w.pane.scrollTop = 864;
    w.ctx.keepFocus(w.pane, w.draw);
    expect(fresh.calls).toEqual([['focus', { preventScroll: true }], ['select', 500, 520, 'backward']]);
    expect(fresh.scrollTop).toBe(600);
    expect(fresh.style.height).toBe('500px');
    expect(w.pane.scrollTop).toBe(864);
    expect(w.document.activeElement).toBe(fresh);
  });

  it('保存后文字变短了：光标夹在新内容的长度以内；没拖过高度的不动', () => {
    const w = paneWorld();
    w.document.activeElement = w.put(w.field('doc-intent', { value: '意图  \n\n', selectionStart: 6, selectionEnd: 6 }));
    const fresh = w.after(w.field('doc-intent', { value: '意图' }));
    w.ctx.keepFocus(w.pane, w.draw);
    expect(fresh.calls).toEqual([['focus', { preventScroll: true }], ['select', 2, 2, 'none']]);
    expect(fresh.style.height).toBe('');
  });

  it('焦点在按钮上（没有光标）：只把焦点还回去', () => {
    const w = paneWorld();
    w.document.activeElement = w.put(w.field('save-intent', button));
    const fresh = w.after(w.field('save-intent', button));
    w.ctx.keepFocus(w.pane, w.draw);
    expect(fresh.calls).toEqual([['focus', { preventScroll: true }]]);
  });

  it('不抢焦点：原来不在面板里、重画时已经有了新的焦点、或者新面板里没有这个 id，都不动', () => {
    // 焦点在对话输入框
    let w = paneWorld();
    const input = w.field('input');
    w.put(w.field('doc-intent'));
    let fresh = w.after(w.field('doc-intent'));
    w.document.activeElement = input;
    w.ctx.keepFocus(w.pane, w.draw);
    expect(fresh.calls).toEqual([]);
    expect(w.document.activeElement).toBe(input);

    // 重画的过程中焦点已经到了别处（不是 body）
    w = paneWorld();
    const draft = w.field('draft');
    w.document.activeElement = w.put(w.field('doc-intent'));
    fresh = w.after(w.field('doc-intent'));
    const world = w;
    w.ctx.keepFocus(w.pane, () => { world.draw(); world.document.activeElement = draft; });
    expect(fresh.calls).toEqual([]);

    // 切到了别的标签页：新面板里没有这个框
    w = paneWorld();
    w.document.activeElement = w.put(w.field('doc-intent'));
    w.ctx.keepFocus(w.pane, w.draw);
    expect(w.document.activeElement).toBe(w.body);

    // 没有 id 的节点（列表项）认不出来
    w = paneWorld();
    w.document.activeElement = w.put(w.field(''));
    fresh = w.after(w.field(''));
    w.ctx.keepFocus(w.pane, w.draw);
    expect(fresh.calls).toEqual([]);
  });

  it('renderPane 重画时保住焦点；openDocs、addToRelations 在它之后自己设焦点', () => {
    expect(source('renderPane')).toBe("function renderPane() { keepFocus($('pane'), drawPane); }");
    expect(source('openDocs')).toMatch(/renderPane\(\);[\s\S]*ta\.focus\(\);/);
    expect(source('addToRelations')).toMatch(/renderPane\(\);[\s\S]*ta\.focus\(\);/);
  });

  it('定时轮询读到的书稿和页面上的一样：不重画；变了才画。别的地方调的 refresh 每次都画', async () => {
    let serving = bookInfo({ busy: '写下一场：雨夜' });
    const p = bookPage((url) => (url === '/api/book' ? json(200, serving) : json(200, { ok: true })));
    await p.ctx.refresh();
    expect(painted(p)).toEqual(['tabs', 'pane']);
    // 服务端在忙：1.5 秒后再读，用的是轮询那条路
    expect(p.timers.at(-1)).toEqual({ fn: p.ctx.pollBook, ms: 1500 });

    p.drawn.length = 0;
    expect(await p.ctx.pollBook()).toBe(true);
    expect(await p.ctx.pollBook()).toBe(true);
    expect(painted(p)).toEqual([]);
    expect(p.timers.at(-1)).toEqual({ fn: p.ctx.pollBook, ms: 1500 });

    // 只有“正在处理什么”变了：状态栏跟着变，面板不动
    serving = bookInfo({ busy: '回答问题' });
    await p.ctx.pollBook();
    expect(p.dom.nodes.statusText.textContent).toBe('正在处理：回答问题');
    expect(painted(p)).toEqual([]);

    // 内容变了（别的标签页写完了一场）
    serving = withScenes([1, 'r1']);
    await p.ctx.pollBook();
    expect(painted(p)).toEqual(['tabs', 'pane']);
    expect(p.dom.nodes.statusText.textContent).toBe('空闲');

    // changeRecord、saveDoc、addToFocus 指望 refresh() 之后面板已经重画：内容一样也画
    p.drawn.length = 0;
    expect(await p.ctx.refresh()).toBe(true);
    expect(painted(p)).toEqual(['tabs', 'pane']);
  });

  it('别处调的 refresh 没读成（服务端正在更新书稿）：之后重试读到的内容即使一样也要画', async () => {
    let status = 200;
    const p = bookPage((url) => (url === '/api/book' ? json(status, status === 200 ? bookInfo() : { error: '正在更新书稿' }) : json(200, { ok: true })));
    await p.ctx.refresh();
    p.drawn.length = 0;
    status = 409;
    expect(await p.ctx.refresh({ saved: 'intent' })).toBe(false);      // 保存以后的那一次
    expect(p.timers.at(-1)).toEqual({ fn: p.ctx.pollBook, ms: 500 });
    expect(painted(p)).toEqual([]);
    status = 200;
    await p.timers.at(-1)!.fn();
    expect(painted(p)).toEqual(['tabs', 'pane']);                          // “已保存”靠这次重画才显示
    p.drawn.length = 0;
    await p.ctx.pollBook();
    expect(painted(p)).toEqual([]);
  });

  it('输入法正在面板的框里组字：读到新书稿先不换掉这个框，组完再画', async () => {
    let serving = bookInfo();
    const listeners: Record<string, (e: Loose) => void> = {};
    const pane = { addEventListener: (type: string, fn: (e: Loose) => void) => { listeners[type] = fn; } };
    const p = bookPage((url) => (url === '/api/book' ? json(200, serving) : json(200, { ok: true })), {}, ['watchComposition']);
    p.ctx.watchComposition(pane);
    await p.ctx.refresh();
    const ta = { isConnected: true };
    p.ctx.document.activeElement = ta;
    listeners.compositionstart!({ target: ta });

    p.drawn.length = 0;
    serving = withScenes([1, 'r1']);
    expect(await p.ctx.refresh()).toBe(true);
    expect(p.ctx.book.state.scenes).toHaveLength(1);                    // 书稿照常采用
    expect(painted(p)).toEqual(['tabs']);                                  // 标签上的数字可以更新，面板先欠着
    // 还在组字：再读也不画
    await p.ctx.pollBook();
    expect(painted(p)).toEqual(['tabs']);

    p.timers.length = 0;
    listeners.compositionend!({ target: ta });
    expect(painted(p)).toEqual(['tabs']);                                  // 等最后一次 input 把字记进草稿
    expect(p.timers).toHaveLength(1);
    // 紧接着又开始组下一个词：继续欠着
    listeners.compositionstart!({ target: ta });
    p.timers[0]!.fn();
    expect(painted(p)).toEqual(['tabs']);
    listeners.compositionend!({ target: ta });
    p.timers[1]!.fn();
    expect(painted(p)).toEqual(['tabs', 'pane']);
    // 没有欠着的就不多画
    p.timers[1]!.fn();
    expect(painted(p)).toEqual(['tabs', 'pane']);
  });

  it('组字的框已经不在页面上或者失去了焦点：照常重画，不会一直欠着', async () => {
    let serving = bookInfo();
    const listeners: Record<string, (e: Loose) => void> = {};
    const p = bookPage((url) => (url === '/api/book' ? json(200, serving) : json(200, { ok: true })), {}, ['watchComposition']);
    p.ctx.watchComposition({ addEventListener: (type: string, fn: (e: Loose) => void) => { listeners[type] = fn; } });
    await p.ctx.refresh();
    const ta = { isConnected: true };
    p.ctx.document.activeElement = ta;
    listeners.compositionstart!({ target: ta });
    p.ctx.document.activeElement = p.ctx.document.body;                 // 焦点走了，compositionend 没等到
    p.drawn.length = 0;
    serving = withScenes([1, 'r1']);
    await p.ctx.refresh();
    expect(painted(p)).toEqual(['tabs', 'pane']);
    ta.isConnected = false;
    p.ctx.document.activeElement = ta;
    serving = withScenes([1, 'r1'], [2, 'r2']);
    await p.ctx.refresh();
    expect(painted(p)).toEqual(['tabs', 'pane', 'tabs', 'pane']);
  });
});

describe('顶栏不被长标签撑开（#7 的页面一半）', () => {
  /** 样式表里某个选择器的那一条规则 */
  const rule = (selector: string) => {
    const m = page.match(new RegExp(`^${selector.replace(/[.#]/g, '\\$&')} \\{([^}]*)\\}`, 'm'));
    if (!m) throw new Error(`样式表里没有 ${selector}`);
    return m[1]!;
  };

  it('状态栏的字只占一行，放不下用省略号，完整的话在 title 里', async () => {
    const direction = '让林晚在雨夜回到老宅，'.repeat(40);
    const p = bookPage((url) => (url === '/api/book' ? json(200, bookInfo()) : json(200, { ok: true })));
    await p.ctx.refresh();
    p.ctx.setBusy(true, `写下一场：${direction}`);
    expect(p.dom.nodes.statusText.textContent).toBe(`正在处理：写下一场：${direction}`);
    expect(p.dom.nodes.statusText.title).toBe(`正在处理：写下一场：${direction}`);
    p.ctx.setBusy(false);
    expect(p.dom.nodes.statusText.textContent).toBe('空闲');
    expect(p.dom.nodes.statusText.title).toBe('');

    for (const selector of ['#statusText', 'header h1', 'header .meta']) {
      expect(rule(selector), selector).toContain('white-space: nowrap;');
      expect(rule(selector), selector).toContain('overflow: hidden;');
      expect(rule(selector), selector).toContain('text-overflow: ellipsis;');
    }
    // 状态栏自己不让位也不无限变宽：书名和概况再长也挤不掉它
    expect(rule('header .status')).toMatch(/flex: none;.*min-width: 0;.*max-width: 50%;/);
    expect(rule('header h1')).toMatch(/flex: none;.*max-width: 40%;/);
    expect(rule('header .meta')).toContain('min-width: 0;');
  });

  it('编辑框下面那一行也一样：说明很长时（“没保存：这个地址现在打开的是另一本书……”），字数和保存按钮不被挤成竖排', () => {
    // 在浏览器里量过：没有这一条时，400 像素宽的面板里字数被挤到 22 像素宽、折成四行，“保存”折成两行
    expect(rule('.doc .bar .chars, .doc .bar button')).toContain('flex: none;');
  });
});

describe('“从草稿里删掉”按现在的草稿算，不用面板上次重画时的旧文字（#12）', () => {
  const hook = { id: 'H1', status: 'resolved', opened: 1, resolved: 3, text: '阁楼里的旧皮箱是谁的' };
  const page12 = (focus: string) => {
    const opened: string[] = [];
    const ctx = load(['focusDoneNote', 'setDocDraft'], {
      book: bookInfo({ focus, state: { scenes: [], characters: [], hooks: [hook], facts: [], relations: [] } }),
      docDrafts: emptyDocs<string | null>(null), docBases: emptyDocs<string | null>(null), docNotes: emptyDocs(''),
      el, openDocs: (which: string) => { opened.push(which); }, Math,
    });
    return { ctx, opened };
  };

  it('提示画出来以后又在框里写了几行：点按钮只去掉做到的行，新写的留着', () => {
    const { ctx, opened } = page12('给这件旧事一个符合题材约定的解释：阁楼里的旧皮箱是谁的\n先别揭开灯塔的秘密');
    const note = ctx.focusDoneNote();
    expect(textOf(note)).toContain('当前重点里有 1 条已经做到了：H1（第 3 场解决）');
    // 在编辑框里打字只更新草稿，不重画面板
    ctx.setDocDraft('focus', '给这件旧事一个符合题材约定的解释：阁楼里的旧皮箱是谁的\n先别揭开灯塔的秘密\n接下来两场让林晚去一次灯塔');
    buttonNamed(note, '从草稿里删掉').click();
    expect(ctx.docDrafts.focus).toBe('先别揭开灯塔的秘密\n接下来两场让林晚去一次灯塔');
    expect(opened).toEqual(['focus']);
  });

  it('后来把做到的那一行自己删了、又加了子条目：照现在的内容算', () => {
    const { ctx } = page12('- 阁楼里的旧皮箱是谁的\n- 灯塔');
    const note = ctx.focusDoneNote();
    ctx.setDocDraft('focus', '- 阁楼里的旧皮箱是谁的\n  - 先查锁\n  - 再问房东\n- 灯塔\n  - 夜里去');
    buttonNamed(note, '从草稿里删掉').click();
    // 做到的行连同它下面缩进更深的子条目一起删（和写作时一样），别的行和它们的子条目不动
    expect(ctx.docDrafts.focus).toBe('- 灯塔\n  - 夜里去');

    const again = page12('阁楼里的旧皮箱是谁的\n灯塔');
    const stale = again.ctx.focusDoneNote();
    again.ctx.setDocDraft('focus', '灯塔\n新的一行');
    buttonNamed(stale, '从草稿里删掉').click();
    expect(again.ctx.docDrafts.focus).toBe('灯塔\n新的一行');
  });

  it('没在框里改过：照已保存的内容算（和原来一样）', () => {
    const { ctx } = page12('先写别的\n\n1. 阁楼里的旧皮箱是谁的\n   - 子条目\n2. 灯塔');
    buttonNamed(ctx.focusDoneNote(), '从草稿里删掉').click();
    expect(ctx.docDrafts.focus).toBe('先写别的\n\n2. 灯塔');
    expect(ctx.docBases.focus).toBe('先写别的\n\n1. 阁楼里的旧皮箱是谁的\n   - 子条目\n2. 灯塔');
  });
});

class MemoryStorage {
  data = new Map<string, string>();
  get length() { return this.data.size; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  getItem(key: string) { return this.data.get(key) ?? null; }
  setItem(key: string, value: string) { this.data.set(key, value); }
  removeItem(key: string) { this.data.delete(key); }
}
const storeScript = page.match(/<script id="draft-storage">([\s\S]*?)<\/script>/)![1];
/** 页面里的 DraftStore；同一份 sessionStorage 再开一个就是刷新页面 */
function openStore(bookId: string, sessionStorage: MemoryStorage, localStorage: MemoryStorage): Loose {
  const window = { sessionStorage, localStorage };
  return runInNewContext(`${storeScript}\nnew DraftStore(bookId);`, { ...window, window, bookId, crypto: { randomUUID } });
}
/** vm 里出来的对象原型不一样，比内容 */
const plain = (x: unknown) => JSON.parse(JSON.stringify(x ?? null));

describe('辅助创作交出去以后刷新页面：看得出这份草稿已经交过（#14）', () => {
  const SUBMITTED = { mode: 'polish', at: 1_700_000_000_000 };

  it('opening a saved original creates a separate recoverable copy', () => {
    const session = new MemoryStorage(), local = new MemoryStorage();
    const store = openStore('book', session, local);
    store.save('写到一半的新稿', '保留这句');
    const prior = store.current;
    store.save('先前交过的原稿', '', true);
    expect(store.current.slot).not.toBe(prior.slot);
    expect(store.backedUp(prior)).toBe(true);
    expect(plain(openStore('book', session, local).backups())).toContainEqual(plain(prior));
    store.clear(store.current);
    expect(plain(store.backups())).toEqual([plain(prior)]);
  });

  it('keeps the pending draft recoverable while the next draft is written, including on failure', () => {
    const session = new MemoryStorage(), local = new MemoryStorage();
    const store = openStore('book', session, local);
    store.save('交稿前的文字', '给我看原文');
    const original = store.current;
    expect(store.startNext(original)).toBe(false);
    store.mark(original, SUBMITTED);
    expect(store.startNext(original)).toBe(true);
    expect(openStore('book', session, local).current).toBeNull();
    store.save('下一场的新稿', '');
    const second = store.current;
    expect(second.slot).not.toEqual(original.slot);
    expect(store.backups()).toHaveLength(2);
    store.mark(original, null);
    expect(plain(store.backups())).toContainEqual(plain(original));
    expect(plain(openStore('book', session, local).current)).toEqual(plain(second));
    store.clear(original);
    expect(plain(store.backups())).toEqual([plain(second)]);
    expect(store.current).toBe(second);
  });

  it('never blanks an editor when its pending backup has been lost or replaced', () => {
    const session = new MemoryStorage(), local = new MemoryStorage();
    const store = openStore('book', session, local);
    store.save('还在处理的稿', '');
    const original = store.current;
    store.mark(original, SUBMITTED);
    local.removeItem(store.backupKey(original));
    expect(store.backedUp(original)).toBe(false);
    expect(store.startNext(original)).toBe(false);
    expect(store.current.draft).toBe('还在处理的稿');
    expect(openStore('book', session, local).current.draft).toBe('还在处理的稿');
  });

  it('DraftStore：记号写进本标签页的副本和本地备份，不换 revision；作者再改就是新的一份，记号没了', () => {
    const session = new MemoryStorage(), local = new MemoryStorage();
    const store = openStore('book', session, local);
    store.save('我写的一场', '对话短一点');
    const snapshot = plain(store.current);
    store.mark(store.current, SUBMITTED);
    expect(plain(store.current)).toEqual({ ...snapshot, submitted: SUBMITTED });
    // 刷新页面
    const reloaded = openStore('book', session, local);
    expect(plain(reloaded.current)).toEqual({ ...snapshot, submitted: SUBMITTED });
    // 关掉标签页以后从本地备份找回来的也带着
    expect(plain(openStore('book', new MemoryStorage(), local).backups())).toEqual([{ ...snapshot, submitted: SUBMITTED }]);

    reloaded.save('我写的一场，又改了', '对话短一点');
    expect(reloaded.current.submitted).toBeUndefined();
    expect(reloaded.current.revision).not.toBe(snapshot.revision);
    expect(openStore('book', session, local).current.submitted).toBeUndefined();
    expect(plain(reloaded.backups())).toEqual([plain(reloaded.current)]);
  });

  it('DraftStore：记号可以去掉；提交成功照旧按 revision 清掉；过期的快照不动现在的稿', () => {
    const session = new MemoryStorage(), local = new MemoryStorage();
    const store = openStore('book', session, local);
    store.save('我写的一场', '');
    const snapshot = store.current;
    store.mark(snapshot, SUBMITTED);
    store.mark(snapshot, null);
    expect(plain(store.current)).toEqual(plain(snapshot));
    expect(plain(openStore('book', session, local).current)).toEqual(plain(snapshot));
    expect(plain(store.backups())).toEqual([plain(snapshot)]);

    // 这一页读到了 done：用交出去时的快照清，带着记号的记录一样清掉
    store.mark(snapshot, SUBMITTED);
    store.clear(snapshot);
    expect(store.current).toBeNull();
    expect([session.length, local.length]).toEqual([0, 0]);

    // 交出去以后作者接着写了别的：旧快照的记号加不到新稿上，也不会把它清掉
    store.save('甲', '');
    const old = store.current;
    store.save('乙', '');
    store.mark(old, SUBMITTED);
    expect(store.current.submitted).toBeUndefined();
    expect(store.current.draft).toBe('乙');
    store.clear(store.current);
    expect(() => store.mark(old, SUBMITTED)).not.toThrow();
    expect(store.current).toBeNull();
    expect(session.length).toBe(0);
  });

  it('DraftStore：本地备份已经被复制出去的标签页改成了别的版本时，不拿带记号的旧稿盖掉它', () => {
    const local = new MemoryStorage(), a = new MemoryStorage();
    const first = openStore('book', a, local);
    first.save('起点', '');
    const b = new MemoryStorage();
    b.data = new Map(a.data);
    const second = openStore('book', b, local);
    second.save('复制页另写', '');
    first.mark(first.current, SUBMITTED);
    expect(plain(openStore('book', a, local).current)).toMatchObject({ draft: '起点', submitted: SUBMITTED });
    expect(plain(first.backups())).toEqual([plain(second.current)]);
  });

  /** 一份草稿、一页，交出去 */
  function submitting(answer: (body: Loose) => Response | Promise<Response>) {
    const session = new MemoryStorage(), local = new MemoryStorage();
    const store = openStore('book-a', session, local);
    store.save('我写的一场', '');
    const shown: string[] = [];
    const p = actPage(() => bookInfo(), answer, {
      draftStore: store, Date: { now: () => SUBMITTED.at },
      displayDraft: () => { shown.push('draft'); }, showAssist: () => { shown.push('assist'); }, updateSubmitted: () => { shown.push('submitted'); },
    });
    const go = () => p.ctx.act('/polish', undefined, { mode: 'polish', draft: '我写的一场', bookId: 'book-a', store, snapshot: store.current });
    /** 这时刷新页面看到的那份记录 */
    const reloaded = () => openStore('book-a', session, local).current;
    return { ...p, store, go, reloaded, shown };
  }

  it('交出去之前记一笔：请求还没回来时刷新页面，回来的草稿带着“已经提交过”', async () => {
    const gate = Promise.withResolvers<void>();
    const p = submitting(async () => { await gate.promise; return stream({ type: 'action', action: { type: 'assist' }, label: '润色我写的这一场' }, { type: 'state' }, { type: 'done' }); });
    await p.ctx.refresh();
    const pending = p.go();
    await settle();
    expect(p.acts).toHaveLength(1);
    expect(plain(p.reloaded())).toMatchObject({ draft: '我写的一场', submitted: SUBMITTED });
    gate.resolve();
    await pending;
    // 这一页自己等到了 done：照旧清掉草稿
    expect(p.store.current).toBeNull();
    expect(p.reloaded()).toBeNull();
    expect(p.shown).toEqual(['draft', 'submitted']);
  });

  it('确定没存成（被拒、连不上、服务端明说出错）：记号去掉，草稿原样留着', async () => {
    const refusals: (() => Response)[] = [
      () => json(409, { error: '正在处理：写下一场' }),
      () => json(400, { error: '润色、扩写和原样收下要用对话框下面的“我来写这一场”' }),
      () => { throw new TypeError('Failed to fetch'); },
      () => stream({ type: 'action', action: { type: 'assist' }, label: '润色我写的这一场' }, { type: 'step', text: '规划' }, { type: 'error', message: '模型没有返回内容' }),
    ];
    for (const refuse of refusals) {
      const p = submitting(refuse);
      await p.ctx.refresh();
      await p.go();
      expect(plain(p.reloaded())).toMatchObject({ draft: '我写的一场' });
      expect(p.reloaded().submitted).toBeUndefined();
      expect(p.store.current.submitted).toBeUndefined();
      expect(p.shown.at(-1)).toBe('submitted');
      expect(p.ctx.busy).toBe(false);
    }
  });

  it('结果不明（连接断了、没等到 done、已经存了一部分才出错）：记号留着，草稿不清', async () => {
    const line = (e: unknown) => new TextEncoder().encode(`${JSON.stringify(e)}\n`);
    const unclear: (() => Response)[] = [
      // 服务端的进度流中途断了
      () => new Response(new ReadableStream({
        start(c) { c.enqueue(line({ type: 'action', action: { type: 'assist' }, label: '润色我写的这一场' })); },
        pull(c) { c.error(new TypeError('network error')); },
      }), { status: 200 }),
      // 流正常结束，但没有 done
      () => stream({ type: 'action', action: { type: 'assist' }, label: '润色我写的这一场' }, { type: 'step', text: '规划' }),
      // 书稿已经变了（state）之后才报错：说不准，按“可能存上了”算
      () => stream({ type: 'action', action: { type: 'assist' }, label: '润色我写的这一场' }, { type: 'state' }, { type: 'error', message: '更新记录时出错' }),
    ];
    for (const answer of unclear) {
      const p = submitting(answer);
      await p.ctx.refresh();
      await p.go();
      expect(plain(p.reloaded())).toMatchObject({ draft: '我写的一场', submitted: SUBMITTED });
      expect(p.shown).toEqual(['assist', 'submitted']);
      expect(p.ctx.busy).toBe(false);
    }
  });

  /** 原稿面板：真的 submitAssist、rememberDraft、updateSubmitted，act 是桩 */
  function assistPanel(store: Loose, answers: boolean[] = []) {
    const dom = fakeDom();
    const calls: Loose[][] = [];
    const asked: string[] = [];
    const draftBox = fakeNode({ value: store.current?.draft ?? '', focused: 0 });
    draftBox.focus = () => { draftBox.focused++; };
    const assistNote = fakeNode({ value: store.current?.note ?? '' });
    const ctx = load(['submitAssist', 'rememberDraft', 'updateSubmitted'], {
      draftStore: store, draftBookId: 'book-a', draftBox, assistNote, busy: false, $: dom.$,
      performance: { timeOrigin: SUBMITTED.at + 60_000 }, updateRecovery: () => {},
      confirm: (q: string) => { asked.push(q); return answers.shift() ?? false; },
      act: (...a: Loose[]) => { calls.push(a); },
    });
    return { ctx, dom, calls, asked, draftBox, assistNote };
  }

  it('带着记号的草稿：原稿面板里提示；再交之前问一次，不答应就不交', () => {
    const store = openStore('book-a', new MemoryStorage(), new MemoryStorage());
    store.save('我写的一场', '对话  短一点');
    store.mark(store.current, SUBMITTED);
    const p = assistPanel(store, [false, true]);
    p.ctx.updateSubmitted();
    expect(p.dom.nodes.draftSubmitted.hidden).toBe(false);
    expect(p.dom.nodes.draftSubmitted.textContent).toContain('这份草稿在刷新前已经提交过，这一页没有等到结果。先看右边“各场”里是不是多了一场');
    // 结果不明：不把“写完了”“多出来的一场就是它”说死，也说清楚没存成时可以再交
    expect(p.dom.nodes.draftSubmitted.textContent).not.toContain('服务端会把它写完；');
    expect(p.dom.nodes.draftSubmitted.textContent).toContain('还是没有多，就是没有存成，可以再提交');

    p.ctx.submitAssist('polish');
    expect(p.asked).toHaveLength(1);
    expect(p.asked[0]).toContain('重复的一场');
    expect(p.calls).toEqual([]);
    expect(plain(store.current)).toMatchObject({ draft: '我写的一场', submitted: SUBMITTED });   // 不交也不动原稿

    p.ctx.submitAssist('polish');
    expect(p.asked).toHaveLength(2);
    expect(p.calls).toHaveLength(1);
    expect(p.calls[0]![0]).toBe('/polish 对话 短一点');
    expect(p.calls[0]![1]).toBeUndefined();
    expect(p.calls[0]![2]).toMatchObject({ mode: 'polish', draft: '我写的一场', bookId: 'book-a', store });
    expect(p.calls[0]![2].snapshot).toBe(store.current);
  });

  it('这一页自己交的、后来连接断了：提示里不说“刷新前”', () => {
    const store = openStore('book-a', new MemoryStorage(), new MemoryStorage());
    store.save('我写的一场', '');
    store.mark(store.current, { mode: 'keep', at: SUBMITTED.at + 120_000 });
    const p = assistPanel(store);
    p.ctx.updateSubmitted();
    expect(p.dom.nodes.draftSubmitted.hidden).toBe(false);
    expect(p.dom.nodes.draftSubmitted.textContent).toContain('这份草稿已经提交过，这一页没有等到结果。先看右边“各场”里是不是多了一场');
  });

  it('没交过的草稿不提示也不问；交过的草稿改了几个字就是新的一份', () => {
    const store = openStore('book-a', new MemoryStorage(), new MemoryStorage());
    store.save('我写的一场', '');
    let p = assistPanel(store);
    p.ctx.updateSubmitted();
    expect(p.dom.nodes.draftSubmitted.hidden).toBe(true);
    p.ctx.submitAssist('keep');
    expect(p.asked).toEqual([]);
    expect(p.calls).toHaveLength(1);

    store.mark(store.current, SUBMITTED);
    p = assistPanel(store);
    p.ctx.updateSubmitted();
    expect(p.dom.nodes.draftSubmitted.hidden).toBe(false);
    p.draftBox.value = '我写的一场，结尾改了';
    p.ctx.rememberDraft();                                   // 在原稿框里打字
    expect(p.dom.nodes.draftSubmitted.hidden).toBe(true);
    p.ctx.submitAssist('expand');
    expect(p.asked).toEqual([]);
    expect(p.calls[0]![2]).toMatchObject({ mode: 'expand', draft: '我写的一场，结尾改了' });

    // 没有草稿箱（旧版服务端不给书的标识）、空白草稿：和原来一样不交
    p = assistPanel(store);
    p.draftBox.value = '  ';
    p.ctx.submitAssist('keep');
    expect(p.calls).toEqual([]);
    expect(p.draftBox.focused).toBe(1);
  });

  it('提示放在原稿面板里；加载草稿、动作结束时都会更新', () => {
    expect(page).toMatch(/<div id="assist" class="assist" hidden>[\s\S]*?<div id="draftSubmitted"[^>]* hidden><\/div>[\s\S]*?<textarea id="draft"/);
    expect(source('displayDraft')).toContain('updateSubmitted();');
    expect(page).toContain("b.dataset.assist === 'keep' ? submitAssist('keep') : tryAssist(b.dataset.assist)");
  });
});

describe('阅读器连按两次 Esc 不丢没保存的改段（#16）', () => {
  /** 假的阅读器对话框：close() 以后里面的滚动位置归零，和浏览器一样 */
  function readerPage(view: Loose, answers: boolean[] = []) {
    const asked: string[] = [];
    const log: string[] = [];
    const body = { scrollTop: 240 };
    const dialog: Loose = {
      open: true,
      close() { dialog.open = false; body.scrollTop = 0; log.push('close'); },
      showModal() { if (dialog.open) throw new Error('InvalidStateError'); dialog.open = true; log.push('showModal'); },
      querySelector: (q: string) => (q === '.body' ? body : null),
    };
    const ctx = load(['paragraphDirty', 'closeReader', 'readerCancel', 'readerClosed'], {
      readerView: view, $: (id: string) => (id === 'reader' ? dialog : fakeNode()),
      confirm: (q: string) => { asked.push(q); return answers.shift() ?? false; },
    });
    /** 按一次 Esc：浏览器先发 cancel；没被拦住（或者拦不住）就关掉，再发 close */
    const esc = (cancelable: boolean) => {
      let prevented = false;
      ctx.readerCancel({ cancelable, preventDefault() { prevented = cancelable; } });
      if (!prevented && dialog.open) { dialog.close(); ctx.readerClosed(); }
    };
    return { ctx, dialog, body, asked, log, esc };
  }
  const editing = (value: string) => {
    const input: Loose = { value, focused: [] as unknown[], focus(o: unknown) { input.focused.push(o); } };
    return { index: 2, pending: false, edit: { input, paragraph: { original: '原来的一段。' } } };
  };

  it('改了一段没保存：第一次 Esc 问一次、选“取消”；紧接着第二次 Esc 拦不住，对话框重新打开，编辑框和字都在', () => {
    const view = editing('改好的一大段。');
    const p = readerPage(view, [false]);
    p.esc(true);
    expect(p.asked).toEqual(['放弃这段尚未保存的修改并关闭？']);
    expect(p.dialog.open).toBe(true);
    expect(p.log).toEqual([]);

    // 上一次被拦下以后没有新的操作：浏览器不让再拦
    p.esc(false);
    expect(p.asked).toHaveLength(1);                         // 拦不住的就不再问
    expect(p.log).toEqual(['close', 'showModal']);
    expect(p.dialog.open).toBe(true);
    expect(p.ctx.readerView).toBe(view);
    expect(view.edit.input.value).toBe('改好的一大段。');
    expect(view.edit.input.focused).toEqual([{ preventScroll: true }]);
    expect(p.body.scrollTop).toBe(240);                      // 滚动位置还回去
  });

  it('正在保存这一段时被强关：重新打开，保存完成后照常更新', () => {
    const view = { index: 2, pending: true, edit: null };
    const p = readerPage(view);
    p.esc(false);
    expect(p.log).toEqual(['close', 'showModal']);
    expect(p.ctx.readerView).toBe(view);
    expect(p.asked).toEqual([]);
  });

  it('没有改动时被强关：照常关掉，readerView 清掉', () => {
    const p = readerPage(editing('原来的一段。'));
    p.esc(false);
    expect(p.log).toEqual(['close']);
    expect(p.ctx.readerView).toBeNull();
    expect(p.asked).toEqual([]);
  });

  it('自己关的（关闭按钮、能拦的 Esc 选了“放弃”、删场）：close 事件到的时候什么都不做', () => {
    // 选了放弃
    const p = readerPage(editing('改好的一大段。'), [true]);
    p.esc(true);
    expect(p.asked).toHaveLength(1);
    expect(p.log).toEqual(['close']);
    expect(p.ctx.readerView).toBeNull();
    p.ctx.readerClosed();
    expect(p.log).toEqual(['close']);

    // close 事件是后到的：这时已经又打开了另一场
    const next = editing('另一场正在改的段。');
    p.ctx.readerView = next;
    p.dialog.open = true;
    p.ctx.readerClosed();
    expect(p.ctx.readerView).toBe(next);
    expect(p.log).toEqual(['close']);
  });

  it('两个监听都接上了；closeReader、deleteScenes 关和清的先后没有变', () => {
    expect(page).toContain("$('reader').addEventListener('cancel', readerCancel);");
    expect(page).toContain("$('reader').addEventListener('close', readerClosed);");
    expect(source('closeReader')).toMatch(/\$\('reader'\)\.close\(\);\s*readerView = null;/);
    expect(source('deleteScenes')).toMatch(/readerView = null;\s*\$\('reader'\)\.close\(\);/);
  });
});

describe('动作被拒以后页面不装作空闲，输入的方向放回去（#17）', () => {
  const direction = '让林晚夜里去灯塔，找到第二本日记；这一段方向我写了很久。';

  it('别的标签页正在写：被拒以后方向回到输入框，页面显示服务端在忙并开始轮询', async () => {
    let serving = bookInfo();
    const p = actPage(() => serving, () => json(409, { error: '正在处理：原样收下我写的这一场：162 字' }));
    await p.ctx.refresh();
    expect(p.dom.nodes.statusText.textContent).toBe('空闲');
    serving = bookInfo({ busy: '原样收下我写的这一场：162 字' });
    p.timers.length = 0;
    const before = p.requests.length;

    await p.submit(`  ${direction}\n`);
    expect(p.acts).toEqual([{ input: direction }]);
    expect(p.said).toEqual([direction]);
    expect(p.cardTexts()).toEqual(['没有执行｜正在处理：原样收下我写的这一场：162 字']);
    expect(p.ctx.input.value).toBe(direction);
    // 读了一次书稿：状态栏是服务端的“正在处理”，按钮变灰，1.5 秒后再读
    expect(p.requests.slice(before).map((q) => q.url)).toEqual(['/api/act', '/api/book']);
    expect(p.dom.nodes.statusText.textContent).toBe('正在处理：原样收下我写的这一场：162 字');
    expect([p.ctx.busy, p.ctx.localBusy, p.dom.nodes.send.disabled]).toEqual([true, false, true]);
    expect(p.timers).toEqual([{ fn: p.ctx.pollBook, ms: 1500 }]);
  });

  it('连不上服务、命令不对：方向也放回去；这两种不用再读书稿', async () => {
    let reply: () => Response = () => { throw new TypeError('Failed to fetch'); };
    const p = actPage(() => bookInfo(), () => reply());
    await p.ctx.refresh();
    let before = p.requests.length;
    await p.submit(direction);
    expect(p.ctx.input.value).toBe(direction);
    expect(p.requests.slice(before).map((q) => q.url)).toEqual(['/api/act']);
    expect(p.ctx.busy).toBe(false);

    reply = () => json(400, { error: '不认识的命令：/udno。输入 /help 查看可用的命令。' });
    before = p.requests.length;
    await p.submit('/udno');
    expect(p.ctx.input.value).toBe('/udno');
    expect(p.requests.slice(before).map((q) => q.url)).toEqual(['/api/act']);
  });

  it('等的时候作者又打了新字：不拿旧的盖掉', async () => {
    const gate = Promise.withResolvers<void>();
    const p = actPage(() => bookInfo(), async () => { await gate.promise; return json(409, { error: '正在处理：写下一场' }); });
    await p.ctx.refresh();
    const pending = p.submit(direction);
    expect(p.ctx.input.value).toBe('');                      // 一提交就清空，和原来一样
    p.ctx.input.value = '新想到的一句';
    gate.resolve();
    await pending;
    expect(p.ctx.input.value).toBe('新想到的一句');
  });

  it('执行了的（包括执行中报错的）不放回去', async () => {
    let reply = () => stream({ type: 'action', action: { type: 'next' }, label: '写下一场' }, { type: 'done' });
    const p = actPage(() => bookInfo(), () => reply());
    await p.ctx.refresh();
    await p.submit(direction);
    expect(p.ctx.input.value).toBe('');
    reply = () => stream({ type: 'action', action: { type: 'next' }, label: '写下一场' }, { type: 'error', message: '模型没有返回内容' });
    await p.submit(direction);
    expect(p.ctx.input.value).toBe('');
    // 空的、正忙的时候按回车：什么都不做
    const sent = p.acts.length;
    await p.submit('   ');
    p.ctx.busy = true;
    await p.submit(direction);
    expect(p.acts).toHaveLength(sent);
    expect(p.ctx.input.value).toBe(direction);
  });

  it('页面过期时手打的“/重写 方向”被服务端拒了（200 加 error，书稿没动）：方向放回去；已经撤回了才出错的不放回', async () => {
    const typed = '/重写 让她去灯塔找那本日记，路上遇见周叙，两个人为要不要报警吵了一架';
    const stale = '第 5 场的这个版本已撤回、已重写，或后面已有新场次，这一步没有执行。请先在各场列表里看一下现在的最后一场，再来一次。';
    let serving = withScenes([4, 'r4'], [5, 'r5']);
    let reply = (): Response => stream({ type: 'action', action: { type: 'rewrite' }, label: '重写最后一场' }, { type: 'error', message: stale });
    const p = actPage(() => serving, () => reply());
    await p.ctx.refresh();
    // 另一个标签页已经撤回了第 5 场
    serving = withScenes([4, 'r4']);
    await p.submit(typed);
    expect(p.acts).toEqual([{ input: typed, expectedScene: { index: 5, revision: 'r5' } }]);
    expect(p.cardTexts()).toEqual([`重写最后一场｜出错：${stale}`]);
    expect(p.ctx.input.value).toBe(typed);
    expect(p.ctx.book.state.scenes.map((x: Loose) => x.index)).toEqual([4]);
    expect(p.ctx.busy).toBe(false);
    // 等的时候作者又打了新字：不拿旧的盖掉
    const gate = Promise.withResolvers<void>();
    reply = () => stream({ type: 'error', message: stale });
    const slow = actPage(() => serving, async () => { await gate.promise; return reply(); });
    serving = withScenes([4, 'r4'], [5, 'r5']);
    await slow.ctx.refresh();
    const pending = slow.submit(typed);
    slow.ctx.input.value = '新想到的一句';
    gate.resolve();
    await pending;
    expect(slow.ctx.input.value).toBe('新想到的一句');
    // 重写已经撤回了原来那一场（服务端发过 state）、写新稿时才出错：执行过了，不放回
    reply = () => stream({ type: 'action', action: { type: 'rewrite' }, label: '重写最后一场' }, { type: 'state' }, { type: 'error', message: '模型没有返回内容' });
    serving = withScenes([4, 'r4'], [5, 'r5']);
    await p.ctx.refresh();
    p.ctx.input.value = '';
    await p.submit(typed);
    expect(p.ctx.input.value).toBe('');
    // 快捷栏、卡片上的按钮不经过输入框：被拒以后输入框里原有的字不动
    reply = () => stream({ type: 'error', message: stale });
    p.ctx.input.value = '打了一半的方向';
    p.clock.now += 10_000;
    await p.ctx.quickAct('/undo', { detail: 1 });
    expect(p.ctx.input.value).toBe('打了一半的方向');
  });

  it('地址上换了书（服务端回 otherBook）：进入“另一本书”状态，方向放回去，不再多读一次', async () => {
    let serving = bookInfo();
    const p = actPage(() => serving, () => json(409, { error: '这个地址现在打开的是另一本书，这一步没有执行。', otherBook: true }));
    await p.ctx.refresh();
    serving = bookInfo({ bookId: 'book-b', title: '乙书' });
    const before = p.requests.length;
    await p.submit(direction);
    expect(p.requests.slice(before).map((q) => q.url)).toEqual(['/api/act', '/api/book']);
    expect(p.ctx.otherBook).toEqual({ title: '乙书' });
    expect(p.ctx.input.value).toBe(direction);
    expect(p.cardTexts().at(-1)).toContain('没有执行｜这个地址现在打开的是《乙书》，这一页还是《甲书》的内容');
    expect(p.ctx.busy).toBe(false);
  });

  it('旧版服务端对另一本书的辅助创作只回 409：读一次书稿就认出来，不采用那本书', async () => {
    let serving = bookInfo();
    const store = { mark() {}, clear() {} };
    const p = actPage(() => serving, () => json(409, { error: '这个地址已打开另一本书。草稿还在，请回到原书提交。' }));
    await p.ctx.refresh();
    serving = bookInfo({ bookId: 'book-b', title: '乙书' });
    expect(await p.ctx.act('/keep', undefined, { mode: 'keep', draft: '只给甲书。', bookId: 'book-a', store, snapshot: {} })).toBe(false);
    expect(p.ctx.otherBook).toEqual({ title: '乙书' });
    expect(p.ctx.book.title).toBe('甲书');
  });

  it('对话框的提交接在 submitInput 上', () => {
    expect(page).toContain("$('form').addEventListener('submit', submitInput);");
  });
});

describe('/api/book 出错时说出服务端给的原因，不说成“连不上服务”（#18）', () => {
  const zod = JSON.stringify([{ origin: 'number', code: 'too_small', minimum: 200, inclusive: true, path: ['sceneChars'], message: 'Too small: expected number to be >=200' }], null, 2);

  it('服务端在运行、书读不出来：状态栏显示原因（截短、去掉换行），对话里只说一次，不自动重试', async () => {
    let answer: () => Response = () => json(200, bookInfo());
    const p = bookPage((url) => (url === '/api/book' ? answer() : json(200, { ok: true })));
    await p.ctx.refresh();
    const mine = p.ctx.book;
    p.drawn.length = 0;
    p.timers.length = 0;

    answer = () => json(500, { error: zod });
    expect(await p.ctx.refresh()).toBe(false);                // changeRecord、addToFocus 靠这个返回值
    const reason = zod.replace(/\s+/g, ' ');
    expect(p.dom.nodes.statusText.textContent).toBe(`读取书稿失败：${reason}`);
    expect(p.dom.nodes.statusText.textContent).toContain('sceneChars');
    expect(p.dom.nodes.statusText.textContent).not.toContain('连不上服务');
    expect(p.dom.nodes.dot.classList.contains('busy')).toBe(true);
    expect(p.cards.map((c) => c.label)).toEqual(['读取书稿失败']);
    expect(textOf(p.cards[0]!.card)).toContain(reason);
    expect(p.ctx.book).toBe(mine);
    expect(p.drawn).toEqual([]);
    expect(p.timers).toEqual([]);

    // 同一个错误再读到：不再加卡片
    await p.ctx.refresh();
    await p.ctx.refresh();
    expect(p.cards).toHaveLength(1);
    // 换了一个错误：再说一次
    answer = () => json(500, { error: 'state.json 第 3 行不是合法的 JSON' });
    await p.ctx.refresh();
    expect(p.cards).toHaveLength(2);
    expect(p.dom.nodes.statusText.textContent).toBe('读取书稿失败：state.json 第 3 行不是合法的 JSON');

    // 改好了：恢复正常；以后再坏，重新说
    answer = () => json(200, bookInfo());
    expect(await p.ctx.refresh()).toBe(true);
    expect(p.dom.nodes.statusText.textContent).toBe('空闲');
    answer = () => json(500, { error: 'state.json 第 3 行不是合法的 JSON' });
    await p.ctx.refresh();
    expect(p.cards).toHaveLength(3);
  });

  it('原因太长就截到 200 字；回的不是 JSON 就说 HTTP 状态', async () => {
    let answer: () => Response = () => json(500, { error: '很长的原因'.repeat(100) });
    const p = bookPage((url) => (url === '/api/book' ? answer() : json(200, { ok: true })));
    await p.ctx.refresh();
    expect(p.dom.nodes.statusText.textContent).toBe(`读取书稿失败：${'很长的原因'.repeat(40)}…`);
    expect(p.dom.nodes.statusText.title).toBe(p.dom.nodes.statusText.textContent);
    answer = () => new Response('<html>Bad Gateway</html>', { status: 502 });
    await p.ctx.refresh();
    expect(p.dom.nodes.statusText.textContent).toBe('读取书稿失败：HTTP 502');
    answer = () => json(500, {});
    await p.ctx.refresh();
    expect(p.dom.nodes.statusText.textContent).toBe('读取书稿失败：HTTP 500');
    // 回的是 JSON、但不是一个对象（中间的代理有这么回的）：照样说 HTTP 状态，不说成“连不上服务”
    answer = () => json(503, null);
    await p.ctx.refresh();
    expect(p.dom.nodes.statusText.textContent).toBe('读取书稿失败：HTTP 503');
  });

  it('真的连不上才说“连不上服务”', async () => {
    const p = bookPage(() => { throw new TypeError('Failed to fetch'); });
    expect(await p.ctx.refresh()).toBe(false);
    expect(p.dom.nodes.statusText.textContent).toBe('连不上服务，确认 nh serve 还在运行后刷新页面');
    expect(p.cards).toEqual([]);
    expect(p.timers).toEqual([]);
  });

  it('读原因的时候已经有了更新的一次读取：过期的这一次什么都不改', async () => {
    const gate = Promise.withResolvers<void>();
    let n = 0;
    const p = bookPage(() => {
      if (++n > 1) return json(200, bookInfo());
      return { ok: false, status: 500, json: async () => { await gate.promise; return { error: '过期的错误' }; } } as unknown as Response;
    });
    const stale = p.ctx.refresh();
    await settle();
    expect(await p.ctx.refresh()).toBe(true);
    gate.resolve();
    expect(await stale).toBe(false);
    expect(p.dom.nodes.statusText.textContent).toBe('空闲');
    expect(p.cards).toEqual([]);
  });
});

describe('和别的组配合的三处小改动（#63、#65、#64、#62 的页面部分）', () => {
  /** 对话输入框下面的字数提示 */
  function noteFor(text: string, limits: Record<string, number> | null = { focus: 400, direction: 500, question: 200 }) {
    const dom = fakeDom();
    const ctx = load(['lengthNote'], { input: { value: text }, $: dom.$, book: limits ? { limits } : null, num: (x: number) => String(x) });
    ctx.lengthNote();
    return dom.nodes.inputNote.hidden ? null : dom.nodes.inputNote.textContent as string;
  }
  const long = (n: number, tail = '') => '字'.repeat(n - tail.length) + tail;

  it('斜杠后面带空格的命令也有字数提示（#63）', () => {
    expect(noteFor(`/focus ${long(401)}`)).toContain('当前重点有 401 字，超过 400 字');
    expect(noteFor(`/ focus ${long(401)}`)).toContain('当前重点有 401 字，超过 400 字');
    expect(noteFor(`／　重点 ${long(401)}`)).toContain('当前重点有 401 字，超过 400 字');
    expect(noteFor(`/ rewrite ${long(501)}`)).toContain('方向有 501 字，超过 500 字');
    expect(noteFor(`/ focus ${long(400)}`)).toBeNull();
    // 只有一个斜杠、别的命令：不提示，也不出错
    expect(noteFor('/')).toBeNull();
    expect(noteFor(`/ status ${long(900)}`)).toBeNull();
    // 不是命令的照旧
    expect(noteFor(long(501))).toContain('方向有 501 字，超过 500 字');
    expect(noteFor(long(500))).toBeNull();
  });

  it('提问超过上限时当场提示，认提问的办法和服务端一样（#65）', () => {
    const said = '提问有 201 字：提问只会用到前 200 个字，要问的话放在最前面。';
    const questions = [long(201, '这一段和前文有没有矛盾？'), long(201, '?'), `/ask ${long(201)}`, `/ASK   ${long(201)}`, `／问 ${long(201)}`, `/ask ${long(201, '？')}`];
    for (const text of questions) {
      expect(noteFor(text), text.slice(0, 12)).toBe(said);
      const parsed = parseInput(text);
      expect(parsed.type).toBe('ask');
      // 服务端量的也是这 201 个字
      expect(parsed.type === 'ask' && parsed.question.length).toBe(201);
    }
    expect(noteFor(`/ ask ${long(201)}`)).toBe(said);
    // 是提问、但问题本身没超过的不提示：/ask 这几个字不算在问题里
    for (const text of [long(200, '？'), `/ask ${long(200)}`, `／问   ${long(200, '?')}`]) {
      expect(noteFor(text), text.slice(0, 12)).toBeNull();
      const parsed = parseInput(text);
      expect(parsed.type === 'ask' && parsed.question.length, text.slice(0, 12)).toBe(200);
    }
    // 不是提问的，再长也不提这一句
    for (const text of [long(201), `/find ${long(201, '？')}`, `/next ${long(201, '？')}`, `/status ${long(201, '？')}`]) {
      expect(noteFor(text), text.slice(0, 12)).toBeNull();
      expect(parseInput(text).type, text.slice(0, 12)).not.toBe('ask');
    }
    // 方向超长的提示里不出现“提问”
    expect(noteFor(long(501))).not.toContain('提问');
    // 旧版服务端不给这个上限：不提示
    expect(noteFor(long(900, '？'), { focus: 400, direction: 500 })).toBeNull();
    // 书稿还没读到
    expect(noteFor(long(900, '？'), null)).toBeNull();
    // 方向和当前重点的提示不受影响
    expect(noteFor(`/focus ${long(401, '？')}`)).toContain('当前重点有 401 字，超过 400 字');
  });

  /** 题材检查那一栏 */
  function genrePanel(check: Record<string, unknown>, over: Record<string, unknown> = {}) {
    const ctx = load(['genreCheckPanel'], {
      book: bookInfo({ genre: '写实悬疑', ...withScenes([1, 'r1']), genreCheck: { genre: '写实悬疑', checkedAt: '2026-12-23T03:00:00.000Z', threads: [], threadsChecked: 0, threadErrors: 0, ...check } }),
      busy: false, el, Date, gcFactsOpen: false, docDrafts: emptyDocs<string | null>(null),
      recordNoteEl: () => null, removeButton: () => null, openScene: () => {}, act: () => {}, addToFocus: () => {},
      ...over,
    });
    return ctx.genreCheckPanel();
  }
  const finding = (kind: string, evidence: string) => ({ kind, evidence, reason: '题材约定里没有这个' });
  const DROPPED = (n: number) => `（模型另提了 ${n} 条，引用在正文里找不到或者重复，没有计入）`;

  it('模型提了、引用对不上没计入的场次：面板里列出来并说明（#64）', () => {
    const panel = genrePanel({ scenes: [
      { index: 1, hash: 'a', findings: [], dropped: 0 },
      { index: 2, hash: 'b', findings: [], dropped: 2 },
      { index: 3, hash: 'c', findings: [finding('违反', '她穿墙而过')], dropped: 1 },
      { index: 4, hash: 'd', findings: [finding('存疑', '灯自己亮了')], dropped: 0 },
      { index: 5, hash: 'e', findings: [], dropped: 0, error: '模型没有回答' },
    ] });
    const items = findAll(panel, (n) => String(n.attrs.class).startsWith('item'));
    const lines = Object.fromEntries(items.map((n) => [textOf(findAll(n, (x) => x.attrs.class === 'name')[0]), textOf(n)]));
    expect(Object.keys(lines).sort()).toEqual(['第 2 场', '第 3 场', '第 4 场', '第 5 场']);     // 干净的第 1 场照旧不列
    expect(lines['第 2 场']).toContain(DROPPED(2));
    expect(lines['第 3 场']).toContain(DROPPED(1));
    expect(lines['第 3 场']).toContain('✗ “她穿墙而过”');
    expect(lines['第 4 场']).not.toContain('没有计入');
    expect(lines['第 5 场']).not.toContain('没有计入');
    // 概况那一行也看得出来，不会和“没有问题”混在一起
    const summary = textOf(findAll(panel, (n) => n.attrs.class === 'gc-summary')[0]);
    expect(summary).toContain('1 场超出约定');
    expect(summary).toContain('1 场没查全');
    expect(summary).not.toContain('2 场超出约定');
    expect(summary).toContain('1 场有没计入的');
    expect(textOf(panel)).toContain('模型提过、但没有计入的场次（1）');
  });

  it('都计入了的时候和原来一样', () => {
    const panel = genrePanel({ scenes: [{ index: 1, hash: 'a', findings: [], dropped: 0 }, { index: 2, hash: 'b', findings: [] }] });
    expect(textOf(panel)).not.toContain('没有计入');
    expect(textOf(panel)).not.toContain('没计入');
    expect(textOf(panel)).toContain('没有场次超出约定');
    expect(textOf(panel)).not.toContain('没有查完');
  });

  it('上次题材检查没查完：面板里说明，不把查到一半的结果当成全书的结论（#62）', () => {
    const panel = genrePanel({ partial: true, scenes: [{ index: 1, hash: 'a', findings: [], dropped: 0 }] });
    expect(textOf(panel)).toContain('上次检查没有查完，下面是已经查到的部分；再查一次会接着查');
    const summary = findAll(panel, (n) => n.attrs.class === 'gc-summary')[0];
    expect(textOf(summary)).toContain('没查完');
    expect(textOf(summary)).not.toContain('没有场次超出约定');
  });

  it('检查正在进行（别的标签页发起的，或者查到一半刷新了页面）：说“正在检查”，不说“上次没有查完、再查一次”', () => {
    const half = { partial: true, scenes: [{ index: 1, hash: 'a', findings: [], dropped: 0 }] };
    for (const busyLabel of ['题材检查', '题材检查：第 14–22 场']) {
      const panel = genrePanel(half, { busy: true, busyLabel });
      expect(textOf(panel), busyLabel).toContain('正在检查，下面是已经查到的部分');
      expect(textOf(panel), busyLabel).not.toContain('上次检查没有查完');
      expect(textOf(panel), busyLabel).not.toContain('再查一次会接着查');
      const summary = findAll(panel, (n) => n.attrs.class === 'gc-summary')[0];
      expect(textOf(summary)).toContain('检查中');
      expect(textOf(summary)).not.toContain('没查完');
      expect(textOf(summary)).not.toContain('没有场次超出约定');
    }
    // 忙的是别的事（比如正在写下一场）：上次确实没查完，照旧说明
    const other = genrePanel(half, { busy: true, busyLabel: '写下一场' });
    expect(textOf(other)).toContain('上次检查没有查完，下面是已经查到的部分；再查一次会接着查');
  });
});

describe('剧情记录的出处和当前重点', () => {
  it('按截止场次重算答案、人物现状、视角和因果，不带入后来才发生的推翻和改名', () => {
    const ctx = load(['eventLabel', 'plotRows'], {});
    const a = { scene: 1, revision: 'a', start: 0, end: 7 };
    const b = { scene: 2, revision: 'b', start: 8, end: 16 };
    const c = { scene: 3, revision: 'c', start: 0, end: 9 };
    const correction = { origin: c, evidence: '老周就是周志明，证言系伪造' };
    const info = {
      factLabels: ['周志明 · 不知情 · 第 3 场起失效'],
      withdrawn: { 'C2-0': correction },
      state: {
        scenes: [{ index: 1 }, { index: 2, changes: [{ cause: '证人指认老周', effect: '警方扣留老周', causeAt: a, effectAt: b }] }, { index: 3 }],
        facts: [{ scene: 1, text: '老周还不知道口令', evidence: '老周没有听清', holder: '周志明', kind: 'unaware', origin: a,
          until: { ...c, evidence: '周志明记住了口令' } }],
        characters: [{ name: '周志明', status: '已经回家', statusProof: correction }],
        priorDescriptions: [{ name: '老周', field: 'status', value: '被扣留', evidence: '警方扣留老周', origin: b, until: correction }],
        hooks: [{ id: 'H3', status: 'open', opened: 1, text: '谁拿了钥匙', origin: a, events: [
          { kind: 'answer', part: 1, origin: b, evidence: '老周取了钥匙' }, { kind: 'retract', part: 1, ...correction },
        ] }],
        relations: [{ a: '周志明', b: '小林', relation: '邻居，同事', since: 1, until: 3, evidence: '老周是小林的邻居', origin: a,
          otherProofs: [{ origin: { ...a, start: 10, end: 18 }, evidence: '老周还是小林的同事' }] }],
      },
    };
    const first = ctx.plotRows(info, 1);
    expect(first.find((r: Loose) => r.id === 'H3').label).toBe('提出 · 仍待答');
    const old = ctx.plotRows(info, 2);
    expect(JSON.stringify(old)).not.toMatch(/伪造|已推翻|周志明|第 3 场|失效|记住了|已经回家/);
    expect(old.some((r: Loose) => r.past)).toBe(false);
    expect(old.find((r: Loose) => r.label === '人物关系').links.map((p: Loose) => p.evidence))
      .toEqual(['老周是小林的邻居', '老周还是小林的同事']);
    expect(old.map((r: Loose) => r.label)).toEqual(expect.arrayContaining(['当时状态', '提出 · 已解', '回答', '不知情', '人物关系']));
    const now = ctx.plotRows(info);
    expect(now.filter((r: Loose) => r.past)).toHaveLength(5);
    expect(now.map((r: Loose) => r.label)).toEqual(expect.arrayContaining(['旧状态', '当前状态', '提出 · 仍待答', '回答已推翻']));
  });

  it('未推进的悬念也能按编号找到，旧答案附带推翻出处，场次检索包括因果的两端', () => {
    const ctx = load(['eventLabel', 'plotRows', 'matchesPlot'], {});
    expect(ctx.eventLabel({ kind: 'answer', spoken: true })).toBe('人物答复');
    expect(ctx.eventLabel({ kind: 'answer' })).toBe('回答');
    const a = { scene: 1, revision: 'a', start: 0, end: 8 };
    const b = { scene: 2, revision: 'b', start: 0, end: 8 };
    const c = { scene: 3, revision: 'c', start: 0, end: 8 };
    const rows = ctx.plotRows({ state: {
      scenes: [{ index: 3, changes: [{ cause: '门已上锁', effect: '不能进屋', causeAt: b, effectAt: c }] }],
      facts: [], hooks: [
        { id: 'H12', text: '钥匙在哪', opened: 1, status: 'open', origin: a },
        { id: 'H1', text: '谁锁了门', opened: 1, status: 'open', origin: a, events: [
          { kind: 'answer', part: 1, origin: b, evidence: '林晚锁了门' },
          { kind: 'retract', part: 1, origin: c, evidence: '证词是伪造的' },
        ] },
      ], entityLinks: [{ type: 'place', name: '白门巷', alias: '北巷', origin: b, evidence: '白门巷又叫北巷' }],
    } });
    const find = (...terms: string[]) => rows.filter((r: Loose) => ctx.matchesPlot(r, terms));
    expect(find('h12')).toHaveLength(1);
    expect(find('h1', '第3场', '林晚')[0]).toMatchObject({ title: '谁锁了门', past: true, label: '回答已推翻' });
    expect(find('北巷')[0].label).toBe('地点别名');
    expect(find('第2场', '不能进屋')[0].kind).toBe('因果');
    expect(find('第1场', '不能进屋')).toEqual([]);
  });

  it('因果按完全相同的原文位置接续，旧版本不能串线，推翻证据和人物视角分别标明', () => {
    const ctx = load(['eventLabel', 'plotRows', 'plotPaths'], {});
    const a = { scene: 1, revision: 'a', start: 0, end: 7 };
    const b = { scene: 2, revision: 'b', start: 8, end: 16 };
    const c = { scene: 3, revision: 'c', start: 0, end: 9 };
    const info = { state: { scenes: [
      { index: 2, changes: [{ cause: '交出了唯一原件', effect: '失去证据', causeAt: a, effectAt: b }] },
      { index: 3, changes: [
        { cause: '失去证据', effect: '败诉', causeAt: b, effectAt: c },
        { cause: '失去证据', effect: '旧稿', causeAt: { ...b, revision: 'old' }, effectAt: c },
      ] },
    ], hooks: [], facts: [{ text: '她没有收到通知', kind: 'unaware', scene: 1 }] },
    withdrawn: { 'C2-0': { origin: c, evidence: '原件仍在' } } };
    const rows = ctx.plotRows(info);
    expect(rows.map((r: Loose) => r.kind)).toEqual(['因果', '因果', '因果', '视角']);
    const trace = ctx.plotPaths(rows, false);
    expect(trace(rows[0], false)).toEqual([rows[2]]);
    expect(trace(rows[1], false)).toEqual([]);
    expect(trace(rows[2], true)).toEqual([rows[0]]);
    expect(ctx.plotPaths(rows, true)(rows[0], false)).toEqual([]);
    expect(rows[2].past).toBe(true);
    expect(rows[2].links.at(-1)).toMatchObject({ label: '推翻', evidence: '原件仍在' });
  });

  it('多个前因和后果都可查，分叉重合时只显示一次，截止与隐藏已失效在两端生效', () => {
    const ctx = load(['eventLabel', 'plotRows', 'plotPaths'], {});
    const at = (scene: number) => ({ scene, revision: 'v' + scene, start: 0, end: 4 });
    const link = (a: number, b: number) => ({
      cause: '原文' + a, effect: '原文' + b, causeAt: at(a), effectAt: at(b),
    });
    const info = { state: { scenes: [
      { index: 2, changes: [link(1, 2)] },
      { index: 3, changes: [link(2, 3)] },
      { index: 4, changes: [link(2, 4)] },
      { index: 5, changes: [link(3, 5), link(4, 5)] },
      { index: 6, changes: [link(5, 6), { ...link(5, 6), cause: '另一个版本' }] },
    ], hooks: [], facts: [] }, withdrawn: { 'C5-0': { origin: at(6), evidence: '第一条线索不成立' } } };
    const scan = (id: string, forward: boolean, active = false, through = 6) => {
      const rows = ctx.plotRows(info, through);
      return ctx.plotPaths(rows, active)(rows.find((r: Loose) => r.id === id), forward).map((r: Loose) => r.id).sort();
    };
    expect(scan('C6-0', false)).toEqual(['C2-0', 'C3-0', 'C4-0', 'C5-0', 'C5-1']);
    expect(scan('C6-1', false)).toEqual([]);
    expect(scan('C6-0', false, true)).toEqual(['C2-0', 'C4-0', 'C5-1']);
    expect(scan('C2-0', true)).toEqual(['C3-0', 'C4-0', 'C5-0', 'C5-1', 'C6-0']);
    expect(scan('C2-0', true, true)).toEqual(['C3-0', 'C4-0', 'C5-1', 'C6-0']);
    expect(scan('C2-0', true, true, 5)).toEqual(['C3-0', 'C4-0', 'C5-0', 'C5-1']);
    expect(scan('C2-0', true, true, 3)).toEqual(['C3-0']);
  });

  it('同场证据顺序与模型输出顺序无关，万条记录按需追查', () => {
    const ctx = load(['plotPaths'], {});
    const link = (n: number) => ({ origin: { scene: 1, revision: 'r', start: n, end: n + 1 }, evidence: '原文' + n });
    const rows = Array.from({ length: 10000 }, (_, n) => ({ id: 'C1-' + n, kind: '因果', links: [link(n), link(n + 1)] })).reverse();
    const trace = ctx.plotPaths(rows, false);
    expect(trace(rows[0], false, 1)).toEqual([rows[1]]);
    expect(trace(rows[0], false)).toHaveLength(9999);
    expect(trace(rows.at(-1), true)).toHaveLength(9999);
  });

  it('原文、场号、版本、区间缺一不可，同一段有重复文字也只标记指定的那一次', () => {
    const quote = '钟声响了。';
    const rawText = '🧷 ' + quote + quote + '\r\n';
    const origin = { scene: 3, revision: 'r3', start: rawText.lastIndexOf(quote), end: rawText.length - 2 };
    const scene = { index: 3, meta: { index: 3, revision: 'r3' }, rawText };
    const { $ } = fakeDom();
    const prose = fakeNode();
    const view = { hits: [], paragraphs: [{ number: 1, start: 0, end: rawText.length - 2, original: rawText.trimEnd(), prose }] };
    const ctx = load(['validEvidence', 'sceneTarget', 'showEvidence'], { el, $, readerView: view, showHit: () => {} });
    expect(ctx.validEvidence(scene, origin, quote)).toBe(true);
    for (const patch of [{ scene: 2 }, { revision: 'r2' }, { end: origin.end + 1 }, { start: -1 }]) {
      expect(ctx.validEvidence(scene, { ...origin, ...patch }, quote)).toBe(false);
    }
    expect(ctx.validEvidence(scene, origin, '钟声停了。')).toBe(false);
    ctx.showEvidence(origin);
    expect(prose.children[0]).toBe('🧷 ' + quote);
    expect(textOf(prose.children[1])).toBe(quote);
    expect(view.hits).toHaveLength(1);
  });

  it('暂不揭晓和推进主线可以互换，保留作者没保存的其他内容', () => {
    const docDrafts = { focus: '草稿里原来的话' };
    const ctx = load(['focusHook'], {
      docDrafts, book: { focus: '已保存' }, openDocs() {},
      setDocDraft(_which: string, text: string) { docDrafts.focus = text; },
    });
    const h = { id: 'H5', text: '投信人是谁？' };
    ctx.focusHook(h, true);
    ctx.focusHook(h, true);
    expect(docDrafts.focus).toBe('草稿里原来的话\n暂不揭晓 H5 投信人是谁？');
    ctx.focusHook(h, false);
    expect(docDrafts.focus).toBe('草稿里原来的话\n推进主线 H5 投信人是谁？');
  });
});

describe('网页语言切换和现场消息', () => {
  function bilingualPage(reply: (body: Loose) => Response | Promise<Response>) {
    const p = actPage(() => bookInfo({ language: 'zh', title: '原稿' }), reply, {
      fullQuery: fakeNode(), fullSearch: { querySelector: () => fakeNode() }, readerView: null,
      updateRecovery: () => {}, countDraft: () => {}, writeWelcome: () => {},
    });
    p.ctx.document.documentElement = { lang: 'zh-CN' };
    p.ctx.document.querySelectorAll = (selector: string) => selector === '[data-ui-text]'
      ? findAll(p.cards.map(({ card }) => card), (x) => Object.hasOwn(x.attrs, 'data-ui-text')) : [];
    return p;
  }

  it('sends the UI preference independently of the manuscript language on every request', async () => {
    const p = bilingualPage(() => stream({ type: 'done' }));
    await p.ctx.refresh();
    p.ctx.setInterface('en');
    await p.submit('/status');
    await p.ctx.api('/api/scenes/search?q=test');
    await p.ctx.post('/api/scenes/1/paragraph', {}, { accept: 'application/x-ndjson' });
    expect(p.requests.slice(1).map((r) => [r.url, r.init.headers['x-nh-ui-language']])).toEqual([
      ['/api/act', 'en'], ['/api/book', 'en'], ['/api/scenes/search?q=test', 'en'], ['/api/scenes/1/paragraph', 'en'],
    ]);
    expect(p.acts[0].language).toBe('zh');
  });

  it('rerenders existing draft progress, check badges and errors without translating a single character of the prose', async () => {
    const raw = '写下一场：原稿、事实、目标。';
    const p = bilingualPage(() => stream(
      { type: 'action', action: { type: 'next' }, label: '写下一场', i18n: { zh: { label: '写下一场' }, en: { label: 'Write next' } } },
      { type: 'step', text: '服务步骤', i18n: { zh: { text: '服务步骤' }, en: { text: 'Starting draft' } } },
      { type: 'draft', attempt: 1 }, { type: 'delta', text: raw },
      { type: 'check', attempt: 1, issues: [] },
      { type: 'attempt', attempt: 1, problems: ['示例'], chars: 9, rep: { selfRepeat: 0, overlapPrev: 0 },
        i18n: { en: { problems: ['Example'] }, zh: { problems: ['示例'] } } },
      { type: 'rejected', item: { kind: '事实', text: '标签', reason: '未知原因' },
        i18n: { en: { item: { kind: 'fact', reason: 'unknown reason' } }, zh: { item: { kind: '事实', reason: '未知原因' } } } },
      { type: 'error', message: '操作失败', i18n: { zh: { message: '操作失败' }, en: { message: 'Action failed' } } },
    ));
    await p.ctx.refresh();
    await p.submit('Write');
    const before = p.cardTexts();
    p.ctx.setInterface('en');
    const english = p.cardTexts().join('');
    for (const phrase of ['Write next', 'Starting draft', 'Draft 1', 'Checks passed', 'Example', 'Skipped fact “标签” · unknown reason', raw, 'Error · Action failed']) {
      expect(english).toContain(phrase);
    }
    expect(english.replace(raw, '').replace('标签', '')).not.toMatch(/\p{Script=Han}/u);
    p.ctx.setInterface('zh');
    expect(p.cardTexts()).toEqual(before);
  });

  it('uses the current UI locale when a previous request returns, including saved status snapshots', async () => {
    const gate = Promise.withResolvers<void>();
    const p = bilingualPage(async (body) => {
      await gate.promise;
      if (body.input === '/status') return stream(
        { type: 'action', action: { type: 'status' }, label: '查看状态', i18n: { zh: { label: '查看状态' }, en: { label: 'Status' } } },
        { type: 'info', text: '旧的状态', i18n: { zh: { text: '旧的状态' }, en: { text: 'Old status' } } }, { type: 'done' });
      return json(409, { error: '被拒绝', i18n: { zh: { error: '被拒绝' }, en: { error: 'Refused' } } });
    });
    await p.ctx.refresh();
    const operation = p.submit('/status');
    p.ctx.setInterface('en');
    gate.resolve();
    await operation;
    await p.submit('/unknown');
    expect(p.cardTexts()).toEqual(['Status｜Old status', 'Action canceled｜Refused']);
    p.ctx.book.title = 'New title';
    p.ctx.setInterface('zh');
    expect(p.cardTexts()).toEqual(['查看状态｜旧的状态', '没有执行｜被拒绝']);
    p.ctx.setInterface('en');
    expect(p.cardTexts()[0]).toBe('Status｜Old status');
  });
});
