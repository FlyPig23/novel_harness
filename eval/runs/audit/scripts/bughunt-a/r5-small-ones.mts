/** 几个小的：numbersGrounded 的包含判断、当前重点标注后被截、countIssues 重复计数、tailParagraphs、导入超长段落。 */
import { numbersGrounded, tailParagraphs } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
import { applyExtract, focusForPrompt, importText, writeNextScene, type Extract } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { LIMITS, Sections } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
import { countIssues } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/metrics.ts';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeLlm, longBook, plan, extract, noIssues, clean, filler } from './lib.mts';

console.log('=== A. numbersGrounded：数字只要是原文里某个数字的一部分就算对上');
for (const [claim, source] of [
  ['林晓失踪那年二十岁', '那年林晓二十五岁。'],
  ['约定的日期是十月十七日', '照片背面写着十一月十七日。'],
  ['案子发生在 17 年', '案子发生在 2017 年。'],
  ['赎金是三百万', '赎金是一千三百万。'],
  ['约定的日期是十一月十七日', '照片背面写着十月十七日。'],
] as const) console.log(' ', numbersGrounded(claim, source), '←', claim, '｜原文：', source);
{
  const state: State = { version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 };
  const text = '那年林晓二十五岁，赎金是一千三百万。';
  const ex: Extract = { summary: '林晓二十岁那年，赎金三百万。', characters: [], newHooks: [], resolvedHooks: [], relations: [],
    facts: [{ text: '林晓失踪那年二十岁', evidence: '那年林晓二十五岁' }, { text: '赎金是三百万', evidence: '赎金是一千三百万' }] };
  const { next, rejected } = applyExtract(state, ex, text, 1, 'imported');
  console.log('  记下的事实：', next.facts.map((f) => f.text), '摘要：', next.scenes[0]!.summary, '丢弃：', rejected.length);
}

console.log('=== B. 当前重点：先标“已经做到了”再截到 400 字，排在后面、还没做到的行被截掉');
{
  const hooks: State['hooks'] = Array.from({ length: 5 }, (_, i) => ({
    id: `H${i + 1}`, text: `第${'一二三四五'[i]}件旧怪事：录音机里渗出的水珠为什么会逆着重力一颗一颗往上爬，是谁趁她不在家的时候在背后做了手脚`, status: i < 4 ? 'resolved' as const : 'open' as const, opened: 1, ...(i < 4 ? { resolved: 30 + i } : {}),
  }));
  const state = { version: 1, scenes: [], characters: [], hooks, facts: [], relations: [], nextHookId: 6 } as State;
  const focus = hooks.map((h) => `给这件旧事一个符合题材约定的解释：${h.text}`).join('\n');
  const f = focusForPrompt(focus, state);
  const used = new Sections().text('focus', f.text, LIMITS.focus).vars.focus!;
  console.log('  focus.md', focus.length, '字（上限', LIMITS.focus, '）；标注后', f.text.length, '字');
  console.log('  发给规划的最后一行：', used.split('\n').at(-1));
  console.log('  还没做到的第 5 行在不在：', used.includes('第五件旧怪事'));
}

console.log('=== C. countIssues：模型把同一处矛盾列两遍，就算两处');
{
  const c = { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头说失踪了十二年', verdict: '矛盾' as const };
  const r = countIssues([c, c, { ...c, reason: '年数对不上' }], '思绪飘回了十年前。', '那是十二年前失踪的妹妹，林晓。');
  console.log('  计入', r.counted.length, '处');
}

console.log('=== D. tailParagraphs：长段落后面跟一个短段落，只剩短的那一段');
{
  const recent = `${'甲'.repeat(300)}。\n${'乙'.repeat(2500)}。\n她合上日记。`;
  console.log('  最近原文', recent.length, '字（倒数第二段 2501 字），上限 2400 → 实际用', JSON.stringify(tailParagraphs(recent, 2400)));
  console.log('  规划查询用的结尾（上限 600）→', JSON.stringify(tailParagraphs(`${'乙'.repeat(700)}。\n她合上日记。`, 600)));
}

console.log('=== E. 导入：一个段落比 importChunk 长很多（没有换行的旧稿），整段成一块，提取只看得到前 6000 字');
{
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-bughunt-')), '长段落');
  const text = filler(1, 20000).replace(/\n/g, '');      // 两万字，没有换行
  const ex: Extract = { summary: '一段很长的正文。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] };
  const { llm } = fakeLlm([JSON.stringify(ex), '写实故事。']);
  const r = await importText(book, llm, text);
  const p = llm.calls[0]!.prompt;
  const shown = p.slice(p.indexOf('【这段正文】') + 7, p.indexOf('\n\n要求：'));
  console.log('  导入', text.length, '字 →', r.scenes, '块；提取提示词里的正文', shown.length, '字，结尾：', JSON.stringify(shown.slice(-12)));
}
