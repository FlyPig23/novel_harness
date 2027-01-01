/** 模型层：通过 pi-ai 调用本地或远程的 OpenAI 兼容服务。只负责“发一次请求、拿回文字或 JSON”。 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { diagnostic } from './diagnostics.js';
import { createModels, createProvider, type AssistantMessage, type Model } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { z } from 'zod';
import type { Config } from './book.js';
import { patientFetch } from './patient-fetch.js';
import { stripFences } from './text.js';

export type Models = ReturnType<typeof createModels>;

// A preview may also invoke an auxiliary model. Keep cancellation scoped to
// this request, even if the provider is shared with another book or editor.
const modelSignal = new AsyncLocalStorage<AbortSignal>();
export function withModelSignal<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  return modelSignal.run(signal, work);
}

export interface CallOptions {
  step: string;
  prompt: string;
  system?: string;
  /** 用 JSON Schema 约束输出格式（Ollama 会在解码时强制执行） */
  json?: { name: string; schema: object };
  /** One explicitly requested, slower line edit. Does not change book defaults. */
  reasoningEffort?: 'low';
  maxTokens?: number;
  temperature?: number;
  onDelta?: (delta: string) => void;
}

export interface CallRecord {
  step: string;
  prompt: string;
  output: string;
  stopReason: string;
  inputTokens: number;
  /** 命中服务端缓存、没有重新计算的输入 token */
  cachedTokens: number;
  outputTokens: number;
  ms: number;
  firstTokenMs: number | null;
}

export class LlmError extends Error {}
/** 已收到回复，但解析或字段校验失败。与服务不可用、超时和取消分开处理。 */
export class InvalidModelReply extends LlmError {}

/** 发出请求后等第一个字最多多少秒。book.json 里没写 firstTokenTimeoutSec 时用它 */
export const DEFAULT_FIRST_TOKEN_TIMEOUT_SEC = 1200;
/** 开始出字以后，两段之间最多停多少秒。book.json 里没写 idleTimeoutSec 时用它 */
export const DEFAULT_IDLE_TIMEOUT_SEC = 300;
/** 允许本机以外的模型服务，要在这个环境变量里列出来（见 checkEndpoint） */
const ALLOW_REMOTE_ENV = 'NH_ALLOW_REMOTE';

/** 连接错误和 408、409、429、5xx 这类重试一次多半就好的错误，交给 pi-ai 退避重试的次数 */
const MAX_RETRIES = 2;
/** setTimeout 最多只能等这么久，再大会变成 1 毫秒后就触发 */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** 等多久、请求怎么发。都不传就是默认的上限加 Node 内置的 fetch */
export interface TransportOptions {
  /** 发出请求后等第一个字最多多少毫秒 */
  firstTokenTimeoutMs?: number;
  /** 开始出字以后，两段之间最多停多少毫秒 */
  idleTimeoutMs?: number;
  /** 交给 pi-ai 发请求用的 fetch；不传就用 Node 内置的 */
  fetch?: typeof fetch;
}

/** 0、负数、NaN 当作没配；太大的压到 setTimeout 能表示的范围里 */
const timerMs = (ms: number | undefined, fallbackSec: number): number =>
  typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? Math.min(Math.max(1, Math.round(ms)), MAX_TIMER_MS) : fallbackSec * 1000;

const seconds = (ms: number): number => Number((ms / 1000).toFixed(3));

/**
 * Node 内置的 fetch，只是不跟随重定向（和 patientFetch 一样，3xx 原样交回去，这次调用算失败）。
 * NH_ALLOW_REMOTE 是按 origin 放行的：被允许的地址回一个 307/308，内置 fetch 默认会把同一份请求体（稿子）
 * 再发到 Location 指的地址，那个地址没人允许过，还可以是明文的 http://。
 * 写成调用时才取全局的 fetch，不在这里存一份。
 */
const builtinFetchNoRedirect: typeof fetch = (input, init) => fetch(input, { ...init, redirect: 'manual' });

