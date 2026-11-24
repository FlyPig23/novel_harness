/** 模型层：通过 pi-ai 调用本地或远程的 OpenAI 兼容服务。只负责“发一次请求、拿回文字或 JSON”。 */
import { createModels, createProvider, type Model } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { z } from 'zod';
import type { Config } from './book.js';
import { stripFences } from './text.js';

export type Models = ReturnType<typeof createModels>;

export interface CallOptions {
  step: string;
  prompt: string;
  system?: string;
  /** 用 JSON Schema 约束输出格式（Ollama 会在解码时强制执行） */
  json?: { name: string; schema: object };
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

export class Llm {
  /** 本次运行里所有调用的记录，由流水线写进 runs/ */
  readonly calls: CallRecord[] = [];

  constructor(
    private readonly models: Models,
    private readonly model: Model<any>,
    private readonly disableThinking: boolean,
  ) {}

  /** 按书的配置连到 OpenAI 兼容服务（默认是本机 Ollama）。 */
  static fromConfig(cfg: Config): Llm {
    const apiKey = cfg.apiKeyEnv ? process.env[cfg.apiKeyEnv] : 'local';
    if (!apiKey) throw new LlmError(`环境变量 ${cfg.apiKeyEnv} 没有设置`);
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
    return new Llm(models, models.getModel('novel', cfg.model)!, cfg.disableThinking);
  }

  async call(o: CallOptions): Promise<CallRecord> {
    const t0 = performance.now();
    let first: number | null = null;
    let text = '';
    const stream = this.models.stream(
      this.model,
      {
        ...(o.system ? { systemPrompt: o.system } : {}),
        messages: [{ role: 'user', content: o.prompt, timestamp: Date.now() }],
      },
      {
        ...(o.maxTokens ? { maxTokens: o.maxTokens } : {}),
        ...(o.temperature !== undefined ? { temperature: o.temperature } : {}),
        onPayload: (p: any) => ({
          ...p,
          ...(this.disableThinking ? { reasoning_effort: 'none' } : {}),
          ...(o.json
            ? { response_format: { type: 'json_schema', json_schema: { name: o.json.name, strict: true, schema: o.json.schema } } }
            : {}),
        }),
      },
    );
    for await (const e of stream) {
      if (e.type === 'text_delta') {
        first ??= performance.now() - t0;
        text += e.delta;
        o.onDelta?.(e.delta);
      }
    }
    const r = await stream.result();
    if (r.stopReason === 'error' || r.stopReason === 'aborted') {
      const msg = r.errorMessage ?? r.stopReason;
      throw new LlmError(/ECONNREFUSED|fetch failed|Connection error/i.test(msg)
        ? `连不上模型服务（${this.model.baseUrl}），本机 Ollama 先运行：agent-ollama start`
        : `${o.step} 调用失败：${msg}`);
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

  /** 要一个符合 schema 的 JSON：解码时约束格式，拿回来再用 zod 校验，失败就带着错误原因重试。 */
  async json<T>(o: CallOptions, schema: z.ZodType<T>, retries = 2): Promise<T> {
    const jsonSchema = z.toJSONSchema(schema) as object;
    let note = '';
    for (let i = 0; i <= retries; i++) {
      const r = await this.call({ ...o, step: i ? `${o.step}-retry${i}` : o.step, prompt: o.prompt + note, json: { name: o.step, schema: jsonSchema } });
      try {
        return schema.parse(JSON.parse(stripFences(r.output)));
      } catch (e) {
        note = `\n\n（上一次的输出不符合要求：${String(e).slice(0, 200)}。请严格按 JSON 格式重新输出。）`;
      }
    }
    throw new LlmError(`${o.step}：连续 ${retries + 1} 次都没有得到合法的 JSON`);
  }
}
