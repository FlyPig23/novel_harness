/** 捕获实际发出的问答、规划、写作提示。只允许可选的编号选择器接触模型。 */
import { strict as assert } from 'node:assert';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { Book, DEFAULT_CONFIG } from '../src/book.js';
import { LIMITS } from '../src/context.js';
import { Llm, type CallRecord } from '../src/llm.js';
import { writeNextScene } from '../src/pipeline.js';
import { Memory, namesIn } from '../src/retrieve.js';
import { factCatalog } from '../src/selector.js';
import { askBook } from '../src/session.js';
import { fake } from '../test/helpers/audit-s.js';
import { NEEDLES, longBook } from '../test/helpers/longbook.js';

const probe = z.object({
  id: z.string(), group: z.string(), scene: z.number().int().positive(), query: z.string(),
  fact: z.string().optional(), passage: z.string().optional(), anchor: z.string().optional(),
});
type Probe = z.infer<typeof probe>;
const archived = { archive: 'pullback-focus-v3/book', shen: 'address-rerun/with-check' };

async function fixture(key: string, dir: string, probes: Probe[], scenes: number) {
  if (key === 'archive' || key === 'shen') {
    const src = fileURLToPath(new URL('../eval/runs/' + archived[key], import.meta.url));
    await mkdir(dir);
    for (const name of await readdir(src)) {
      if (['book.json', 'state.json', 'scenes'].includes(name) || name.endsWith('.md')) {
        await cp(join(src, name), join(dir, name), { recursive: true });
      }
    }
    return new Book(dir);
  }
  if (key === 'original') return longBook(dir, scenes);
  const extras = probes.filter((t) => t.fact).map((t) => ({
    scene: t.scene, fact: t.fact!, passage: t.passage!, lexical: '', paraphrase: t.query,
  }));
  const book = await longBook(dir, scenes, [...NEEDLES, ...extras]);
  const state = await book.state();
  // 这几条细节故意只写进正文，不提供事实卡。
  for (const t of probes.filter((t) => !t.fact)) {
    const lines = (await book.sceneText(t.scene)).trim().split('\n');
    lines.splice(4, 0, t.passage!);
    const text = lines.join('\n');
    await writeFile(book.scenePath(t.scene), text + '\n');
    state.scenes[t.scene - 1]!.chars = text.length;
  }
  await writeFile(book.statePath, JSON.stringify(state));
  return book;
}

// 只读取固定的仓库样本。避免把作者后来放进 eval/runs 的其他书混进评测。
async function mixedFacts(seed: number, targets: Set<string>) {
  const dirs = [
    ...['address-ext', 'address-rerun', 'address'].flatMap((dir) => [dir + '/authored-check', dir + '/with-check']),
    'leak-check/book', 'linwan-r12-genre/harness', 'linwan-r8-n800-v2/harness', 'linwan-r8-n800-v3/harness',
    'linwan-r8-n800/harness', 'memory-long/base',
    ...['off', 'on'].flatMap((dir) => Array.from({ length: 8 }, (_, i) => 'memory-long/probes/' + dir + '/p' + (i + 1))),
    'pullback-focus-v2/book', 'pullback-focus-v3/book', 'pullback-focus/book', 'pullback/book',
    'relations/authored', 'relations/with-v1', 'relations/with', 'relations/without',
  ];
  const pool = new Set<string>();
  for (const dir of dirs) {
    const src = new URL('../eval/runs/' + dir + '/state.json', import.meta.url);
    const state = z.object({ facts: z.array(z.object({ text: z.string() })) }).parse(JSON.parse(await readFile(src, 'utf8')));
    for (const f of state.facts) if (f.text && !targets.has(f.text)) pool.add(f.text);
  }
  const items = [...pool].sort();
  assert.ok(items.length >= 600, '不同的干扰事实不足 600 条');
  for (let i = items.length - 1; i > 0; i--) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const j = Math.floor(seed / 4294967296 * (i + 1));
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
}

