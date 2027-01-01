/**
 * 本地网页：一个只监听 127.0.0.1 的 HTTP 服务，页面在 web/index.html。
 * 每条输入经 parseInput 变成一个固定动作，由 runAction 执行，进度按行写成 JSON 流给页面。
 * 同一时间只执行一个动作；页面断开不会中断正在写的一场，写完照常保存。
 */
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { basename, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { editHints, previewEdit, suggestStyle } from './selection.js';
import { threadSchema } from './discussion.js';
import { storyCorrections } from './threads.js';
import { acceptanceStats, markAcceptance } from './acceptance.js';
import { factLabel } from './world.js';
import { LanguageSchema, ChangedScene, sameSceneText, sceneRevision, SceneTargetSchema, type Book } from './book.js';
import { listOriginals, MAX_ORIGINAL_BYTES, readOriginal, saveOriginal } from './originals.js';
import { LIMITS } from './context.js';
import { readGenreCheck, genreUsed } from './genre-check.js';
import { withModelSignal, type Llm } from './llm.js';
import { LORE_TEXT_MAX, parseLore } from './lore.js';
import { editParagraph, previewParagraph, removeScene, truncateScenes } from './manuscript.js';
import { searchManuscript } from './manuscript-search.js';
import { putBackFact, putBackHook, removeFact, removeHook } from './removed.js';
import { diagnostic, diagnosticText, pairedText, withDiagnostics } from './diagnostics.js';
import { englishAction, englishNotice, englishRejection } from './notices.js';
import { previewAssist, type Rejected } from './pipeline.js';
import type { Language } from './book.js';
import { describeAction, parseInput, runAction, withDraft } from './session.js';
import { clip, countChars, diffText } from './text.js';

const PAGE = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'index.html');
const MAX_BODY = 64 * 1024;
// 段落编辑会同时提交原段和新段，词条编辑会提交整份文档。
const MAX_TEXT_BODY = MAX_ORIGINAL_BYTES;
/**
 * 超限的请求体要读完丢掉，这条连接才能接着用，客户端也才稳定收得到 413。最多陪读这么多：
 * 声明的长度比它还大的不读；没声明长度、读到这么多还没完的（一直不结束的分块上传）直接断开。
 */
const DISCARD_MAX = 64 * 1024 * 1024;
/** “正在处理”的标签最多多少字 */
const BUSY_LABEL_MAX = 60;
const FeedbackSchema = z.object({
  previous: z.string().max(LIMITS.previousEdit).regex(/^[^\r\n]+$/).refine(s => !!s.trim()),
  range: z.object({ start: z.int().nonnegative(), end: z.int().positive() }).optional(),
  instruction: z.string().trim().min(1).max(LIMITS.note),
}).optional();
const ParagraphSchema = z.object({
  start: z.number().int().nonnegative(), end: z.number().int().positive(),
  original: z.string().min(1), replacement: z.string(),
  focusMs: z.number().int().nonnegative().optional(),
});

/** 场次前移、重写后，编号和文字都可能相同，必须同时确认页面看到的来源场版本。 */
const RecordSchema = z.discriminatedUnion('kind', [
  z.object({ op: z.enum(['remove', 'putBack']), kind: z.literal('fact'), holder: z.string().nullable().optional(), perspective: z.string().nullable().optional(), scene: z.number().int(), text: z.string().min(1), revision: z.string().min(1) }),
  z.object({ op: z.enum(['remove', 'putBack']), kind: z.literal('hook'), id: z.string().min(1), opened: z.number().int(), text: z.string().min(1),
    evidence: z.string().nullable().optional(), revision: z.string().min(1) }),
]);

