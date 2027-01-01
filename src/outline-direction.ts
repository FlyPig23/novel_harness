import { quoteMarks } from './english-evidence.js';
import { quotedRequirements } from './intent.js';
import { unspokenQuote } from './narration.js';

// 只有保留原话和问完停笔两项都明确时，才把框架末尾的问句交给末句校验。
const keepQuestion = {
  zh: /(?:^|[，,。！？；;\n])\s*(?:请|务必|必须)?(?:逐字|原样)?保留(?:[\p{Script=Han}]{1,6}的?)?最后[那一]句(?:的)?原话[，,。；;\s]+问完(?:这句)?(?:就|便|立即|马上)?停笔(?=[，,。！；;\s]|$)/u,
  en: /(?:^|[.,;!\n])\s*(?:please )?(?:keep|preserve) (?:the |his |her |their )?(?:last|final) (?:line|question) (?:verbatim|exactly|word for word|unchanged)[.,;\s]+(?:and )?stop (?:right |immediately )?(?:there|after (?:the question|it|(?:he|she|they) asks?))(?=[.,;!\s]|$)/i,
};

export function outlineDirection(direction: string, outline: string, language: 'zh' | 'en'): string {
  // 已有指定结尾时不再推断，避免覆盖作者另给的末句。
  if (!keepQuestion[language].test(direction) || quotedRequirements(direction).some((r) => r.ending)) return direction;
  const text = quoteMarks(outline.trimEnd());
  const quote = /([“「『"])([^“「『"”」』\r\n]{1,179}[？?])([”」』"])$/u.exec(text);
  if (!quote || '“「『"'.indexOf(quote[1]!) !== '”」』"'.indexOf(quote[3]!)) return direction;
  if (unspokenQuote(text, quote.index, text.length)) return direction;
  const prefix = text.slice(0, quote.index).trimEnd();
  if (/(?:没|未|想|不|不敢|准备|打算)(?:有|能|要)?(?:问|说)(?:道)?[：:,，]?$/u.test(prefix)
    || /\b(?:did not|never|might|could|would|to) (?:say|ask)[:,]?$/i.test(prefix)) return direction;
  const spoken = language === 'zh' ? /(?:问|问道|问了(?:一句|声)|说|说道)[：:,，]?$/u : /\b(?:asks?|asked|says?|said)[:,]?$/i;
  const separate = /[。！？.!?」』”"]\s*\n\s*$/u.test(text.slice(0, quote.index));
  if (prefix && !spoken.test(prefix) && !separate) return direction;
  return direction + (language === 'zh' ? '\n最后一句逐字写：“' + quote[2] + '”' : '\nEnd with the exact line: "' + quote[2] + '"');
}

/** A numbered destination on its own doesn't show a request to be connected.
 * Check the incoming channel and the request independently. Don't infer a
 * transfer from an ambiguous number, negation, or a changed author brief. */
export function callBeats(outline: string, note: string, language: 'zh' | 'en') {
  const beats: { instruction: string; present: (text: string) => boolean }[] = [];
  if (!outline || /省略|取消|改成|改为|不写|不用写|不要写|改掉|删去|不再|\b(?:omit|instead|skip|replace|remove)\b/iu.test(note)) return beats;
  const en = language === 'en';
  const inbound = en
    ? /\b(outside|external|internal|inside) (?:line rings|call comes in|call rings|call arrives)\b/i
    : /(?:^|[。！？；，\n])(?:一通|一个)?(外线|内线)(?:电话|来电)?(?:打进来|打了进来|响起|响了|接进来)/u;
  const line = inbound.exec(outline)?.[1];
  if (line && !/(?:内线.{0,24}外线|外线.{0,24}内线|(?:external|outside).{0,50}(?:internal|inside)|(?:internal|inside).{0,50}(?:external|outside))/iu.test(outline)) {
    const external = /外线|outside|external/i.test(line);
    const source = en ? (external ? /\b(outside|external)\b/i : /\b(internal|inside)\b/i)
      : (external ? /外线|外头打来|外面打来/ : /内线|内部分机/);
    beats.push({
      instruction: en ? `Establish that the incoming call is on the ${line} line.` : `来电时写明接到的是${line}电话。`,
      present: text => text.split(/[。！？!?\n]/).some(s => source.test(s) && !/(?:不通|没接通|哪能|哪还|不能|无法|并非|不是|打不通)/.test(s)),
    });
  }
  const request = en
    ? /\b(?:asks?|asked|wants?|wanted) (?:\w+ )?(?:to be )?(?:put through to|connected to|transferred to) (?:room |extension )?(\d{2,8})\b/i
    : /(?:^|[^没别不未])(?:要|让|请|要求)(?:他|她|前台|接线员|我)?(?:帮忙|帮我|帮他|给他|给我)?转(?:接)?(?:到|至|去)?\s*(\d{2,8})(?!\d)/u;
  if (!/(?:电话|来电|外线|内线|听筒|转接|\b(?:call|line|phone|caller)\b)/i.test(outline)) return beats;
  const number = request.exec(outline)?.[1];
  if (number && !/(?:没|不|未|别)(?:有|再)?(?:要|让|请|要求).{0,12}转|\b(?:never|not)\s+(?:asked|wanted)/iu.test(outline)) {
    const cue = en ? /\b(?:transfer|put|connect|through|ask|request|extension|please|wants?|give me)\w*\b/i : /转|接到|接通|请接|要找|找一下|麻烦|帮我接/;
    const destination = new RegExp('(?<![0-9])' + number + '(?![0-9])');
    beats.push({
      instruction: en ? `Have the caller ask to be connected to ${number} before the operator acts.`
        : `接听者动手前，写出来电人要求转接 ${number} 的话。`,
      present: text => text.split(/[。！？!?;\n.]/).some(s => {
        const at = s.search(destination);
        return at >= 0 && cue.test(s.slice(Math.max(0, at - 75), at + number.length + 12));
      }),
    });
  }
  return beats;
}
