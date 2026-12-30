import { diagnostic } from './diagnostics.js';
import { basename } from 'node:path';
import { type Book, sceneRevision } from './book.js';

export interface ManuscriptMatch {
  index: number;
  revision: string;
  paragraph: number;
  start: number;
  snippet: string;
}

function snippet(line: string, hit: number, length: number): string {
  let from = Math.max(0, hit - 32);
  let to = Math.min(line.length, hit + Math.min(length, 96) + 40);
  // 片段边界落在代理对中间时，保留整个字。
  if (from && /[\uDC00-\uDFFF]/.test(line[from]!)) from--;
  if (to < line.length && /[\uDC00-\uDFFF]/.test(line[to]!)) to++;
  return (from ? '…' : '') + line.slice(from, to) + (to < line.length ? '…' : '');
}

/** 状态里登记着这一场，正文文件却不在。提示里只写场号和书里的相对位置，不带书在本机的绝对路径。 */
class SceneFileMissing extends Error {
  constructor(book: Book, index: number, cause: unknown) {
    super(diagnostic(`第 ${index} 场的正文文件不见了（scenes/${basename(book.scenePath(index))}），没法搜索。请先核对原稿。`,
      `Scene ${index} is missing (scenes/${basename(book.scenePath(index))}). Restore the original file before searching.`), { cause });
  }
}

/** 读一遍状态和各场正文。 */
async function searchOnce(book: Book, query: string): Promise<{ matches: ManuscriptMatch[]; truncated: boolean }> {
  return book.readConsistent(async () => {
    const matches: ManuscriptMatch[] = [];
    // Fold ASCII only. Some Unicode lowercase transformations change UTF-16 offsets.
    const fold = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
    const needle = fold(query);
    const latin = /[a-z]/.test(needle);
    for (const scene of (await book.state()).scenes) {
      const text = await book.sceneText(scene.index).catch((e: unknown) => {
        throw (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? new SceneFileMissing(book, scene.index, e) : e;
      });
      let paragraph = 0;
      for (const line of text.matchAll(/[^\r\n]+/g)) {
        if (!line[0].trim()) continue;
        paragraph++;
        const hit = (latin ? fold(line[0]) : line[0]).indexOf(needle);
        if (hit < 0) continue;
        if (matches.length === 80) return { matches, truncated: true };
        matches.push({
          index: scene.index, revision: sceneRevision(scene), paragraph, start: line.index,
          snippet: snippet(line[0], hit, query.length),
        });
      }
    }
    return { matches, truncated: false };
  });
}

/** 按书稿顺序查找含原句的段落。段号从 1 起算，start 是编辑器对原始正文使用的 UTF-16 偏移。 */
export async function searchManuscript(book: Book, query: string): Promise<{ matches: ManuscriptMatch[]; truncated: boolean }> {
  if (!query.trim()) return { matches: [], truncated: false };
  // 撤回（重写的第一步也是撤回）先写回旧状态、再把最后一场移进 trash/，不经过改稿日志，readConsistent 发现不了：
  // 读完状态以后才撤回的，读到那一场时文件已经不在。这时连状态一起重读；只重读那一个文件，读到的还是不在。
  // 只有“文件不在”才重读，最多重读两遍：文件真的丢了要照样报错，不能一直读下去。
  for (let attempt = 0; ; attempt++) {
    try {
      return await searchOnce(book, query);
    } catch (e) {
      if (!(e instanceof SceneFileMissing) || attempt >= 2) throw e;
    }
  }
}
