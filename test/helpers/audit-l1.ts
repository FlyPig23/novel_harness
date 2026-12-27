/**
 * 本机的假 OpenAI 兼容服务（SSE 流式），给模型调用层的测试用：只监听 127.0.0.1 的随机端口，
 * 每个请求交给测试自己写的处理函数，想多久回响应头、中途停多久、回什么状态码都由它定。
 * 不联网，也不调用真的模型。
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface SeenRequest {
  /** 第几个请求，从 1 开始 */
  n: number;
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  /** 原样的请求体 */
  raw: string;
  /** 请求体按 JSON 解析的结果；不是 JSON 时是 undefined */
  body: any;
  /** 各条消息的文字接在一起 */
  prompt: string;
}

export type Handler = (seen: SeenRequest, res: ServerResponse, req: IncomingMessage) => void;

export interface FakeServer {
  /** 形如 http://127.0.0.1:端口 */
  origin: string;
  /** 给 book.json 的 baseUrl 用：origin 加上 /v1 */
  url: string;
  seen: SeenRequest[];
  /** 服务端看到几个请求的连接已经断开（用来确认取消真的断了连接） */
  closed(): number;
  close(): Promise<void>;
}

/** 一段流式数据：delta 是这一段的内容，finish 不为 null 时表示回答到此结束 */
export const chunk = (delta: object, finish: string | null = null): string => `data: ${JSON.stringify({
  id: 'x', object: 'chat.completion.chunk', created: 0, model: 'fake',
  choices: [{ index: 0, delta, finish_reason: finish }],
})}\n\n`;

/** 只回响应头，正文由测试自己接着写 */
export function sseHead(res: ServerResponse): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  res.flushHeaders();
}

/** 收尾：结束原因、用量、[DONE] */
export function sseEnd(res: ServerResponse, finish: 'stop' | 'length' = 'stop'): void {
  res.write(chunk({}, finish));
  res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'fake', choices: [], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } })}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
}

/** 正常地一口气流式回完一段文字 */
export function sse(res: ServerResponse, text: string, finish: 'stop' | 'length' = 'stop', pieces = 4): void {
  sseHead(res);
  const step = Math.max(1, Math.ceil(text.length / pieces));
  for (let i = 0; i < text.length; i += step) res.write(chunk({ role: 'assistant', content: text.slice(i, i + step) }));
  sseEnd(res, finish);
}

/** 回一个出错的状态码；headers 是额外的响应头（比如告诉对方多久以后再试的 retry-after-ms） */
export function httpError(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify({ message }));
}

export async function fakeServer(handler: Handler): Promise<FakeServer> {
  const seen: SeenRequest[] = [];
  let closed = 0;
  const server = createServer((req, res) => {
    let raw = '';
    res.on('close', () => { closed++; });
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      let body: any;
      try { body = JSON.parse(raw); } catch { /* 不是 JSON 就留空 */ }
      const prompt = (body?.messages ?? []).map((m: any) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
      const s: SeenRequest = { n: seen.length + 1, method: req.method ?? '', path: req.url ?? '', headers: req.headers, raw, body, prompt };
      seen.push(s);
      handler(s, res, req);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    url: `${origin}/v1`,
    seen,
    closed: () => closed,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
