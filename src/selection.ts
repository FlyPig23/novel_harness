import { dialogue, roleChecks, speechDirection } from './dialogue.js';
import { relativeDays } from './intent.js';
import { previewRange } from './local-edit.js';
import { sameSceneText, type Book, type Language } from './book.js';
import { viewpoints } from './viewpoint.js';
import { hasName } from './english-evidence.js';
import { formsOf } from './relations.js';
import { fill, LIMITS, loadPrompt } from './context.js';
import { diagnostic } from './diagnostics.js';
import type { Llm } from './llm.js';
import { clip, numbersNotIn, tailParagraphs } from './text.js';

export interface Selection { start: number; end: number; replacement?: string }

/** Author-initiated comparison. The proposed preference is returned to the
 * editor for review. Only a separate, explicit save can update style.md. */
export async function suggestStyle(book: Book, llm: Llm, previousEdit: string, preferred: string) {
  const prompt = fill(await loadPrompt(book, 'style-note'), { previousEdit, preferred });
  const result = await llm.call({ step: 'style-note', prompt, temperature: 0.2, maxTokens: 120 });
  const suggestion = result.output.trim();
  if (!suggestion || result.stopReason === 'length' || /[\r\n]/.test(suggestion) || suggestion.length > 260
      || [previousEdit, preferred].some(line => line.trim().length >= 12 && suggestion.includes(line.trim()))) {
    throw new Error(diagnostic('暂时提炼不出一条独立的写法。可以直接写下偏好。', 'No usable style note. You can enter your own preference.',
      (await book.config()).language));
  }
  return suggestion;
}

export interface EditFeedback { previous: string; instruction: string; range?: { start: number; end: number } }

