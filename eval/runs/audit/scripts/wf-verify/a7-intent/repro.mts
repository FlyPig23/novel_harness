import { focusForPrompt } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { LIMITS, Sections } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';

const P = '给这件旧事一个符合题材约定的解释：';
const texts = [
  '为什么地下室墙缝里会渗出带着体温的黑色触须一样的东西并且在灯光下缓慢地收缩回去',
  '周叙的瞳孔里为什么会在黑暗中闪着一种冷冰冰的蓝白色光而且只有林晚一个人看见过',
  '码头那只钟为什么每到午夜就倒着走一个小时然后又若无其事地恢复正常的走时',
  '妹妹留下的那张照片背面的字迹为什么会在潮湿的夜里自己慢慢变成另一句话',
];
const hooks = texts.map((t, i) => ({ id: `H${i + 1}`, text: t, status: 'resolved' as const, opened: 1, resolved: 30 + i }));
const state: any = { version: 1, scenes: [], characters: [], hooks, facts: [], relations: [], nextHookId: 9 };
const pending = '接下来两三场让林晚和当年负责妹妹失踪案的老警察重新接触，先别揭开谜底，老警察要一直躲着她，林晚要从他家楼下的邻居和旧同事那里一点点打听到他当年为什么提前退休，以及他手里是不是还留着一份没交上去的笔录，这些线索要分两三场慢慢给出来';
const focus = [...texts.map((t) => P + t), pending].join('\n');
console.log('focus raw length', focus.length, 'trim', focus.trim().length, 'limit', LIMITS.focus);
const r = focusForPrompt(focus, state);
console.log('annotated length', r.text.length);
const s = new Sections().text('focus', r.text, LIMITS.focus);
const used = (s as any).vars.focus as string;
console.log('used length', used.length);
console.log('pending present in used?', used.includes(pending));
console.log('pending present in query?', r.query.includes(pending));
console.log('--- used tail:', JSON.stringify(used.slice(-80)));
// Without annotation, raw focus would be fully kept
const s2 = new Sections().text('focus', focus, LIMITS.focus);
console.log('raw clipped keeps pending?', ((s2 as any).vars.focus as string).includes(pending));
