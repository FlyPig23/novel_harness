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

/** 按书稿顺序查找含原句的段落。段号从 1 起算，start 是编辑器对原始正文使用的 UTF-16 偏移。 */
export async function searchManuscript(book: Book, query: string): Promise<{ matches: ManuscriptMatch[]; truncated: boolean }> {
  if (!query.trim()) return { matches: [], truncated: false };
  return book.readConsistent(async () => {
    const matches: ManuscriptMatch[] = [];
    for (const scene of (await book.state()).scenes) {
      const text = await book.sceneText(scene.index);
      let paragraph = 0;
      for (const line of text.matchAll(/[^\r\n]+/g)) {
        if (!line[0].trim()) continue;
        paragraph++;
        const hit = line[0].indexOf(query);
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
