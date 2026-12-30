/**
 * 一个自己不设任何超时的 fetch，只给 http:// 的模型服务（本机或局域网）用。
 *
 * 为什么不用 Node 内置的 fetch：它（undici）等响应头最多 300 秒、两段数据之间最多停 300 秒，
 * 不加 undici 依赖就调不了。本机 Ollama 要等“排队、加载模型、读完提示词”之后开始出字才回响应头，
 * 提示词一长就会撞上这条线。这里改用 node:http 发请求，等模型等多久完全由调用方的 signal 说了算（见 llm.ts 里的两个计时器）。
 * 唯一的上限在“连上对方”这一步（见 CONNECT_TIMEOUT_MS），那一步和模型快慢无关。
 *
 * 只实现了模型调用用得到的部分，所以 https:// 的远程服务仍然走内置 fetch：
 * - 不跟随重定向，3xx 原样交回去；
 * - 请求里写明 accept-encoding: identity，守规矩的服务不会压缩；硬压了的（gzip、deflate、br）照响应头解开；
 * - 地址只收字符串和 URL，请求体只收字符串和字节；响应里不带 statusText 和 url。
 */
import { diagnostic } from './diagnostics.js';
import { request, type IncomingMessage } from 'node:http';
import { pipeline, type Readable } from 'node:stream';
import { constants, createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

/** 这些状态码的响应不能带正文，给 Response 传了正文会直接抛错 */
const NO_BODY_STATUS = new Set([204, 205, 304]);

/**
 * “连上对方”这一步最多等多久，和 Node 内置 fetch 一样。对方不在线又不回绝时（机器关了、VPN 断了），
 * 系统自己要等一两分钟才放弃，再乘上重试的次数，作者就得干等好几分钟才看到“连不上”。
 */
const CONNECT_TIMEOUT_MS = 10_000;

const abortError = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : new DOMException('This operation was aborted', 'AbortError');

/**
 * 请求里已经说了不要压缩，个别服务或它前面的反向代理照样压。按响应头解开，和 Node 内置的 fetch 一样：
 * 不解的话，压缩过的字节会被当成 SSE 去读，报出来的是 “Stream ended without finish_reason”，看不出原因。
 * 选项也照内置 fetch 的：来一段就吐一段（流式输出不会憋到最后），压缩流没收尾就结束了也不另外报错。
 */
function decoded(res: IncomingMessage): Readable {
  const encoding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
  const zlibSync = { flush: constants.Z_SYNC_FLUSH, finishFlush: constants.Z_SYNC_FLUSH };
  const unzip = encoding === 'gzip' || encoding === 'x-gzip' ? createGunzip(zlibSync)
    : encoding === 'deflate' ? createInflate(zlibSync)
    : encoding === 'br' ? createBrotliDecompress({ flush: constants.BROTLI_OPERATION_FLUSH, finishFlush: constants.BROTLI_OPERATION_FLUSH })
    : undefined;
  if (!unzip) return res;
  // 一头出错或被断开，另一头跟着关；错误由读的一方从流里拿到，这里不用管
  pipeline(res, unzip, () => {});
  return unzip;
}

/**
 * 把响应正文接成 web 的流。读的一方要一段才读一段（背压交给 TCP）；取消时直接断开连接，不等剩下的数据。
 * 服务端中途断开时，Node 给的报错只有一个词 “aborted”，看着像是自己取消的，这里换成说得清的话。
 */
function bodyStream(res: IncomingMessage): ReadableStream<Uint8Array> {
  const chunks = decoded(res)[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await chunks.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      } catch (e) {
        controller.error((e as NodeJS.ErrnoException)?.code === 'ECONNRESET' ? new Error(diagnostic('模型服务中途断开了连接', 'The model server closed the connection mid-response.'), { cause: e }) : e);
      }
    },
    cancel() {
      res.destroy();
    },
  }, { highWaterMark: 0 });
}

export const patientFetch: typeof fetch = async (input, init = {}) => {
  if (typeof input !== 'string' && !(input instanceof URL)) throw new TypeError(diagnostic('patientFetch 的地址只能是字符串或 URL',
    `patientFetch requires a URL or a string.`));
  const url = new URL(input);
  if (url.protocol !== 'http:') throw new TypeError(diagnostic(`patientFetch 只发 http:// 的请求，不能用于 ${url.protocol}//`,
    `patientFetch accepts HTTP only. Received ${url.protocol}//.`));
  const body = init.body ?? undefined;
  if (body !== undefined && typeof body !== 'string' && !(body instanceof Uint8Array)) throw new TypeError(diagnostic('patientFetch 的请求体只能是字符串或字节',
    `patientFetch requires a string or byte array for the request body.`));
  const method = (init.method ?? 'GET').toUpperCase();
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((value, name) => { headers[name] = value; });
  headers['accept-encoding'] ??= 'identity';
  const signal = init.signal ?? undefined;

  return new Promise<Response>((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal));
    const req = request(url, { method, headers });
    let res: IncomingMessage | undefined;
    const onAbort = () => {
      const reason = abortError(signal!);
      reject(reason);
      (res ?? req).destroy(reason);
    };
    const detach = () => signal?.removeEventListener('abort', onAbort);
    signal?.addEventListener('abort', onAbort, { once: true });
    // 连不上、连接被重置之类的错误原样交出去：SDK 会把它包成连接错误，并按 maxRetries 重试
    req.on('error', (e) => { detach(); reject(e); });
    req.on('socket', (socket) => {
      // 连接池里现成的连接不用再连
      if (!socket.connecting) return;
      const timer = setTimeout(() => {
        // 进程卡了一下的话，“连上了”可能已经到了只是还没处理：让它先处理，仍然没连上才算超时
        setImmediate(() => {
          if (socket.connecting) req.destroy(Object.assign(new Error(`connect ETIMEDOUT ${url.host}`), { code: 'ETIMEDOUT' }));
        });
      }, CONNECT_TIMEOUT_MS);
      timer.unref();
      socket.once('connect', () => clearTimeout(timer));
      req.once('close', () => clearTimeout(timer));
    });
    req.on('response', (r) => {
      res = r;
      r.on('close', detach);
      // 正文还没人读的时候连接就断了：读的一方之后会从流里拿到这个错。现在的 Node 在没人监听时不发这个 'error' 事件，
      // 这里接一下是以防万一：没人接的 'error' 会让整个进程退出
      r.on('error', () => {});
      try {
        const status = r.statusCode ?? 0;
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(r.headers)) {
          for (const v of Array.isArray(value) ? value : [value]) {
            // 个别不合规的响应头就不要了，不值得为它丢掉整个回答
            try { if (v !== undefined) responseHeaders.append(name, v); } catch { /* 跳过 */ }
          }
        }
        const noBody = method === 'HEAD' || NO_BODY_STATUS.has(status);
        if (noBody) r.resume();
        resolve(new Response(noBody ? null : bodyStream(r), { status, headers: responseHeaders }));
      } catch (e) {
        // 状态码不在 200～599 之内时 Response 会拒收：当作这次请求失败，别把连接晾在那里
        r.destroy();
        reject(e);
      }
    });
    req.end(body);
  });
};
