/**
 * 本地网页：一个只监听 127.0.0.1 的 HTTP 服务，页面在 web/index.html。
 * 每条输入经 parseInput 变成一个固定动作，由 runAction 执行，进度按行写成 JSON 流给页面。
 * 同一时间只执行一个动作；页面断开不会中断正在写的一场，写完照常保存。
 */
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { sceneRevision, SceneTargetSchema, type Book } from './book.js';
import { LIMITS } from './context.js';
import { readGenreCheck, genreUsed } from './genre-check.js';
import type { Llm } from './llm.js';
import { LORE_TEXT_MAX, parseLore } from './lore.js';
import { editParagraph, removeScene, truncateScenes } from './manuscript.js';
import { searchManuscript } from './manuscript-search.js';
import { putBackFact, putBackHook, removeFact, removeHook } from './removed.js';
import { describeAction, parseInput, runAction, withDraft } from './session.js';
import { countChars, diffText } from './text.js';

const PAGE = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'index.html');
const MAX_BODY = 64 * 1024;
// 段落编辑会同时提交原段和新段，词条编辑会提交整份文档。
const MAX_TEXT_BODY = 4 * 1024 * 1024;
const ParagraphSchema = z.object({
  start: z.number().int().nonnegative(), end: z.number().int().positive(),
  original: z.string().min(1), replacement: z.string(),
});

/** 场次前移、重写后，编号和文字都可能相同，必须同时确认页面看到的来源场版本。 */
const RecordSchema = z.discriminatedUnion('kind', [
  z.object({ op: z.enum(['remove', 'putBack']), kind: z.literal('fact'), scene: z.number().int(), text: z.string().min(1), revision: z.string().min(1) }),
  z.object({ op: z.enum(['remove', 'putBack']), kind: z.literal('hook'), id: z.string().min(1), opened: z.number().int(), text: z.string().min(1),
    evidence: z.string().nullable().optional(), revision: z.string().min(1) }),
]);

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function startStream(res: ServerResponse) {
  res.writeHead(200, {
    'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
  });
}

async function readJson(req: IncomingMessage, limit: number): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw Object.assign(new Error('请求太大'), { status: 413 });
    chunks.push(c as Buffer);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw Object.assign(new Error('请求需要有效的 JSON'), { status: 400 });
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw Object.assign(new Error('请求格式不对'), { status: 400 });
  return data as Record<string, unknown>;
}

/** 页面需要的全部状态：书的配置、控制文档、人物、悬念、事实、各场。 */
async function bookInfo(book: Book, busy: string | null, bookId: string) {
  const cfg = await book.config();
  const state = await book.state();
  return {
    bookId,
    title: cfg.title,
    model: cfg.model,
    sceneChars: cfg.sceneChars,
    consistencyCheck: cfg.consistencyCheck,
    intent: await book.controlDoc('intent'),
    genre: await book.controlDoc('genre'),
    focus: await book.controlDoc('focus'),
    relations: await book.controlDoc('relations'),
    lore: await book.controlDoc('lore'),
    /** 保存下来的词条解析成了哪几条、哪些地方没用上 */
    loreInfo: parseLore(await book.controlDoc('lore')),
    /** 关掉人物关系时，写作不记也不用 */
    relationsOn: cfg.relations,
    /** 最近一次题材检查的结果；没查过是 null */
    genreCheck: await readGenreCheck(book, state),
    /** 检查时实际用的题材约定（genre.md 超过上限时只用前面一截）：页面拿它判断查完以后改没改过 */
    genreUsed: genreUsed(await book.controlDoc('genre')),
    /** 写作时每份控制文档最多用多少字，超出的部分会被截掉 */
    limits: {
      intent: LIMITS.intent, genre: LIMITS.genre, focus: LIMITS.focus, relations: LIMITS.relations, direction: LIMITS.direction,
      /** 辅助创作：作者交来的一场或框架最多多少字 */
      draft: LIMITS.draft,
      /** 一次调用里词条合计最多放多少字、一条词条的写法最多用多少字 */
      lore: LIMITS.lore, loreText: LORE_TEXT_MAX,
    },
    totalChars: state.scenes.reduce((n, s) => n + s.chars, 0),
    orphans: await book.orphanScenes(state),
    busy,
    state,
  };
}

export interface ServeOptions { makeLlm: () => Promise<Llm> }

