/** 连通性自检：流式输出、关闭思考、JSON Schema 约束是否都能用。用法：npm run smoke [-- 模型名] */
import { DEFAULT_CONFIG } from '../src/book.js';
import { Llm } from '../src/llm.js';
import { z } from 'zod';

const model = process.argv[2] ?? DEFAULT_CONFIG.model;
const llm = Llm.fromConfig({ ...DEFAULT_CONFIG, title: 'smoke', model });
const text = await llm.call({ step: 'smoke-text', prompt: '用一句话描写雨夜的灯塔。', maxTokens: 200 });
console.log(`文字：${text.output.trim()}\n  首字 ${text.firstTokenMs} ms，共 ${text.ms} ms，输入 ${text.inputTokens} / 输出 ${text.outputTokens} token`);
const facts = await llm.json(
  { step: 'smoke-json', prompt: '提取人物：林晚收到妹妹林晓失踪前的照片。按 JSON 输出，字段 characters。', maxTokens: 200 },
  z.object({ characters: z.array(z.string()) }),
);
console.log(`JSON：${JSON.stringify(facts)}`);