/** 每个响应都带：不让浏览器自己猜内容类型，也不让别的来源把这里的响应当成脚本、图片之类的资源读进去。 */
const GUARD = { 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin' } as const;

/**
 * 页面的内容安全策略。页面只有它自己这一个文件：几段内联脚本、一段内联样式，不引用任何外部的东西。
 * - 脚本按内容的 sha256 放行（每次按送出去的页面现算，页面改了不用动这里；算不准的写法会报错，见函数里的说明），别的脚本一律不执行：
 *   万一哪天页面把正文或模型的输出当成 HTML 插了进去，里面带的脚本也跑不起来。
 * - connect-src 只留同源：页面上的东西发不到别处去。
 * - frame-ancestors：不许别的页面用 iframe 套住它。套住以后里面的按钮发的是同源请求，Origin 检查拦不住。
 * 以后给页面加外部的脚本、图片或字体，要在这里放行，否则浏览器不加载（控制台里有提示）。
 */
export function pageSecurityPolicy(html: string): string {
  // 浏览器算的是 <script> 和 </script> 之间的原文，换行先统一成 \n
  const text = html.replace(/\r\n?/g, '\n');
  // 开始标签：<script 后面是空白、/ 或 >（<script-x> 不是），带引号的属性值里可以有 >；结束标签：</script 加空白、/ 或 >
  const found = [...text.matchAll(/<script(?=[\t\n\f />])(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/script[\t\n\f />]/gi)];
  // 这条正则不是 HTML 解析器：注释、<style>、<textarea>、别的标签的属性值、脚本自己的字符串和注释里一提到 <script，
  // 它找到的“脚本”就可能和浏览器认的不是同一段，算出来的 sha256 放行不了页面自己的脚本，打开是一张不会动的页面。
  // 所以要求每一处 <script 都正好是一段找得到头尾的脚本的开头；不是就报错，不送出一张脚本被拦掉的页面
  const mentions = text.match(/<script(?=[\t\n\f />])/gi)?.length ?? 0;
  if (mentions !== found.length) {
    throw new Error(diagnostic('页面 web/index.html 里的脚本没法按内容放行：除了每段脚本自己的开始标签，别处不能出现 <script 字样'
      + '（注释、样式、属性值、输入框里的文字、脚本里的字符串和注释都算），每段脚本也都要有 </script>。'
      + `现在有 ${mentions} 处 <script，其中能认出来的脚本 ${found.length} 段。把多出来的那几处改个写法（比如写成“script 标签”）。`,
      `Cannot serve web/index.html safely. Found ${mentions} script tags but only ${found.length} complete scripts. Check for stray or unclosed script tags.`));
  }
  const scripts = found.map((m) => `'sha256-${createHash('sha256').update(m[1]!, 'utf8').digest('base64')}'`);
  return [
    "default-src 'none'",
    `script-src ${scripts.length ? scripts.join(' ') : "'none'"}`,
    "style-src 'unsafe-inline'",
    "connect-src 'self'",
    "img-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...GUARD });
  res.end(JSON.stringify(body));
}

// Only read-only endpoints opt in. A closed tab must never interrupt a
// manuscript write or an operation that rebuilds its story records.
async function previewRequest<T>(res: ServerResponse, work: () => Promise<T>) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (res.destroyed) stop();
  res.once('close', stop);
  try { return await withModelSignal(controller.signal, work); }
  finally { res.off('close', stop); }
}

function startStream(res: ServerResponse) {
  res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', ...GUARD });
}

async function readJson(req: IncomingMessage, limit: number): Promise<Record<string, unknown>> {
  const tooBig = () => Object.assign(new Error(diagnostic('请求太大', 'Request body too large.')), { status: 413 });
  // 声明的长度大到不值得读完再丢的：不读，直接拒绝，没读的请求体由 Node 在响应结束时丢掉。
  // 只是超过上限的不走这条路：请求体没读完就回应，不保持连接的客户端常常还没读到 413，连接就先被重置了
  if (Number(req.headers['content-length']) > DISCARD_MAX) throw tooBig();
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size <= limit) {
      chunks.push(c as Buffer);
      continue;
    }
    // 不能在这里抛：中途退出循环会销毁请求流，剩下的请求体留在连接里没人读，这条连接上的下一个请求要卡到超时才被重置。
    // 所以丢掉已经收下的，接着读完（不占内存），读完再拒绝
    chunks.length = 0;
    if (size > DISCARD_MAX) {
      // 没声明长度、一直不结束的分块上传：不陪它读下去，断开这条连接
      req.socket.destroy();
      break;
    }
  }
  if (size > limit) throw tooBig();
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw Object.assign(new Error(diagnostic('请求需要有效的 JSON', 'Invalid JSON in request body.')), { status: 400 });
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw Object.assign(new Error(diagnostic('请求格式不对', 'Expected a JSON object.')), { status: 400 });
  return data as Record<string, unknown>;
}

/** 页面需要的全部状态：书的配置、控制文档、人物、悬念、事实、各场。 */
async function bookInfo(book: Book, busy: string | null, bookId: string, language: Language) {
  const cfg = await book.config();
  const state = await book.state();
  const loreInfo = parseLore(await book.controlDoc('lore'));
  if (language === 'en') loreInfo.problems = loreInfo.problems.map(englishNotice);
  return {
    bookId,
    title: cfg.title,
    language: cfg.language ?? 'zh',
    model: cfg.model,
    sceneChars: cfg.sceneChars,
    consistencyCheck: cfg.consistencyCheck,
    intent: await book.controlDoc('intent'),
    style: await book.controlDoc('style'),
    genre: await book.controlDoc('genre'),
    focus: await book.controlDoc('focus'),
    relations: await book.controlDoc('relations'),
    lore: await book.controlDoc('lore'),
    /** 保存下来的词条解析成了哪几条、哪些地方没用上 */
    loreInfo,
    /** 关掉人物关系时，写作不记也不用 */
    relationsOn: cfg.relations,
    /**
     * 最近一次题材检查的结果；没查过是 null。
     * 这只是一份随时能重查的结果：读不出来（比如 genre-check.json 被手工改坏了）就当成没查过，不能让整本书在网页上打不开。
     * 带 status 的错误（书正在写入的 409）照常抛，页面会稍后再读
     */
    genreCheck: await readGenreCheck(book, state).then((report) => {
      for (const scene of report?.scenes ?? []) {
        if (scene.errorText) scene.error = scene.errorText[language];
        delete scene.errorText;
      }
      return report;
    }).catch((e: unknown) => {
      if ((e as { status?: number } | null)?.status) throw e;
      return null;
    }),
    /** 检查时实际用的题材约定（genre.md 超过上限时只用前面一截）：页面拿它判断查完以后改没改过 */
    genreUsed: genreUsed(await book.controlDoc('genre')),
    /** 写作时每份控制文档最多用多少字，超出的部分会被截掉 */
    limits: {
      intent: LIMITS.intent, style: LIMITS.style, genre: LIMITS.genre, focus: LIMITS.focus, relations: LIMITS.relations, direction: LIMITS.direction,
      /** 辅助创作：作者交来的一场或框架最多多少字 */
      draft: LIMITS.draft,
      /** 一次调用里词条合计最多放多少字、一条词条的写法最多用多少字 */
      lore: LIMITS.lore, loreText: LORE_TEXT_MAX,
      /** 对话里的提问最多用多少字，后面的模型看不到 */
      question: LIMITS.question, request: LIMITS.request, excerpt: LIMITS.excerpt,
    },
    acceptance: acceptanceStats(state.scenes),
    factLabels: state.facts.map((f) => factLabel(f)),
    withdrawn: Object.fromEntries(storyCorrections(state).withdrawn),
    totalChars: state.scenes.reduce((n, s) => n + s.chars, 0),
    totalWords: cfg.language === 'en' && state.scenes.every((s) => s.words !== undefined)
      ? state.scenes.reduce((n, s) => n + s.words!, 0) : undefined,
    orphans: await book.orphanScenes(state),
    busy,
    state,
  };
}

