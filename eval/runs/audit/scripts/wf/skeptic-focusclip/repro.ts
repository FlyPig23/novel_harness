import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIMITS, Sections } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
import { focusForPrompt } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { clip } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

const texts = [
  '老码头的铜纽扣为什么会在夜里自己发出微弱的蓝光，而且只在涨潮之前的那半个小时里亮',
  '钟楼顶层那扇窗为什么每到午夜都会自动打开，窗台上还留着一串湿漉漉的赤脚脚印',
  '照相馆冲洗出来的底片上为什么会多出一个不存在的人影，总是站在林晚身后半步远',
  '盐田里的水为什么会倒着流回海里，老人们都说那是海在呼吸',
  '林晓失踪那晚，灯塔的灯为什么一直亮到天明',
];
const hooks: any[] = texts.map((t, i) => ({ id: `H${i + 1}`, text: t, status: i < 3 ? 'resolved' : 'open', opened: 1, resolved: i < 3 ? 140 + i : undefined }));
const state: any = { version: 1, scenes: [], characters: [], hooks, facts: [], relations: [], nextHookId: 6 };
const own = '接下来两三场让林晚和当年负责案子的周叙重新接触，两人在码头见面，先别揭开林晓失踪的真相，周叙要对林晚有所隐瞒，林晚要察觉出来但不点破，最后一场结尾留一个钩子，让读者想知道周叙到底瞒了什么，同时别让两人吵起来';
const focus = [...texts.map((t) => `给这件旧事一个符合题材约定的解释：${t}`), own].join('\n');
console.log('focus trim length (web counter):', focus.trim().length, '/', LIMITS.focus);
const p = focusForPrompt(focus, state);
console.log('after suffix:', p.text.length);
const out = clip(p.text, LIMITS.focus);
console.log('own line kept:', out.includes(own));
console.log('done lines kept:', texts.slice(0, 3).map((t) => out.includes(t)));
console.log('active hook lines kept:', texts.slice(3).map((t) => out.includes(t)));
console.log('tail:', out.slice(-30));
// without suffix
console.log('no-suffix clip keeps own line:', clip(focus, LIMITS.focus).includes(own));
