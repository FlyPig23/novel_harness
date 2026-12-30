/** 可选的第二种检索办法。模型只从系统提供的事实编号中选择，不能提供新事实。 */
import { z } from 'zod';
import type { Book, Config } from './book.js';
import { fill, LIMITS, loadPrompt } from './context.js';
import { Llm, LlmError } from './llm.js';
import { bigrams, type Candidate, type Memory } from './retrieve.js';
import { clip } from './text.js';
import { englishTerms } from './english-evidence.js';

const Selection = z.object({ ids: z.array(z.string()).max(3) });

/** 保留字面检索、低频内容和角色相关的候选。无论全书多长，候选目录都有上限。 */
export function factCatalog(mem: Memory, question: string) {
  const query = mem.query([{ text: question, weight: 1 }]);
  const chosen = new Map<string, string>();
  if (!query.size) return chosen;
  const items = mem.facts.items;
  const lexical = mem.facts.score(query);
  const df = new Map<string, number>();
  const grams = items.map((item) => new Set(mem.language === 'en' ? englishTerms(item.text) : bigrams(item.text)));
  for (const features of grams) for (const g of features) df.set(g, 1 + (df.get(g) ?? 0));
  // 提问可能只保留一个有辨识力的字，或用了姓氏加称呼。这里只影响候选集，不据此合并身份。
  const chars = new Set(question.match(/[\p{Script=Han}\d]/gu));
  const objects = new Set(Array.from(question.matchAll(/[这那一][处条座扇辆艘把家间栋口封张枚顶支本只颗匹架棵所]([\p{Script=Han}])(?=$|[\s\p{P}的里面外下上边])/gu), (m) => m[1]!));
  const surnames = new Set(Array.from(question.matchAll(/([\p{Script=Han}])(?:女士|先生|老师|警官|教授|师傅|医生|大夫|主任|经理|总监|局长|队长|师父|将军|大人)/gu), (m) => m[1]!));
  const addressed = mem.state.characters.map((c) => c.name).filter((n) => surnames.has(n[0]!));
  const shared = items.map((item, i) => new Set(mem.language === 'en'
    ? [...grams[i]!].filter((w) => query.has(w))
    : [...item.text].filter((c) => chars.has(c))));
  const counts = new Map<string, number>();
  for (const overlap of shared) for (const c of overlap) counts.set(c, 1 + (counts.get(c) ?? 0));
  const scored = items.map((item, i) => {
    const rare = [...grams[i]!].map((g) => Math.log((items.length + 1) / df.get(g)!))
      .sort((a, b) => b - a).slice(0, 5).reduce((a, b) => a + b, 0);
    const overlap = [...shared[i]!].map((c) => Math.log((items.length + 1) / counts.get(c)!))
      .sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
    const name = addressed.some((n) => item.text.includes(n));
    const object = [...objects].some((word) => item.text.includes(word));
    return { item, lexical: lexical[i]!.score, rare, overlap, loose: name || object };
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
  add(scored.filter((r) => r.overlap > 0).sort((a, b) => Number(b.loose) - Number(a.loose) || b.overlap - a.overlap || b.rare - a.rare), 16);
  add(matches.sort((a, b) => b.rare - a.rare), 12);
  // 给书中人物分别留位置，避免一个反复出现的主角挤掉其他人的经历。
  const names = new Map<string, string>();
  for (const c of mem.state.characters) {
    for (const name of [c.name, ...(c.aliases ?? [])]) if (name.length >= 2) names.set(name, c.name);
  }
  const groups = new Map<string, typeof scored>();
  const distinctive = scored.sort((a, b) => b.rare - a.rare);
  const byLength = [...new Set([...names.keys()].map((n) => n.length))].sort((a, b) => b - a);
  for (const row of distinctive) {
    const text = mem.state.facts[row.item.order]!.text;
    const name = byLength.map((n) => names.get(text.slice(0, n))).find(Boolean);
    if (!name || chosen.has(row.item.key)) continue;
    const group = groups.get(name) ?? [];
    group.push(row);
    groups.set(name, group);
  }
  const balanced: typeof scored = [];
  for (let i = 0; i < 6 && balanced.length < 28; i++) {
    for (const group of groups.values()) if (group[i]) balanced.push(group[i]!);
  }
  add(balanced, 28);
  add(distinctive, 96 - chosen.size);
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
    notify(mem.language === 'en' ? 'Using manuscript search because the optional selector was unavailable.' : '辅助检索没有拿到可用结果，沿用原文检索。');
    return [];
  }
}