export interface ServeOptions { makeLlm: () => Promise<Llm> }

export function createBookServer(book: Book, opts: ServeOptions): Server {
  let busy: Record<Language, string> | null = null;
  // 用系统的 realpath：不分大小写的文件系统上（macOS 默认就是），./My-Book 和 ./my-book 是同一个文件夹，
  // 它还原成盘上的写法；JS 版只解析符号链接，照抄命令行里的大小写，同一本书换个写法重启就成了“另一本书”
  const bookId = createHash('sha256').update(realpathSync.native(book.dir)).digest('hex');
  /**
   * 页面带来的书的标识对不上：同一个地址先后打开过两本书，前一本书的页面还开着，它的保存和命令不能落在现在这本书上。
   * 没带就不比（终端和脚本不带）。
   */
  const otherBook = (claimed: unknown) => claimed !== undefined && claimed !== bookId;
  /**
   * 给页面的报错。book.ts 的报错是给终端写的，带着文件的完整路径，Node 自己的 ENOENT、EACCES 也带：
   * 页面上只留相对书的文件夹的写法（state.json、scenes/0002.txt），不把书放在这台机器的什么位置带出去。
   * 书的文件夹本身写成它的名字。长的先换：解析过符号链接的写法可能以另一种写法开头（/private/var 和 /var）
   */
  const roots = [...new Set([book.dir, realpathSync(book.dir)])].filter((r) => r.length > 1).sort((a, b) => b.length - a.length);
  const forPage = (e: unknown): string => {
    let message = e instanceof Error ? e.message : String(e);
    for (const root of roots) message = message.split(root + sep).join('').split(root).join(basename(root));
    return message;
  };

  return createServer(async (req, res) => {
    const header = req.headers['x-nh-ui-language'];
    const requested = header === 'en' || header === 'zh' ? header : undefined;
    const host = req.headers.host ?? '';
    if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) {
      return sendJson(res, 403, { error: requested === 'en' ? 'Only local requests are allowed.' : '只接受本机访问' });
    }
    const language = requested ?? await book.languageHint();

    // Only localize known presentation fields. Never traverse the manuscript,
    // search results, generated prose, answers or evidence looking for text.
    const wire = (body: object) => {
      const obj = body as Record<string, unknown>;
      const fields = (lang: Language): Record<string, unknown> | undefined => {
        const notice = (text: string) => pairedText(text, lang) ?? (lang === 'en' ? englishNotice(text) : text);
        if (typeof obj.error === 'string') return { error: forPage(notice(obj.error)) };
        if (typeof obj.progress === 'string') return { progress: notice(obj.progress) };
        switch (obj.type) {
          case 'action': return { label: busy?.[lang] };
          case 'info': case 'step': return { text: notice(String(obj.text)) };
          case 'error': return { message: forPage(notice(String(obj.message))) };
          case 'proposal': return { warnings: (obj.warnings as string[]).map(notice) };
          case 'attempt': return { problems: (obj.problems as string[]).map(notice) };
          case 'rejected': {
            const item = obj.item as Rejected;
            return { item: lang === 'en' ? englishRejection(item) : { ...item, reason: diagnosticText(item.reason, 'zh') } };
          }
        }
      };
      const primary = fields(language);
      if (!primary) return body;
      if (!requested) return { ...body, ...primary };
      const other = language === 'zh' ? 'en' : 'zh';
      return { ...body, ...primary, i18n: { [language]: primary, [other]: fields(other) } };
    };
    const send = (res: ServerResponse, status: number, value: object) => sendJson(res, status, wire(value));
    const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);
    const backupFailure = () => diagnostic('原稿备份失败，尚未入书。请保留草稿，检查 drafts 文件夹和剩余空间。',
      'Could not save the original. The manuscript is unchanged. Keep your draft and check the drafts folder and free space.');
    const refuseOtherBook = (res: ServerResponse) => send(res, 409, {
      error: diagnostic('这个地址现在打开的是另一本书，这一步没有执行。请刷新页面；没保存的修改和草稿还在这一页。', 'This address now serves a different book. Nothing was changed. Copy any unsaved edits and drafts before refreshing.'), otherBook: true,
    });

    return withDiagnostics(language, async () => {
      try { return await handle(); }
      catch (e) {
        const status = (e as { status?: number }).status ?? 500;
        if (!res.headersSent) send(res, status, {
          error: errorText(e), ...((e as { retryQuick?: boolean }).retryQuick === true ? { retryQuick: true } : {}),
        });
        else res.end();
      }
    }, requested !== undefined);

    async function handle() {
      const url = new URL(req.url ?? '/', `http://${host}`);

      if (req.method === 'GET') {
        if (url.pathname === '/') {
          // 先读页面再写响应头：读不出来时还能回一个正常的报错
          const page = await readFile(PAGE).catch((e: NodeJS.ErrnoException) => {
            // Node 的报错里是程序装在本机什么位置，页面上不需要
            throw new Error(diagnostic(`页面文件 web/index.html 读不出来（${e.code ?? '原因不明'}）：程序的 web 文件夹可能不完整，或者没有读的权限。`, `Cannot read web/index.html (${e.code ?? 'unknown error'}). Check the web folder and its permissions.`));
          });
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...GUARD,
            // 不许嵌进别的页面（老浏览器看 x-frame-options，新的看 CSP 里的 frame-ancestors），也不执行页面自己以外的脚本
            'x-frame-options': 'DENY', 'content-security-policy': pageSecurityPolicy(page.toString('utf8')),
          });
          return res.end(page);
        }
        if (url.pathname === '/api/book') return send(res, 200, await book.readConsistent(() => bookInfo(book, busy?.[language] ?? null, bookId, language)));
        // 上面两个不比标识：旧页面要靠 /api/book 知道这个地址现在是哪本书。读场次和搜索带了标识就得对得上
        if (otherBook(req.headers['x-nh-book'])) return refuseOtherBook(res);
        if (url.pathname === '/api/originals' || url.pathname.startsWith('/api/originals/')) {
          if (req.headers['x-nh-book'] !== bookId) return refuseOtherBook(res);
          try {
            if (url.pathname === '/api/originals') return send(res, 200, await listOriginals(book.dir, url.searchParams.get('before')));
            const draft = await readOriginal(book.dir, url.pathname.slice('/api/originals/'.length));
            if (draft === undefined) return send(res, 404, { error: diagnostic(
              '这份原稿已不在备份里，请重新选择。', 'This saved draft is unavailable. Choose another one.') });
            return send(res, 200, { draft });
          } catch {
            return send(res, 500, { error: diagnostic('无法读取原稿，请检查书里的 drafts 文件夹。', 'Cannot read saved drafts. Check the drafts folder in this book.') });
          }
        }
        if (url.pathname === '/api/scenes/search') {
          const query = url.searchParams.get('q') ?? '';
          return send(res, 200, await searchManuscript(book, query));
        }
        const m = url.pathname.match(/^\/api\/scenes\/(\d+)$/);
        if (m) {
          const index = Number(m[1]);
          const read = () => book.readConsistent(async () => {
            const { scenes } = await book.state();
            const meta = scenes.find((s) => s.index === index);
            if (!meta) return null;
            let rawText: string;
            try {
              rawText = await book.sceneText(index);
            } catch (e) {
              // 状态里有这一场、正文文件却不在：多半是读完状态以后这一场被撤回或重写了。
              // 撤回先改状态、再移走正文，不经过改稿日志，readConsistent 发现不了
              if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 'gone' as const;
              throw e;
            }
            const last = scenes.at(-1)!;
            // 照作者原稿润色、扩写出来的一场：把原稿一起给页面，可以对照着看
            const draft = meta.assist ? await book.readDraft(meta.assist.draft).catch(() => undefined) : undefined;
            return { index, text: rawText.trim(), rawText, chars: countChars(rawText), meta,
              // 正文文件结尾有一个换行。其他空白（含作者改段时的缩进和空行）也参与对照。
              ...(draft !== undefined ? { draft, diff: diffText(draft, rawText.replace(/\r?\n$/, '')) } : {}),
              last: { index: last.index, revision: sceneRevision(last) } };
          });
          let scene = await read();
          // 连状态一起重读一次：只重读正文没有用。重读还是读不到，多半是正文文件真的不在了：
          // 两种情况都告诉作者，不把带本机路径的 ENOENT 原样给页面
          if (scene === 'gone') scene = await read();
          if (scene === 'gone') {
            return send(res, 409, { error: diagnostic(`这一场刚被改动或撤回，请重新打开。一直打不开的话，是第 ${index} 场的正文文件不见了。`, `Reopen scene ${index}. It changed or was undone. If the problem persists, its manuscript file is missing.`) });
          }
          return scene ? send(res, 200, scene) : send(res, 404, { error: diagnostic(`没有第 ${index} 场`, `Scene ${index} does not exist.`) });
        }
        return send(res, 404, { error: diagnostic('没有这个地址', 'Unknown address.') });
      }

      if (req.method !== 'POST') return send(res, 405, { error: diagnostic('不支持这个请求方法', 'Method not allowed.') });
      // 跨站防护：别的网站在浏览器里发 JSON 要先发预检请求，这里不响应预检；有 Origin 的必须是本页
      if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: diagnostic('只接受 JSON', 'Expected application/json.') });
      const origin = req.headers.origin;
      if (origin && origin !== `http://${host}`) return send(res, 403, { error: diagnostic('只接受本页发来的请求', 'Only requests from this page are allowed.') });
      const manuscriptRoute = url.pathname.match(/^\/api\/scenes\/(\d+)\/(paragraph|preview|remove|truncate)$/);
      // 辅助创作时 /api/act 里带着作者写的一整场
      const textBody = manuscriptRoute?.[2] === 'paragraph' || manuscriptRoute?.[2] === 'preview' || url.pathname === '/api/doc'
        || url.pathname === '/api/act' || url.pathname === '/api/originals';
      const body = await readJson(req, textBody ? MAX_TEXT_BODY : MAX_BODY);
      // 页面在请求头里带标识，辅助创作在请求体里带。排在各路由的“正在处理”之前：旧页面该知道的是换了书，不是等一会儿再试
      if (otherBook(req.headers['x-nh-book']) || otherBook(body.bookId)) return refuseOtherBook(res);

      // A separate, unpublished draft can be saved while another scene is
      // being verified. Never take the manuscript lock or start a model here.
      if (url.pathname === '/api/originals') {
        if (req.headers['x-nh-book'] !== bookId) return refuseOtherBook(res);
        if (typeof body.draft !== 'string' || !countChars(body.draft) || /[\uD800-\uDFFF]/u.test(body.draft)) {
          return send(res, 400, { error: diagnostic('请先写下要备份的完整文字。', 'Enter a complete draft to back up first.') });
        }
        try {
          const file = await saveOriginal(book.dir, body.draft, 'draft');
          return send(res, 201, { file });
        } catch { return send(res, 500, { error: backupFailure() }); }
      }

      if (manuscriptRoute) {
        if (busy) return send(res, 409, { error: diagnostic(`正在处理：${busy.zh}`, `Busy — ${busy.en}`) });
        const target = SceneTargetSchema.safeParse({ index: Number(manuscriptRoute[1]), revision: body.revision });
        if (!target.success) return send(res, 400, { error: diagnostic('需要有效的场号和版本，请重新打开这一场。', 'Reopen the scene to get a valid scene number and revision.') });
        const operation = manuscriptRoute[2];
        const streaming = req.headers.accept?.includes('application/x-ndjson');
        let heartbeat: NodeJS.Timeout | undefined;
        const progress = (index: number, lastIndex: number) => {
          busy = { zh: `正在整理第 ${index} 场的资料（至第 ${lastIndex} 场）`, en: `Rebuilding memory for scene ${index} of ${lastIndex}` };
          if (!streaming || res.destroyed) return;
          if (!res.headersSent) {
            startStream(res);
            heartbeat = setInterval(() => { if (!res.destroyed) res.write('\n'); }, 20_000);
          }
          res.write(JSON.stringify(wire({ progress: diagnostic(busy.zh, busy.en) })) + '\n');
        };
        try {
          if (operation === 'preview') {
            const preview = ParagraphSchema.extend({
              from: z.int().nonnegative(), to: z.int().positive(), feedback: FeedbackSchema, careful: z.boolean().optional(),
              replacement: z.string().max(LIMITS.draft), note: z.string().trim().min(1).max(LIMITS.note),
            }).safeParse(body);
            if (!preview.success) return send(res, 400, { error: diagnostic(
              `试改需要选中文字和修改要求。段落最多 ${LIMITS.draft} 字，要求最多 ${LIMITS.note} 字。`,
              `Select text and enter a request. Limit the paragraph to ${LIMITS.draft} characters and the request to ${LIMITS.note}.`) });
            busy = { zh: '试改选中文字', en: 'Previewing an edit' };
            const { from, to, note } = preview.data;
            const previewResult = await previewRequest(res, () =>
              previewParagraph(book, opts.makeLlm, target.data, preview.data, from, to, note, preview.data.feedback, preview.data.careful));
            return send(res, 200, previewResult);
          }
          if (operation === 'paragraph') {
            const change = ParagraphSchema.safeParse(body);
            if (!change.success) return send(res, 400, { error: diagnostic('需要段落的位置、原文和修改后的文字。', 'Provide the paragraph range, original text and replacement.') });
            busy = { zh: `修改第 ${target.data.index} 场的段落`, en: `Editing a paragraph in scene ${target.data.index}` };
            await editParagraph(book, opts.makeLlm, target.data, change.data, progress);
          } else {
            const last = SceneTargetSchema.safeParse(body.expectedLast);
            if (!last.success) return send(res, 400, { error: diagnostic('需要确认书末的位置和版本，请重新打开这一场。', 'Reopen this scene to confirm the last scene and its revision.') });
            if (operation === 'remove') {
              busy = { zh: `删除第 ${target.data.index} 场`, en: `Deleting scene ${target.data.index}` };
              await removeScene(book, opts.makeLlm, target.data, last.data, progress);
            } else {
              busy = { zh: `删除第 ${target.data.index} 场到书末`, en: `Deleting scene ${target.data.index} and all following scenes` };
              await truncateScenes(book, opts.makeLlm, target.data, last.data, progress);
            }
          }
          if (!res.headersSent) return send(res, 200, { ok: true });
          res.end(JSON.stringify({ ok: true }) + '\n');
        } catch (e) {
          if (!res.headersSent) throw e;
          res.end(JSON.stringify(wire({ error: errorText(e) })) + '\n');
        } finally {
          clearInterval(heartbeat);
          busy = null;
        }
        return;
      }

      if (url.pathname === '/api/language') {
        if (busy) return send(res, 409, { error: diagnostic('书稿正在处理，等当前任务结束后再试。', 'Book is busy. Try again when the current task finishes.') });
        const change = z.object({ language: LanguageSchema, base: LanguageSchema.optional() }).safeParse(body);
        if (!change.success) return send(res, 400, { error: diagnostic('书稿语言只能是 zh 或 en。', 'Expected language zh or en.') });
        busy = { zh: `切换书稿语言`, en: `Changing the manuscript language` };
        try {
          await book.setLanguage(change.data.language, change.data.base);
          return send(res, 200, { ok: true, language: change.data.language });
        } finally {
          busy = null;
        }
      }

      if (url.pathname === '/api/doc') {
        if (busy) return send(res, 409, { error: diagnostic(`正在处理“${busy.zh}”，处理完再保存`, `Wait for the current task to finish before saving (${busy.en}).`) });
        const which = body.which;
        if (which !== 'intent' && which !== 'genre' && which !== 'focus' && which !== 'relations' && which !== 'lore' && which !== 'style') return send(res, 400, { error: diagnostic('which 只能是 intent、genre、focus、relations、lore 或 style', 'Choose intent, genre, focus, relations, lore or style.') });
        // 没带 text 或者不是文字时不猜：猜成空的会把整份文档清掉
        const text = body.text;
        if (typeof text !== 'string') return send(res, 400, { error: diagnostic('需要 text：这份文档的文字。没有保存，原来的内容没有动。', 'Provide the document content in text. The saved version is unchanged.') });
        if (which === 'style' && text.trim().length > LIMITS.style) return send(res, 400, { error: diagnostic(
          `本书写法最多 ${LIMITS.style} 字，请精简后保存。`, `Keep style notes within ${LIMITS.style} characters.`) });
        // base 是页面上一次读到的已保存内容（/api/book 给的原样）。没带就照旧直接覆盖：终端、脚本和旧页面不带
        const base = body.base;
        if (base === undefined) {
          await book.setControlDoc(which, text);
          return send(res, 200, { ok: true });
        }
        if (typeof base !== 'string') return send(res, 400, { error: diagnostic('base 要是页面上一次读到的这份文档的文字。没有保存，原来的内容没有动。', 'Provide the last loaded document in base. The saved version is unchanged.') });
        // 这份文档还可以在别处改（编辑器、另一个标签页、对话里的 /focus）。比较和写入在同一把写锁里，中间插不进别的写入
        const current = await book.withWriteLock(async (locked) => {
          const now = await locked.controlDoc(which);
          if (now !== base) return now;
          await locked.setControlDoc(which, text);
          return null;
        });
        if (current !== null) {
          // “正在处理”也是 409，页面靠 conflict 分清这两种；current 让作者看得到现在保存的是什么
          return send(res, 409, { error: diagnostic('这份文档在别处改过，页面上的不是最新的。已保存的内容没有动。', 'This document changed elsewhere. The saved version is unchanged.'), conflict: true, current });
        }
        return send(res, 200, { ok: true });
      }

      if (url.pathname === '/api/viewpoint') {
        if (busy) return send(res, 409, { error: diagnostic(`正在处理：${busy.zh}`, `Busy — ${busy.en}`) });
        const change = SceneTargetSchema.extend({
          holder: z.string().trim().min(1).max(80).regex(/^[^\r\n]+$/u),
          start: z.number().int().nonnegative(), evidence: z.string().min(1).max(280),
          note: z.string().trim().max(180).regex(/^[^\r\n]*$/u), previous: z.string().nullable(),
          slot: z.number().int().nonnegative().optional(),
        }).safeParse(body);
        if (!change.success) return send(res, 400, { error: diagnostic('请填写人物和一条简短的认知批注。', 'Choose a character and use one short line for their knowledge.') });
        const c = change.data;
        const next = await book.updateState(async (s, locked) => {
          const conflict = () => Object.assign(new Error(diagnostic('原文或批注已变动，请重新打开本场。', 'The passage or note changed. Reopen the scene.')), { status: 409 });
          const meta = s.scenes[c.index - 1];
          if (!meta?.contentHash || meta.index !== c.index || sceneRevision(meta) !== c.revision) throw conflict();
          const raw = await locked.sceneText(c.index);
          if (!sameSceneText(meta, raw)) throw new ChangedScene(c.index);
          const checks = meta.knowledgeChecks ??= [];
          const end = c.start + c.evidence.length;
          const matches = (v: typeof checks[number]) => v.holder === c.holder && v.origin.start === c.start && v.evidence === c.evidence;
          const item = c.slot === undefined ? undefined : checks[c.slot];
          if (!item?.detached && (!c.evidence.trim() || raw.slice(c.start, end) !== c.evidence)) throw conflict();
          if (c.slot === undefined) {
            if (!c.note || c.previous !== null || checks.some(v => !v.detached && matches(v))) throw conflict();
            checks.push({ holder: c.holder, note: c.note, evidence: c.evidence, manual: true,
              origin: { scene: c.index, revision: c.revision, start: c.start, end } });
          } else {
            if (!item || !matches(item) || (item.note ?? null) !== c.previous || (item.detached && c.note)) throw conflict();
            if (c.note) item.note = c.note;
            else if (item.manual) checks.splice(c.slot, 1);
            else delete item.note;
          }
          if (!checks.length) delete meta.knowledgeChecks;
          return s;
        });
        return send(res, 200, { checks: next.scenes[c.index - 1]!.knowledgeChecks ?? [] });
      }

      if (url.pathname === '/api/accept') {
        if (busy) return send(res, 409, { error: diagnostic(`正在处理：${busy.zh}`, `Busy — ${busy.en}`) });
        const change = SceneTargetSchema.extend({ previous: z.string().nullable(), accept: z.boolean() }).safeParse(body);
        if (!change.success) return send(res, 400, { error: diagnostic('请重新打开要标记的版本。', 'Reopen the revision you want to mark.') });
        const c = change.data;
        const next = await book.updateState(async (s, locked) => {
          const updated = markAcceptance(s, c, c.previous, c.accept);
          const meta = updated.scenes.find((v) => v.index === c.index)!;
          if (c.accept && meta.contentHash && !sameSceneText(meta, await locked.sceneText(c.index))) throw new ChangedScene(c.index);
          return updated;
        });
        const scene = next.scenes.find((s) => s.index === c.index)!;
        return send(res, 200, { acceptedAt: scene.acceptedAt ?? null });
      }

      if (url.pathname === '/api/removed') {
        if (busy) return send(res, 409, { error: diagnostic(`正在处理“${busy.zh}”，处理完再改`, `Wait for the current task to finish before editing (${busy.en}).`) });
        const change = RecordSchema.safeParse(body);
        if (!change.success) return send(res, 400, { error: diagnostic('缺少有效的操作、条目或来源场版本。请刷新页面，再选择要修改的记录。', 'Invalid operation, record or source revision. Refresh and select the record again.') });
        const c = change.data;
        // 悬念放回去时编号可能要换（原来的号被别的悬念用了），告诉页面现在是几号
        let id: string | undefined;
        await book.updateState((state) => {
          const index = c.kind === 'fact' ? c.scene : c.opened;
          const scene = state.scenes.find((s) => s.index === index);
          if (!scene || sceneRevision(scene) !== c.revision) {
            throw Object.assign(new Error(diagnostic(`第 ${index} 场的版本已变化，请刷新后重新选择记录。`, `Scene ${index} changed. Refresh and select the record again.`)), { status: 409 });
          }
          if (c.kind === 'fact') return c.op === 'remove' ? removeFact(state, c) : putBackFact(state, c);
          if (c.op === 'remove') return removeHook(state, c);
          const put = putBackHook(state, c);
          id = put.id;
          return put.state;
        });
        return send(res, 200, { ok: true, ...(id ? { id } : {}) });
      }

      if (url.pathname === '/api/style/suggest') {
        if (busy) return send(res, 409, { error: diagnostic(`正在处理：${busy.zh}`, `Busy — ${busy.en}`) });
        const pair = z.object({
          previousEdit: z.string().trim().min(1).max(LIMITS.previousEdit),
          preferred: z.string().trim().min(1).max(LIMITS.preferred),
        }).safeParse(body);
        if (!pair.success || pair.data.previousEdit === pair.data.preferred) return send(res, 400, {
          error: diagnostic('请选择两段有区别的文字，每段最多 1200 字。', 'Choose two different passages, at most 1,200 characters each.') });
        busy = { zh: '提炼写法', en: 'Suggesting a style note' };
        try {
          const { previousEdit, preferred } = pair.data;
          const suggestion = await previewRequest(res, async () => suggestStyle(book, await opts.makeLlm(), previousEdit, preferred));
          return send(res, 200, { suggestion });
        } finally {
          busy = null;
        }
      }

      if (url.pathname === '/api/draft/assist') {
        if (busy) return send(res, 409, { error: diagnostic(`正在处理：${busy.zh}`, `Busy — ${busy.en}`) });
        const parsed = z.object({
          mode: z.enum(['polish', 'expand']), draft: z.string().max(LIMITS.draft).refine(s => !!s.trim()),
          note: z.string().trim().max(LIMITS.note).default(''), language: LanguageSchema.optional(),
        }).safeParse(body);
        if (!parsed.success) return send(res, 400, { error: diagnostic(
          `请填写草稿或框架，最多 ${LIMITS.draft} 字。要求最多 ${LIMITS.note} 字。`,
          `Enter a draft or outline of up to ${LIMITS.draft} characters and a request of up to ${LIMITS.note} characters.`) });
        const { draft, mode, note, language: expected } = parsed.data;
        busy = mode === 'polish' ? { zh: '试润色', en: 'Previewing polish' } : { zh: '试扩写', en: 'Previewing expansion' };
        const streaming = req.headers.accept?.includes('application/x-ndjson');
        const write = (e: object) => { if (!res.destroyed) res.write(JSON.stringify(wire(e)) + '\n'); };
        try {
          if (expected && ((await book.config()).language ?? 'zh') !== expected) return send(res, 409, {
            error: diagnostic('书稿语言已改变，请刷新后再继续。', 'Book language changed. Refresh before continuing.') });
          const llm = await opts.makeLlm();
          if (streaming) startStream(res);
          const result = await previewRequest(res, () => previewAssist(book, llm, { mode, draft }, note, e => {
            if (streaming && e.type === 'delta') write(e);
          }));
          const before = draft.split(/\r?\n/).filter(s => s.trim());
          const after = result.text.split(/\r?\n/).filter(s => s.trim());
          const rowHints = mode === 'polish' && before.length === after.length
            ? before.map((line, i) => editHints(line, after[i]!).filter(h => h !== 'unchanged')) : [];
          const proposal = { type: 'proposal', ...result, rowHints, diff: diffText(draft, result.text) };
          if (!streaming) return send(res, 200, proposal);
          write(proposal);
        } catch (e) {
          if (!res.headersSent) throw e;
          write({ type: 'error', message: errorText(e) });
        } finally {
          busy = null;
          if (streaming && res.headersSent && !res.writableEnded) res.end();
        }
        return;
      }

      if (url.pathname === '/api/draft/preview') {
        if (busy) return send(res, 409, { error: diagnostic(`正在处理：${busy.zh}`, `Busy — ${busy.en}`) });
        const preview = z.object({
          draft: z.string().max(LIMITS.draft), note: z.string().trim().min(1).max(LIMITS.note),
          from: z.int().nonnegative(), to: z.int().nonnegative(), feedback: FeedbackSchema, careful: z.boolean().optional(),
        }).safeParse(body);
        if (!preview.success) return send(res, 400, { error: diagnostic(
          `请填写修改要求。原稿最多 ${LIMITS.draft} 字，要求最多 ${LIMITS.note} 字。`,
          `Enter an edit request. Limit the draft to ${LIMITS.draft} characters and the request to ${LIMITS.note}.`) });
        const { draft, note, from, to } = preview.data;
        busy = { zh: '试改草稿', en: 'Previewing a draft edit' };
        try {
          const language = (await book.config()).language ?? 'zh';
          const result = await previewRequest(res, () =>
            previewEdit(book, opts.makeLlm, draft, from, to, note, language, undefined, preview.data.feedback, preview.data.careful));
          return send(res, 200, result);
        } finally {
          busy = null;
        }
      }

      if (url.pathname === '/api/act') {
        const history = threadSchema.optional().safeParse(body.discussion);
        if (!history.success) return send(res, 400, { error: diagnostic('讨论记录格式有误，请重新开始讨论。', 'Invalid conversation. Start a new discussion.') });
        const parsed = parseInput(String(body.input ?? ''), history.data);
        if (parsed.type === 'error') return send(res, 400, { error: parsed.message });
        // 辅助创作：作者写的那一场在请求的 draft 里，命令后面的字是这一次的要求
        if (parsed.type === 'assist' && typeof body.draft !== 'string') {
          return send(res, 400, { error: diagnostic('润色、扩写和原样收下要用对话框下面的“我来写这一场”：把你写的文字贴在那里。', 'Paste your draft in the draft editor before polishing, expanding or keeping it.') });
        }
        const action = parsed.type === 'assist' ? withDraft(parsed, String(body.draft)) : parsed;
        if ('excerpt' in body) {
          if (action.type !== 'discuss' || typeof body.excerpt !== 'string' || !body.excerpt.trim()
            || body.excerpt.length > LIMITS.excerpt || /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(body.excerpt)) {
            return send(res, 400, { error: diagnostic(
              `仅讨论时可引用草稿，请选择 1 至 ${LIMITS.excerpt} 字的完整片段。`,
              `Only discussions accept excerpts. Select a complete passage up to ${LIMITS.excerpt} characters.`) });
          }
          action.excerpt = body.excerpt;
        }
        if ('expectedScene' in body) {
          const target = SceneTargetSchema.safeParse(body.expectedScene);
          if (!target.success || (action.type !== 'undo' && action.type !== 'rewrite')) {
            return send(res, 400, { error: diagnostic('场次操作需要场号和版本。', 'Specify a scene and revision.') });
          }
          action.expectedScene = target.data;
        }
        if (busy) return send(res, 409, { error: diagnostic(`正在处理：${busy.zh}`, `Busy — ${busy.en}`) });
        // 标签里带着方向、重点或问题的原文，页面把它放在顶栏里：截短了用，完整的还在 action 里
        busy = { zh: clip(describeAction(action), BUSY_LABEL_MAX), en: clip(englishAction(action), BUSY_LABEL_MAX) };
        if (body.language !== undefined) {
          try {
            if ((await book.config()).language !== body.language) {
              busy = null;
              return send(res, 409, { error: diagnostic('书稿语言已改变，请刷新后再继续。', 'Book language changed. Refresh before continuing.') });
            }
          } catch (error) { busy = null; throw error; }
        }
        startStream(res);
        const write = (e: object) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(wire(e)) + '\n'); };
        write({ type: 'action', action: action.type === 'discuss' ? { type: action.type, request: action.request } : action, label: busy[language] });
        try {
          if (action.type === 'assist' && action.mode === 'keep' && countChars(action.draft)) {
            const file = await saveOriginal(book.dir, action.draft, 'keep').catch(() => { throw new Error(backupFailure()); });
            busy = { zh: '原稿已备份，正在整理记忆', en: 'Original saved, checking story records' };
            write({ type: 'original', file });
          }
          const run = () => runAction(book, opts.makeLlm, action, write);
          if (action.type === 'discuss' || action.type === 'ask') await previewRequest(res, run);
          else await run();
          write({ type: 'done' });
        } catch (e) {
          write({ type: 'error', message: errorText(e) });
        } finally {
          busy = null;
          res.end();
        }
        return;
      }
      return send(res, 404, { error: diagnostic('没有这个地址', 'Unknown address.') });
    }
  });
}

/** 启动服务，返回实际的地址（port 传 0 时由系统分配）。 */
export async function serve(book: Book, opts: ServeOptions & { port: number }): Promise<{ server: Server; url: string }> {
  const server = createBookServer(book, opts);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : opts.port;
  return { server, url: `http://127.0.0.1:${port}/` };
}