/** 报错里引用 book.json 的原文：加引号、转义掉控制字符，太长就截断 */
const quote = (value: unknown): string => {
  const s = String(value);
  return JSON.stringify(s.length > 200 ? `${s.slice(0, 200)}…` : s);
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** 正常的域名、IPv4 和方括号里的 IPv6。URL 的解析规则还放行 $、反引号、引号这些，放进提示的命令里会被 shell 执行 */
const PLAIN_HOST = /^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])$/;

/** NH_ALLOW_REMOTE 的内容：逗号或空白隔开的若干项，每项是 <origin> 或 <origin>=<环境变量名>。看不懂的项不算数 */
function allowedRemotes(raw: string | undefined): { origin: string; keyEnv?: string }[] {
  const allowed: { origin: string; keyEnv?: string }[] = [];
  for (const item of (raw ?? '').split(/[\s,]+/)) {
    const eq = item.lastIndexOf('=');
    const keyEnv = eq < 0 ? undefined : item.slice(eq + 1);
    if (!item || (keyEnv !== undefined && !ENV_NAME.test(keyEnv))) continue;
    try {
      const url = new URL(eq < 0 ? item : item.slice(0, eq));
      if (url.protocol === 'http:' || url.protocol === 'https:') allowed.push({ origin: url.origin, ...(keyEnv ? { keyEnv } : {}) });
    } catch { /* 不是地址，跳过 */ }
  }
  return allowed;
}

/**
 * 确认这本书要连的模型服务是作者自己认可的，返回解析好的地址。
 *
 * book.json 跟着书的文件夹走。别人给的书（下载的、克隆的仓库）可以把 baseUrl 指到他自己的服务器，
 * 再把 apiKeyEnv 写成你机器上任何一个环境变量的名字：一运行，稿子和那个变量的值就发出去了。
 * 所以本机以外的地址必须由书文件夹之外的 NH_ALLOW_REMOTE 明确允许，要带密钥的连变量名也得对上；
 * 这一关过了之后，调用方才去读那个环境变量。报错里只写变量的名字，绝不写它的值。
 */
function checkEndpoint(cfg: Pick<Config, 'baseUrl' | 'apiKeyEnv' | 'language'>): URL {
  let url: URL;
  try {
    url = new URL(cfg.baseUrl);
  } catch {
    throw new LlmError(diagnostic(`book.json 里的 baseUrl 不是合法的地址：${quote(cfg.baseUrl)}。要写成 http://127.0.0.1:11434/v1 这样`,
      `Invalid baseUrl ${quote(cfg.baseUrl)} in book.json. Use a URL like http://127.0.0.1:11434/v1.`, cfg.language));
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new LlmError(diagnostic(`book.json 里的 baseUrl 只能是 http:// 或 https:// 开头的地址：${quote(cfg.baseUrl)}`,
      `baseUrl in book.json must start with http:// or https://. Received ${quote(cfg.baseUrl)}.`, cfg.language));
  }
  if (LOOPBACK_HOSTS.has(url.hostname)) return url;

  const keyEnv = cfg.apiKeyEnv || undefined;
  // 下面的提示里有一行让作者照抄的命令，书里来的字符串得先确认不会被 shell 当成别的东西执行
  if (!PLAIN_HOST.test(url.hostname)) throw new LlmError(diagnostic(`book.json 里的 baseUrl 主机名里有不该出现的字符：${quote(cfg.baseUrl)}`,
    `Invalid host name in book.json baseUrl ${quote(cfg.baseUrl)}.`, cfg.language));
  if (keyEnv && !ENV_NAME.test(keyEnv)) throw new LlmError(diagnostic(`book.json 里的 apiKeyEnv 不是环境变量的名字：${quote(keyEnv)}`,
    `apiKeyEnv in book.json must be an environment variable name. Received ${quote(keyEnv)}.`, cfg.language));

  const raw = process.env[ALLOW_REMOTE_ENV];
  const here = allowedRemotes(raw).filter((a) => a.origin === url.origin);
  if (here.length && (!keyEnv || here.some((a) => a.keyEnv === keyEnv))) return url;

  const entry = keyEnv ? `${url.origin}=${keyEnv}` : url.origin;
  // 已经设过的就在原来的基础上加，免得把别的书要用的那几项冲掉
  const how = `export ${ALLOW_REMOTE_ENV}="${raw?.trim() ? `$${ALLOW_REMOTE_ENV},` : ''}${entry}"`;
  if (here.length) {
    throw new LlmError(diagnostic(`这本书的 book.json 要把环境变量 ${keyEnv} 里的密钥发给 ${url.origin}。${ALLOW_REMOTE_ENV} 允许了这个地址，但没有允许把这个变量发给它。确认没问题后，运行前设置：${how}`,
      `${ALLOW_REMOTE_ENV} allows ${url.origin}, but sending the key stored in ${keyEnv} requires separate permission. If you trust this endpoint, run ${how}`, cfg.language));
  }
  throw new LlmError(diagnostic(
    `这本书的 book.json 把模型服务指到了本机以外的地址：${url.origin}${keyEnv ? `（并要用环境变量 ${keyEnv} 里的密钥）` : ''}。`
    + `别人给的书可以借此把你的稿子${keyEnv ? '和密钥' : ''}发到外面，所以需要你自己明确允许。确认这是你要用的服务后，运行前设置：${how}`,
    `This book requests a remote model at ${url.origin}. This would send your manuscript${keyEnv ? ' and the key in ' + keyEnv : ''} to that server. Only if you trust it, run ${how}`, cfg.language,
  ));
}

