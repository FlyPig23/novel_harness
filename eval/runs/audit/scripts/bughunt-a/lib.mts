/** 复现脚本共用：假模型、临时目录里的书。不调用真模型，不联网。 */
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type Config, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { countChars } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
import type { Extract, Plan } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';

export const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
export const opening = await readFile(`${ROOT}/test/fixtures/opening.txt`, 'utf8');
export const clean = await readFile(`${ROOT}/test/fixtures/clean.txt`, 'utf8');
export const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
export const noIssues = JSON.stringify({ checks: [] });

export type Resp = string | { text: string; stopReason: 'stop' | 'length' };

export function fakeLlm(responses: Resp[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => (typeof r === 'string' ? fauxAssistantMessage(r) : fauxAssistantMessage(r.text, { stopReason: r.stopReason }))));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}

export const plan: Plan = {
  goal: '林晚在雨夜重新翻看妹妹的东西',
  beats: ['林晚放下电话走到窗边', '她翻出林晓的旧日记'],
  characters: ['林晚'],
  newCharacter: '',
  advanceHooks: [],
  mustAvoid: ['不要重复电话里的对话'],
  ending: '她合上日记',
};

export const extract: Extract = {
  summary: '林晚在雨夜翻出林晓的旧日记。',
  characters: [{ name: '林晚', aliases: [], status: '决定今晚不睡', traits: '' }],
  newHooks: [],
  resolvedHooks: [],
  facts: [],
  relations: [],
};

/** 确定性的伪随机汉字正文：每一场都不一样，互相之间没有 8 字以上的重合。 */
const POOL = '山河湖海风云雷电日月星辰春夏秋冬东西南北金木水火土石田园林木花草鸟兽虫鱼门窗桌椅灯烛书信笔墨纸砚衣帽鞋袜米面油盐茶酒饭菜街巷城镇村庄桥路车船楼阁亭台红橙黄绿青蓝紫黑白灰高低长短宽窄冷热轻重快慢明暗远近深浅新旧甜苦酸辣咸淡香臭软硬粗细厚薄干湿';
export function filler(seed: number, chars: number): string {
  let s = seed * 2654435761 % 4294967296;
  const rand = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const paras: string[] = [];
  let n = 0;
  while (n < chars) {
    let p = '';
    const len = 60 + Math.floor(rand() * 80);
    while (p.length < len) {
      const sl = 8 + Math.floor(rand() * 14);
      for (let i = 0; i < sl; i++) p += POOL[Math.floor(rand() * POOL.length)];
      p += '。';
    }
    paras.push(p);
    n += p.length;
  }
  return paras.join('\n');
}

/** 一本 n 场的书：第 1 场是测试用的开头，之后每场约 1200 字的不重复正文。 */
export async function longBook(n: number, overrides: Partial<Config> = {}, sceneText: (i: number) => string = (i) => filler(i, 1200)): Promise<Book> {
  const dir = await mkdtemp(join(tmpdir(), 'nh-bughunt-'));
  const book = await Book.create(dir, '雨夜来信', overrides);
  const state: State = {
    version: 1,
    scenes: [],
    characters: [
      { name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 },
      { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 },
    ],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [{ text: '约定的日期是十月十七日', scene: 1 }],
    relations: [],
    nextHookId: 2,
  };
  for (let i = 1; i <= n; i++) {
    const text = i === 1 ? opening : sceneText(i);
    state.scenes.push({ index: i, source: 'imported', chars: countChars(text), summary: i === 1 ? '林晚收到失踪妹妹的照片，给周叙打电话。' : `第${i}场的摘要，林晚继续调查。`, createdAt: '2026-11-23T00:00:00Z' });
    await writeFile(book.scenePath(i), text.trim() + '\n', 'utf8');
  }
  await writeFile(book.statePath, JSON.stringify(state, null, 2) + '\n', 'utf8');
  await book.setControlDoc('genre', GENRE);
  return book;
}
