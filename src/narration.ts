import { clipWhole, tailParagraphs } from './text.js';
import { english, englishCognition, englishDream, englishNegation, englishTerms, englishWake, escaped, hasName, quoteMarks } from './english-evidence.js';

/** 分块前先读同一场里成对的边界。只保存原始 UTF-16 区间，正文仍按原来的预算提取。 */
export const DREAM = new RegExp('梦中|梦到|梦见|梦里|梦境|做[了的]?梦|一[场个]梦|幻觉|幻想中|' + englishDream.source, 'iu');
const wakingZh = /(?:从|自)(?:睡梦|梦境|噩梦|美梦|梦)[中里](?:一下子|猛地|突然|慢慢地?)?(?:惊醒|醒过?来|醒了)|梦醒(?:时|后|了)?|(?<!没|别|未|叫|唤|摇|吵|弄)醒(?:过?来|了)|惊醒|回到现实|现实中/;
export const WAKING = new RegExp(wakingZh.source + '|' + englishWake.source, 'iu');

/** 短梦没有明示结束时只看邻近叙述。已经结束的台词、否认做梦和后文另起的梦不能改变这一句。 */
export function localDream(before: string, evidence: string, after: string) {
  const inQuote = /(?:^|[“「『"])[^“”「」『』"]*[”」』"]/gu;
  if (english(evidence)) {
    // Explicit waking closes the dream immediately. A later dream in a
    // different sentence does not inherit this sentence's facts.
    const nearby = before.replace(/[“"][^“”"]*[”"]/g, '').split(/\n/).at(-1)!;
    const strip = (s: string) => s.replace(/\b(?:never|not|didn['’]t|did not|hadn['’]t|had not)\s+(?:dream(?:t|ed|ing)?|wake(?: up)?)\b/gi, '');
    if (englishDream.test(strip(evidence))) return true;
    if (englishWake.test(strip(evidence))) return false;
    if (englishDream.test(strip(nearby).split(englishWake).at(-1)!)) return true;
    return /^(?:[.“”"!? ]+)?(?:it|that|this|the whole thing) (?:had been|was) (?:all |just |only )*a (?:dream|nightmare)\b/i.test(after);
  }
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
  if (english(text.slice(start, right)) || names.some(english)) {
    // Include the original spaces and comma so locate() can return a contiguous span.
    const left = text.slice(Math.max(0, start - 100), start);
    const next = text.slice(right, right + 100);
    const verb = '(?:said|says|asked|asks|replied|answered|added|whispered|muttered|shouted|called|yelled|cried|insisted|admitted|warned|reported|explained|lied|told)';
    const adv = '(?:[a-z]+ly\\s+)?';
    for (const name of [...names].filter(Boolean).sort((a, b) => b.length - a.length)) {
      const speaker = escaped(name);
      const tag = '(?:' + speaker + '\\s+' + adv + verb + '|' + verb + '\\s+' + speaker + ')';
      const lead = left.match(new RegExp('(?<![a-z])' + tag + '(?:\\s+(?:to\\s+)?[a-z]+){0,2}[,:]?\\s*$', 'i'));
      if (lead && !/[.!?\r\n]/.test(lead[0])) return { name, line: lead[0] + text.slice(start, right) };
      const tail = next.match(new RegExp('^[ ,]*' + tag + '\\b(?!\\s*[:“"])', 'i'));
      if (tail) return { name, line: text.slice(start, right) + tail[0] };
    }
  }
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
  const prefix = text.slice(Math.max(0, start - 100), start).trimEnd();
  const suffix = text.slice(end, end + 70).trimStart();
  if (/\b(?:thought(?: to (?:her|him|my)self)?|wondered|remembered|thought silently|nearly (?:said|asked)|almost (?:said|asked)|wanted to (?:say|ask)|wrote(?: down)?|read silently|never said|held back)[,: ]*$/i.test(prefix)
    || /^(?:(?:she|he|they|i|\w+) (?:thought|wondered|wrote|remembered|never said|almost said)|(?:the words |it )?(?:remained unspoken|went unsaid|never left (?:her|his|their|my) lips))\b/i.test(suffix)) return true;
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

export const UNANSWERED_NOTE = '提问后未见明确答复';

/** 旁白里的自问也会被摘要改成“已经意识到”。只回查带明确肯定动词的分句，
 * 其末尾八字须只在疑问里出现。找不到独立叙述时保留问号，不推断答案或提问者。 */
export function questionOnlyExcerpt(text: string, summary: string) {
  if (!/[？?]/u.test(text) || summary.includes('（原文节选')) return;
  if (english(text)) {
    if (summary.startsWith('[Excerpt') || englishNegation.test(summary) || /\b(?:if|whether|maybe|might|perhaps)\b|\?/i.test(summary)) return;
    const learned = [...summary.matchAll(englishCognition)][0];
    if (!learned) return;
    const words = englishTerms(summary.slice(learned.index + learned[0].length));
    if (words.length < 2) return;
    const hits = (text.match(/[^.!?;\r\n]+[.!?;]?/g) ?? []).filter((s) => words.slice(-2).every((w) => englishTerms(s).includes(w)));
    if (!hits.length || !hits.every((s) => s.endsWith('?')) || /\?\s*[”"]?\s*[“"]?(?:yes|indeed|right|correct)\b/i.test(text)) return;
    return '[Excerpt] ' + clipWhole((text.length <= 150 ? text : hits[0]!).replace(/\s+/g, ' ').trim(), 150);
  }
  const learned = /(?:意识到|发现|确认|证实|得知|知道|明白|弄清)(?:了)?([^，,。；;！!？?\r\n]{8,})/gu;
  const key = (s: string) => s.replace(/\s+|[这那]个/gu, '');
  let lines: string[] | undefined;
  for (const m of summary.matchAll(learned)) {
    const left = summary.slice(0, m.index).split(/[，,。；;！!？?\r\n]/u).at(-1)!;
    if (/(?:未|不|没|无法|不能|难以|拒绝|试图|想|要|待|能否|是否|猜测|怀疑|可能|以为|如果|或许|似乎)(?:有|曾|能|会|敢|已|已经|真正|完全|最终|终于|去){0,3}$/u.test(left)
      || /是否|能否|会不会|也许|可能|或许|大概|似乎|究竟|到底/u.test(m[1]!)
      || /[?？]/u.test(summary.slice(m.index).split(/[。！!；;\r\n]/u)[0]!)) continue;
    const anchor = [...key(m[1]!).replace(/[中里了]$/u, '')].slice(-8).join('');
    if (!/^[\p{Script=Han}\d]{8}$/u.test(anchor)) continue;
    lines ??= text.split(/(?<=[。！？?!；;\r\n])/u);
    const hits = lines.filter((line) => key(line).includes(anchor));
    if (!hits.length || !hits.every((line) => /[？?]$/u.test(line) && !/为何|为什么|怎么会/u.test(line))) continue;
    const question = hits[0]!;
    const end = text.indexOf(question) + question.length;
    if (/^[”」』"\s]*(?:[“「『"])?(?:是的|没错|确实如此|正是如此|对的)[，,。！!]/u.test(text.slice(end))) continue;
    const raw = text.replace(/[\r\n]+/gu, ' ').trimEnd();
    if (raw.length <= 150) return '（原文节选）' + raw;
    const focus = tailParagraphs(question, 80).trim();
    const after = tailParagraphs(text.slice(end), 24).trim().replace(/^[，,；;]\s*/u, '');
    const before = clipWhole(text.slice(0, end - question.length), 144 - focus.length - after.length);
    return '（原文节选）' + [before, focus, after].filter(Boolean).join(' …… ').replace(/[\r\n]+/gu, ' ');
  }
}

/** 有的摘要把提问者写成了已经得到答复的人。只在末次问话有署名，且紧接着明写
 * 没回答时回到原文。不能因此断定他不知道，也可能另有消息来源。 */
export function unansweredExcerpt(text: string, summary: string, cast: string[][]) {
  if (english(text)) {
    const q = [...quoteMarks(text).matchAll(/[“"]([^”"\r\n]{1,245}\?)[”"]/g)].at(-1);
    if (!q) return;
    const end = q.index + q[0].length;
    const after = text.slice(end);
    const silent = /\b(?:no one (?:answered|replied|responded|spoke)|no (?:answer|reply|response)|(?:never|did not|didn['’]t) (?:answer|reply|respond|speak)|(?:kept|remained|stayed|was) silent|silence)\b/i.exec(after);
    if (!silent || silent.index > 100 || unspokenQuote(text, q.index, end) || /[“"]|\b(?:answered|replied|responded|nodded|explained|wrote|told)\b/i.test(after.slice(silent.index + silent[0].length))) return;
    const speaker = taggedSpeech(text, q.index, end, cast.flat())?.name;
    if (!speaker) return;
    const forms = cast.find((group) => group.includes(speaker))!;
    const asserted = (s: string) => forms.some((n) => hasName(s, n) && s.split(n).slice(1).some((tail) =>
      /^\s+(?:(?:then|now|finally|already|had|has)\s+)*(?:knew|knows|understood|confirmed|discovered|learned|learnt|found out|heard the answer)\b/i.test(tail)));
    const context = clipWhole(text.slice(Math.max(text.lastIndexOf('\n', q.index) + 1, q.index - 48)).replace(/\s+/g, ' '), 130);
    const excerpt = asserted(summary) && !asserted(text) ? '[Excerpt, no clear reply] ' + context : undefined;
    return { speaker, question: text.slice(q.index, end), context, excerpt };
  }
  const learned = /^(?:由此|据此|已经|终于|通过提问|从回答中|从答复中){0,2}(?:确认|证实|得知|知道|获悉|弄清|听到(?:了)?答复)(?!是否|一下|一番)/u;
  const silent = /(?:没(?:有)?|并未|未曾|始终未|未|不曾|没有人|无人)(?:当场|立刻|马上|当即|立即|正面|直接|作出|给予)?(?:回答|回应|作答|答复|答话|开口|出声)/u;
  if (!silent.test(text)) return;
  const quotes = [...text.matchAll(/[“「『"]([^”」』"\r\n]{1,180})[”」』"]/gu)];
  const q = quotes.at(-1);
  if (!q || !/[？?]$/u.test(q[1]!)) return;
  const end = q.index + q[0].length;
  const after = text.slice(end);
  const quiet = silent.exec(after.slice(0, 80));
  if (!quiet || unspokenQuote(text, q.index, end)
    || /(?:不是|并非|不能说|并不是|哪有)$/u.test(after.slice(0, quiet.index))
    || /告诉了?|回答(?:了|说|道)|答(?:道|了|复说)|报出|说出|开口道|发了消息/u.test(after.slice(quiet.index + quiet[0].length))
    || /[“「『"]|(?:随后|随即|接着|终于|后来|还是|才|转而|却|又).{0,8}(?:告诉|回答|答复|开口|说|答道|回应)|点头|摇头|发来|发去|写给|看到了|听到了/u.test(after)) return;
  const names = cast.flat();
  let speaker = taggedSpeech(text, q.index, end, names)?.name;
  // “……？”某人低声问，……，“……？”只继承同段内前半句的明确署名。
  const prev = quotes.at(-2);
  if (!speaker && prev) {
    const gap = text.slice(prev.index + prev[0].length, q.index);
    const who = taggedSpeech(text, prev.index, prev.index + prev[0].length, names)?.name;
    if (who && gap.startsWith(who) && !/[。！？\r\n]/u.test(gap) && !names.some((n) => n !== who && gap.includes(n))) speaker = who;
  }
  const forms = cast.find((group) => speaker && group.includes(speaker));
  const asserted = (s: string) => forms?.some((name) => s.split(name).slice(1).some((tail) => learned.test(tail)));
  if (!speaker) return;
  const note = '（原文节选，' + UNANSWERED_NOTE + '，旁白不能充当答话）';
  const leading = tailParagraphs(text.slice(text.lastIndexOf('\n', q.index) + 1, q.index), 58);
  const line = (leading + text.slice(q.index)).replace(/[\r\n]+/gu, ' ').trim();
  const context = clipWhole(line, 160 - note.length);
  // 摘要本身准确时也保留本次问话供知情问答核对，不改动摘要。
  const excerpt = asserted(summary) && !asserted(text) ? note + context : undefined;
  return { excerpt, speaker, question: q[0], context };
}

const pairs: Record<string, string> = { '“': '”', '「': '」', '『': '』', '"': '"' };
const cues = new RegExp('[“”「」『』"]|' + WAKING.source + '|梦见|梦到|梦里|梦中|进入梦境|做了?一?[个场]梦|' + englishDream.source, 'giu');

/** 不用无结尾的“梦见”标记余下整场。引语中的“醒来”也不能把外层的梦截断。 */
export function narrativeSpans(text: string, offset = 0): Span[] {
  const spans: Span[] = [];
  if (!/[梦“「『"‘']/u.test(text) && !englishDream.test(text)) return spans;
  const stack: string[] = [];
  let quote = 0, dream: number | undefined;
  for (const m of quoteMarks(text).matchAll(cues)) {
    const cue = m[0];
    if (stack.at(-1) === cue) {
      stack.pop();
      const end = m.index + 1;
      // 简短的名称、信号和台词由原句判定。长引语中间可能隔着多个段落。
      if (!stack.length && (end - quote > 110 || /[\r\n]|[。！？!?].+|\.\s+\w/u.test(text.slice(quote + 1, m.index)))) {
        spans.push({ kind: 'claim', start: offset + quote, end: offset + end, unspoken: unspokenQuote(text, quote, end) });
      }
    } else if (pairs[cue]) {
      // 同一人连说数段，段首可以重复写开引号，只有最后一段有右引号。
      if (stack.at(-1) === pairs[cue] && /[\r\n][ \t　]*$/u.test(text.slice(Math.max(0, m.index - 24), m.index))) continue;
      if (!stack.length) quote = m.index;
      stack.push(pairs[cue]!);
    } else if (!stack.length && cue.length > 1) {
      const prefix = text.slice(Math.max(0, m.index - 20), m.index);
      if (/(?:从未|没|没有|未曾|不会|差点|险些|并非|不要|别)(?:再|又|真的|做过)?$|\b(?:never|not|nearly|almost|hadn['’]t)\s+$/iu.test(prefix)) continue;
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
  const en = english(text);
  const compact = (s: string) => s.replace(/[\s\p{P}]/gu, '');
  const detail = compact(summary);
  for (const s of spans) {
    if (s.end - s.start <= 110 || s.end <= offset || s.start >= offset + text.length) continue;
    const label = en ? s.kind === 'dream' ? 'dream' : s.unspoken ? 'unspoken' : 'quotation'
      : s.kind === 'dream' ? '梦境' : s.unspoken ? '未说出口' : '引语';
    if (label === '梦境' ? summary.includes('梦') : summary.includes(label)) continue;
    const inner = text.slice(Math.max(0, s.start - offset), s.end - offset);
    if (inner === text || (detail.length >= 4 && compact(inner).includes(detail))) return en ? '[' + label + '] ' : '（' + label + '）';
    labels.add(label);
  }
  return !labels.size ? '' : en ? '[Includes ' + [...labels].join(', ') + '] ' : '（本段含' + [...labels].join('、') + '）';
}

/** 分段后只提示缺少开头的续段，标记不参加检索打分也不写入书稿。 */
export function continuationNotes(raw: string, chunks: string[]) {
  if (chunks.length < 2 || (!/[梦“「『"‘']/u.test(raw) && !englishDream.test(raw))) return [];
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
    if (english(chunk)) return s.kind === 'dream' ? '[Dream continues] ' : s.unspoken ? '[Unspoken thought continues] ' : '[Quotation continues] ';
    return s.kind === 'dream' ? '（段首承接梦境）' : s.unspoken ? '（段首是未说出口的话）' : '（段首承接引语）';
  });
}
