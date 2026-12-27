/**
 * 审查后补的回归测试（test/audit-text.test.ts、test/audit-manuscript.test.ts）共用的假模型和小工具。
 * 不连任何服务：用的是 pi-ai 自带的 faux provider。
 */
import { createModels, fauxAssistantMessage, fauxProvider, type FauxResponseFactory } from '@earendil-works/pi-ai';
import { sceneRevision, type SceneMeta } from '../../src/book.js';
import { Llm } from '../../src/llm.js';

/** 按顺序给回答的假模型 */
export function fake(...responses: (string | object)[]): Llm {
  const provider = fauxProvider();
  const models = createModels();
  models.setProvider(provider.provider);
  provider.setResponses(responses.map((r) => fauxAssistantMessage(typeof r === 'string' ? r : JSON.stringify(r))));
  return new Llm(models, provider.getModel(), true);
}

/**
 * 看提示词作答的假模型：respond 收到这一次调用的提示词，返回文字，或者要按 JSON 输出的对象。
 * 用在“模型在提示词里看得到某一条才答得出来”的测试上：按顺序给回答的假模型不看提示词，测不出少给了什么。
 */
export function scripted(respond: (prompt: string) => string | object, calls = 400): Llm {
  const provider = fauxProvider();
  const models = createModels();
  models.setProvider(provider.provider);
  const step: FauxResponseFactory = (context) => {
    const content = context.messages.at(-1)?.content;
    const prompt = typeof content === 'string' ? content : (content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join('');
    const r = respond(prompt);
    return fauxAssistantMessage(typeof r === 'string' ? r : JSON.stringify(r));
  };
  provider.setResponses(Array.from({ length: calls }, () => step));
  return new Llm(models, provider.getModel(), true);
}

export const target = (s: SceneMeta) => ({ index: s.index, revision: sceneRevision(s) });

/** 提示词里的一段：从“【名称】”的下一行到下一段之前；没有这一段返回空串 */
export function section(prompt: string, name: string): string {
  const at = prompt.indexOf(`【${name}】\n`);
  if (at < 0) return '';
  const rest = prompt.slice(at + name.length + 3);
  const end = rest.search(/\n\n(?:【|要求：)/);
  return end < 0 ? rest : rest.slice(0, end);
}

/** 有没有半个字：高位代理项后面不是低位代理项，或者低位代理项前面不是高位代理项 */
export const loneSurrogate = (s: string): boolean => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

/**
 * 跑几遍取最快的一遍，返回毫秒数。测“不按平方变慢”用：别的测试文件、别的程序同时在跑时单独一遍会被拖慢，
 * 最快的一遍还超时才说明是算法慢。
 * 每一遍取“墙上时间”和“这个进程用掉的 CPU 时间”里小的那个：机器很忙时墙上时间能慢上十倍，CPU 时间只算真正在算的那部分；
 * 两个数都不会小于这段代码自己要算的时间，所以取小的不会把慢的算法放过去。
 */
export function fastest(run: () => unknown, rounds = 5): number {
  let best = Infinity;
  for (let i = 0; i < rounds; i++) {
    const cpu = process.cpuUsage();
    const start = performance.now();
    run();
    const wall = performance.now() - start;
    const used = process.cpuUsage(cpu);
    best = Math.min(best, wall, (used.user + used.system) / 1000);
  }
  return best;
}