export function createBookServer(book: Book, opts: ServeOptions): Server {
  let busy: string | null = null;
  const bookId = createHash('sha256').update(realpathSync(book.dir)).digest('hex');

  return createServer(async (req, res) => {
    try {
      // 只接受用本机地址访问：挡住借别的域名指向 127.0.0.1 的请求
      const host = req.headers.host ?? '';
      if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host)) return send(res, 403, { error: '只接受本机访问' });
      const url = new URL(req.url ?? '/', `http://${host}`);

      if (req.method === 'GET') {
        if (url.pathname === '/') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          return res.end(await readFile(PAGE));
        }
        if (url.pathname === '/api/book') return send(res, 200, await book.readConsistent(() => bookInfo(book, busy, bookId)));
        if (url.pathname === '/api/scenes/search') {
          const query = url.searchParams.get('q') ?? '';
          return send(res, 200, await searchManuscript(book, query));
        }
        const m = url.pathname.match(/^\/api\/scenes\/(\d+)$/);
        if (m) {
          const index = Number(m[1]);
          const scene = await book.readConsistent(async () => {
            const { scenes } = await book.state();
            const meta = scenes.find((s) => s.index === index);
            if (!meta) return null;
            const rawText = await book.sceneText(index);
            const last = scenes.at(-1)!;
            // 照作者原稿润色、扩写出来的一场：把原稿一起给页面，可以对照着看
            const draft = meta.assist ? await book.readDraft(meta.assist.draft).catch(() => undefined) : undefined;
            return { index, text: rawText.trim(), rawText, chars: countChars(rawText), meta,
              // 正文文件结尾有一个换行。其他空白（含作者改段时的缩进和空行）也参与对照。
              ...(draft !== undefined ? { draft, diff: diffText(draft, rawText.replace(/\r?\n$/, '')) } : {}),
              last: { index: last.index, revision: sceneRevision(last) } };
          });
          return scene ? send(res, 200, scene) : send(res, 404, { error: `没有第 ${index} 场` });
        }
        return send(res, 404, { error: '没有这个地址' });
      }

      if (req.method !== 'POST') return send(res, 405, { error: '不支持这个请求方法' });
      // 跨站防护：别的网站在浏览器里发 JSON 要先发预检请求，这里不响应预检；有 Origin 的必须是本页
      if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: '只接受 JSON' });
      const origin = req.headers.origin;
      if (origin && origin !== `http://${host}`) return send(res, 403, { error: '只接受本页发来的请求' });
      const manuscriptRoute = url.pathname.match(/^\/api\/scenes\/(\d+)\/(paragraph|remove|truncate)$/);
      // 辅助创作时 /api/act 里带着作者写的一整场
      const textBody = manuscriptRoute?.[2] === 'paragraph' || url.pathname === '/api/doc' || url.pathname === '/api/act';
      const body = await readJson(req, textBody ? MAX_TEXT_BODY : MAX_BODY);

      if (manuscriptRoute) {
        if (busy) return send(res, 409, { error: `正在处理：${busy}` });
        const target = SceneTargetSchema.safeParse({ index: Number(manuscriptRoute[1]), revision: body.revision });
        if (!target.success) return send(res, 400, { error: '需要有效的场号和版本，请重新打开这一场。' });
        const operation = manuscriptRoute[2];
        const streaming = req.headers.accept?.includes('application/x-ndjson');
        let heartbeat: NodeJS.Timeout | undefined;
        const progress = (index: number, lastIndex: number) => {
          busy = `正在整理第 ${index} 场的资料（至第 ${lastIndex} 场）`;
          if (!streaming || res.destroyed) return;
          if (!res.headersSent) {
            startStream(res);
            heartbeat = setInterval(() => { if (!res.destroyed) res.write('\n'); }, 20_000);
          }
          res.write(JSON.stringify({ progress: busy }) + '\n');
        };
        try {
          if (operation === 'paragraph') {
            const change = ParagraphSchema.safeParse(body);
            if (!change.success) return send(res, 400, { error: '需要段落的位置、原文和修改后的文字。' });
            busy = `修改第 ${target.data.index} 场的段落`;
            await editParagraph(book, opts.makeLlm, target.data, change.data, progress);
          } else {
            const last = SceneTargetSchema.safeParse(body.expectedLast);
            if (!last.success) return send(res, 400, { error: '需要确认书末的位置和版本，请重新打开这一场。' });
            if (operation === 'remove') {
              busy = `删除第 ${target.data.index} 场`;
              await removeScene(book, opts.makeLlm, target.data, last.data, progress);
            } else {
              busy = `删除第 ${target.data.index} 场到书末`;
              await truncateScenes(book, opts.makeLlm, target.data, last.data, progress);
            }
          }
          if (!res.headersSent) return send(res, 200, { ok: true });
          res.end(JSON.stringify({ ok: true }) + '\n');
        } catch (e) {
          if (!res.headersSent) throw e;
          res.end(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }) + '\n');
        } finally {
          clearInterval(heartbeat);
          busy = null;
        }
        return;
      }

      if (url.pathname === '/api/doc') {
        if (busy) return send(res, 409, { error: `正在处理“${busy}”，处理完再保存` });
        const which = body.which;
        if (which !== 'intent' && which !== 'genre' && which !== 'focus' && which !== 'relations' && which !== 'lore') return send(res, 400, { error: 'which 只能是 intent、genre、focus、relations 或 lore' });
        await book.setControlDoc(which, String(body.text ?? ''));
        return send(res, 200, { ok: true });
      }

      if (url.pathname === '/api/removed') {
        if (busy) return send(res, 409, { error: `正在处理“${busy}”，处理完再改` });
        const change = RecordSchema.safeParse(body);
        if (!change.success) return send(res, 400, { error: '缺少有效的操作、条目或来源场版本。请刷新页面，再选择要修改的记录。' });
        const c = change.data;
        // 悬念放回去时编号可能要换（原来的号被别的悬念用了），告诉页面现在是几号
        let id: string | undefined;
        await book.updateState((state) => {
          const index = c.kind === 'fact' ? c.scene : c.opened;
          const scene = state.scenes.find((s) => s.index === index);
          if (!scene || sceneRevision(scene) !== c.revision) {
            throw Object.assign(new Error(`第 ${index} 场的版本已变化，请刷新后重新选择记录。`), { status: 409 });
          }
          if (c.kind === 'fact') return c.op === 'remove' ? removeFact(state, c) : putBackFact(state, c);
          if (c.op === 'remove') return removeHook(state, c);
          const put = putBackHook(state, c);
          id = put.id;
          return put.state;
        });
        return send(res, 200, { ok: true, ...(id ? { id } : {}) });
      }

      if (url.pathname === '/api/act') {
        if (body.bookId !== undefined && body.bookId !== bookId) {
          return send(res, 409, { error: '这个地址已打开另一本书。草稿还在，请回到原书提交。' });
        }
        const parsed = parseInput(String(body.input ?? ''));
        if (parsed.type === 'error') return send(res, 400, { error: parsed.message });
        // 辅助创作：作者写的那一场在请求的 draft 里，命令后面的字是这一次的要求
        if (parsed.type === 'assist' && typeof body.draft !== 'string') {
          return send(res, 400, { error: '润色、扩写和原样收下要用对话框下面的“我来写这一场”：把你写的文字贴在那里。' });
        }
        const action = parsed.type === 'assist' ? withDraft(parsed, String(body.draft)) : parsed;
        if ('expectedScene' in body) {
          const target = SceneTargetSchema.safeParse(body.expectedScene);
          if (!target.success || (action.type !== 'undo' && action.type !== 'rewrite')) {
            return send(res, 400, { error: '场次操作需要场号和版本。' });
          }
          action.expectedScene = target.data;
        }
        if (busy) return send(res, 409, { error: `正在处理：${busy}` });
        busy = describeAction(action);
        startStream(res);
        const write = (e: object) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(e) + '\n'); };
        write({ type: 'action', action, label: busy });
        try {
          await runAction(book, opts.makeLlm, action, write);
          write({ type: 'done' });
        } catch (e) {
          write({ type: 'error', message: e instanceof Error ? e.message : String(e) });
        } finally {
          busy = null;
          res.end();
        }
        return;
      }
      return send(res, 404, { error: '没有这个地址' });
    } catch (e) {
      const status = (e as { status?: number }).status ?? 500;
      if (!res.headersSent) send(res, status, { error: e instanceof Error ? e.message : String(e) });
      else res.end();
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