export async function recallSuite(options: { selector?: string; url?: string; out?: string; mixed?: string; scenes?: string }) {
  const seed = options.mixed === undefined ? undefined : z.coerce.number().int().positive().max(4294967295).parse(options.mixed);
  const scenes = z.coerce.number().int().positive().parse(options.scenes ?? 200);
  if (seed && scenes !== 200) throw new Error('--mixed 的 600 条干扰事实对应固定的 200 场。扩大书稿请用 --full --scenes。');
  if (options.out) {
    if (existsSync(options.out)) throw new Error('已有记录，请换一个输出文件 ' + options.out);
    await mkdir(dirname(options.out), { recursive: true });
  }
  const original = NEEDLES.flatMap((n, i) => (['lexical', 'paraphrase'] as const).map((group) => ({
    id: group + String(i + 1).padStart(2, '0'), scene: n.scene, group, query: n[group], passage: n.passage, fact: n.fact,
  })));
  const cases = z.object({ added: z.array(probe), archive: z.array(probe), shen: z.array(probe) })
    .parse(JSON.parse(await readFile(new URL('../test/fixtures/recall-cases.json', import.meta.url), 'utf8')));
  const lastTarget = Math.max(...[...original, ...cases.added].map((t) => t.scene));
  if (scenes < lastTarget) throw new Error('最后一条指定原文在第 ' + lastTarget + ' 场，--scenes 至少要覆盖到这一场。');
  const targets = new Set([...original, ...cases.added].flatMap((t) => t.fact ? [t.fact] : []));
  const noise = seed ? await mixedFacts(seed, targets) : undefined;
  const batches: Record<string, Probe[]> = noise ? { original, added: cases.added } : { original, ...cases };
  const root = await mkdtemp(join(tmpdir(), 'nh-recall-suite-'));
  const done = new Error('已截取提示词');
  const results: Array<{
    stage: string; group: string; id: string; source: boolean; fact: boolean; blockChars: number; inPool?: boolean;
  }> = [];
  const timings: number[] = [];
  try {
    for (const [key, probes] of Object.entries(batches)) {
      const book = await fixture(key, join(root, key), probes, scenes);
      if (noise) {
        let assigned = 0;
        await book.updateState((current) => {
          current.facts = current.facts.map((f) => targets.has(f.text) ? f : { text: noise[assigned++]!, scene: f.scene });
          return current;
        });
        assert.equal(assigned, 600, '干扰事实数量变化');
      }
      const cfg = { ...await book.config(), model: options.selector || DEFAULT_CONFIG.model, retrievalModel: options.selector,
        baseUrl: options.url || DEFAULT_CONFIG.baseUrl, disableThinking: true, apiKeyEnv: undefined };
      await writeFile(book.configPath, JSON.stringify(cfg));
      const selector = options.selector ? Llm.fromConfig(cfg) : undefined;
      const state = await book.state();
      const mem = noise ? await Memory.load(book, state) : undefined;
      for (const t of probes) {
        if (noise && (!t.fact || t.group === 'lexical')) continue;
        const inPool = mem ? factCatalog(mem, t.query).has('F' + state.facts.findIndex((f) => f.text === t.fact)) : undefined;
        const target = t.anchor ?? t.passage;
        assert.ok(target && (await book.sceneText(t.scene)).includes(target), '样本原文缺失 ' + t.id);
        const llm = fake('已记录。', {
          goal: t.query, beats: [t.query, '她把东西收好'], characters: namesIn(state, t.query), newCharacter: '',
          advanceHooks: [], mustAvoid: [], ending: '她关了灯',
        });
        const prompts = new Map<string, string>();
        const simulate = llm.call.bind(llm);
        // 同一题问答和写作的补选请求相同，只测一次。正文从不生成，也不写入书稿。
        const selected = new Map<string, CallRecord>();
        llm.call = async (o) => {
          prompts.set(o.step, o.prompt);
          if (o.step === 'write-1') throw done;
          if (o.step === 'select-facts' && selector) {
            const cached = selected.get(o.prompt);
            if (cached) return cached;
            const reply = await selector.call(o);
            timings.push(reply.ms);
            selected.set(o.prompt, reply);
            return reply;
          }
          if (!['ask', 'plan'].includes(o.step)) throw new Error('未预期的调用 ' + o.step);
          return simulate(o);
        };
        await askBook(book, llm, t.query);
        try {
          await writeNextScene(book, llm, { direction: t.query, sceneChars: 500 });
        } catch (e) { if (e !== done) throw e; }
        if (selector && !selected.size) throw new Error('辅助检索失败 ' + t.id);
        for (const stage of ['ask', 'plan', 'write-1']) {
          const prompt = prompts.get(stage);
          assert.ok(prompt, t.id + ' 缺少 ' + stage);
          const block = prompt.split(/【较早场次里相关的原文[^】]*】\s*/)[1]?.split('【')[0]?.trim();
          const facts = prompt.split('【已经确立的事实】')[1]?.split('【')[0]?.trim();
          assert.ok(block !== undefined && block.length <= LIMITS.passages);
          assert.ok(facts !== undefined && facts.length <= LIMITS.facts);
          const source = block.split(/(?=第 \d+ 场：)/).some((p) => p.startsWith('第 ' + t.scene + ' 场：') && p.includes(target));
          results.push({ stage, group: t.group, id: t.id, source, fact: !!t.fact && facts.includes(t.fact), blockChars: block.length, inPool });
        }
      }
    }
    for (const stage of ['ask', 'plan', 'write-1']) {
      const rows = results.filter((r) => r.stage === stage);
      assert.equal(rows.length, noise ? 26 : 68);
      if (noise && stage === 'ask') console.log('候选池命中', rows.filter((r) => r.inPool).length + '/' + rows.length);
      if (noise) console.log(stage, '事实卡命中', rows.filter((r) => r.fact).length + '/' + rows.length);
      const missed = rows.filter((r) => !r.source).map((r) => r.id);
      console.log(stage, '原文命中', rows.length - missed.length + '/' + rows.length,
        '最多', Math.max(...rows.map((r) => r.blockChars)), '字。漏掉', missed.join(' ') || '无');
    }
    if (timings.length) {
      const sorted = timings.slice().sort((a, b) => a - b);
      const n = sorted.length;
      console.log('补选', n, '次，中位耗时', (sorted[(n - 1) >> 1]! + sorted[n >> 1]!) / 2, 'ms');
    }
    if (options.out) await writeFile(options.out, JSON.stringify({ selector: options.selector, scenes, seed, timings, results }, null, 2) + '\n', { flag: 'wx' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
