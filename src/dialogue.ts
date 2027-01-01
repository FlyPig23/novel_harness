import type { Language } from './book.js';

export const dialogue = /“[^”]+”|「[^」]+」|"[^"]+"|‘[^’]+’/u;

// Guidance is limited to speech edits. A new request can deliberately change
// the speaker's intention, so keep factual checks separate from delivery.
const delegated = /替我|为我|帮我也?|给我也|也给我|管我叫/u;
const addressed = /(?:当面)?(?:问我|对我说|跟我说|向我说|冲我说|给我说)|我自己开口/u;
const explicitRoles = /(?:^|[。！？.!?\s])(?:说话人是|听话人是|提到的是|The speaker is |The listener is |They are talking about )/iu;

// Require a single biographical introduction in narration. “我叫他过来”
// is an order, and introductions inside quotes can belong to anyone.
function introducedName(context: string) {
  const narration = context.replace(new RegExp(dialogue.source, 'gu'), ' ');
  const names = [...narration.matchAll(/(?:^|[\n。！？])我叫(?![你我他她它])([\p{Script=Han}]{2,4})，(?:是|今年|生于|出生在|管(?:着)?[\p{Script=Han}]{1,6}[，。])/gu)];
  return names.length === 1 ? names[0]![1] : undefined;
}

const overheard = /听见|听到|旁听|躲在|听着/u;
const passingWord = /捎(?:个|句话|话)|带(?:个|句)话|转告|传个话/u;

// The three fields are optional and editable. Only infer a third-person
// name when the narrator is actually listed as the person being discussed.
function bystander(context: string, original: string, note: string) {
  if (!original.includes('我') || addressed.test(note)) return;
  const name = introducedName(context);
  if (!name) return;
  if (!explicitRoles.test(note)) return overheard.test(note) ? name : undefined;
  const ref = /(?:^|[。！？\s])提到的是([^。！？]+)/u.exec(note)?.[1];
  const either = [...note.matchAll(/(?:^|[。！？\s])(?:说话|听话)人是([^。！？]+)/gu)];
  if (ref?.startsWith(name) && !either.some(m => m[1]!.includes(name))) return name;
}

