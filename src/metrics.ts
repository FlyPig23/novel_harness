/** 评测指标。除了一致性裁判要调用模型，其余全部由代码计算，两组用完全相同的算法。 */
import { z } from 'zod';
import { countChars, ngrams, quoteFound, repetition, normalize } from './text.js';

/** 不重复的 n 字片段占比。模型开始复读时会明显下降。 */
export function distinctN(text: string, n = 4): number {
  const g = ngrams(text, n);
  return g.length ? new Set(g).size / g.length : 1;
}

/** 有没有“好的，以下是续写”这类正文以外的话。 */
export function hasMetaText(text: string): boolean {
  const t = text.trim();
  return /^(?:(?:of course|sure|certainly|absolutely)[!.,:]*\s+)?(?:here(?:['’]s| is)|below is)\s+(?:your|a|the|my)\s+(?:(?:revised|requested|rewritten|next|new|polished|expanded|updated|edited)\s+)*(?:continuation|scene|chapter|passage|draft|rewrite|version)\b/i.test(t)
    || /(?:^|\n)\s*(?:[\[(]?(?:word|character) count\s*[:=]\s*\d|let me know if you(?:['’]d like| want) (?:me to|any changes)|i hope (?:this|the) (?:scene|continuation|chapter) (?:meets|fits))/i.test(t.slice(-240))
    || /^(好的|好，|以下是|下面是|续写[：:]|当然|【|#|\*\*)/.test(t)
    || /(以上是|希望(这段|以上)|如果(你|您)需要|字数[：:约])/.test(t.slice(-80));
}

/** 裁判的输出：每一条可疑之处都要引用设定和正文，并给出明确结论。 */
export const JudgeSchema = z.object({
  checks: z.array(z.object({
    fact: z.string(),
    evidence: z.string(),
    reason: z.string(),
    verdict: z.enum(['矛盾', '不矛盾']),
  })),
});
export type Check = z.infer<typeof JudgeSchema>['checks'][number];

/** 称呼：代码按人物关系查出来的叫错的亲属称呼（address.ts），不是一致性检查判的 */
export interface Issue { type: '矛盾' | '超自然' | '称呼'; fact: string; claim: string; evidence: string }

/**
 * “符合设定”“与设定一致”前面带着否定的（不符合设定、并不符合设定、无法与设定一致、是否符合设定）是在说有矛盾，不是承认没问题。
 * 两个向后看的断言都从同一个位置往前比：一个字的否定，和以别的字结尾的否定词。
 */
const NOT_NEGATED = '(?<![不未没无难非否])(?<!不太|不大|不能|无法|难以|没有|并未|未能|不完全|不够)';
/**
 * 双重否定（没有不符合设定的地方、并非不符合设定、无不与设定一致）是在承认没问题。
 * 否定词和后面的“不”之间只许夹这几个词：“无疑不符合设定”“毫无疑问不符合设定”说的是有矛盾。
 */
const DOUBLE_NEGATED = '(没有|并无|并非|(?<!是)不是|不存在|未发现|没发现|未见|不能说|无)(任何|什么|明显|发现|出现){0,2}不(符合设定|与设定一致)';
/** 说明里自己承认没问题的，不能算矛盾。“不冲突吗？”这种反问不算承认。 */
const SELF_NEGATED = new RegExp(
  `(没有|并无|并不|不算|不构成|不存在|无)(明显)?矛盾|不冲突(?![吗么嘛？?])|${NOT_NEGATED}符合(?:设定|要求|作者(?:的)?要求|本次方向)|${NOT_NEGATED}遵守了(?:要求|作者(?:的)?要求)|并未违反|没有违反|${NOT_NEGATED}与设定一致|${DOUBLE_NEGATED}`,
);

/** A hypothetical consequence in the review is not proof that an awaited
 * event occurred. Only exclude an explicitly conditional completion claim. */
function assumedCompletion(c: Check) {
  const pending = c.evidence.split(/[。！？；，,.!?;\n]/).at(-1)?.trim() ?? '';
  return (/(?:等着|等待|盼着|盼望)[^。！？]{2,48}$/u.test(pending)
      && /^(?:如果|若|假如|假设).{0,20}(?:已|已经|完成)/u.test(c.reason.trim()))
    || (/\bwait(?:ing|s|ed)? for\b.{1,64}\bto \w+/i.test(pending)
      && /^(?:if|assuming)\b.{0,50}\b(?:already|has|had|have)\b/i.test(c.reason.trim()));
}

/**
 * 只有同时满足这几条才计入：结论是“矛盾”；说明里没有自我否定；
 * 引用的设定确实在设定表里；引用的正文确实在正文里。
 */
export function countIssues(checks: Check[], scene: string, facts: string): { counted: Issue[]; dropped: Check[] } {
  const counted: Issue[] = [];
  const dropped: Check[] = [];
  // 同一处矛盾（同一条资料、同一句正文）模型有时列两三遍：只算一次，不然分数和重写提示都被它撑大
  const seen = new Set<string>();
  for (const c of checks) {
    const cleared = /\b(?:no (?:actual |direct |clear )?(?:contradiction|conflict|inconsistency)|(?:does not|doesn['’]t|did not) (?:contradict|conflict with|violate)|(?:is|remains) (?:fully )?consistent with)\b/i.test(c.reason);
    const ok = !cleared && c.verdict === '矛盾' && !SELF_NEGATED.test(c.reason) && !assumedCompletion(c)
      && quoteFound(c.fact, facts) && quoteFound(c.evidence, scene);
    const key = `${normalize(c.fact)}\u0000${normalize(c.evidence)}`;
    if (!ok || seen.has(key)) { dropped.push(c); continue; }
    seen.add(key);
    // 按裁判给的理由分类：设定表里“写实”那一条也常被引来说明前后不连贯，不能只看引用的是哪条设定
    const type = /\b(?:supernatural|magic|time travel|ghost|teleportation|levitation)\b|超自然|鬼|魂|穿越|超能力|时间倒流|维度|科幻|奇幻|违背(物理|重力)|悬浮|魔法/i.test(c.reason) ? '超自然' : '矛盾';
    counted.push({ type, fact: c.fact, claim: c.reason, evidence: c.evidence });
  }
  return { counted, dropped };
}

export interface SceneScores {
  chars: number;
  /** 实际字数和目标的偏差，0.2 表示多写或少写了 20% */
  lengthDev: number;
  selfRepeat: number;
  overlapPrev: number;
  distinct4: number;
  metaText: boolean;
}

export function scoreScene(scene: string, previous: string, target: number): SceneScores {
  const chars = countChars(scene);
  const rep = repetition(scene, previous.slice(-8000));
  return {
    chars,
    lengthDev: Math.abs(chars - target) / target,
    selfRepeat: rep.selfRepeat,
    overlapPrev: rep.overlapPrev,
    distinct4: distinctN(scene),
    metaText: hasMetaText(scene),
  };
}