// A question can lose its unit even when neither version contains a number.
// Restrict to measured quantities, not arbitrary nouns or Chinese classifiers.
function missingUnits(original: string, suggestion: string) {
  const missing = new Set<string>();
  const measured = /(?:几|多少|好多|[一二三四五六七八九十百千万两零〇\d０-９]+)\s*(公里|千米|厘米|毫米|公斤|千克|小时|分钟|秒钟|英寸|英里|英尺|个人|[寸米斤克吨秒人])/gu;
  for (const [, unit] of original.matchAll(measured)) {
    const measure = unit === '个人' ? '人' : unit!;
    if (!suggestion.includes(measure)) missing.add(measure);
  }
  const units = /\b(?:how many|several|a few|\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(inches|inch|feet|foot|people|person|(?:mile|kilomet(?:er|re)|met(?:er|re)|centimet(?:er|re)|kilogram|pound|ounce|minute|hour|second)s?)\b/giu;
  const normalized = (unit: string) => ({ feet: 'foot', people: 'person', inches: 'inch' })[unit] ?? unit.replace(/s$/, '').replace(/metre$/, 'meter');
  const words = new Set(suggestion.toLowerCase().match(/[a-z]+/g)?.map(normalized));
  for (const [, unit] of original.toLowerCase().matchAll(units)) {
    if (!words.has(normalized(unit!))) missing.add(unit!);
  }
  return [...missing];
}

const singleSpeech = /^(?:“[^“”]+”|「[^「」]+」|"[^"]+"|‘[^‘’]+’)$/u;
const markup = /(?:^|[^\p{L}\d])(?:\*{1,2}[^*\n]+\*{1,2}|_[^_\n]+_|`[^`\n]+`)|^#{1,6}\s/u;

function oneQuestion(note: string) {
  if (/(?:不要|别|不只|不止|不用)[^，。！？,\n]{0,5}[一1](?:句|个)|\b(?:don['’]t|not|more than)\b[^,.!?]{0,20}\b(?:one|a single|a)\b/iu.test(note)) return false;
  return /(?:一|1)(?:句|个)(?:简短的?|短|小)?(?:问话|问句|问题)|\b(?:one|a single|a)(?: short| brief)? question\b/iu.test(note);
}

// A model may repeat the other speaker before writing the reply. Warn
// only for a complete adjacent quotation that would appear twice.
function repeatedPassage(before: string, after: string, original: string, replacement: string) {
  const quoted = /“[^“”\n]{5,240}”|「[^「」\n]{5,240}」|"[^"\n]{5,240}"/gu;
  for (const [line] of replacement.matchAll(quoted)) {
    if (original.includes(line)) continue;
    if (before.trimEnd().endsWith(line) || after.trimStart().startsWith(line)) return 'echo';
  }
  // A repeated speech tag can turn into a duplicate action, with the
  // previous full stop changed to a colon to introduce the new quote.
  const prior = before.trimEnd().match(/(?:^|[。！？.!?\n])\s*([^。！？.!?\n]{8,160})[。.]\s*$/u)?.[1];
  if (prior && !original.includes(prior) && replacement.startsWith(prior)
    && /^\s*[:：,，.。]\s*[“「"'‘]/u.test(replacement.slice(prior.length))) return 'tag';
}

/** Editing hints, never continuity errors. A change may be intentional. */
export function editHints(original: string, suggestion: string, missing = missingUnits(original, suggestion)) {
  if (original === suggestion) return ['unchanged'];
  const hints: string[] = [];
  if (numbersNotIn(original, suggestion, { countQuantities: true }).length || numbersNotIn(suggestion, original, { countQuantities: true }).length) hints.push('numbers');
  const frequency = /\b(?:every|always|each|never|all)\b|每(?:日|天|晚|夜|次|回|周|月|年)|总是|从不|次次/iu;
  const qualified = /\b(?:occasionally|sometimes|most|rarely|often|usually|almost|seldom)\b|有时|偶[尔而]|通常|大多|大部分|往往|几乎|常常/iu;
  // A correction across a dash can restore or dilute the original claim.
  // Judge the last qualification, not a hedge the speaker has withdrawn.
  const final = suggestion.split(/—|--/).at(-1) ?? suggestion;
  if (frequency.test(original) && qualified.test(final) && !qualified.test(original)) hints.push('frequency');
  const days = relativeDays(original), revisedDays = relativeDays(suggestion);
  if (days.size !== revisedDays.size || [...days].some(d => !revisedDays.has(d))) hints.push('day');
  if (missing.length) hints.push('unit');
  if ((dialogue.test(original) && !dialogue.test(suggestion))
    || (singleSpeech.test(original.trim()) && !singleSpeech.test(suggestion.trim()))) hints.push('dialogue');
  if (!markup.test(original) && markup.test(suggestion)) hints.push('markup');
  const negative = /\b(?:not|never|nobody|nothing|neither|no)\b|n['’]t\b|不(?!过|久|料|仅|时|断|得不|论|禁)|没(?!收|落|入|过|顶|水)|并未|从未|拒绝/iu;
  const negated = (text: string) => negative.test(text.replace(/([是能要会敢行成懂肯想去来对好])不\1|有没有/gu, ''));
  if (negated(original) !== negated(suggestion)) hints.push('negation');
  return hints;
}

// A selection may include the final stop. Restore one missing mark only
// when a revised fragment ends in a word. Keep deliberate punctuation
// changes and explicit replacements under the author's control.
function fitFragment(original: string, revised: string, note: string) {
  const terminal = original.match(/[\p{L}\p{M}\p{N}]([。！？.!?])$/u)?.[1];
  const punctuation = /标点|句号|问号|叹号|感叹|省略号|断句|改成问|改成陈述|去掉句末|\b(?:punctuation|period|full stop|question|exclamation|ellipsis|statement)\b/iu;
  return terminal && /[\p{L}\p{M}\p{N}]$/u.test(revised) && !punctuation.test(note) ? revised + terminal : revised;
}

function fragmentInstruction(full: string, range: Selection, language: Language) {
  const withinSpeech = /[“「"][^“”「」"\r\n]*$/u.test(full.slice(Math.max(0, range.start - LIMITS.before), range.start))
    && /^[^“”「」"\r\n]*[”」"]/u.test(full.slice(range.end, range.end + LIMITS.after));
  const address = !withinSpeech ? '' : language === 'en'
    ? ' The speaker, the listener and the narrator may be three different people. Refer to each from the speaker’s point of view.'
    : '分清说话人、听话人和在场的第三人。若要求里的“我”是旁边的叙述者，用说话人对这个人的称呼，不要把旁人写成对白里的“我”或“你”。';
  const constraint = language === 'en'
    ? 'Return only the revised fragment. The surrounding words are already in place.'
    : '只给出选中的那几个字的改法，前后文会由编辑器保留。不要补齐整句，也不要补引号。';
  return constraint + address;
}

function editHistory(feedback: EditFeedback | undefined, language: Language) {
  if (!feedback) return '';
  if (feedback.range) return language === 'en'
    ? `Earlier request for the line: ${feedback.instruction}\nThe selected words belong to the current suggestion. Follow the new request for those words only.\n`
    : `这句话上次的要求：${feedback.instruction}\n选区来自试改稿，只按本次要求改这几字。\n`;
  return language === 'en'
    ? `Earlier request: ${feedback.instruction}\nPrevious suggestion (not accepted): ${feedback.previous}\nCorrect it using the new request below. The original is the source of facts.\n`
    : `上次要求：${feedback.instruction}\n上次试改（未采纳）：${feedback.previous}\n按下面的新要求改这一版，事实仍以原选区为准。\n`;
}

export async function previewEdit(book: Book, makeLlm: () => Promise<Llm>, draft: string, from: number, to: number,
  note: string, language: Language, surroundings?: { before: string; after: string; scope?: EditScope }, feedback?: EditFeedback, careful = false) {
  const range = previewRange(draft, from, to, feedback ? '' : note, language);
  const { start, end } = range;
  assertBoundaries(draft, range, language);
  let inner: Selection | undefined;
  if (feedback) {
    // Follow-ups address the candidate on screen. Its inner offsets must
    // never be used to splice the original manuscript.
    const last = feedback.previous;
    const limit = feedback.range ?? { start: 0, end: last.length };
    if (limit.start >= limit.end) throw Object.assign(new Error(diagnostic(
      '请选择试改稿里的文字。', 'Select text in the suggestion.', language)), { status: 400 });
    const edit = previewRange(last, limit.start, limit.end, note, language);
    assertBoundaries(last, edit, language);
    if (edit.replacement !== undefined) return {
      start, end, replacement: last.slice(0, edit.start) + edit.replacement + last.slice(edit.end), direct: true,
    };
    if (feedback.range || edit.start || edit.end < last.length) inner = edit;
  }
  if (range.replacement !== undefined) return { start, end, replacement: range.replacement, direct: true };
  const prefix = surroundings?.before ?? '', suffix = surroundings?.after ?? '';
  const full = prefix + (inner ? draft.slice(0, start) + feedback!.previous + draft.slice(end) : draft) + suffix;
  const bounds = inner ? { start: prefix.length + start + inner.start, end: prefix.length + start + inner.end }
    : { start: prefix.length + start, end: prefix.length + end };
  const constraint = inner ? fragmentInstruction(full, bounds, language) : '';
  const followup = feedback && inner ? { ...feedback, range: inner } : feedback;
  const references: CharacterNote[] = [];
  const result = await editSelection(book, await makeLlm(), full, bounds,
    note, language, surroundings ? 'preview' : 'draft-preview', constraint, followup, careful, surroundings?.scope, references);
  const replacement = result.slice(prefix.length + start, result.length - suffix.length - (draft.length - end));
  const original = draft.slice(start, end);
  const units = missingUnits(original, replacement);
  const hints = editHints(original, replacement, units);
  const { reversed, added, starts, name } = roleChecks(language, original, replacement, note,
    full.slice(Math.max(0, bounds.start - LIMITS.before), bounds.end + LIMITS.after));
  if (original !== replacement) {
    if (reversed) hints.push('roles');
    if (added.length) hints.push('address');
    if (oneQuestion(note) && (replacement.match(/[?？]+/gu)?.length ?? 0) > 1) hints.push('questions');
    const repeat = repeatedPassage(prefix + draft.slice(0, start), draft.slice(end) + suffix, original, replacement);
    if (repeat) hints.push(repeat);
  }
  const requested = requestedWords(note, references);
  return { start, end, replacement, ...(hints.length ? { hints } : {}), ...(units.length ? { units } : {}),
    ...(added.length && original !== replacement ? { addressForms: added, addressStarts: starts } : {}),
    ...(name && original !== replacement ? { bystander: name } : {}),
    ...(references.length ? { references } : {}), ...(requested.length ? { requested } : {}) };
}

function assertBoundaries(draft: string, range: Selection, language: Language) {
  if ([range.start, range.end].some(i => /[\uD800-\uDBFF]/.test(draft[i - 1] ?? '') && /[\uDC00-\uDFFF]/.test(draft[i] ?? ''))) {
    throw Object.assign(new Error(diagnostic('选区截断了一个字符，请重新选择。', 'The selection splits a character. Select the complete character.', language)), { status: 400 });
  }
}

interface CharacterNote { scene: number; holder: string; note: string }

// Only phrases explicitly marked by the author can be treated as dialogue.
// In particular, never promote an entire knowledge note into a requirement.
function requestedWords(note: string, references: CharacterNote[]) {
  const quoted = note.matchAll(/把“([^\n]{1,180}?)”这几个字用进对白。|Use “([^\n]{1,180}?)” verbatim in the dialogue\./gu);
  return [...new Set([...quoted].map(m => m[1] ?? m[2]!).filter(part => references.some(ref => ref.note.includes(part))))];
}

interface EditScope { scene: number; revision: string; through: number }

/** A local edit needs character limits, not the solution to a mystery twelve
 * scenes later. Only author-written notes with an intact anchor are eligible. */
async function localPerspectives(book: Book, text: string, scope?: EditScope): Promise<CharacterNote[]> {
  const state = await book.state();
  if (scope) {
    const meta = state.scenes[scope.scene - 1];
    if (!meta || (meta.revision ?? meta.createdAt) !== scope.revision) return [];
  }
  const used = new Set<string>();
  const notes: CharacterNote[] = [];
  for (const c of viewpoints(state).reverse()) {
    const { scene, start, end } = c.origin;
    if (!c.note || used.has(c.holder) || (scope && (scene > scope.scene || (scene === scope.scene && end > scope.through)))) continue;
    const person = state.characters.find(p => p.name === c.holder);
    if (!(person ? formsOf(person) : [c.holder]).some(name => hasName(text, name))) continue;
    const meta = state.scenes[scene - 1];
    if (!meta?.contentHash) continue;
    const raw = await book.sceneText(scene);
    if (!sameSceneText(meta, raw) || raw.slice(start, end) !== c.evidence) continue;
    used.add(c.holder);
    notes.push({ scene, holder: c.holder, note: c.note });
    if (notes.length === 3) break;
  }
  return notes;
}

function knowledgeContext(notes: CharacterNote[], language: Language) {
  if (!notes.length) return '';
  const lines = notes.map(({ scene, holder, note }) =>
    (language === 'en' ? 'Scene ' + scene + ' · ' : '第' + scene + '场 · ') + holder + ' — ' + note);
  return (language === 'en' ? 'Author notes on character knowledge. Use what the speaker knows. If they only suspect something, let it sound like a guess. Do not mention undisclosed details, invent who did something, or explain the note.\n'
    : '【作者标注的人物认知】写说话人当时知道的事。拿不准的，用人物自己的口气说出猜测。还不知道的细节不要提，没写谁做的也别替作者指定人选。\n') + lines.join('\n') + '\n\n';
}

/** Only the selection is generated. No unreviewed text outside it reaches the
 * stream, continuity checks, manuscript, or memory extraction. */
export async function editSelection(book: Book, llm: Llm, draft: string, range: Selection, note: string,
  language: Language, step: string, retryNote = '', feedback?: EditFeedback, careful = false, scope?: EditScope,
  references?: CharacterNote[]): Promise<string> {
  assertBoundaries(draft, range, language);
  const prefix = draft.slice(0, range.start);
  const original = draft.slice(range.start, range.end);
  const suffix = draft.slice(range.end);
  if (range.replacement !== undefined) return prefix + range.replacement + suffix;
  const before = tailParagraphs(prefix, LIMITS.before);
  const after = clip(suffix, LIMITS.after);
  const style = clip(await book.controlDoc('style'), LIMITS.style);
  const history = editHistory(feedback, language);
  const template = await loadPrompt(book, 'polish-part');
  const notes = template.includes('{{knowledge}}') ? await localPerspectives(book, [before, original, note].join('\n'), scope && {
    ...scope, through: Math.min(scope.through, range.end),
  }) : [];
  references?.push(...notes);
  const knowledge = knowledgeContext(notes, language);
  // A line may be a placeholder. A request to give a character something
  // to say can add information from the note, without upgrading hearsay.
  const report = notes.some(n => /\b(?:heard|says?|said|told|report(?:ed)?|claims?|claimed|according to|word for it|rumou?r)\b/i.test(n.note));
  const speech = notes.length ? '' : speechDirection(before, original, note, retryNote, language);
  const delivery = speech || (language === 'en'
    ? report
      ? 'When asked for new dialogue, let the speaker use the relevant detail from the note. Replace a vague reply with specific words. Attribute a report to its source and keep a suspicion tentative. Follow the requested length. '
      : 'Let the end of the revision convey precisely what the original said. '
    : notes.some(n => /转述|听说|据说|听人说|传闻|自称|报告说|亲口报|说好像/u.test(n.note))
      ? '转述要交代消息来源，说话的人没亲见的事，语气别说满。' : '');
  const words = requestedWords(note, notes);
  const exact = !words.length ? '' : language === 'en'
    ? '\nUse every quoted phrase exactly as written, in the speaker’s own line: ' + words.map(w => '“' + w + '”').join(', ')
    : '\n逐字用上下面每一处原话，只把文字放进对白，不照抄外面的引号：' + words.map(w => '“' + w + '”').join('、');
  const prompt = fill(template, { before, draft: original, after, style, note, retryNote, knowledge, history, delivery, exact });
  const budget = Math.ceil(original.length * 2) + 128;
  const result = await llm.call({ step, prompt, ...(careful
    ? { reasoningEffort: 'low' as const, temperature: 0.6, maxTokens: budget + 1800 }
    : { temperature: 0.35, maxTokens: budget }) });
  let replacement = result.output.trim();
  if (careful && result.stopReason === 'length' && !replacement) {
    // Some local reasoning models spend their entire budget before sending
    // prose. Don't automatically start a second generation on the author's bill.
    throw Object.assign(new Error(diagnostic(
      '慢改用完了输出额度，没给出正文。原稿未变，可以关闭慢改再试。',
      'The slower edit reached its output limit before returning any prose. Your text is unchanged. Try a quick edit.', language)),
    { status: 422, retryQuick: true });
  }
  // If the speaker and text are still quoted, keep the author's typography.
  if (!/引号|标点|quotes?|quotation marks|punctuation/iu.test(note)) {
    if (singleSpeech.test(original) && singleSpeech.test(replacement)) {
      replacement = original[0] + replacement.slice(1, -1) + original.slice(-1);
    } else if (language === 'zh' && !original.includes('"') && /“[^”]+”/.test(original)
      && /^[^"]+"[^"]+"[^"]*$/.test(replacement)) {
      replacement = replacement.replace(/"([^"]+)"/, '“$1”');
    }
  }
  // A stray space on just one side is usually a generation artifact.
  if (language === 'en' && !/spac|punctuation/iu.test(note + ' ' + style)) {
    replacement = replacement.replace(/(?<=\S) —(?=\S)|(?<=\S)— (?=\S)/gu, original.includes(' — ') ? ' — ' : '—');
  }
  const repeatsContext = [before.trim().split('\n').at(-1), after.trim().split('\n')[0]]
    .some((line) => line && line.length >= 6 && !original.includes(line) && replacement.includes(line));
  if (result.stopReason === 'length' || !replacement || /[\r\n]/.test(replacement) || repeatsContext
    || replacement.length > Math.max(120, original.length * 3)) {
    throw new Error(diagnostic('模型没有返回可单独替换的文字，未改动书稿。请缩小范围或换个要求。',
      'The suggested edit was incomplete or included extra text. Nothing was saved. Try a smaller selection or another request.', language));
  }
  return prefix + (feedback?.range ? fitFragment(original, replacement, note) : replacement) + suffix;
}

/** When paragraph counts match, the spacing belongs to the author. */
export function restoreSpacing(draft: string, output: string): string {
  const lines = output.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const paragraphs = /[^\r\n]+/g;
  if (draft.match(paragraphs)?.filter(s => s.trim()).length !== lines.length) return output.trim();
  let i = 0;
  return draft.replace(paragraphs, line => {
    if (!line.trim()) return line;
    return line.slice(0, line.length - line.trimStart().length) + lines[i++]! + line.slice(line.trimEnd().length);
  });
}
