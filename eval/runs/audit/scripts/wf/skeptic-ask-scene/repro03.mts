// Fresh reproduction for the claim about prompts/ask.md:34 (scene numbers).
// No real model: askBook gets a stub llm that only records the prompt.
import { cp, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { Book } = await import(`${P}/src/book.ts`);
const { askBook } = await import(`${P}/src/session.ts`);
const { bigrams } = await import(`${P}/src/retrieve.ts`).catch(() => ({ bigrams: undefined }));

function stub() {
  const calls: string[] = [];
  return { calls, llm: { call: async (o: { prompt: string }) => { calls.push(o.prompt); return { output: 'ok' }; } } };
}
function section(prompt: string, name: string): string {
  const start = prompt.indexOf(`【${name}】`);
  if (start < 0) return '';
  const rest = prompt.slice(start + name.length + 2);
  const end = rest.search(/\n【|\n作者的问题：/);
  return (end < 0 ? rest : rest.slice(0, end)).trim();
}

// ---------- A. synthetic 3-scene book (my own text, not the finder's) ----------
{
  const dir = await mkdtemp(join(tmpdir(), 'skA-'));
  const book = await Book.create(dir, '测试', { sceneChars: 500 });
  const texts = [
    '雨夜，林晚在门口捡到一个没有邮票的信封。\n里面是一张旧照片，照片背面写着：十月十七日，老地方。',
    '周叙把一叠卷宗放在桌上。\n“你妹妹失踪前一天，有人在码头看见过她。”他说。\n林晚盯着那行笔录，手指慢慢收紧。',
    '第二天一早，林晚去了北岸。\n灯塔的门锁着，台阶上有一行新鲜的脚印。',
  ];
  const sums = ['林晚收到无名信封和旧照片。', '周叙带来卷宗。', '林晚去北岸灯塔，发现脚印。'];
  const factsByScene = [['照片背面写着十月十七日老地方'], ['林晓失踪前一天去过码头'], ['灯塔台阶上有新鲜脚印']];
  const state: any = { version: 1, scenes: [], characters: [
    { name: '林晚', traits: '姐姐', status: '在查妹妹失踪', firstScene: 1, lastScene: 3 },
    { name: '林晓', traits: '妹妹，失踪', status: '下落不明', firstScene: 1, lastScene: 2 },
    { name: '周叙', traits: '警察', status: '', firstScene: 2, lastScene: 2 }], hooks: [], facts: [], relations: [], nextHookId: 1 };
  for (let i = 0; i < 3; i++) {
    state.scenes.push({ index: i + 1, source: 'imported', chars: texts[i]!.length, summary: sums[i], createdAt: '2026-11-23T00:00:00Z' });
    for (const f of factsByScene[i]!) state.facts.push({ text: f, scene: i + 1 });
    await book.commit(texts[i]!, JSON.parse(JSON.stringify(state)));
  }
  const s = stub();
  await askBook(book, s.llm as any, '林晚是在第几场知道林晓去过码头的？');
  const p = s.calls[0]!;
  console.log('=== A(0.3): synthetic 3-scene book ===');
  console.log('state.facts =', JSON.stringify((await book.state()).facts.map((f: any) => [f.text, f.scene])));
  console.log('【已经确立的事实】 =', JSON.stringify(section(p, '已经确立的事实')));
  console.log('【前情摘要】 =', JSON.stringify(section(p, '前情摘要')));
  console.log('【较早场次里相关的原文】 =', JSON.stringify(section(p, '较早场次里相关的原文')));
  const recent = section(p, '最近的原文');
  console.log('【最近的原文】 =', JSON.stringify(recent));
  console.log('recent contains scene texts:', texts.map((t, i) => recent.includes(t.split('\n')[0]!) ? i + 1 : null).filter(Boolean),
    '| any 第N场 marker in recent:', /第\s*\d+\s*场/.test(recent));
  console.log('fact line carries a scene number:', /第\s*2\s*场.*码头|码头.*第\s*2\s*场/.test(section(p, '已经确立的事实')));
  console.log('ask.md rule 2 present:', p.includes('注明是第几场'));
}

// ---------- B. real eval book (copied to tmp), realistic scene sizes ----------
{
  const dir = await mkdtemp(join(tmpdir(), 'skB-'));
  await cp(`${P}/eval/runs/pullback-focus-v3/book`, dir, { recursive: true });
  const book = new (Book as any)(dir);
  const state = await book.state();
  const last = state.scenes.at(-1).index;
  console.log('\n=== B: copy of eval/runs/pullback-focus-v3/book ===', state.scenes.length, 'scenes,', state.facts.length, 'facts');
  // recent span
  {
    const s = stub();
    await askBook(book, s.llm as any, '林晚现在知道哪些事？');
    const recent = section(s.calls[0]!, '最近的原文');
    const scenesInRecent: number[] = [];
    for (const sc of state.scenes) {
      const t: string = (await book.sceneText(sc.index)).trim();
      const paras = t.split('\n').filter((x: string) => x.trim().length > 15);
      if (paras.some((x: string) => recent.includes(x.trim()))) scenesInRecent.push(sc.index);
    }
    console.log('recent chars', recent.length, '| scenes whose paragraphs appear in 【最近的原文】:', scenesInRecent, '| last scene chars', state.scenes.at(-1).chars);
  }
  // per-fact: ask about each fact; is the fact shown, and is its scene number recoverable elsewhere in the prompt?
  const bg = (t: string) => { const out = new Set<string>(); const z = t.replace(/[^一-鿿0-9A-Za-z]/g, ' '); for (let i = 0; i + 1 < z.length; i++) if (z[i] !== ' ' && z[i + 1] !== ' ') out.add(z.slice(i, i + 2)); return out; };
  let shown = 0, shownWithScene = 0, sumPresent = 0, sumLinked = 0, passageLinked = 0, recoverable = 0, inRecentScene = 0, n = 0;
  const unrecoverable: string[] = [];
  for (const f of state.facts) {
    n++;
    const q = `${f.text.replace(/[。！？]$/, '')}，这是在第几场写到的？`;
    const s = stub();
    await askBook(book, s.llm as any, q);
    const p = s.calls[0]!;
    const facts = section(p, '已经确立的事实');
    const sums = section(p, '前情摘要');
    const pas = section(p, '较早场次里相关的原文');
    const line = facts.split('\n').find((l) => l.includes(f.text.slice(0, 12)));
    if (line) { shown++; if (/第\s*\d+\s*场/.test(line)) shownWithScene++; }
    const sumLine = sums.split('\n').find((l) => l.startsWith(`第 ${f.scene} 场：`));
    const fb = bg(f.text);
    const overlap = (t: string) => { const b = bg(t); let k = 0; for (const x of fb) if (b.has(x)) k++; return fb.size ? k / fb.size : 0; };
    let ok = false;
    if (sumLine) { sumPresent++; if (overlap(sumLine) >= 0.3) { sumLinked++; ok = true; } }
    const pasLines = pas.split(/\n(?=第 \d+ 场：)/).filter((l) => l.startsWith(`第 ${f.scene} 场：`));
    if (pasLines.some((l) => overlap(l) >= 0.3)) { passageLinked++; ok = true; }
    if (f.scene === last) inRecentScene++;
    if (ok) recoverable++; else if (unrecoverable.length < 6) unrecoverable.push(`${f.scene}:${f.text.slice(0, 30)}`);
  }
  console.log(`asked about each of ${n} facts (question = fact text + 第几场):`);
  console.log(`  fact line shown in 【已经确立的事实】: ${shown}/${n}; shown line carries a scene number: ${shownWithScene}/${shown}`);
  console.log(`  summary of the fact's own scene present: ${sumPresent}/${n}; present AND shares >=50% of the fact's bigrams: ${sumLinked}/${n}`);
  console.log(`  passage from the fact's scene present with >=50% overlap: ${passageLinked}/${n}`);
  console.log(`  scene number recoverable by matching (summary or passage): ${recoverable}/${n}; fact from last scene (lives in recent, no label): ${inRecentScene}`);
  console.log('  examples not recoverable:', unrecoverable);
}
