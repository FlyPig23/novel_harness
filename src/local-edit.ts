import { diagnostic } from './diagnostics.js';
import { sentenceEnd } from './text.js';
import type { Selection } from './selection.js';

const ranks = 'zero first second third fourth fifth sixth seventh eighth ninth tenth'.split(' ');
const counts = 'zero one two three four five six seven eight nine ten'.split(' ');

function ordinal(s: string): number {
  if (/^\d+$/.test(s)) return Number(s);
  const digits = '零一二三四五六七八九';
  const parts = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(s);
  if (parts) return (parts[1] ? digits.indexOf(parts[1]) : 1) * 10 + digits.indexOf(parts[2]!);
  if (s.length === 1) return digits.indexOf(s);
  if (s === '首句' || s === '头一句') return 1;
  const rank = ranks.indexOf(s.toLowerCase());
  if (rank > 0) return rank;
  return counts.indexOf(s.toLowerCase());
}

// Require both an exclusive instruction and a concrete location. "第二段太慢" is just feedback.
const num = '[零一二三四五六七八九十0-9]+';
const para = String.raw`(?:原稿(?:的)?)?第\s*(?<paragraph>${num})\s*段`;
const sent = `的?(?<sentence>头一句|首句|第${num}句)话?`;
const zh = new RegExp(
  /(?:^|[，。！？；、,\s])(?:请|麻烦)?只(?:改动?|修改|润色|重写|把|将)\s*/.source +
  para + `(?:${sent})?` + /(?=$|[\s，。！？；：,.!?:]|换成|改成|替换为|改为|其余|其他)/.source, 'u');
// "第二段头一句…只改这一句" must refer to just one location.
const referenced = new RegExp('^' + para + sent + `(?:(?!第${num}[段句]).)*?` +
  /[，。；！？\s]只(?:改|修改|润色)这(?:一)?句/.source, 'u');
const rank = ranks.slice(1).join('|');
const en = new RegExp(
  /(?:^|[.!?,;:]\s*)(?:please )?only (?:edit|change|revise|rewrite|replace|polish) (?:the )?/.source +
  `(?:(?<sentence>${rank}) sentence (?:of|in) (?:the )?)?` +
  `(?:paragraph (?<paragraph>[0-9]+|${counts.slice(1).join('|')})|(?<ordinal>${rank}) paragraph)` +
  /\b(?=$|[.,!?:;]|\s+(?!and\b|or\b|through\b|to \d))/.source, 'i');

// Only complete, quoted commands qualify. Preserve apostrophes inside
// quoted words. Extra requests (tone, syntax, a second edit) need an editor.
const token = String.raw`(?:“([^”\r\n]+)”|‘((?:[^’\r\n]|(?<=[a-z])’(?=[a-z]))+)’|「([^」\r\n]+)」|『([^』\r\n]+)』|"([^"\r\n]+)"|'((?:[^'\r\n]|(?<=[a-z])'(?=[a-z]))+)')`;
const rest = String.raw`\s*(?:[，,。.;；]?\s*(?:(?:其余|其他|其它)(?:地方|内容|的)?(?:一(?:个)?字)?(?:都|也)?(?:不动|别动|不改|别改|不变|照旧|保持原样|逐字照旧)(?:[，,]连标点(?:都|也)?(?:别动|不动|别改|不改))?|(?:and )?(?:leave|keep) (?:the rest|everything else) (?:unchanged|as is|alone)))?\s*[。.!！]?$`;
const verb = String.raw`(?:改成|改为|换成|替换成|替换为|with\b|to\b)`;
const literal = new RegExp(String.raw`^\s*${verb}\s*[:：]?\s*${token}${rest}`, 'iu');
const swap = new RegExp(String.raw`^(?:(?:请)?(?:只)?(?:把|将)|(?:please )?(?:only )?(?:replace|change) )\s*${token}\s*${verb}\s*${token}${rest}`, 'iu');
const selectedSwap = new RegExp(String.raw`^(?:(?:请)?(?:把选中(?:的文字|部分))?(?:改成|换成|改为|替换为)|(?:please )?(?:replace|change)(?: (?:this|the selection|it))? (?:with|to)\b)\s*${token}${rest}`, 'iu');

// The writer named a target but wants the model to suggest the wording.
// Never treat a quoted example or an ordinary critique as an edit boundary.
const onlyPhrase = new RegExp(String.raw`^(?:(?:请)?(?:只|仅)(?:改动?|修改|动|润色|重写)|(?:please )?only (?:edit|change|revise|rewrite|polish) (?:the (?:phrase|words?) )?)\s*${token}\s*(?:这(?:一)?(?:小段|小截|几个字|句|一处|部分))?(?=$|[，,。.;；:：!?！？])`, 'iu');

