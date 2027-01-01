import { readdir } from 'node:fs/promises';
import { Book, DEFAULT_CONFIG, type Language } from './book.js';
import { diagnostic } from './diagnostics.js';

interface StartOptions {
  language: Language;
  title?: string;
  model?: string;
}

/** Local only. Ignore cloud aliases and non-writing models, never download
 * anything, and don't silently choose between unrelated installed models. */
export function writerModel(names: string[]): string | undefined {
  const candidates = [...new Set(names.filter(name => name && !/cloud|embed|rerank|bge-|nomic-|mxbai-|snowflake-|all-minilm|moderation/i.test(name)))];
  const preferred = candidates.find(name => name.replace(/:latest$/, '') === DEFAULT_CONFIG.model);
  if (preferred) return preferred;
  const qwen = candidates.filter(name => /(?:^|\/)qwen/i.test(name));
  if (qwen.length === 1) return qwen[0];
  return candidates.length === 1 ? candidates[0] : undefined;
}

async function localModel(lang: Language): Promise<string> {
  let data: unknown;
  try {
    const r = await fetch(new URL('/api/tags', DEFAULT_CONFIG.baseUrl), {
      signal: AbortSignal.timeout(4000), redirect: 'error',
    });
    if (!r.ok) throw new Error(String(r.status));
    data = await r.json();
  } catch {
    throw new Error(diagnostic(
      '本机 Ollama 没有响应。先启动 Ollama 再运行 npm start -- --language zh。也可以直接试改 https://flypig23.github.io/novel_harness/workshop.html?lang=zh',
      'Start Ollama and run npm start again. You can also try the editor at https://flypig23.github.io/novel_harness/workshop.html?lang=en', lang));
  }
  const models = (data as { models?: unknown } | null)?.models;
  const names = Array.isArray(models) ? models.flatMap(m => typeof m?.name === 'string' ? [m.name.trim()] : []) : [];
  const selected = writerModel(names);
  if (selected) return selected;
  throw new Error(diagnostic(
    '请用 ollama list 查看已安装的写作模型，再运行 npm start -- --language zh --model 模型名。没有创建书稿。',
    'Choose a local writing model from ollama list and run npm start -- --model MODEL_NAME. No book was created.', lang));
}

/** A quick start never initializes over existing drafts or a damaged book.
 * Reopening an existing book does not need model discovery. */
export async function startBook(book: Book, options: StartOptions) {
  const files: string[] = await readdir(book.dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  if (files.includes('book.json')) return book.config();
  if (files.length) throw new Error(diagnostic(
    '该文件夹不是空的，也没有 book.json。请选择一个空文件夹。原文件没有改动。',
    'This folder contains files but has no book.json. Choose an empty folder. Your files have not changed.', options.language));
  const model = options.model?.trim() || await localModel(options.language);
  const title = options.title?.trim() || (options.language === 'en' ? 'My book' : '我的小说');
  await Book.create(book.dir, title, { model, language: options.language });
  return book.config();
}