/**
 * 服务端不按 response_format 约束输出时，模型常在 JSON 前后带一句话（“好的，结果如下：{…}”）。
 * 整段解析不了，就再试一次第一个 { 到最后一个 } 之间的那一段；还是不行，报的仍然是第一次的错。
 *
 * salvage 为 false 时不试第二次：输出被长度上限截断时，正式的 JSON 没有收尾，花括号能配上的只会是
 * 前面说明或思考里顺口举的例子（“没有问题就输出 {"checks": []}”）。把它当答案收下，等于悄悄报了“没有问题”。
 */
function parseJson(output: string, salvage = true): unknown {
  try {
    return JSON.parse(stripFences(output));
  } catch (e) {
    if (!salvage) throw e;
    const from = output.indexOf('{');
    const to = output.lastIndexOf('}');
    if (from < 0 || to < from) throw e;
    try {
      return JSON.parse(output.slice(from, to + 1));
    } catch {
      throw e;
    }
  }
}

export class Llm {
  /** 本次运行里所有调用的记录，由流水线写进 runs/ */
  readonly calls: CallRecord[] = [];
  private readonly firstTokenMs: number;
  private readonly idleMs: number;
  private readonly fetch: typeof fetch | undefined;

  constructor(
    private readonly models: Models,
    private readonly model: Model<any>,
    private readonly disableThinking: boolean,
    transport: TransportOptions = {},
  ) {
    this.firstTokenMs = timerMs(transport.firstTokenTimeoutMs, DEFAULT_FIRST_TOKEN_TIMEOUT_SEC);
    this.idleMs = timerMs(transport.idleTimeoutMs, DEFAULT_IDLE_TIMEOUT_SEC);
    this.fetch = transport.fetch;
  }

  private language: 'zh' | 'en' = 'zh';
  private extractionIdentity?: string;
  /** 不同服务的同名模型也要分开。自定义调用方没有明确标识时不复用。 */
  cacheIdentity(): string | undefined { return this.extractionIdentity; }

