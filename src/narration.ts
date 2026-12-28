/** 分块前先读同一场里成对的边界。只保存原始 UTF-16 区间，正文仍按原来的预算提取。 */
export const DREAM = /梦中|梦到|梦见|梦里|梦境|做[了的]?梦|一[场个]梦|幻觉|幻想中/;
export const WAKING = /(?:从|自)(?:睡梦|梦境|噩梦|美梦|梦)[中里](?:一下子|猛地|突然|慢慢地?)?(?:惊醒|醒过?来|醒了)|梦醒(?:时|后|了)?|(?<!没|别|未|叫|唤|摇|吵|弄)醒(?:过?来|了)|惊醒|回到现实|现实中/;

/** 短梦没有明示结束时只看邻近叙述。已经结束的台词、否认做梦和后文另起的梦不能改变这一句。 */
export function localDream(before: string, evidence: string, after: string) {
  const inQuote = /(?:^|[“「『"])[^“”「」『』"]*[”」』"]/gu;
  const previous = before.replace(inQuote, '').split(WAKING).at(-1)!
    .replace(/(?:不曾|从未|没|没有|未曾|不会|并非)(?:再|又)?(?:梦见|梦到|做了?一?[场个]梦)|(?:梦见|梦到)的/gu, '');
  if (DREAM.test(evidence.replace(WAKING, ''))) return true;
  if (WAKING.test(evidence)) return false;
  if (DREAM.test(previous)) return true;
  if (!/[。！？!?]$/u.test(evidence) && DREAM.test(after.split(/[，,。！？!?；;\r\n]/u)[0]!.replace(WAKING, ''))) return true;
  return /(?:原来|这[一切都只]*|全都|不过|只是|只发生在).{0,12}(?:梦里|梦境|一[场个]梦|幻觉)/u.test(after);
}

/** 只认紧邻引号的“某人问道”一类署名，不取台词里的称呼。 */
export function taggedSpeech(text: string, start: number, right: number, names: string[]) {
  const before = text.slice(Math.max(0, start - 48), start).split(/[。？！\n，；”」』"]/u).at(-1)!.trimStart();
  const after = text.slice(right, right + 48).split(/[。？！\n，；“「『"]/u)[0]!.trimEnd();
  const says = /^(?:低声|轻声|大声|小声|高声|冷冷地?|突然|又|接着|继续|缓缓|连忙|笑着|开口|平静地|沉声|厉声|转身|随口){0,3}(?:说(?:道|着)?|(?:追)?问(?:道)?|答(?:道)?|反问|回答|喊(?:道)?|叫道|补充(?:道)?|解释(?:道)?|提醒(?:道)?|嘱咐(?:道)?|低语|喃喃(?:道)?)[：:，,]?\s*$/;
  const tag = (s: string) => names.find((n) => s.startsWith(n) && says.test(s.slice(n.length)));
  const lead = tag(before);
  if (lead) return { name: lead, line: before + text.slice(start, right) };
  // “去哪儿？”乙答道：“码头。”中的“乙答道”属于下一句。
  const tail = /[：:]$/u.test(after) ? undefined : tag(after);
  if (tail) return { name: tail, line: text.slice(start, right) + after };
}

/** 引号也会框住心里的话。只看这对引号附近的引导语，不能豁免同段的下一次开口。 */
export function unspokenQuote(text: string, start: number, end: number) {
  const left = text.slice(Math.max(0, start - 48), start).trimEnd().split(/[。！？；\n”」』"]/u).at(-1)!;
  const cue = left.replace(/[，,：:]\s*$/u, '').split(/[，,：:]/u).at(-1)!;
  if (/(?:心想|暗想|心中暗道|默念|想起|回忆|想说|没(?:有)?说出口|写在[^，。！？]{0,10})(?:了|着|过|的|那句|一句|那句话|几个字){0,3}$/u.test(cue)
    || /(?:差一?点|险些)(?:就|脱口|直接|忍不住){0,2}(?:问|说|喊)(?:出|出口|他|她|了|一句|那句){0,3}$/u.test(cue)
    || /(?:压下|压住|吞下|咽下|忍住|收回|强压住)[^，。！？]{0,14}(?:句|句话|一声|几个字)$/u.test(cue)) return true;
  const right = text.slice(end, end + 36).trimStart();
  if (/^(?:这句(?:话)?|那句(?:话)?|这几个字|这番话)?(?:还|并|最终|始终|终究)?(?:没(?:有|能)?|未曾|未)说出口/u.test(right)) return true;
  if (/(?:没|未|不)(?:有|曾|能|肯)?(?:把|将)[^，。！？]*$/u.test(cue)) return false;
  if (/^[，,]?(?:又|最终|还是)?(?:把|将)(?:这句话|那句话|这几个字)(?:吞|咽|憋)了?回(?:去|肚里|肚子里)/u.test(right)) return true;
  return /^[，,]?(?:这句话|那句话|这几个字|到了嘴边|被[他她]|又|最终|终于|还是|硬生生地?|生生地?|硬是|重新|悄悄地?){0,5}(?:吞|咽|憋|收)了?回(?:去|肚里|肚子里)/u.test(right);
}


export type Span = { start: number; end: number; kind: 'dream' | 'claim'; unspoken?: boolean };

const pairs: Record<string, string> = { '“': '”', '「': '」', '『': '』', '"': '"' };
const cues = new RegExp('[“”「」『』"]|' + WAKING.source + '|梦见|梦到|梦里|梦中|进入梦境|做了?一?[个场]梦', 'gu');

/** 不用无结尾的“梦见”标记余下整场。引语中的“醒来”也不能把外层的梦截断。 */
export function narrativeSpans(text: string, offset = 0): Span[] {
  const spans: Span[] = [];
  if (!/[梦“「『"]/u.test(text)) return spans;
  const stack: string[] = [];
  let quote = 0, dream: number | undefined;
  for (const m of text.matchAll(cues)) {
    const cue = m[0];
    if (stack.at(-1) === cue) {
      stack.pop();
      const end = m.index + 1;
      // 简短的名称、信号和台词由原句判定。长引语中间可能隔着多个段落。
      if (!stack.length && (end - quote > 110 || /[\r\n]|[。！？!?].+/u.test(text.slice(quote + 1, m.index)))) {
        spans.push({ kind: 'claim', start: offset + quote, end: offset + end, unspoken: unspokenQuote(text, quote, end) });
      }
    } else if (pairs[cue]) {
      // 同一人连说数段，段首可以重复写开引号，只有最后一段有右引号。
      if (stack.at(-1) === pairs[cue] && /[\r\n][ \t　]*$/u.test(text.slice(Math.max(0, m.index - 24), m.index))) continue;
      if (!stack.length) quote = m.index;
      stack.push(pairs[cue]!);
    } else if (!stack.length && cue.length > 1) {
      const prefix = text.slice(Math.max(0, m.index - 20), m.index);
      if (/(?:从未|没|没有|未曾|不会|差点|险些|并非|不要|别)(?:再|又|真的|做过)?$/u.test(prefix)) continue;
      if (WAKING.test(cue)) {
        if (dream !== undefined) spans.push({ kind: 'dream', start: offset + dream, end: offset + m.index });
        dream = undefined;
      } else if (text[m.index + cue.length] !== '的' && !/(?:提起|谈起|谈到|说起|告诉|讲起|回忆起|记得|说)[^，。！？；\n]{0,8}$/u.test(prefix)) {
        dream ??= m.index;
      }
    }
  }
  return spans.sort((a, b) => a.start - b.start);
}

export function enclosing(source: { text: string; offset: number; spans?: Span[] }, at: { start: number; end: number }) {
  const spans = source.spans ?? narrativeSpans(source.text, source.offset);
  // 梦里也能开口说话。外层梦境排在前面，优先于其中的台词。
  return spans.find((s) => s.start <= at.start && at.end <= s.end);
}

/** 摘要常会省去“梦见”或说话人，尤其是整块正文都在梦中或同一段引语里的时候。 */
export function summaryNote(spans: Span[], offset: number, text: string, summary: string) {
  const labels = new Set<string>();
  const compact = (s: string) => s.replace(/[\s\p{P}]/gu, '');
  const detail = compact(summary);
  for (const s of spans) {
    if (s.end - s.start <= 110 || s.end <= offset || s.start >= offset + text.length) continue;
    const label = s.kind === 'dream' ? '梦境' : s.unspoken ? '未说出口' : '引语';
    if (label === '梦境' ? summary.includes('梦') : summary.includes(label)) continue;
    const inner = text.slice(Math.max(0, s.start - offset), s.end - offset);
    if (inner === text || (detail.length >= 4 && compact(inner).includes(detail))) return '（' + label + '）';
    labels.add(label);
  }
  return labels.size ? '（本段含' + [...labels].join('、') + '）' : '';
}

/** 分段后只提示缺少开头的续段，标记不参加检索打分也不写入书稿。 */
export function continuationNotes(raw: string, chunks: string[]) {
  if (chunks.length < 2 || !/[梦“「『"]/u.test(raw)) return [];
  const spans = narrativeSpans(raw);
  if (!spans.length) return [];
  let cursor = 0, i = 0;
  return chunks.map((chunk) => {
    // 段间的空白可能改变。按非空白字符数在原稿中向前移动，重复段落也能对齐。
    while (cursor < raw.length && /\s/u.test(raw[cursor]!)) cursor++;
    const at = cursor;
    let count = chunk.replace(/\s+/gu, '').length;
    while (cursor < raw.length && count > 0) if (!/\s/u.test(raw[cursor++]!)) count--;
    while (i < spans.length && spans[i]!.end <= at) i++;
    const s = spans[i];
    if (!s || s.start >= at) return '';
    return s.kind === 'dream' ? '（段首承接梦境）' : s.unspoken ? '（段首是未说出口的话）' : '（段首承接引语）';
  });
}
