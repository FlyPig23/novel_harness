/** Local lexical checks for English manuscript evidence. Never stem, fold case or
 * normalize punctuation in the saved citation or its UTF-16 coordinates. */
export function english(s: string) {
  if (!/[a-z]/i.test(s)) return false;
  if (!/\p{Script=Han}/u.test(s)) return true;
  // A Chinese sentence containing a Latin name or an ID still uses Chinese grammar.
  return (s.match(/[a-z]+/gi)?.length ?? 0) > (s.match(/\p{Script=Han}/gu)?.length ?? 0);
}

export function escaped(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function hasName(text: string, name: string) {
  if (!name || !text.includes(name)) return false;
  return !/[a-z]/i.test(name) || new RegExp('(?<![\\p{Script=Latin}\\d])' + escaped(name) + '(?![\\p{Script=Latin}\\d])', 'u').test(text);
}

/** Treat British-style dialogue like double quotes for boundary checks only.
 * Keep apostrophes inside words and preserve UTF-16 offsets into the original. */
export function quoteMarks(text: string) {
  if (!/['‘]/u.test(text) || !english(text)) return text;
  return text.replace(/(?<![\p{L}\p{N}])['‘](?=\S)([^\r\n]{1,280}?)['’](?![\p{L}\p{N}])/gu, '“$1”');
}

const stop = new Set(('a an and as at about be been being but by can could did do does for from had has have he her hers him his i if in into is it its me my ' +
  'of on or our she so that the their them there they this to was we were what when where which who whose why will with would you your').split(' '));

const variants = new Map<string, string>();
for (const row of [
  'know knows knew known knowing', 'hear heard hears hearing', 'see saw seen sees', 'find found finds finding',
  'take took taken takes taking', 'give gave given gives giving', 'get gets got gotten', 'leave left leaves leaving',
  'tell told tells', 'say said says', 'buy buys bought buying', 'send sends sent', 'hide hid hidden hides hiding',
  'break broke broken breaks', 'go went gone goes', 'hold holds held holding', 'keep keeps kept', 'bring brings brought',
  'possess possesses possessed own owns owned', 'hand handed hands', 'sell sold sells', 'deliver delivered delivers',
  'make makes made', 'lose loses lost', 'write writes wrote written', 'steal stole stolen', 'move moved moves moving',
  'live lived lives living', 'learn learned learnt learns', 'believe believed believes', 'think thought thinks',
  'passphrase passphrases password passwords', 'key keys', 'turn turned turns turning',
  'cause caused causes', 'realize realized realises realised realizes',
]) {
  const words = row.split(' ');
  for (const w of words) variants.set(w, words[0]!);
}

export function englishTerms(s: string): string[] {
  const words = s.toLowerCase().replace(/[’']s\b/g, '').replace(/n[’']t\b/g, ' not').match(/[\p{Script=Latin}0-9]+/gu) ?? [];
  return words.filter((w) => (w.length > 1 || /^\d$/.test(w)) && !stop.has(w)).map((w) => variants.get(w)
    ?? (w.length > 4 && /[^suia]s$/.test(w) ? w.slice(0, -1) : w));
}

export function shareTopic(a: string, b: string) {
  const terms = new Set(englishTerms(a));
  return englishTerms(b).some((t) => terms.has(t));
}

export const englishNegation = /\b(?:no(?!t?\s+only)|not(?!\s+only)|never|nobody|nothing|neither|nor|cannot|without|denie[ds]|unable)\b|n['’]t\b/i;
export const englishPronoun = /^(?:(?:then|therefore|later|finally|however|instead|afterwards?|as a result)[, ]+)?(she|he|it|they)\b/i;
export const englishReport = /\b(?:said|says?|told|claimed|claims|announced|reported|lied|admitted|confessed|shouted|whispered|replied|remarked|declared|answered|asked|rumou?rs?|rumou?red|hearsay|allegedly|according to|reportedly|unconfirmed)\b/i;
export const englishBelief = /\b(?:believ(?:es?|ed|ing)|thinks?|thought(?!\s+(?:of|about))|suspect(?:s|ed)?|guess(?:es|ed)?|suppose[ds]?|assum(?:es?|ed)|imagin(?:es?|ed)|seem(?:s|ed)?|perhaps|probably|maybe|apparently|might|may have|convinced|mistakenly)\b/i;
export const englishHypothesis = /\b(?:if|unless|supposing|whether|hypothetically|would have|could have|what if|in case|had it not been)\b/i;
export const englishPending = /\b(?:plans? to|planned to|planning to|intends? to|intended to|intending to|about to|hope[ds]? to|tries to|try to|tried to|trying to|wants? to|wanted to|almost|nearly|will(?!['’]s\b|\s+(?:was|is|knew|knows|heard|hid|held|kept|carried|learned|learnt|has|had|saw|took|gave|said|asked|left|went|came|found|wrote|stood|readied|believed|opened|locked|broke|closed|turned|dropped|bought|stole|discovered|shot|died|caused)\b)|going to|proposed to|was to|were to|expects? to|expected to|preparing to|prepared to|would soon|(?:at |a |the )?risk of|in danger of|tomorrow)\b/i;
export const englishOmittedDenial = /(?:\b(?:not|never|without|no|failed to|refused to|unable to|cannot)|n['’]t)(?:\s+(?:yet|really|actually|quite|fully|ever|even|personally|directly|been|be|have)){0,3}\s*$/i;
export const englishDream = /\b(?:dreamt|dreamed|dreaming|in (?:a |the |her |his |their |my )?(?:dream|nightmare|vision)|(?:had|was|just|only) (?:just |only )?a (?:dream|nightmare|hallucination)|hallucinated)\b/i;
export const englishWake = /\b(?:woke(?: up)?|awoke|awakened|wakes? up|back to reality|in reality|back in the real world|in real life|the dream ended)\b/i;
export const englishNoKnow = /\b(?:unaware|oblivious|ignorant|unconscious of|in the dark|(?:knew|knows?|heard|saw|learned|learnt) nothing|(?:has|have|had) no (?:idea|knowledge|clue)|(?:failed|unable) to (?:hear|see|recognize|learn)|(?:did not|does not|do not|has not|had not|have not|could not|can not|was not|were not|is not|are not|not|cannot|never|[a-z]+n['’]t)(?:\s+(?:yet|even|really|quite|ever|fully|actually|clearly|manage to|been)){0,3}\s+(?:know|knew|known|aware|hear|heard|learn|learned|learnt|see|saw|seen|discover|discovered|notice|noticed|understand|understood|realize|realise|realized|realised|catch|caught|find out|found out|recognize|recognise|remember))\b/i;
export const englishKnow = /\b(?:aware|knows?|knew|known|hears?|heard|saw|seen|sees?|learns?|learned|learnt|discovers?|discovered|noticed|notices|realiz(?:es?|ed)|realis(?:es?|ed)|recogniz(?:es?|ed)|recognis(?:es?|ed)|understood|understands?|found out|finds? out|remember(?:ed|s)?|witness(?:ed|es)|overheard|confirmed|figured out|read|caught)\b/i;
export const englishCognition = new RegExp(englishNoKnow.source + '|' + englishKnow.source, 'gi');

export function englishClauses(s: string) {
  return s.split(/[，,。！？!?；;\r\n]|(?<!\bDr|\bMr|\bMs|\bMrs)\.(?=\s|$)|\s+(?:but|while|whereas)\s+|\s+and\s+(?=[A-Z][a-z]+\s+\w+)/u)
    .map((x) => x.trim()).filter(Boolean);
}

export function englishRelative(tail: string) {
  return tail.match(/^['’]s\s+(?:(?:elder|younger|older|little|big|only|late|former|best|biological|adopted)\s+)?(father|mother|parent|daughter|son|sister|brother|cousin|aunt|uncle|niece|nephew|friend|boss|lawyer|neighbor|neighbour|assistant|driver|partner|wife|husband|guard|doctor|nurse|teacher|student|grandfather|grandmother|colleague|sibling|child)\b/i)?.[1];
}
