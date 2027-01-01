/** English dates are recognized only when both a day and a month are
 * present. "May left" and "Will arrives" need no special name list. */
const months = 'January February March April May June July August September October November December'.split(' ');
const month = '(?:' + months.map((s) => s.slice(0, 3) + '(?:' + (s === 'September' ? 't|' : '') + s.slice(3) + ')?').join('|') + ')\\.?';
const day = '(\\d{1,2})(?:st|nd|rd|th)?';
const date = new RegExp('\\b(?:(' + month + ')\\s+' + day + '|' + day + '\\s+(?:of\\s+)?(' + month + '))(?:,?\\s+(\\d{4}))?\\b', 'gi');
export function englishMonthDays(text: string) {
  return [...text.matchAll(date)].flatMap((m) => {
    const label = (m[1] ?? m[4])!.slice(0, 3).toLowerCase();
    const month = months.findIndex((name) => name.toLowerCase().startsWith(label)) + 1;
    const day = Number(m[2] ?? m[3]);
    const year = m[5] ? Number(m[5]) : undefined;
    const d = new Date(Date.UTC(year ?? 2000, month - 1, day));
    if (d.getUTCDate() !== day || d.getUTCMonth() + 1 !== month) return [];
    return [{ month, day, year, text: m[0], at: m.index }];
  });
}

const small = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const words = new Map([...small.map((s, i) => [s, i] as const), ...tens.map((s, i) => [s, (i + 2) * 10] as const)]);
const cardinal = '(?:(?:' + tens.join('|') + ')(?:[ -](?:' + small.slice(1, 10).join('|') + '))?|' + small.join('|') + ')';
// Keep the match anchored to a scene reference so nearby words in the question
// (for example "one of them") are never rewritten.
export const sceneNumberPattern = '(?:\\d+|' + cardinal + '(?: hundred(?: (?:and )?' + cardinal + ')?)?)(?![ -](?:hundred|thousand|million)\\b)';
const count = new RegExp('\\b(' + cardinal + ')(?: hundred(?: (?:and )?(' + cardinal + '))?)?(?: (thousand|million))?\\b', 'gi');
const value = (phrase: string) => phrase.toLowerCase().split(/[ -]/).reduce((n, s) => n + (words.get(s) ?? 0), 0);
const series = new RegExp('\\b(?:' + small.slice(0, 10).join('|') + '|oh)\\b', 'gi');
const identifier = new RegExp('\\b(?:code|pin|passcode|extension|password|number|digits?)\\b(?: (?:is|was|read))?[,:\\s“"]+('
  + series.source + '(?:[ ,—-]+' + series.source + '){2,29})', 'gi');

/** Normalize a temporary copy only. Date comparison uses the same month/day
 * keys as ISO dates, so two different dates cannot be spliced together. */
export function englishNumerals(text: string, loose: boolean) {
  if (!/[a-z]{2}/i.test(text)) return text;
  const dates = englishMonthDays(text);
  if (dates.length) {
    let at = 0;
    const parts: string[] = [];
    for (const d of dates) {
      parts.push(text.slice(at, d.at), d.year ? d.year + '-' + d.month + '-' + d.day : d.month + '月' + d.day + '日');
      at = d.at + d.text.length;
    }
    text = parts.join('') + text.slice(at);
  }
  text = text.replace(identifier, (whole, digits: string) => whole.slice(0, -digits.length)
    + [...digits.matchAll(series)].map((m) => value(m[0])).join(''));
  text = text.replace(count, (whole: string, first: string, extra: string | undefined, scale: string | undefined, at: number) => {
    // Avoid counting the pronoun in "no one", "the one who" or "one of".
    if (whole.toLowerCase() === 'one') {
      const after = text.slice(at + whole.length);
      if (/\b(?:no|the|some) $/i.test(text.slice(0, at)) || /^ (?:of|who|that|which|was|is|to|more|another|else|by|and|or)\b/i.test(after)) return whole;
      if (!loose && !/^ +[a-z]+\b/i.test(after)) return whole;
    }
    const number = /hundred/i.test(whole) ? value(first) * 100 + (extra ? value(extra) : 0) : value(first);
    return String(number * (!scale ? 1 : scale.toLowerCase() === 'thousand' ? 1000 : 1_000_000));
  });
  return text.replace(/\b(0?[1-9]|1[0-2])(?::([0-5]\d))?\s*([ap])\.?m\b/gi, (_, h, m, meridiem) =>
    String(Number(h) % 12 + (meridiem.toLowerCase() === 'p' ? 12 : 0)).padStart(2, '0') + ':' + (m ?? '00'));
}

export function englishNumberLabel(key: string) {
  return key.replace(/^(\d+)年(?=$|\d)/, '$1-').replace(/(\d+)月(?=$|\d)/, (_, m) => (months[Number(m) - 1] ?? m) + ' ')
    .replace(/(\d+)日$/, '$1').replace(/[- ]$/, '');
}