export function speechDirection(before: string, original: string, note: string, fragment: string, language: Language) {
  if (/改成(?:叙述|间接引语|旁白)|不要(?:写)?(?:对白|对话|直接引语)|别让.{0,8}开口|\b(?:indirect speech|no dialogue|into narration|without dialogue)\b/iu.test(note)) return '';
  if (language === 'en') {
    if (!dialogue.test(original) &&
      !/\b(?:speaker|dialogue|reply|answer|tell|tells|says?|aloud|spoken|talking)\b/iu.test(note + fragment)) return '';
    const direct = /\b(?:plainly|blunt(?:ly)?|outright|admit|say it directly)\b/iu.test(note)
      && !/\b(?:not|never|don['’]t|without|avoid)\b[^,.!?]{0,24}\b(?:plainly|blunt(?:ly)?|outright|admit|directly)\b/iu.test(note);
    const delivery = direct ? 'Have the speaker say exactly what happened, in ordinary speech. '
      : "Let the speaker answer the last thing they heard. Use the wish or explanation in the request as direction for the actor. If they need a pretext, let it arise from an ordinary job or object already in the scene. If asked to be blunt, say it plainly. Names, I, you and them belong to the speaker's view, not necessarily the narrator’s. Say it in one breath. ";
    return delivery + 'Except where the author requests a change, keep precisely what the original said about the facts. ' + (/\b(?:me|my|myself)\b/iu.test(note)
      ? 'In the dialogue “I” is the speaker, “you” the listener. If the narrator is neither, refer to them by a relationship or an unambiguous description. Do not invent a gender.' : '');
  }
  const exchange = /^([\p{Script=Han}]{1,6})[跟对朝冲向]([\p{Script=Han}]{1,6})(?:说|问|道)[，,:：]/u.exec(original);
  if (!exchange && !dialogue.test(original) && !/说话人|对白|原话|说一句|说句|开口|话里|打招呼|自己回|[回答接].{0,5}一句(?:话)?|当面|岔开话|咬个耳朵|直说|亲口|用一句|口语|直接回/u.test(note + fragment)) return '';
  const instructions: string[] = [];
  // Use only introductions supplied by the author in the visible context.
  // Explicit directions override any suggested reading of the narrator.
  const third = bystander(before, original, note);
  if (third) {
    instructions.push(`旁听者是${third}，即原句里的“我”。若说话人知道姓名，提到旁听者时单独用全名“${third}”作第三人称，保留原来的疑问或语气。`);
    if (explicitRoles.test(note)) instructions.push(`“${third}”前不加你、我或您。`);
  } else if (!explicitRoles.test(note)) {
    const narrator = introducedName(before);
    if ((delegated.test(note) || (!dialogue.test(original) && delegated.test(original))) && !addressed.test(note)) {
      const start = fragment ? before.split('\n').at(-1) ?? '' : original;
      const parent = /^我(?:爸爸?|妈妈?|父亲|母亲|娘|爹)(?:[对跟朝冲向][\p{Script=Han}]{1,5})?[说问答道喊叫]/u.test(start.trim());
      if (narrator && passingWord.test(original) && /当(?:着)?我(?:的)?面/u.test(note + before)) {
        instructions.push(`传话的人、收口信的人和托人捎话的${narrator}各有其人。对白里用“${narrator}”指明谁托人捎话，口信中属于${narrator}的事也归到这个名字上。`);
      } else if (exchange && /(?:替|帮|给|为)我(?:和|跟|与|、)/u.test(original) && !/^(?:我|我们|咱们|我俩)$/u.test(exchange[2]!)) {
        instructions.push(`${exchange[1]}对${exchange[2]}开口。代办人说“我”，被代办的人另有其人，原句中的叙述者也在其中。若这两人就在旁边，用“他俩”或“这两位”指代。`);
      } else if (parent) instructions.push('叙述者是说话人的孩子。父母向第三人开口替孩子办事时，用“孩子”指代这位叙述者。');
      else instructions.push('省略没交代的性别和称谓。用“这边”或眼前现成的东西代指，直接把活揽到自己身上。');
    } else if (/(?:问我|对我说|跟我说)/u.test(note)) {
      instructions.push('叙述者是听话人，对方开口时用“你”称呼叙述者。');
    }
  }
  if (/[问询]/u.test(original) && /问/u.test(note) && /别叫|别让|不要让|别写|不要写|不要把|别把/u.test(note)) {
    instructions.push('只让人物问出原来那件事。作者对场面和写法的限制留在台词之外。');
  }
  if (/(?:[那这][一两]?天|[这那][一两]?晚|昨[儿天晚]|那夜)/u.test(original)) instructions.push('保留原句具体的时间和对应的事，缩短时也不能漏掉。');
  if (/(?:转述|听来|听说|传闻|递闲话)/u.test(note)) instructions.push('保留消息来源、究竟谁亲耳听到什么，以及那个人原来的把握。');
  const contrast = /嘴上(?:却|还|只)?(?:说|答|回)(?:道)?[：:]?([^，。！？]{1,25})，(?:心里|其实|却又)/u.exec(original);
  if (contrast && !/改口|改成相反|反过来|说实话|承认|坦白|别说|不要说/u.test(note)) {
    instructions.push(`开口先答“${contrast[1]}”，保持这句的意思和肯否。接着拿眼前的事找个借口，心里那层意思留给读者猜。`);
  }
  if (!fragment && /(?:自己回|[回答接].{0,4}一句(?:话)?|话短点|打招呼|直说)/u.test(note) && !/动作|神态|表情/u.test(note)) {
    instructions.push('只要这句台词和必要的说话人提示，省去附加动作。');
  }
  if (!fragment && /一句话|回一句|说一句|答一句|说句/u.test(note) && !/长句|多说|长一[点些]/u.test(note)) {
    instructions.push('让人一口气说得完，最多两个短分句。');
  }
  if (!fragment && !dialogue.test(original) && /[。！？]$/u.test(before.trimEnd())) instructions.push('紧接上文写，不重复上文已经写过的动作。');
  if (!fragment) instructions.push('对白要接上一句，能引出下文的反应。用场上已有的具体物件，不要添道具。让人物用自己的口气说话。本次要求优先。');
  return instructions.join('');
}

// These are prompts to reread the line, never corrections to the manuscript.
// Match new kinship terms only in a request to act on someone else's behalf.
export function roleChecks(language: Language, original: string, replacement: string, note: string, context: string) {
  const quotes = Array.from(replacement.matchAll(new RegExp(dialogue.source, 'gu')),
    m => ({ text: m[0].slice(1, -1), start: m.index + 1 }));
  const spoken = quotes.map(q => q.text).join('\n');
  const en = language === 'en';
  const relevant = en ? /\b(?:for me|on my behalf|instead of me|my (?:share|half|ticket|place)|for (?:the )?narrator)\b/iu.test(note + ' ' + original)
    : (delegated.test(note) || (!dialogue.test(original) && delegated.test(original))) && !addressed.test(note);
  if (!spoken) return { reversed: false, added: [] };
  if (!en) {
    const name = bystander(context, original, note);
    const merged = name && ['你', '您', '我'].map(p => p + name).find(form => spoken.includes(form));
    if (merged && name) {
      const q = quotes.find(q => q.text.includes(merged))!;
      return { reversed: false, added: [merged], starts: [q.start + q.text.indexOf(merged)], name };
    }
  }
  if (!relevant) return { reversed: false, added: [] };
  const group = /(?:替|帮|给|为)我(?:和|跟|与|、)/u.test(original + ' ' + note);
  const relay = !en && passingWord.test(original) && /替我|帮我/u.test(original)
    && /[，。！、,][^，。！、,]{0,12}我(?:还|没|未|已|得|要|正|会|能|在)/u.test(spoken);
  const reversed = !en && (relay || (group && /(?:咱|你|您|我)(?:们俩?|两位|俩|两个)/u.test(spoken))
    || (/(?:给|帮|替|为)[我你您](?:也|再|多|还|来|买|办|拿|要|算)|我也(?:来|要|买|办|拿)|我自己/u.test(spoken)
      && !/(?:我俩|我们|咱俩|咱们|两人|一起|孩子)/u.test(spoken)));
  const forms = en ? /\b(?:(?:my|our|his|her|their|your|the|this|that) (?:little |younger |older |elder )?(?:son|daughter|boy|girl|brother|sister)|him|her|lad|lass)\b/giu
    : /(?:我家?|咱家?|这|那)(?:丫头|小子|儿子|闺女|女儿|弟弟?|妹妹?|哥哥?|姐姐?)|(?<=[替帮给为])[他她](?!们)|(?<=[跟向对])[他她](?=说|讲|提|转告|捎|交代)/gu;
  const known = (context + '\n' + note).toLowerCase();
  // A nearby “她” can refer to the person speaking, not the narrator.
  // Only reuse a pronoun as a beneficiary if it was already used that way.
  const positions = new Map<string, number>();
  for (const q of quotes) for (const match of q.text.matchAll(forms)) {
    const word = match[0];
    if (positions.has(word)) continue;
    if (/^[他她]$/u.test(word)) {
      const verbs = /[跟向对]/u.test(q.text[match.index - 1]!) ? ['跟', '向', '对'] : ['替', '给', '为', '帮'];
      if (verbs.some(verb => known.includes(verb + word))) continue;
      if (explicitRoles.test(note) && !/未(?:说明|指明|交代)性别|别分男女/u.test(note)) continue;
    } else if (known.includes(word.toLowerCase())) continue;
    positions.set(word, q.start + match.index);
    if (positions.size === 3) return { reversed, added: [...positions.keys()], starts: [...positions.values()] };
  }
  return { reversed, added: [...positions.keys()], starts: [...positions.values()] };
}
