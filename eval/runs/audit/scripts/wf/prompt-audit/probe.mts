// Targeted reproductions. Each block prints the evidence it relies on.
import { writeFile } from 'node:fs/promises';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { runAction } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/session.ts';
import { dump, fakeLlm, fixture, section, tmpBook } from './lib.mts';

const opening = await fixture('opening.txt');
const clean = await fixture('clean.txt');
const GENRE = '写实的悬疑故事，基调冷峻压抑。不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。';
const noIssues = JSON.stringify({ checks: [] });
const extract = JSON.stringify({ summary: '林晚翻出日记。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] });
const plan = (o = {}) => JSON.stringify({
  goal: '林晚在雨夜重新翻看妹妹的东西', beats: ['林晚放下电话走到窗边', '她翻出林晓的旧日记'],
  characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: ['不要重复电话里的对话'], ending: '她合上日记', ...o,
});
const baseState = (): State => ({
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [
    { name: '林晚', traits: '冷静', status: '刚收到照片', firstScene: 1, lastScene: 1 },
    { name: '周叙', traits: '当年的警察', status: '接起了电话', firstScene: 1, lastScene: 1 },
  ],
  hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
  facts: [{ text: '约定的日期是十月十七日', scene: 1 }],
  relations: [], nextHookId: 2,
});
async function seeded(overrides = {}) {
  const book = await Book.create(await tmpBook(), '探针', overrides);
  await book.commit(opening, baseState());
  await book.setControlDoc('genre', GENRE);
  return book;
}
const hr = (t: string) => console.log(`\n==================== ${t}`);

// ---------- A. The consistency check never sees the most recent scenes' text ----------
{
  hr('A. check prompt vs recent text');
  const book = await seeded();
  const s2 = '第二天一早，周叙来了。他坐在沙发上，翻着当年的卷宗，一句话也没说。\n林晚给他倒了杯水，水凉了他也没碰。';
  const s3 = '天黑以后，周叙站起身，说他要连夜赶回省城，今晚不会再回来。他推门走了出去，楼道里的声控灯亮了又灭。\n林晚一个人坐在客厅里。';
  let st = await book.state();
  st = { ...st, scenes: [...st.scenes, { index: 2, source: 'generated', chars: 50, summary: '周叙来访，翻看旧卷宗。', createdAt: 'x' }] };
  await book.commit(s2, st);
  st = { ...st, scenes: [...st.scenes, { index: 3, source: 'generated', chars: 60, summary: '周叙和林晚谈到深夜。', createdAt: 'x' }] };
  await book.commit(s3, st);
  const draft = clean.replace('她转身回到客厅。', '她转身回到客厅。周叙还坐在沙发上，一整晚都没有离开。');
  const llm = fakeLlm({ plan: [plan({ characters: ['林晚', '周叙'] })], write: [draft], check: [noIssues], extract: [extract] });
  await writeNextScene(book, llm, { sceneChars: 500 });
  await dump('A-check-no-recent', llm);
  const write = llm.calls.find((c) => c.step === 'write-1')!.prompt;
  const check = llm.calls.find((c) => c.step === 'check-1')!.prompt;
  const key = '连夜赶回省城';
  console.log('write prompt contains', key, '=>', write.includes(key), '| check prompt contains', key, '=>', check.includes(key));
  console.log('check has 【最近的原文】 section =>', check.includes('【最近的原文】'));
  console.log('check 【较早场次里相关的原文】 =>', JSON.stringify(section(check, '较早场次里相关的原文')));
  console.log('check 【前情摘要】 =>', JSON.stringify(section(check, '前情摘要')));
  console.log('check draft sentence present (evidence) =>', check.includes('一整晚都没有离开'));
}

// ---------- B. focus annotations push pending lines past LIMITS.focus ----------
{
  hr('B. focus clipped after done-markers');
  const book = await seeded();
  let st = await book.state();
  st.hooks = [
    { id: 'H1', text: '照片是谁寄来的', status: 'resolved', opened: 1, resolved: 1 },
    { id: 'H2', text: '日记第一页那行字是谁写的', status: 'resolved', opened: 1, resolved: 1 },
  ];
  st.nextHookId = 3;
  await writeFile(book.statePath, JSON.stringify(st));
  const l1 = '查清照片是谁寄来的：让林晚从邮戳、信封的纸和左手写的字迹一点点推出来，不要让任何人直接告诉她答案，推理过程要分成几步写，每一步都要有她亲眼看到或者亲手试出来的东西作依据，不能凭直觉跳到结论；寄信的人和林晓失踪的关系先不要说破，只让林晚意识到这个人一直在附近看着她，而且对她的生活习惯非常熟悉，连她几点下班都知道。';
  const l2 = '交代日记第一页那行字是谁写的：笔迹、墨水的颜色和那一页纸的折痕都要对得上，让林晚把它和林晓留下的作业本放在一起比对，最后确认是谁写的，但先不要说出写的人为什么要这么做；比对的过程里可以让她想起林晓小时候练字的样子，但回忆不要超过两段，也不要借回忆把十二年前那天发生的事一口气讲完，留到后面几场再慢慢交代。';
  const l3 = '这一场必须让林晚第一次去灯塔，在灯塔第三级台阶下面找到用油布包着的备用钥匙，钥匙上缠着一根褪色的红绳，她一眼就认出那是林晓小时候系在书包上的东西。';
  const focus = [l1, l2, l3].join('\n');
  await book.setControlDoc('focus', focus);
  console.log('focus chars as written =', focus.length, '(LIMITS.focus =', LIMITS.focus, ') -> web counter would show', `${focus.length} / ${LIMITS.focus}`, focus.length <= LIMITS.focus ? '(not over)' : '(over)');
  const llm = fakeLlm({ plan: [plan()], write: [clean], check: [noIssues], extract: [extract] });
  await writeNextScene(book, llm, { sceneChars: 500 });
  await dump('B-focus-clipped', llm);
  const p = llm.calls.find((c) => c.step === 'plan')!.prompt;
  const f = section(p, '当前重点')!;
  console.log('plan 【当前重点】 length =', f.length, '| contains pending line 3 (灯塔第三级台阶) =>', f.includes('灯塔第三级台阶'));
  console.log('plan 【当前重点】 tail =', JSON.stringify(f.slice(-40)));
}

// ---------- B2. /focus silently clips ----------
{
  hr('B2. /focus clips silently');
  const book = await seeded();
  const long = '让林晚去灯塔。'.repeat(70);
  const events: string[] = [];
  await runAction(book, async () => fakeLlm({}), { type: 'focus', text: long }, (e: any) => { if (e.type === 'info') events.push(e.text); });
  const saved = await book.controlDoc('focus');
  console.log('typed', long.length, 'chars; saved', saved.length, 'chars; message to author:', JSON.stringify(events));
}

// ---------- C. retry note clipped: contradiction list lost when address issues are present ----------
{
  hr('C. retry note clipping with address + contradictions');
  const book = await seeded({ addressCheck: true });
  const s = await book.state();
  s.characters[1]!.aliases = ['二叔'];
  s.characters.push({ name: '林晓', traits: '失踪的妹妹', status: '下落不明', firstScene: 1, lastScene: 1 });
  s.characters.push({ name: '沈兰', traits: '林晚的母亲', status: '住在老家', firstScene: 1, lastScene: 1 });
  await writeFile(book.statePath, JSON.stringify(s));
  await book.setControlDoc('relations', '周叙是林晚的父亲\n周叙是林晓的父亲\n林晓是林晚的妹妹\n沈兰是林晚的母亲\n沈兰是林晓的母亲\n沈兰是周叙的妻子');
  const draft1 = clean
    .replace('思绪飘回了十二年前。', '思绪飘回了十年前。')
    .replace('她转身回到客厅。', '她转身回到客厅。照片背面写着十月十九日，老地方。沈兰打来电话，说今天是十月十六日，问她吃饭了没有。')
    + '\n“二叔，你到底瞒了我什么？”林晚问。\n“二叔，那年你为什么不肯接着查？”林晚又问。\n“二叔，你是不是早就知道这张照片？”林晚追问。\n“二叔，你别装睡，我知道你在听。”林晚说。\n“二叔，妹妹走的那天你在哪儿？”林晚问。\n“二叔，卷宗里缺的那几页呢？”林晚问。\n“二叔，你看着我说话。”林晚说。';
  const issues = [
    { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头写明林晓失踪了十二年，这里却写成十年前', verdict: '矛盾' },
    { fact: '十月十七日，老地方', evidence: '照片背面写着十月十九日，老地方', reason: '照片背面写的日期是十月十七日，不是十九日', verdict: '矛盾' },
  ];
  const speakers = (prompt: string) => {
    const lines = [...prompt.matchAll(/〔(\d+)〕([^\n]*)/g)].map((m) => ({ n: Number(m[1]), speaker: m[2]!.includes('二叔') ? '林晚' : '不确定', refers: [] }));
    return JSON.stringify({ lines });
  };
  const llm = fakeLlm({
    plan: [plan({ characters: ['林晚', '周叙'] })],
    write: [draft1, clean],
    speakers,
    check: [JSON.stringify({ checks: issues }), noIssues],
    extract: [extract],
  });
  const r = await writeNextScene(book, llm, { sceneChars: 500 });
  await dump('C-retry-clipped', llm);
  console.log('attempt 1 problems:', r.attempts[0]!.problems, '| issues:', r.attempts[0]!.issues?.map((i) => i.type));
  const w2 = llm.calls.find((c) => c.step === 'write-2')!.prompt;
  const note = w2.match(/\n【上一版的问题】([\s\S]*?)\n写作要求/)![1]!;
  console.log('retry note length =', note.trimEnd().length, '(LIMITS.retryNote =', LIMITS.retryNote, ')');
  console.log('note mentions 十年前 =>', note.includes('十年前'), '| mentions 十月十九日 =>', note.includes('十月十九日'), '| has 矛盾的地方 =>', note.includes('矛盾的地方'));
  console.log('note tail =', JSON.stringify(note.trimEnd().slice(-60)));
}

// ---------- D. retry note for a truncated (too long) draft and a too-short draft ----------
{
  hr('D. retry note for length problems');
  const book = await seeded();
  const longDraft = Array.from({ length: 12 }, (_, i) => `第${'一二三四五六七八九十'[i % 10]}段，林晚又想起了一件不同的旧事，雨还在下，编号${i}的抽屉被她拉开${i}次。`).join('\n');
  const llm = fakeLlm({ plan: [plan()], write: [{ text: longDraft, stopReason: 'length' }, clean.slice(0, 120), clean], check: [noIssues], extract: [extract] });
  const r = await writeNextScene(book, llm, { sceneChars: 500 });
  await dump('D-length-notes', llm);
  console.log('problems per attempt:', r.attempts.map((a) => a.problems));
  for (const step of ['write-2', 'write-3']) {
    const w = llm.calls.find((c) => c.step === step)?.prompt;
    if (!w) continue;
    console.log(step, 'note =', JSON.stringify(w.match(/\n【上一版的问题】([\s\S]*?)\n写作要求/)?.[1]?.trim()));
  }
}

// ---------- B3. what /focus leaves in focus.md ----------
{
  hr('B3. persisted focus tail after /focus');
  const book = await seeded();
  const long = '让林晚去灯塔。'.repeat(70);
  await runAction(book, async () => fakeLlm({}), { type: 'focus', text: long }, () => {});
  const saved = await book.controlDoc('focus');
  console.log('focus.md tail =', JSON.stringify(saved.slice(-12)), '| lost chars =', long.length - saved.replace(/……$/, '').length);
  const llm = fakeLlm({ plan: [plan()], write: [clean], check: [noIssues], extract: [extract] });
  await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('plan 【当前重点】 ends with …… =>', section(llm.calls[0]!.prompt, '当前重点')!.endsWith('……'));
}

// ---------- E. ask: scene numbers demanded, not provided ----------
{
  hr('E. ask prompt scene numbers');
  const { askBook } = await import('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/session.ts');
  const book = await seeded();
  let st = await book.state();
  const s2 = '第二天一早，周叙来了。他把当年的卷宗摊在桌上，指着一页说，林晓失踪前一天去过码头。';
  const s3 = '傍晚，林晚一个人去了码头。看门的老人说，十二年前确实见过一个穿蓝色校服的女孩。';
  st = { ...st, scenes: [...st.scenes, { index: 2, source: 'generated', chars: 40, summary: '周叙带来卷宗。', createdAt: 'x' }], facts: [...st.facts, { text: '林晓失踪前一天去过码头', scene: 2 }] };
  await book.commit(s2, st);
  st = { ...st, scenes: [...st.scenes, { index: 3, source: 'generated', chars: 40, summary: '林晚去码头打听。', createdAt: 'x' }], facts: [...st.facts, { text: '看门老人十二年前见过穿蓝色校服的女孩', scene: 3 }] };
  await book.commit(s3, st);
  const llm = fakeLlm({ ask: ['（假回答）'] });
  await askBook(book, llm, '林晚是在第几场知道林晓去过码头的？');
  await dump('E-ask', llm);
  const p = llm.calls[0]!.prompt;
  console.log('instruction present =>', p.includes('说到具体情节时，注明是第几场'));
  console.log('state.facts carry scene numbers =>', JSON.stringify(st.facts.map((f) => [f.text, f.scene])));
  console.log('【已经确立的事实】 =>', JSON.stringify(section(p, '已经确立的事实')));
  console.log('【人物】 =>', JSON.stringify(section(p, '人物')));
  const recent = section(p, '最近的原文')!;
  console.log('【最近的原文】 contains text of scenes', [1, 2, 3].filter((i) => recent.includes([opening, s2, s3][i - 1]!.trim().split('\n')[1] ?? [opening, s2, s3][i - 1]!.slice(0, 20))), '| contains any 第N场 marker =>', /第\s*\d+\s*场/.test(recent));
}

// ---------- F. third draft's note forgets the first draft's contradiction ----------
{
  hr('F. retry note only describes the immediately previous draft');
  const book = await seeded();
  const wrongYears = clean.replace('思绪飘回了十二年前。', '思绪飘回了十年前。');
  const yearsIssue = { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头说失踪了十二年', verdict: '矛盾' };
  const looped = Array(8).fill('她推开门，冷风灌进来，走廊尽头的灯一闪一闪，像是有人在远处眨眼。').join('\n');
  const llm = fakeLlm({ plan: [plan({ beats: ['林晚回想十年前妹妹失踪的那天', '她翻出林晓的旧日记'] })], write: [wrongYears, looped, clean], check: [JSON.stringify({ checks: [yearsIssue] }), noIssues], extract: [extract] });
  const r = await writeNextScene(book, llm, { sceneChars: 500 });
  await dump('F-retry-forgets', llm);
  console.log('problems per attempt:', JSON.stringify(r.attempts.map((a) => a.problems)));
  for (const step of ['write-2', 'write-3']) {
    const w = llm.calls.find((c) => c.step === step)!.prompt;
    console.log(step, '| plan beat with 十年前 present =>', w.includes('1. 林晚回想十年前妹妹失踪的那天'), '| note mentions 十年前/矛盾 =>', /十年前”|矛盾/.test(w.match(/【上一版的问题】[^\n]*/)?.[0] ?? ''), '| note =', JSON.stringify((w.match(/【上一版的问题】[^\n]*/)?.[0] ?? '').slice(0, 70)));
  }
}
