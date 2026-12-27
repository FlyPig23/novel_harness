/** 审查后补的回归测试（存储、撤回、会话命令）共用的小工具：假模型、临时的书、接住写到 stderr 的话。 */
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { vi } from 'vitest';
import { Book, type State } from '../../src/book.js';
import { Llm } from '../../src/llm.js';

/** 按顺序回答的假模型；对象会先转成 JSON */
export function fake(...responses: (string | object)[]): Llm {
  const provider = fauxProvider();
  const models = createModels();
  models.setProvider(provider.provider);
  provider.setResponses(responses.map((r) => fauxAssistantMessage(typeof r === 'string' ? r : JSON.stringify(r))));
  return new Llm(models, provider.getModel(), true);
}

const made: string[] = [];

/** 建一个临时文件夹，测试结束时由 cleanup 删掉 */
export async function tempDir(prefix = 'nh-audit-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

export async function cleanup(): Promise<void> {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
}

export const sceneBody = (i: number) => `第${i}场的正文：雨停了，林晚把第${i}封信折好。`;

/** 不调用模型，直接提交 n 场的书：每场一条事实、一条悬念，都有撤回记录 */
export async function bookWith(n: number, dir?: string): Promise<Book> {
  const book = await Book.create(dir ?? join(await tempDir(), 'book'), '审查用的书', { sceneChars: 500, consistencyCheck: false, maxRetries: 0 });
  let state: State = await book.state();
  for (let i = 1; i <= n; i++) {
    state = {
      ...state,
      scenes: [...state.scenes, { index: i, source: 'generated', chars: sceneBody(i).length, summary: `第 ${i} 场的概括。`, createdAt: `2026-12-0${i}T00:00:00Z`, revision: `rev-${i}` }],
      facts: [...state.facts, { text: `林晚折好了第${i}封信`, scene: i, evidence: `林晚把第${i}封信折好` }],
      hooks: [...state.hooks, { id: `H${i}`, text: `第${i}封信是谁写的`, status: 'open', opened: i, evidence: `第${i}封信` }],
      nextHookId: i + 1,
    };
    await book.commit(sceneBody(i), state);
  }
  return book;
}

export const listing = (dir: string) => readdir(dir).then((names) => names.sort(), () => [] as string[]);

/** 接住这段时间里写到 stderr 的话（恢复时给作者的说明），不让它混进测试输出 */
export function captureStderr(): { text: () => string; restore: () => void } {
  const lines: string[] = [];
  const spy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  });
  return { text: () => lines.join(''), restore: () => spy.mockRestore() };
}
