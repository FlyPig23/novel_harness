/**
 * 缓存提取/复核的候选，绝不复用状态。重放时按当下的正文、人物、伏笔、作者删除记录重新裁定。
 * 每场每块每一步只保留最后一个结果。旧缓存缺失、损坏或关闭都回到原流程。
 */
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { ensureInsideBook, writeAtomic, type Book } from './book.js';
import type { CallOptions, Llm } from './llm.js';

export interface ExtractionSlot { index: number; part: number; replay: boolean }
const MAX = 128 * 1024;
const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

async function cachePath(book: Book, slot: ExtractionSlot, step: string) {
  if (!Number.isSafeInteger(slot.index) || !Number.isSafeInteger(slot.part) || !['extract', 'verify-story', 'verify-reason'].includes(step)) return;
  const dir = join(book.dir, '.nh-cache');
  await mkdir(dir, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'EEXIST') throw e; });
  if (!(await lstat(dir)).isDirectory()) return;
  await ensureInsideBook(book.dir, dir);
  return join(dir, [slot.index, slot.part, step, 'json'].join('.'));
}

/** 只用服务标识、请求和 schema 计算摘要，不读取、写入或记录密钥。 */
export async function extractJson<T>(book: Book, llm: Llm, slot: ExtractionSlot | undefined, request: CallOptions, schema: z.ZodType<T>, retries = 2): Promise<T> {
  const identity = llm.cacheIdentity?.();
  if (!slot || !identity) return llm.json(request, schema, retries);
  const file = await cachePath(book, slot, request.step).catch(() => undefined);
  if (!file) return llm.json(request, schema, retries);
  const key = digest(['memory-v1', identity, request, z.toJSONSchema(schema), retries]);
  if (slot.replay) {
    try {
      const stat = await lstat(file);
      if (stat.isFile() && stat.size <= MAX) {
        const entry = JSON.parse(await readFile(file, 'utf8'));
        if (entry.key === key && entry.checksum === digest([key, entry.value])) {
          const result = schema.safeParse(entry.value);
          if (result.success) return result.data;
        }
      }
    } catch { /* 可删除的派生文件。重新提取，不影响原稿。 */ }
  }
  const value = await llm.json(request, schema, retries);
  const data = JSON.stringify({ key, value, checksum: digest([key, value]) });
  if (Buffer.byteLength(data) <= MAX) await writeAtomic(file, data).catch(() => {});
  return value;
}