  /** 按书的配置连到 OpenAI 兼容服务（默认是本机 Ollama）。 */
  static fromConfig(cfg: Config & { firstTokenTimeoutSec?: number; idleTimeoutSec?: number }): Llm {
    const url = checkEndpoint(cfg);
    const apiKey = cfg.apiKeyEnv ? process.env[cfg.apiKeyEnv] : 'local';
    if (!apiKey) throw new LlmError(diagnostic(`环境变量 ${cfg.apiKeyEnv} 没有设置`,
      `Set the ${cfg.apiKeyEnv} environment variable before connecting to the model.`, cfg.language));
    // 值里有换行之类不能放进请求头的字符（书可以把 apiKeyEnv 指到一个放着 PEM 私钥、多行 JSON 的变量）：
    // 等到发请求时 SDK 才报错，它的原话会把整个值印出来。在这里先拦下，只说变量的名字。首尾的空白发的时候本来就会去掉
    if (/[^\x20-\x7e]/.test(apiKey.trim())) {
      throw new LlmError(diagnostic(`环境变量 ${cfg.apiKeyEnv} 的值不能当密钥用：里面有换行或者不是英文字母、数字、符号的字符`,
        `The key in ${cfg.apiKeyEnv} contains a line break or other characters that cannot be sent in an HTTP header.`, cfg.language));
    }
    const model: Model<'openai-completions'> = {
      id: cfg.model,
      name: cfg.model,
      api: 'openai-completions',
      provider: 'novel',
      baseUrl: cfg.baseUrl,
      reasoning: false,
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 32768,
      maxTokens: 8192,
      compat: { maxTokensField: 'max_tokens', supportsStore: false, supportsUsageInStreaming: true },
    };
    const models = createModels();
    models.setProvider(createProvider({
      id: 'novel',
      name: 'novel',
      baseUrl: cfg.baseUrl,
      auth: { apiKey: { name: 'novel', resolve: async () => ({ auth: { apiKey } }) } },
      models: [model],
      api: openAICompletionsApi(),
    }));
    const llm = new Llm(models, models.getModel('novel', cfg.model)!, cfg.disableThinking, {
      firstTokenTimeoutMs: (cfg.firstTokenTimeoutSec ?? DEFAULT_FIRST_TOKEN_TIMEOUT_SEC) * 1000,
      idleTimeoutMs: (cfg.idleTimeoutSec ?? DEFAULT_IDLE_TIMEOUT_SEC) * 1000,
      // http://（本机或局域网的模型服务）换成自己不设超时的 fetch：Node 内置的 fetch 等响应头、等下一段数据都最多 300 秒，
      // 本机 Ollama 排队、加载模型、读长提示词很容易超过。https:// 的远程服务回得快，又要靠内置 fetch 处理 gzip 和代理，
      // 所以不换，只让它别跟随重定向；代价是那条路上实际能等的时间是“配置的上限”和 300 秒里较小的那个。
      fetch: url.protocol === 'http:' ? patientFetch : builtinFetchNoRedirect,
    });
    llm.language = cfg.language ?? 'zh';
    if (cfg.extractionCache !== false) {
      llm.extractionIdentity = JSON.stringify([cfg.model, cfg.baseUrl, cfg.apiKeyEnv, cfg.disableThinking]);
    }
    return llm;
  }

