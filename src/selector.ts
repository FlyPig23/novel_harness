/** 可选的第二种检索办法。模型只从系统提供的事实编号中选择，不能提供新事实。 */
import { z } from 'zod';
import type { Book, Config } from './book.js';
import { fill, LIMITS, loadPrompt } from './context.js';
import { Llm, LlmError } from './llm.js';
import { bigrams, type Candidate, type Memory } from './retrieve.js';
import { clip } from './text.js';

const Selection = z.object({ ids: z.array(z.string()).max(3) });

/** 保留字面检索、低频内容和角色相关的候选。无论全书多长，候选目录都有上限。 */
export function factCatalog(mem: Memory, question: string) {
  const query = mem.query([{ text: question, weight: 1 }]);
  const chosen = new Map<string, string>();
  if (!query.size) return chosen;
  const items = mem.facts.items;
  const lexical = mem.facts.score(query);
  const df = new Map<string, number>();
  const grams = items.map((item) => new Set(bigrams(item.text)));
  for (const features of grams) for (const g of features) df.set(g, 1 + (df.get(g) ?? 0));
  const scored = items.map((item, i) => {
    const rare = [...grams[i]!].map((g) => Math.log((items.length + 1) / df.get(g)!))
      .sort((a, b) => b - a).slice(0, 5).reduce((a, b) => a + b, 0);
    return { item, lexical: lexical[i]!.score, rare };
  });
  let left = LIMITS.catalog;
  const add = (rows: { item: Candidate }[], limit: number) => {
    for (const { item } of rows) {
      if (limit <= 0) break;
      if (chosen.has(item.key)) continue;
      const fact = mem.state.facts[item.order]!;
      const line = item.key + ' ' + clip(fact.text, 100);
      if (line.length + 1 > left) continue;
      chosen.set(item.key, line);
      left -= line.length + 1;
      limit--;
    }
  };
  const matches = scored.filter((r) => r.lexical > 0);
  add(matches.sort((a, b) => b.lexical - a.lexical), 24);
  add(scored.sort((a, b) => b.rare - a.rare), 28);
  add(matches.sort((a, b) => b.rare - a.rare), 24);
  add(scored, 20);
  return chosen;
}

export async function selectFacts(
  book: Book, cfg: Config, mem: Memory, question: string, llm: Llm,
  notify: (message: string) => void = () => {},
): Promise<string[]> {
  const model = cfg.retrievalModel?.trim();
  if (!model || !mem.retrieval || !question.trim() || !mem.facts.items.length) return [];
  const catalog = factCatalog(mem, question);
  if (!catalog.size) return [];
  const text = [...catalog.values()].sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1))).join('\n');
  try {
    const selector = model === cfg.model ? llm : Llm.fromConfig({ ...cfg, model });
    const template = await loadPrompt(book, 'select-facts');
    let answer: z.infer<typeof Selection>;
    try {
      answer = await selector.json({
        step: 'select-facts', temperature: 0, maxTokens: 90,
        prompt: fill(template, { catalog: text, direction: clip(question, LIMITS.direction) }),
      }, Selection, 0);
    } finally {
      if (selector !== llm) llm.calls.push(...selector.calls);
    }
    return [...new Set(answer.ids)].filter((id) => catalog.has(id)).slice(0, 3);
  } catch (e) {
    if (!(e instanceof LlmError)) throw e;
    notify('辅助检索没有拿到可用结果，沿用原文检索。');
    return [];
  }
}
