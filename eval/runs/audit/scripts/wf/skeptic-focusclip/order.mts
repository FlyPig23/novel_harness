// Variants on line order, using the same functions baseSections uses (focusForPrompt + Sections.text + LIMITS.focus).
import { Sections, LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
import { focusForPrompt } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import type { State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';

const hookTexts = [
  '录音机在深夜自己转动并放出林晓十二年前的声音',
  '镜子里的人影比林晚慢半拍才抬起手来',
  '旧房子墙缝里渗出的黑水退去后留下一行字',
  '灯塔顶层那盏早就拆掉的灯为什么每晚还亮着',
  '周叙手腕上那道和林晓日记里画的一模一样的疤',
];
const addLine = (t: string) => `给这件旧事一个符合题材约定的解释：${t}`;
const author = '接下来两三场让林晚和当年办案的老警察在码头重新见面，先别揭开林晓失踪的真相，只让她慢慢发现老警察这些年一直在暗中照看她们家的老房子。林晚对他的态度要从怀疑慢慢变成依赖，但不要写成和解。结尾停在老警察递给她一把旧钥匙的那一刻，不要交代钥匙能开哪扇门。码头的场景多写海风、渔船和铁锈的气味，少写心里的独白，让读者自己去猜。';

function run(label: string, focusLines: string[], resolvedIdx: number[]) {
  const state = {
    version: 1, scenes: [], characters: [], facts: [], relations: [], nextHookId: 9,
    hooks: hookTexts.map((text, i) => resolvedIdx.includes(i)
      ? { id: `H${i + 1}`, text, status: 'resolved', opened: 1, resolved: 12 + i }
      : { id: `H${i + 1}`, text, status: 'open', opened: 1 }),
  } as unknown as State;
  const focus = focusLines.join('\n');
  const t = focusForPrompt(focus, state).text;
  const sent = new Sections().text('focus', t, LIMITS.focus).vars.focus!;
  console.log(`\n== ${label} == raw ${focus.trim().length}/400, annotated ${t.length}, sent ${sent.length}`);
  focusLines.forEach((l, i) => {
    const isDone = hookTexts.some((h, k) => resolvedIdx.includes(k) && l.includes(h));
    console.log(`  line ${i + 1} ${isDone ? 'DONE' : 'OPEN'} ${l.slice(0, 22)}… : ${sent.includes(l) ? 'kept' : 'LOST'}`);
  });
  console.log('  ends with ……:', sent.endsWith('……'));
}

// A: web flow — author writes own line first, then presses 加到当前重点 5 times; first 3 resolved later.
run('A author first, H1-H3 done, H4-H5 open at end', [author, ...hookTexts.map(addLine)], [0, 1, 2]);
// B: same but the last-added ones got resolved (done lines at the end)
run('B author first, H3-H5 done at end', [author, ...hookTexts.map(addLine)], [2, 3, 4]);
// C: same focus, nothing resolved -> nothing cut
run('C no resolved hooks', [author, ...hookTexts.map(addLine)], []);
// D: smaller focus (300 raw) with 3 done lines -> within limit after annotation?
run('E author first, only 1 done (H1)', [author, ...hookTexts.map(addLine)], [0]);
run('F author first, 2 done', [author, ...hookTexts.map(addLine)], [0, 1]);
run('D shorter author line', [author.slice(0, 60) + '。', ...hookTexts.map(addLine)], [0, 1, 2]);