  async call(o: CallOptions): Promise<CallRecord> {
    const cancellation = modelSignal.getStore();
    cancellation?.throwIfAborted();
    const t0 = performance.now();
    let first: number | null = null;
    let text = '';
    // 自己计时：等第一个字最多 firstTokenMs，之后两段之间最多停 idleMs，到点就用 signal 取消这次请求。
    // 超时必须走 signal、用标志位记下是哪一个：从 fetch 里抛超时会被 SDK 当成连接错误再重试几遍，报错文字也认不出来。
    const ac = new AbortController();
    let timedOut = null as 'firstToken' | 'idle' | null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const giveUpAfter = (ms: number, which: 'firstToken' | 'idle') => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = which;
        ac.abort();
      }, ms);
    };
    giveUpAfter(this.firstTokenMs, 'firstToken');
    let r: AssistantMessage;
    try {
      const stream = this.models.stream(
        this.model,
        {
          ...(o.system ? { systemPrompt: o.system } : {}),
          messages: [{ role: 'user', content: o.prompt, timestamp: Date.now() }],
        },
        {
          ...(o.maxTokens ? { maxTokens: o.maxTokens } : {}),
          ...(o.temperature !== undefined ? { temperature: o.temperature } : {}),
          signal: cancellation ? AbortSignal.any([ac.signal, cancellation]) : ac.signal,
          // SDK 自己等响应头也有上限（默认 10 分钟），要比我们的宽，让上面的计时器先到
          timeoutMs: Math.min(this.firstTokenMs + 60_000, MAX_TIMER_MS),
          // 重试期间等第一个字的计时器照样在走，所以总共等多久仍然不会超过上限；被计时器取消以后不再重试
          maxRetries: MAX_RETRIES,
          ...(this.fetch ? { fetch: this.fetch } : {}),
          onPayload: (p: any) => ({
            ...p,
            ...(o.reasoningEffort ? { reasoning_effort: o.reasoningEffort } : this.disableThinking ? { reasoning_effort: 'none' } : {}),
            ...(o.json
              ? { response_format: { type: 'json_schema', json_schema: { name: o.json.name, strict: true, schema: o.json.schema } } }
              : {}),
          }),
        },
      );
      for await (const e of stream) {
        // 出字（正文或思考）才算数：有的服务一收到请求就回响应头，'start' 之类的事件不代表模型已经开始回答
        if (e.type.endsWith('_delta')) giveUpAfter(this.idleMs, 'idle');
        if (e.type === 'text_delta') {
          first ??= performance.now() - t0;
          text += e.delta;
          o.onDelta?.(e.delta);
        }
      }
      r = await stream.result();
    } finally {
      // 不清掉的话，进程（和测试）要等到计时器到点才退得出去
      clearTimeout(timer);
      // 中途出错退出（比如 onDelta 抛错）时把请求一并取消，别让模型在后台接着写、占着服务；正常结束以后这一下什么都不做
      ac.abort();
    }
    cancellation?.throwIfAborted();
    if (r.stopReason === 'error' || r.stopReason === 'aborted') {
      throw new LlmError(timedOut ? this.timeoutMessage(o.step, timedOut) : this.failureMessage(o.step, r.errorMessage ?? r.stopReason));
    }
    if (!text) text = r.content.filter((c) => c.type === 'text').map((c: any) => c.text).join('');
    const rec: CallRecord = {
      step: o.step,
      prompt: o.prompt,
      output: text,
      stopReason: r.stopReason,
      inputTokens: r.usage?.input ?? 0,
      cachedTokens: r.usage?.cacheRead ?? 0,
      outputTokens: r.usage?.output ?? 0,
      ms: Math.round(performance.now() - t0),
      firstTokenMs: first === null ? null : Math.round(first),
    };
    this.calls.push(rec);
    return rec;
  }

  /** 被自己的计时器取消时的报错 */
  private timeoutMessage(step: string, which: 'firstToken' | 'idle'): string {
    return diagnostic(which === 'firstToken'
      ? `${step} 调用失败：等了 ${seconds(this.firstTokenMs)} 秒，模型服务（${this.model.baseUrl}）还没有开始回答，这次调用已经放弃。`
        + '可能是它在排队、在加载模型，或者提示词很长还没读完。可以再运行一次；想多等一会儿，就把 book.json 里的 firstTokenTimeoutSec 调大（单位是秒）'
      : `${step} 调用失败：模型服务（${this.model.baseUrl}）写到一半停了 ${seconds(this.idleMs)} 秒没有继续输出，这次调用已经放弃。`
        + '可以再运行一次；想多等一会儿，就把 book.json 里的 idleTimeoutSec 调大（单位是秒）',
      `${step} failed. ${this.model.baseUrl} ${which === 'firstToken' ? 'did not start responding within ' + seconds(this.firstTokenMs) : 'stopped sending text for ' + seconds(this.idleMs)} seconds. Retry or increase ${which === 'firstToken' ? 'firstTokenTimeoutSec' : 'idleTimeoutSec'} in book.json.`, this.language);
  }

  /** 调用本身失败时的报错。SDK 和 Node 的原话是给开发者看的英文，常见的几种换成作者看得懂、知道下一步怎么办的话 */
  private failureMessage(step: string, raw: string): string {
    const url = this.model.baseUrl;
    // 走 Node 内置 fetch（https:// 的服务）时，300 秒的上限是 Node 定的，先到的是它
    const builtin = 'https:// 的服务用的是 Node 内置的请求方式，这 300 秒的上限调不了';
    if (raw.includes('UND_ERR_HEADERS_TIMEOUT')) {
      // 这种错会自动重试，报到这里说明几次都一样
      return diagnostic(`${step} 调用失败：模型服务（${url}）过了 300 秒还没有开始回答，自动重试 ${MAX_RETRIES} 次也一样。`
        + `可能是它在排队、在加载模型，或者提示词很长还没读完，可以过一会儿再运行一次。${builtin}`,
        `${step} failed. ${url} did not respond within 300 seconds after ${MAX_RETRIES} retries. Retry later. Node sets this fixed timeout for HTTPS.`, this.language);
    }
    if (raw.includes('UND_ERR_BODY_TIMEOUT')) {
      return diagnostic(`${step} 调用失败：模型服务（${url}）写到一半停了 300 秒没有继续输出，可以再运行一次。${builtin}`,
        `${step} failed. ${url} paused for 300 seconds. Retry the request. Node sets this fixed timeout for HTTPS.`, this.language);
    }
    if (/ECONNREFUSED|fetch failed|Connection error|Request timed out/i.test(raw)) {
      const detail = raw.replace(/^Connection error\.:?\s*/, '');
      return diagnostic(`连不上模型服务（${url}）。本机用 Ollama 的话先确认它在运行：ollama serve${detail ? `（原始报错：${detail}）` : ''}`,
        `Cannot reach the model server at ${url}. For local Ollama, run ollama serve.${detail ? ' Details — ' + detail : ''}`, this.language);
    }
    // 重定向一律不跟（见 builtinFetchNoRedirect 和 patient-fetch.ts）：稿子只发到 book.json 里写的那个地址
    const redirected = /^(30[12378]) status code/.exec(raw);
    if (redirected) {
      return diagnostic(`${step} 调用失败：模型服务（${url}）回的是 ${redirected[1]}，要把请求转到别的地址。程序不跟着转，稿子没有发到别处；把 book.json 里的 baseUrl 改成最终的地址再试`,
        `${step} failed. ${url} returned HTTP ${redirected[1]}. To protect your manuscript the redirect was blocked. Use the final endpoint as baseUrl in book.json.`, this.language);
    }
    return diagnostic(`${step} 调用失败：${raw}`, `${step} failed. ${raw}`, this.language);
  }

  /** 要一个符合 schema 的 JSON：解码时约束格式，拿回来再用 zod 校验，失败就带着错误原因重试。 */
  async json<T>(o: CallOptions, schema: z.ZodType<T>, retries = 2): Promise<T> {
    const jsonSchema = z.toJSONSchema(schema) as object;
    let note = '';
    for (let i = 0; i <= retries; i++) {
      const r = await this.call({ ...o, step: i ? `${o.step}-retry${i}` : o.step, prompt: o.prompt + note, json: { name: o.step, schema: jsonSchema } });
      try {
        return schema.parse(parseJson(r.output, r.stopReason !== 'length'));
      } catch (e) {
        // 写满长度上限被截断的，告诉模型“JSON 语法错了”没有用，它得知道是写得太长
        if (this.language === 'en') {
          note = r.stopReason === 'length'
            ? '\n\nThe last JSON response was cut off. Keep each reason to one sentence and report only the clearest cases.'
            : '\n\nThe last response failed validation. Return only valid JSON matching the schema. ' + String(e).slice(0, 200);
          continue;
        }
        note = r.stopReason === 'length'
          ? '\n\n（上一次写到长度上限被截断，JSON 没有收尾：这次写短一些，每条理由只写一句话，只列最有把握的几条。）'
          : `\n\n（上一次的输出不符合要求：${String(e).slice(0, 200)}。请严格按 JSON 格式重新输出。）`;
      }
    }
    throw new InvalidModelReply(diagnostic(`${o.step}：连续 ${retries + 1} 次都没有得到合法的 JSON`,
      `${o.step} returned invalid JSON after ${retries + 1} attempts.`, this.language));
  }
}
