/** 同一稿里出现过这几个数字，仍可能把数量给错了人。先按分句和量词对照。 */
import { normalize, numbersGrounded, numbersNotIn } from './text.js';
import { english, englishClauses, hasName } from './english-evidence.js';

const amount = /([零〇一二两三四五六七八九十百千万亿\d０-９]+)\s*(个月|星期|小时|分钟|公里|公斤|厘米|毫米|个|把|件|本|条|张|枚|台|封|只|天|周|次|年|岁|斤|人|位|元|支|辆|颗|间|套|箱|份|名|层|盏|袋|扇|杯|块)/gu;
const clauses = (s: string) => s.split(/[，,。；;！？!?\r\n]/).map((t) => t.trim()).filter(Boolean);
const same = (a: string, b: string) => a === b || numbersGrounded(a + '年', b + '年');
const numeric = (s: string) => s.normalize('NFKC').replace(/−/gu, '-');
const clock = /(?<!\d)(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?!\d)/g;
const signed = /(?<![\d./-])(?:零下|负|正|[-+])\s*\d+(?:\.\d+)?/g;
const signs = (s: string) => Array.from(s.matchAll(signed), (m) => m[0].replace(/零下|负/g, '-').replace('正', '+').replace(/\s/g, ''));
const times = (s: string) => Array.from(s.matchAll(clock), (m) => m[0].padStart(m[0].length <= 5 ? 5 : 8, '0'));

const counts = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ');
const counted = new RegExp('\\b(\\d+|' + counts.join('|') + ')\\s+([a-z]+)\\b', 'gi');
function englishAmounts(text: string, names: string[]) {
  return englishClauses(text).flatMap((line) => {
    const owner = names.filter((n) => hasName(line, n));
    return [...line.matchAll(counted)].flatMap((m) => {
      const unit = m[2]!.toLowerCase().replace(/s$/, '');
      if (/^(?:of|to|daylight|that|who|and|or|wa|i|had|in|he|she|they)$/.test(unit)) return [];
      const value = /^\d/.test(m[1]!) ? Number(m[1]) : counts.indexOf(m[1]!.toLowerCase());
      return [{ unit, value, line, name: owner.length === 1 ? owner[0] : undefined }];
    });
  });
}

function englishBinding(original: string, revised: string, names: string[]) {
  const after = englishAmounts(revised, names);
  for (const before of englishAmounts(original, names)) {
    const compatible = after.filter((a) => a.unit === before.unit && (!a.name || !before.name || a.name === before.name));
    if (compatible.length && !compatible.some((a) => a.value === before.value)) return before.line;
  }
}

function valueChanged(a: string[], b: string[]) {
  return a.length && b.length && a.some((s) => !b.includes(s));
}

/** 返回能指出问题的一小段原句。只凭句子次序不同不会报错。 */
export function changedBinding(original: string, revised: string, names: string[] = []): string | undefined {
  if (original === revised) return;
  const a = numeric(original);
  const b = numeric(revised);
  const oldSigns = signs(a);
  const newSigns = signs(b);
  if (oldSigns.some((s) => !newSigns.includes(s)) || newSigns.some((s) => !oldSigns.includes(s))) return '数值正负号';
  if (valueChanged(times(a), times(b)) || valueChanged(times(b), times(a))) return '钟点';
  if (english(a) && english(b)) return englishBinding(a, b, names);
  const lines = clauses(a);
  const changed = clauses(b);
  for (const line of lines) {
    for (const m of line.matchAll(amount)) {
      const unit = m[2]!;
      // 优先用人物名对齐；还没有人物卡时，保留数词前后的原字作定位。
      const owners = names.filter((n) => line.includes(n));
      const prefix = normalize(line.slice(0, m.index)).slice(-10);
      const suffix = normalize(line.slice(m.index + m[0].length)).slice(0, 4);
      const candidates = changed.flatMap((t) => [...t.matchAll(amount)].filter((n) => {
        if (unit !== n[2]) return false;
        const before = normalize(t.slice(0, n.index));
        const after = normalize(t.slice(n.index + n[0].length));
        const matches = prefix.length >= 2 && before.endsWith(prefix) && (!suffix || after.startsWith(suffix));
        return matches || (owners.length === 1 && t.includes(owners[0]!));
      }));
      if (candidates.length && !candidates.some((n) => same(m[1]!, n[1]!))) return line;
    }
  }
}

/** 数词“一”常是不定指；事实卡写了“一个月”时不能拿“两个月”作证。 */
export function quantityConflict(text: string, quote: string): boolean {
  if (text === quote) return false;
  if (numbersNotIn(text, quote, { countQuantities: true }).length) return true;
  const amounts = [...quote.matchAll(amount)];
  if ([...text.matchAll(amount)].some((m) => {
    const sameUnit = amounts.filter((n) => n[2] === m[2]);
    return sameUnit.length && !sameUnit.some((n) => same(m[1]!, n[1]!));
  })) return true;
  const t = numeric(text);
  const q = numeric(quote);
  if (valueChanged(times(t), times(q))) return true;
  if (signs(t).some((v) => !signs(q).includes(v))) return true;
  if (signs(q).some((v) => v.startsWith('-') && t.includes(v.slice(1)) && !signs(t).includes(v))) return true;
  if (english(t) && english(q) && englishBinding(t, q, [])) return true;
  if (amounts.length > 1 && changedBinding(text, quote) && !signs(q).length) return true;
  return false;
}
