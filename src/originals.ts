import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { diagnostic } from './diagnostics.js';
import { writeAtomic } from './manuscript-storage.js';

/** Separate from the manuscript transaction. A failed import, undo or restart
 * must never roll back the author's original. Only expose our own filenames. */
const ORIGINAL = /^(?:keep|draft)-(\d{13})-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.txt$/;
const PAGE_SIZE = 40;
export const MAX_ORIGINAL_BYTES = 4 * 1024 * 1024;

export async function draftFolder(dir: string, create: boolean) {
  const folder = join(dir, 'drafts');
  if (create) await mkdir(folder, { recursive: true });
  const stat = await lstat(folder).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT' || create) throw e;
  });
  if (stat && !stat.isDirectory()) throw new Error(diagnostic(
    '请把书中的 drafts 换成普通文件夹，再保存原稿。', 'Use a regular drafts folder inside the book to save originals.'));
  return stat ? folder : undefined;
}

export async function saveOriginal(dir: string, text: string, mode: 'draft' | 'keep') {
  if (!text.trim() || /[\uD800-\uDFFF]/u.test(text) || Buffer.byteLength(text) > MAX_ORIGINAL_BYTES) {
    throw new Error(diagnostic('请检查原稿的长度和字符是否完整。', 'Check the length and characters in this draft.'));
  }
  const folder = await draftFolder(dir, true);
  const name = `${mode}-${Date.now()}-${randomUUID()}.txt`;
  await writeAtomic(join(folder!, name), text);
  return name;
}

export async function listOriginals(dir: string, before: string | null) {
  const folder = await draftFolder(dir, false);
  const files = folder ? await readdir(folder, { withFileTypes: true }) : [];
  // Sort and page by time (then UUID for ties), regardless of how it was saved.
  const order = (name: string) => name.slice(name.indexOf('-') + 1);
  const cursor = before && ORIGINAL.test(before) ? order(before) : '';
  const names = files.filter(f => f.isFile() && ORIGINAL.test(f.name) && (!cursor || order(f.name) < cursor))
    .map(f => f.name).sort((a, b) => order(a) < order(b) ? 1 : order(a) > order(b) ? -1 : 0);
  return {
    originals: names.slice(0, PAGE_SIZE).map(name => ({ name, at: Number(ORIGINAL.exec(name)![1]) })),
    more: names.length > PAGE_SIZE,
  };
}

export async function readOriginal(dir: string, name: string) {
  if (!ORIGINAL.test(name)) return;
  const folder = await draftFolder(dir, false);
  if (!folder) return;
  const path = join(folder, name);
  try {
    if (!(await lstat(path)).isFile()) return;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_ORIGINAL_BYTES) return;
      return await file.readFile('utf8');
    } finally { await file.close(); }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}
