import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
import { focusForPrompt } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { clip } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

// the 9 out-of-genre open hooks the genre check listed in eval/runs/pullback-focus (README's own scenario)
const hooks = [
  ['H15', '录音机震动为何能与林晚心跳完全重合？'],
  ['H20', '蓝色纽扣表面水珠逆向蒸发化作白雾的现象成因不明。'],
  ['H29', '林晚的脸为何会不受控制地靠近录音机？'],
  ['H45', '漩涡中心的深黑色瞳孔在配合心跳时向一侧滑动的含义'],
  ['H47', '门缝下灰绿荧光呈现病态晶莹且像愈合又撕裂伤口的性质'],
  ['H56', '林晓倒影中面部皮肤裂开露出底下涌动的漆黑虚无'],
  ['H60', '蓝色纽扣内部包裹着类似沉睡心脏的生命律动来源不明。'],
  ['H63', '周叙声称时间倒流十秒且闭眼可躲避“她”的逻辑机制未知。'],
  ['H72', '蓝色纽扣停止搏动后凝固成死寂石子的原因及后续变化未知。'],
];
const btn = (t: string) => `给这件旧事一个符合题材约定的解释：${t}`;
const own = '接下来两三场让林晚和周叙重新接触，先别揭开谜底。'; // ~ like the web placeholder

function run(label: string, ownLine: string | null, n: number, ownFirst = true) {
  const lines = hooks.slice(0, n).map(([, t]) => btn(t));
  const all = ownLine ? (ownFirst ? [ownLine, ...lines] : [...lines, ownLine]) : lines;
  const focus = all.join('\n');
  console.log(`\n== ${label}: ${n} button lines${ownLine ? (ownFirst ? ' + own line first' : ' + own line last') : ''}; web counter ${focus.trim().length} / ${LIMITS.focus}`);
  for (let d = 0; d <= n; d++) {
    const state: any = { hooks: hooks.slice(0, n).map(([id, text], i) => ({ id, text, status: i < d ? 'resolved' : 'open', opened: 6, ...(i < d ? { resolved: 34 + i } : {}) })) };
    const p = focusForPrompt(focus, state);
    const sec = clip(p.text, LIMITS.focus);
    const openLost = all.filter((l, i) => {
      const hi = hooks.slice(0, n).findIndex(([, t]) => l.includes(t));
      const isOpen = hi < 0 || hi >= d;
      return isOpen && !sec.includes(l);
    });
    console.log(`  done=${d}: prompt text ${p.text.length} -> ${sec.length}; open lines lost: ${openLost.length}${openLost.length ? ' [' + openLost.map((l) => l.slice(-12)).join(' | ') + ']' : ''}`);
  }
}
run('A', null, 6);
run('B', own, 6);
run('C', own, 9);
run('D', null, 9);
run('E', own, 9, false);
