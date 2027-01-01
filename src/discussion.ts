import { z } from 'zod';
import { englishNumerals } from './english-numbers.js';
import { LIMITS } from './context.js';
import { clip, tailParagraphs } from './text.js';

/** Private to one CLI conversation or editor tab. Never put ideas in the book. */
export const threadSchema = z.array(z.object({
  request: z.string().max(LIMITS.request), reply: z.string().max(16000),
})).max(4);
export type Discussion = z.infer<typeof threadSchema>;

// Explicit slash commands always win. Keep these cues conservative: a line of
// dialogue, or a style constraint like “don't write in past tense”, can be prose.
const cues = [
  /(?:先别|暂时别|先不要|不要|不用|暂不|先不|别急着|不需要|别)(?:直接|开始|替我|帮我|动手)?(?:写(?:正文|进|入|稿|这一场|故事|小说|下去|[了吧，。！？,\s]|$)|动笔|落笔|落稿|续写|改稿|改正文|动(?:书稿|原文|正文)|扩写|保存|生成正文)/u,
  /(?:先|只|一起|咱们|我们)(?:来|想|跟你)?(?:聊聊?|讨论|商量|构思|头脑风暴)|^(?:聊聊|讨论一下|头脑风暴)/u,
  /(?:给我|帮我|能否|请|我想要|提供|列出)[^。！？\n]{0,20}(?:建议|方案|备选|点子|写法|可能性|理由|动机|思路|走向|选项|灵感|方向|种结局|种开头)/u,
  /^(?:你觉得|你怎么看|帮我看看|点评一下|分析一下|我不喜欢(?:这|上|刚才)|这段怎么改)/u,
  /^(?:请|帮我|请帮我|先)?(?:试写|试改|试着写|只改|只润色|点评|评一评|改一下(?:刚才|上面)|润色一下)/u,
  /^(?:请|帮我|请帮我)?(?:只)?(?:把|将)…(?:改成|换成|替换为|改为)|^(?:please )?(?:replace|change|swap) … (?:with|to|for) …/iu,
  /^(?:please )?(?:only (?:edit|change|revise|rewrite|replace|polish)|try (?:writing|revising)|critique|give feedback on)\b/i,
  /\b(?:brainstorm(?:ing)?|(?:talk|talking|think|thinking) (?:this |it )?(?:over|through)|(?:just |let['’]s |only )discuss)\b/i,
  /\b(?:do not|don['’]t|no need to|please avoid|without) (?:actually |start |start to )?(?:draft(?:ing)?|writ(?:e|ing)|add(?:ing)? (?:anything )?to|sav(?:e|ing)|rewrit(?:e|ing))\b(?! (?:in|from|like|as|about|the word)\b)/i,
  /\bno (?:prose|draft|writing)(?: yet| please| for now|[,.!]|$)/i,
  /\b(?:give me|suggest|pitch|outline|propose|list|offer|compare|what are|can you think of|help me find)\b[^.?!\n]{0,54}\b(?:ideas?|suggestions?|feedback|possibilities|reasons?|motives?|alternatives?|approaches|ways|directions?|options?|endings|openings)\b/i,
  /^(?:what if|what do you think|i don['’]t like (?:that|this|the last)|how (?:could|should|would|can) (?:i|we) (?:write|make|show|handle|open|end|start|revise|improve))\b/i,
];

export function wantsDiscussion(input: string): boolean {
  const text = input.replace(/“[^”]*”|「[^」]*」|『[^』]*』|«[^»]*»|"[^"]*"|‘(?:[^’]|(?<=[a-z])’(?=[a-z]))*’|(?<!\w)'(?:[^']|(?<=[a-z])'(?=[a-z]))*'(?!\w)/giu, '…');
  return cues.some((rule) => rule.test(text));
}

/** Bound the transcript independently of the current request. Newest replies
 * come first in the budget, in chronological order in the prompt. */
export function discussionContext(turns: Discussion, en: boolean): string {
  const transcript = turns.slice(-4).map(({ request, reply }) =>
    (en ? 'Author — ' : '作者　') + clip(request, 1200) + '\n'
    + (en ? 'Editor — ' : '编辑　') + clip(reply, 2200)).join('\n\n');
  return tailParagraphs(transcript, LIMITS.discussion);
}

/** Anchor a pair of relative times to the same notional zero, only as a
 * conditional aid to discussion. Never attach a derived timeline to the book. */
export function timingHint(request: string, en: boolean): string {
  const values: number[] = [];
  if (en) {
    for (const m of englishNumerals(request, true).matchAll(/(?<![\d.])(\d{1,3}) minutes? (early|late)\b/gi))
      values.push(Number(m[1]) * (m[2]!.toLowerCase() === 'early' ? -1 : 1));
  } else {
    const digits = '零一二三四五六七八九';
    for (const m of request.matchAll(/(提前|推迟|迟到|早|晚)(?:了)?\s*(\d{1,3}|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])\s*分钟/gu)) {
      const raw = m[2]!.replace('两', '二');
      const [tens, ones] = raw.split('十');
      const n = /^\d+$/.test(raw) ? Number(raw) : ones === undefined ? digits.indexOf(raw)
        : (tens ? digits.indexOf(tens) : 1) * 10 + digits.indexOf(ones);
      values.push(n * (/提前|早/.test(m[1]!) ? -1 : 1));
    }
  }
  if (values.length !== 2 || values[0] === values[1]) return '';
  const [a, b] = values as [number, number];
  const gap = Math.abs(a - b);
  return en
    ? `If both offsets refer to the same scheduled time, the ${a < b ? 'first' : 'second'} event happens ${gap} minute${gap === 1 ? '' : 's'} BEFORE the ${a < b ? 'second' : 'first'}. Explain what interaction this timing prevents or enables. For each motive, say what would change if the two people met instead. Give the requested ideas only.`
    : `如果两个时间以同一时刻为基准，按叙述顺序，第${a < b ? '一' : '二'}件事比第${a < b ? '二' : '一'}件事早 ${gap} 分钟。考虑这样错开会让人物避开或赶上什么，再给出符合这个时间差的理由。`;
}