function invalid(zh: string, en: string, language: 'zh' | 'en'): never {
  throw Object.assign(new Error(diagnostic(zh, en, language)), { status: 400 });
}

function swapRange(text: string, note: string, language: 'zh' | 'en'): Selection | undefined {
  const pair = swap.exec(note)?.slice(1).filter((s): s is string => !!s);
  if (!pair) return;
  const [needle, replacement] = pair as [string, string];
  return { ...uniqueRange(text, needle, language), replacement };
}

function uniqueRange(text: string, needle: string, language: 'zh' | 'en') {
  const start = text.indexOf(needle);
  if (start < 0) invalid('找不到引号里的原文，请核对选区和标点。', 'The quoted text was not found. Check the selection and punctuation.', language);
  if (text.lastIndexOf(needle) !== start) invalid('这段原文出现不止一次，请只选中要替换的那一处。', 'More than one match. Select only the occurrence you want to change.', language);
  return { start, end: start + needle.length };
}

function phraseRange(text: string, note: string, language: 'zh' | 'en') {
  const needle = onlyPhrase.exec(note)?.slice(1).find(Boolean);
  if (needle?.trim()) return uniqueRange(text, needle, language);
}

/** Resolve offsets against the submitted text, before opening a model connection. */
export function previewRange(draft: string, from: number, to: number, note: string, language: 'zh' | 'en'): Selection {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from || to > draft.length) {
    invalid('选区已变化，请重新选择。', 'Invalid selection. Please select the passage again.', language);
  }
  const selected = from < to;
  const region = selected ? draft.slice(from, to) : draft;
  note = note.trim();
  const exact = selected && (swapRange(region, note, language) ?? phraseRange(region, note, language));
  if (exact) {
    return { ...exact, start: exact.start + from, end: exact.end + from };
  }
  if (!selected) {
    const located = locateEdit(draft, note, language);
    if (located) return located;
  }
  if (!region.trim() || /[\r\n]/.test(region.trim())) {
    invalid('请在一段里选中文字，或在要求里指明「只改第二段」等位置。',
      'Select a passage within one paragraph or specify a location such as “Only edit paragraph 2”.', language);
  }
  const start = (selected ? from : 0) + region.length - region.trimStart().length;
  const end = (selected ? from : 0) + region.trimEnd().length;
  const replacement = selectedSwap.exec(note)?.slice(1).find(Boolean);
  return replacement ? { start, end, replacement } : { start, end };
}

export function locateEdit(draft: string, note: string, language: 'zh' | 'en'): Selection | undefined {
  note = note.trim();
  const swap = swapRange(draft, note, language) ?? phraseRange(draft, note, language);
  if (swap) return swap;
  const match = zh.exec(note) ?? referenced.exec(note) ?? en.exec(note);
  if (!match?.groups) return undefined;
  const n = ordinal((match.groups.paragraph ?? match.groups.ordinal)!);
  const sentence = match.groups.sentence;
  const paragraph = [...draft.matchAll(/[^\r\n]+/g)].filter(m => m[0].trim())[n - 1];
  if (!paragraph) throw new Error(diagnostic(
    '在原稿中找不到指定的段落，请按非空段落从 1 开始计数。',
    'Paragraph not found. Count nonempty paragraphs starting at 1.', language));
  let text = paragraph[0];
  let offset = paragraph.index;
  if (sentence) {
    const i = sentence.startsWith('第') ? ordinal(sentence.slice(1, -1)) : ordinal(sentence);
    const ends = [0, ...Array.from(text.matchAll(sentenceEnd), m => m.index + m[0].length)];
    if (text.slice(ends.at(-1)).trim()) ends.push(text.length);
    if (i < 1 || i >= ends.length) throw new Error(diagnostic(
      '指定的段落里没有这一句，请核对句子序号。',
      'Sentence not found in the selected paragraph. Check the sentence number.', language));
    offset += ends[i - 1]!;
    text = text.slice(ends[i - 1], ends[i]);
  }
  const range = { start: offset + text.length - text.trimStart().length, end: offset + text.trimEnd().length };
  const replacement = literal.exec(note.slice(match.index + match[0].length))?.slice(1).find(Boolean);
  return replacement ? { ...range, replacement } : range;
}
