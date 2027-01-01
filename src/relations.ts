/**
 * 人物关系和称呼：谁是谁的什么人，同一个人在正文里有几种叫法。
 *
 * 为什么单独记：人物资料里的“特点”只在第一次出场时写一句，关系常常只从一边写（“沈知秋的堂妹”），
 * 另一边和后来的变化（分手、订婚）只能散落在事实和摘要里，检索不一定挑得到，模型就会把堂妹写成表妹、把前男友写成现男友。
 *
 * 两个来源：
 * - 作者在 relations.md 里写定的，一行一条，原样放进提示词。写到的两个人，提取不再记他们的关系。
 * - 提取时从正文里记下的：a 是 b 的什么人，带一句原文依据，由代码核对。关系变了不覆盖，旧的记上到第几场为止。
 *
 * 称呼：家庭小说里同一个人常常按辈分叫（“二叔沈立言”之后一直是“二叔”）。只记名字的话，导入时“二叔”和“沈立言”
 * 被记成了两个人物，“二婶”记下了，“周岚”这个名字却没记；写作时看到“沈立言”，未必知道他就是二叔。
 * 所以人物多记一份称呼，按名字找人物时称呼也算；模型说某个称呼就是另一个已知人物时，把两条合成一条。
 */
import type { Character, Origin, Relation, State } from './book.js';
import { english, hasName } from './english-evidence.js';
import { parseTerm } from './kin.js';
import { clip, quoteFound } from './text.js';

// ---------- 称呼 ----------

/** 太泛的叫法：很多人都能这么叫，不能拿来认人 */
const GENERIC = new Set([
  '他', '她', '姐', '哥', '妹', '弟', '妈', '爸', '姐姐', '哥哥', '妹妹', '弟弟', '妈妈', '爸爸', '母亲', '父亲',
  '老师', '先生', '小姐', '女士', '师傅', '大夫', '医生', '阿姨', '叔叔', '老板', '孩子', '姑娘', '老人', '老头', '老太太',
  '男人', '女人', '少年', '少女', '对方', '那人', '来人', '警察', '律师',
]);
// 集体称谓不能用来把其中一人与整组人合并。只匹配完整称谓，保留明确标出的笔名等。
function collectiveAlias(alias: string, text: string): boolean {
  const group = /^(?:[这那一]?对)?(?:小|老|年轻的?|新婚的?|中年|老年)?(?:夫妻|夫妇|两口子|情侣|双胞胎)$|^(?:[这那他她咱我你]?俩|[这那]?[两二三四几]个?人|[他她我你咱]们|大家|众人|一家人|父母|(?:兄弟|姐妹|父子|母女|父女|母子)俩)$/u;
  const plural = /^(?:(?:the|a|this|that) )?(?:(?:young|old|elderly|married|newly married) )?(?:couple|pair|duo|twins|siblings|brothers|sisters|parents|newlyweds|family|two of them|husband and wife)$/i;
  if (!group.test(alias) && !plural.test(alias)) return false;
  const at = text.indexOf(alias);
  const prefix = text.slice(Math.max(0, at - 48), at);
  return !/(?:笔名|艺名|绰号|外号|代号|角色名|pen name|stage name|nickname|code name)(?:是|为|叫| was| is| of)?[：:,，\s“「『"‘']*$/iu.test(prefix);
}

const ALIAS_MAX = 6;
/**
 * 亲属称呼。同一个人，不同的人叫法不同（沈知秋是沈若溪的堂姐、韩舟的表姐），正文叫错了也会被当成称呼记下来：
 * 测试书第 5 场沈若溪把沈知秋叫成“表姐”，“表姐”就成了沈知秋的称呼，之后每一场都在提示词里出现。
 * 所以这类称呼只在人物第一次出场、或者和另一个已记下的人物合并时记，之后才出现的不记。
 */
const KINSHIP = /(?:[叔伯婶姑姨舅爷奶公婆哥姐弟妹嫂兄爸妈父母]|婶子|嫂子|姑父|姨父)$|^[表堂]/;

/** 说的是和别人的关系，换一个人说指的就是另一个人：不能凭这种叫法认定两个人物是同一个 */
const RELATIONAL = new Set([
  '女儿', '儿子', '丈夫', '妻子', '老公', '老婆', '爱人', '孙子', '孙女', '外孙', '外孙女', '侄子', '侄女', '外甥', '外甥女',
  '女婿', '儿媳', '儿媳妇', '未婚夫', '未婚妻', '男友', '女友', '男朋友', '女朋友', '前夫', '前妻', '徒弟', '师父', '上司', '同事', '同学', '邻居', '朋友',
]);
const speakerRelative = (form: string) => KINSHIP.test(form) || RELATIONAL.has(form);
/** 排行、“表”“堂”“师”“干”这类前缀，加上亲属字 */
const TERM_ONLY = /^[大二三四五六七八九十小老幺阿表堂师学义养继干亲胞外太叔伯婶姑姨舅爷奶公婆哥姐弟妹嫂兄爸妈父母姥]+子?$/;
/**
 * 整个词就是一个亲属称呼或关系（“二叔”“表姐”“大爷”“师兄”“女儿”）：换个人说，指的就是另一个人。
 * 名字以亲属字结尾的（“张妈”“龙哥”“青姨”“福伯”“招弟”）不算：那是这个人自己的名字，谁说都是他。
 * KINSHIP 只看最后一个字，分不出这两种；按位置判断“作者这一行写的是不是他”、名字去掉姓并进全名，要分出来。
 */
const pureTerm = (form: string) => RELATIONAL.has(form) || parseTerm(form) !== undefined || (KINSHIP.test(form) && TERM_ONLY.test(form));

/** 这个人物的名字和全部称呼。 */
export const formsOf = (c: Pick<Character, 'name' | 'aliases'>): string[] => [c.name, ...(c.aliases ?? [])].filter((x) => x.length >= 2);

/** 按名字或称呼找人物。 */
export function findCharacter(characters: Character[], name: string): Character | undefined {
  return characters.find((c) => c.name === name) ?? characters.find((c) => c.aliases?.includes(name));
}

/** 正文里有没有出现这个人物（名字或者称呼）。 */
export const appearsIn = (c: Character, text: string): boolean => formsOf(c).some((f) => hasName(text, f)) || hasName(text, c.name);

export interface CharacterClaim { name: string; aliases?: string[]; status: string; traits: string }
export interface MergeNote { from: string; into: string }

/** 把 other 合进 target：称呼、出场范围、特点都留着，人物关系里的名字也换过来。 */
function absorb(next: State, target: Character, other: Character): void {
  target.aliases = [...new Set([...(target.aliases ?? []), other.name, ...(other.aliases ?? [])])].filter((a) => a !== target.name);
  target.firstScene = Math.min(target.firstScene, other.firstScene);
  if (other.lastScene > target.lastScene) {
    target.lastScene = other.lastScene;
    if (other.status) {
      target.status = other.status;
      if (other.statusProof) target.statusProof = other.statusProof;
      else delete target.statusProof;
    }
  }
  if (other.traits && !target.traits.includes(other.traits)) {
    if (!target.traits && other.traitsProof) target.traitsProof = other.traitsProof;
    else delete target.traitsProof;
    target.traits = clip(target.traits ? target.traits + '；' + other.traits : other.traits, 80);
  }
  next.characters.splice(next.characters.indexOf(other), 1);
  for (const r of next.relations) {
    if (r.a === other.name) r.a = target.name;
    if (r.b === other.name) r.b = target.name;
  }
  next.relations = next.relations.filter((r) => r.a !== r.b);
}

/** “老周”“小林”“阿强”“大刘”前面这个字不是名字里的字 */
const NAME_PREFIX = '老小阿大';

/**
 * other 是不是按姓起的叫法、还没有名字，而 name 正好是这个姓的全名：“周老板”“老许”“许律师”“周哥”之于“周志远”“许平”。
 * 姓取 name 的第一个字（“老”“小”这些前缀不算），other 去掉这个字以后只剩前缀或泛称（“老板”“律师”“哥”）才算。
 * 对方记的是另一个全名（“许平”之于“许国栋”、“王建国”之于“王芳”）不算：同姓的两个人共用“老许”“王老师”很常见。
 */
function surnamePlaceholder(other: string, name: string, alias: string): boolean {
  const surname = [...name].find((ch) => !NAME_PREFIX.includes(ch));
  if (!surname || !alias.includes(surname) || !other.includes(surname)) return false;
  const rest = other.replace(surname, '');
  return rest.length > 0 && (GENERIC.has(rest) || (rest.length === 1 && NAME_PREFIX.includes(rest)));
}

/**
 * 把提取出来的人物合并进 next.characters（直接修改 next）。和不记称呼时的区别：
 * - 按名字或称呼找已知人物；名字不在正文里、称呼在，也算这个人出场了。
 * - 称呼要在这一场的正文里出现过，不能太泛（“姐”“老师”），也不能和别的人物的名字只差几个字（“若溪”和“沈若溪”）。
 * - 某个称呼正好是另一个已知人物的名字，就是模型在说这两个是同一个人：合成一条，以这一次给的名字为准。
 *   撞的只是对方的称呼时，对方是按姓起的叫法、这一次给的是同一个姓的全名才合（见 surnamePlaceholder），其余的不合，这个称呼也不记。
 *   两个人之间记着关系、或者作者（authored，relations.md 里的行）把两人写在同一行的，不合；那一行写的就是同一个人的两个叫法（见 sameInLine）不算。
 * - 名字是某一个已知人物的名字去掉姓（“若溪”和“沈若溪”），也是同一个人，记成称呼；一个字的名字不记。
 */
export function mergeCharacters(
  next: State, claims: CharacterClaim[], sceneText: string, index: number, rejected: RelationReject[], merged: MergeNote[],
  authored: string[] = [],
): void {
  // 记着关系的两个人是两个人：state 里有一条现在的关系连着他们（方向不限），或者作者把两人写在同一行、写的又不是同一个人的两个叫法。
  // 两人共用的叫法（沈立言也叫“二叔”，另有一条人物就叫“二叔”）分不出说的是谁，不拿来比。
  // 返回不合并的理由（给作者看的）；两种情况分开说：作者行拦下来的要指出是哪一行、怎么写才算同一个人
  const apart = (x: Character, y: Character): string | undefined => {
    if (next.relations.some((r) => r.until === undefined && ((r.a === x.name && r.b === y.name) || (r.a === y.name && r.b === x.name)))) {
      return `${x.name}和${y.name}之间记有关系，不当成同一个人`;
    }
    const fx = formsOf(x).filter((f) => !formsOf(y).includes(f));
    const fy = formsOf(y).filter((f) => !formsOf(x).includes(f));
    const line = authoredApart(authored, fx, fy).find((l) => !sameInLine(l, fx, fy));
    if (line === undefined) return undefined;
    return `作者在 relations.md 里把${x.name}和${y.name}写在同一行（“${clip(line, 30)}”），不当成同一个人；确实是同一个人的话，把这一行改成“${x.name}就是${y.name}”`;
  };
  for (const c of claims) {
    const name = c.name.trim();
    if (english(name) && parseTerm(name) && !findCharacter(next.characters, name)) continue;
    if (!name || /^(?:he|she|him|her|they|them|we|you|us|my|it|his|their|someone|somebody|unknown|nobody)$/i.test(name)) continue;
    // 一个字的名字（正文写漏了字的“周端上最后一道菜”）分不清是谁，按名字找人时也用不上
    if (name.length < 2) { rejected.push({ kind: '人物', text: name, reason: '名字只有一个字，分不清是谁' }); continue; }
    let target = findCharacter(next.characters, name);
    // 只给了名字的一部分（已知人物叫“沈若溪”，这次给的是“若溪”）：是同一个人，这个叫法记成称呼。
    // 测试书从第 5 场起把“若溪”记成了另一个人物，若溪说的话就对不上沈若溪的人物关系了。
    // 是好几个人名字的一部分（“沈立”）就分不清，照旧记成新人物。
    // 只认去掉一两个字的姓剩下的名字，而且只比名字、不比称呼。别的都可能是另一个人，并进去就把人家的现状盖掉了：
    // 全名的前半截（“陈平”之于“陈平安”）、带姓的称呼里的称呼（“奶奶”之于邻居“林奶奶”、“姥姥”之于“王姥姥”）、称呼的一部分（“小姑”之于“小姑父”）
    let partOf = false;
    const collective = collectiveAlias(name, sceneText);
    if (!target && !GENERIC.has(name) && !pureTerm(name) && !collective) {
      const longer = next.characters.filter((x) => english(name)
        ? x.name.startsWith(name + ' ') && !/^(?:Mr|Mrs|Dr|Miss|Ms)\.?$/i.test(name)
        : x.name.endsWith(name) && [1, 2].includes(x.name.length - name.length));
      if (longer.length === 1) { target = longer[0]; partOf = true; }
    }
    if (!hasName(sceneText, name) && !(target && appearsIn(target, sceneText))) {
      rejected.push({ kind: '人物', text: name, reason: '正文里没有这个名字' });
      continue;
    }
    // 并进去了要让作者看得到
    if (partOf) merged.push({ from: name, into: target!.name });
    const aliases: string[] = [];
    const same: Character[] = [];
    for (const raw of new Set((c.aliases ?? []).map((a) => a.trim()))) {
      if (english(raw) && parseTerm(raw)) continue;
      if (!raw || raw === name || target?.name === raw) continue;
      if (raw.length < 2 || raw.length > (english(raw) ? 48 : ALIAS_MAX) || GENERIC.has(raw) || !hasName(sceneText, raw)) continue;
      if (collective || collectiveAlias(raw, sceneText)) {
        rejected.push({ kind: '称呼', text: `${name}：${raw}`, reason: '集体称谓不能用来认定一个人' });
        continue;
      }
      const other = findCharacter(next.characters, raw);
      if (other && other !== target) {
        // 撞的是对方的名字（已知人物就叫“二叔”，这次给了真名），才是在说两个是同一个人。只是和另一个人的称呼撞了，多半不是：
        // - 看谁在叫的称呼（韩舟管沈若溪、沈知秋都叫“表姐”）；
        // - 职务、身份这类不带名字的称呼（“队长”“护士”“老板娘”），好几个人都能这么叫：第 1 场记了“赵刚（队长）”，
        //   第 7 场另一个队长李强出场，赵刚那一条就被改名成李强，“赵刚是林晚的丈夫”也跟着成了李强的。
        // 不合并的称呼也不记给这个人物：记了的话，按“队长”找人找到的仍是先记下的那一个，人物关系会挂到他头上
        if (other.name !== raw && (speakerRelative(raw) || !surnamePlaceholder(other.name, name, raw))) {
          rejected.push({ kind: '称呼', text: `${name}：${raw}`, reason: `${other.name}也被这么叫，${speakerRelative(raw) ? '要看是谁在叫，' : ''}不当成同一个人` });
          continue;
        }
        // 提取结果里一条错的称呼（给林晚写了称呼“许平”），不能把两个记着关系的人合成一个：
        // 合了以后“许平是林晚父亲的学生”被删，许平别的关系全挪到林晚名下，之后每一场的提示词里都是“林晚（也叫许平）”
        let why: string | undefined;
        for (const x of [target, ...same]) {
          why = x && apart(x, other);
          if (why) break;
        }
        if (why) {
          rejected.push({ kind: '称呼', text: `${name}：${raw}`, reason: why });
          continue;
        }
        if (!same.includes(other)) same.push(other);
        continue;
      }
      const clash = next.characters.find((x) => x !== target && formsOf(x).some((f) => f !== raw && (f.includes(raw) || raw.includes(f))));
      if (clash) { rejected.push({ kind: '称呼', text: `${name}：${raw}`, reason: `和${clash.name}的名字太像，分不清是谁` }); continue; }
      aliases.push(raw);
    }
    if (partOf) aliases.push(name);
    // 已经记下的人物，后来才出现的亲属称呼不记（见 KINSHIP）；第一次出场和合并时照记
    // 去掉姓的名字（“招弟”之于“王招弟”）已经确认不是称呼（见 pureTerm），最后一个字是亲属用字也照记：
    // 不记的话下一场又得重新并一次，每一场都留一条合并的提示
    if (target && !same.length) {
      const late = (x: string) => KINSHIP.test(x) && !(partOf && x === name) && !target!.aliases?.includes(x);
      for (const a of aliases.filter(late)) {
        rejected.push({ kind: '称呼', text: `${target.name}：${a}`, reason: '后来才出现的亲属称呼不记，要看是谁在叫' });
      }
      aliases.splice(0, aliases.length, ...aliases.filter((x) => !late(x)));
    }
    const status = clip(c.status.trim(), 60);
    if (!target && same.length) {
      // 已知人物原来是按称呼记的（“二叔”），这一次给了名字：改用名字，原来的叫法当称呼
      target = same.shift()!;
      merged.push({ from: target.name, into: name });
      target.aliases = [...new Set([...(target.aliases ?? []), target.name])].filter((a) => a !== name);
      for (const r of next.relations) {
        if (r.a === target.name) r.a = name;
        if (r.b === target.name) r.b = name;
      }
      target.id ??= 'person:' + target.name;
      target.name = name;
    }
    for (const other of same) {
      merged.push({ from: other.name, into: target!.name });
      absorb(next, target!, other);
    }
    if (target) {
      target.lastScene = index;
      if (status) target.status = status;
      if (!target.traits && c.traits.trim()) target.traits = clip(c.traits.trim(), 60);
      const all = [...new Set([...(target.aliases ?? []), ...aliases])].filter((a) => a !== target!.name);
      if (all.length) target.aliases = all;
    } else {
      next.characters.push({
        name, ...(aliases.length ? { aliases } : {}), traits: clip(c.traits.trim(), 60), status, firstScene: index, lastScene: index,
      });
    }
  }
}

// ---------- 人物关系 ----------

/** 一条关系最多这么长：再长就是在写句子，不是关系 */
const RELATION_MAX = 16;

export interface RelationClaim { a: string; b: string; relation: string; evidence: string }
export interface RelationReject { kind: string; text: string; reason: string }

/**
 * relations.md 里作者写的每一行，去掉列表符号和编号（- * + • ·、“1.”“1、”“1)”“1）”“1．”“①”）。
 * 编号留在行首的话，这一行解析不出“谁是谁的什么人”（主语成了“1）沈立言”），家谱里就没有这一条，作者也看不出没生效。
 * 星号后面还是星号的是加粗（“**韩舟**是……”），不是列表符号：以前被削掉一个，成了“*韩舟**是……”。
 * 别的不动：这一行原样进提示词。
 */
export function authoredLines(doc: string): string[] {
  return doc.split('\n').map((l) => l.replace(/^\s*(?:[-+•·]|\*(?!\*)|\d+[.、)）．]|[①-⑳])\s*/, '').trim()).filter(Boolean);
}

/** 作者的行原样留着（见 authoredLines），加粗、斜体的星号还在：“陆衡的**二叔**”“**二叔**沈立言”。看前后是什么字之前先去掉 */
const plain = (line: string) => line.replace(/\*/g, '');

/**
 * 这一行有没有提到这个人，forms 是他的名字和称呼。名字和不看谁在叫的称呼（“老许”“张妈”“龙哥”）按包含算。
 * 看谁在叫的称呼（“二叔”“表姐”，见 pureTerm）写在“……的二叔”收尾的位置（前面是“的”，后面是行尾或标点）时不算：
 * “陆建国是陆衡的二叔”说的是陆建国，不是也被叫“二叔”的沈立言。不这样分的话，沈立言和陆衡就成了“作者写过的两个人”，
 * 正文交代的他们的关系记不下来，已经记下的也不放进提示词。“二婶是二叔的老婆”“沈知秋的二叔不知道”里的照旧算。
 * 称呼带着引号的（“陆衡的‘二叔’”）一样看。
 */
export function mentionedIn(line: string, forms: string[]): boolean {
  const text = plain(line);
  return forms.some((f) => {
    if (!pureTerm(f)) return hasName(text, f);
    const t = text.replace(/[“”‘’「」『』"']/g, '');
    for (let i = t.indexOf(f); i >= 0; i = t.indexOf(f, i + 1)) {
      const after = t[i + f.length];
      if (!(t[i - 1] === '的' && (after === undefined || /[，,；;。、（(）)！!？?：:…—.\s]/.test(after)))) return true;
    }
    return false;
  });
}

/** 作者写定的行里，同时提到这两个人的那几行。 */
const authoredBoth = (authored: string[], fa: string[], fb: string[]): string[] => authored.filter((l) => mentionedIn(l, fa) && mentionedIn(l, fb));

/**
 * 作者把这两个人分开写在同一行的那几行：两个人在这一行里各有各的位置。
 * 一个叫法只是另一个的一部分时（“若溪”之于“沈若溪”、“立言”之于“沈立言”），长的那个占掉的字不再算短的：
 * “沈若溪是沈知秋的堂妹”只写到了沈若溪。不这样分的话，名和全名各记了一条的人物，只要作者写过全名就再也合不上。
 */
function authoredApart(authored: string[], fa: string[], fb: string[]): string[] {
  const without = (line: string, longer: string[], shorter: string[]) =>
    longer.filter((p) => shorter.some((q) => p !== q && p.includes(q))).reduce((l, p) => l.split(p).join('\u3013'), line);
  return authored.filter((l) => mentionedIn(without(l, fb, fa), fa) && mentionedIn(without(l, fa, fb), fb));
}

/** 引号、书名号里的叫法和不带引号的一样（“人称‘老周’”）；加粗的星号也去掉 */
const bare = (line: string) => plain(line).replace(/[“”‘’「」『』"'《》]/g, '');

/**
 * 两个叫法之间只隔着这些字，是在说同一个人：“老周就是周志远”“林青也叫青姨”“周志远，人称老周”“许平的外号叫老许”
 * “老周即周志远”“老周=周志远”“老周：周志远”“老周本名周志远”“二叔指的是沈立言”
 */
const SAME_PERSON = /^[，,（(]?(?:(?:(?:其实|也)?就|其实|正|便)?是|即|乃|[也又]叫|[也又]称|又名|别名|名叫|人称|[=＝:：]|——|的?(?:外号|绰号|小名|本名|真名|原名|全名|大名|别名|名字)(?:叫|是)?|指(?:的是)?|说的就?是)$/;
/** “周志远，街坊都叫他老周”“街坊都管他叫老周”“在茶馆里被叫作老周”：前一个叫法后面说的是别人怎么叫他 */
const CALLED = /(?:(?:叫|喊|称呼?|唤)[他她](?:作|做|为)?|[管把][他她](?:叫|喊|称|唤)(?:作|做|为)?|被(?:人|人们|大家)?(?:叫|称|唤)(?:作|做|为)?)$/;
/** “老周和周志远是同一个人”“周志远和老周其实是一个人” */
const ONE_PERSON = /^(?:其实|实际上|本来|原本)?就?是同?一个人/;
/** “老周是周志远的外号”“青姨是林青的小名” */
const NAME_OF = /^的(?:外号|绰号|小名|本名|真名|原名|全名|大名|别名|名字|昵称|简称|叫法|称呼)/;

/**
 * 这一行把两个叫法写成了同一个人：一个紧跟着另一个（“二叔沈立言”）、写在后面的括号里（“林青（青姨）”）、
 * 中间只有“就是”“也叫”“人称”这些字（见 SAME_PERSON），称呼规则（“沈知秋管沈立言叫二叔”“沈知秋称沈立言为二叔”“沈知秋的二叔叫沈立言”），
 * “……都叫他老周”（见 CALLED），“老周和周志远是同一个人”，“老周是周志远的外号”，或者“沈立言是沈知秋的二叔”“林青是把沈知秋带大的青姨”这种说前一个人就是后一个叫法的。
 * 引号不算字（“人称‘老周’”）。
 * 除了明说“是同一个人”“是……的外号”的，都要求后一个叫法后面就是行尾或逗号、句号这些标点
 * （“老周就是周志远的父亲”“老周是周志远（茶馆老板）的房东”说的是两个人），前面也不是“不是”（“不是老周，就是周志远”）。
 * 不认的话，作者为了让两条人物合起来写下的“老周就是周志远”，反而成了“两人写在同一行”，这两条再也合不上。
 */
function sameInLine(authored: string, fa: string[], fb: string[]): boolean {
  const line = bare(authored);
  const forms = [...fa, ...fb];
  const said = (p: string, q: string) => {
    if ([`${p}${q}`, `${p}（${q}）`, `${p}(${q})`].some((s) => line.includes(s))) return true;
    for (let i = line.indexOf(p); i >= 0; i = line.indexOf(p, i + 1)) {
      const j = line.indexOf(q, i + p.length);
      if (j < 0) break;
      const before = line.slice(0, i);
      if (before.endsWith('不是')) continue;
      const between = line.slice(i + p.length, j).replace(/\s/g, '');
      const rest = line.slice(j + q.length);
      if (/^[和与跟同、]$/.test(between) && ONE_PERSON.test(rest)) return true;
      if (/^就?是$/.test(between) && NAME_OF.test(rest)) return true;
      if (rest !== '' && !/^[，,；;。！!？?…）)\s]/.test(rest)) continue;
      if (SAME_PERSON.test(between)) return true;
      // 谁管谁叫什么：“沈知秋管沈立言叫二叔”“称沈立言为二叔”“把沈立言叫做二叔”；“沈知秋的二叔叫沈立言”
      if (/^(?:叫|喊|称|为|叫做|叫作|称作|称为)$/.test(between) && /[管把称将]$/.test(before)) return true;
      if (between === '叫' && before.endsWith('的')) return true;
      // 中间不能再提到这两个人别的叫法：“林晚是许平的学生，大家都叫他老许”里的“他”是许平
      if (CALLED.test(between) && !forms.some((f) => between.includes(f))) return true;
      // “沈立言是沈知秋的二叔”“林青是把沈知秋带大的青姨”：后一个叫法在“是……的”后面收尾，说的就是前一个人
      if (/^就?是[^，,。；;！!？?]*的$/.test(between)) return true;
    }
    return false;
  };
  return fa.some((x) => fb.some((y) => said(x, y) || said(y, x)));
}

/** 作者写定的哪一行同时提到了这两个人（名字或者称呼，见 mentionedIn）。 */
export function authoredFor(authored: string[], a: string, b: string, state?: State): string | undefined {
  const forms = (n: string) => {
    const c = state && findCharacter(state.characters, n);
    return c ? formsOf(c) : [n];
  };
  return authoredBoth(authored, forms(a), forms(b))[0];
}

/**
 * 关系按方向记：“陆衡是沈若溪的未婚夫”和“沈若溪是陆衡的未婚妻”是两条。
 * 以前不分方向，后一条会把前一条当成“关系变了”关掉，提示词里就成了“沈若溪是陆衡的未婚妻（之前：陆衡是沈若溪的未婚夫）”，
 * 一致性检查还据此判了一处矛盾。代码分不清反过来的说法是同一件事还是变了，两条都留着最稳妥。
 */
const sameDirection = (r: Relation, a: string, b: string) => r.a === a && r.b === b;

/** a 对 b 现在的关系（没有被取代的那条）。 */
export const currentRelation = (relations: Relation[], a: string, b: string): Relation | undefined =>
  relations.find((r) => r.until === undefined && sameDirection(r, a, b));

/** 模型有时把关系写成整句：“周叙是林晚的前男友”“是林晚的前男友”“林晚的前男友”，只留“前男友”。 */
export function cleanRelation(relation: string, a: string, b: string): string {
  let r = relation.trim().replace(/[。.，,；;！!]+$/, '');
  if (english(r)) {
    for (const prefix of [a + ' is ', a + ' was ', 'is ', 'was ']) if (r.startsWith(prefix)) { r = r.slice(prefix.length); break; }
    for (const possessive of [b + "'s ", b + '’s ']) if (r.startsWith(possessive)) r = r.slice(possessive.length);
    if (r.endsWith(' of ' + b)) r = r.slice(0, -4 - b.length).replace(/^the /i, '');
  }
  for (const p of [`${a}是${b}的`, `是${b}的`, `${b}的`, '是']) {
    if (r.startsWith(p)) { r = r.slice(p.length); break; }
  }
  return r.replace(/关系$/, '').trim() || r;
}

/** 多出来的这些字说明关系变了：前男友、旧同事、曾经的搭档、已故的丈夫 */
const CHANGED = /前|原|旧|曾|昔|过去|以前|已故|亡|准|假|名义/;

/**
 * 两个说法是不是同一种关系：一个包含另一个，多出来的字只是修饰（“姐姐”和“亲姐姐”、“同学”和“老同学”）。
 * 多出来的字说明关系变了的不算：“男友”和“前男友”、“朋友”和“女朋友”。分手、复合、朋友变恋人，正是要记下的变化。
 */
export function sameRelation(x: string, y: string): boolean {
  if (x === y) return true;
  if (english(x) || english(y)) return x.toLowerCase() === y.toLowerCase();
  const [longer, shorter] = x.length >= y.length ? [x, y] : [y, x];
  if (!shorter || !longer.includes(shorter)) return false;
  const extra = longer.replace(shorter, '');
  if (CHANGED.test(extra)) return false;
  if (/^[男女]$/.test(extra) && /朋友$|^友$/.test(shorter)) return false;
  return true;
}

/**
 * 新说法 now 和已经记下的 had 是同一种亲属、没有多说什么：父亲/爸爸、二叔/叔叔、外公/姥爷。
 * 血亲不会因为换了个说法就结束。以前这样也算“关系变了”，“父亲”被记上到这一场为止，提示词里成了“爸爸（之前是父亲）”。
 * 走法一样、说的却不一样的不算，照旧按变化记：长幼相反（哥哥/弟弟、伯伯/叔叔、表哥/表弟）、排行不同（二叔/三叔），
 * 还有新说法多了排行的（叔叔→二叔，排行要留下）。
 */
function sameKinTerm(had: string, now: string): boolean {
  const p = parseTerm(had);
  const q = parseTerm(now);
  if (!p || !q || p.paths.join(' ') !== q.paths.join(' ')) return false;
  if (q.rank && q.rank !== p.rank) return false;
  const older = (t: string) => (/[哥兄姐嫂伯]|^older /.test(t) ? 1 : /[弟妹叔婶]|^younger /.test(t) ? -1 : 0);
  if (english(q.base) && !older(q.base) && older(p.base)) return true;
  return older(p.base) === older(q.base);
}

/**
 * 把提取出来的关系合并进 next.relations（直接修改 next），被拒绝的记进 rejected。
 * 规则：
 * - 两个名字都得是已知人物（包括这一场新出场的），而且都在正文里出现；依据要能在正文里找到。
 * - 作者写定过的一对，不记；提取的和作者写的不一样时记一条说明。
 * - 关系按方向记。同一个方向和现在的关系一样（见 sameRelation、sameKinTerm）就不记，不一样就把旧的记上到这一场为止，再加新的。
 *   反过来的方向字完全一样的（“同事”“邻居”）也不记；字不一样的另记一条，不关掉原来那条。
 * - 同一场里同一个方向出现两条，合成一条（“前女友，同事”）。
 * - check 给出原因的不记：亲属关系和已经记下的对不上（address.ts 的 kinGuard）。原来那条关系也不关掉。
 */
export function mergeRelations(
  next: State, claims: (RelationClaim & { origin?: Origin })[], sceneText: string, index: number, authored: string[], rejected: RelationReject[],
  check?: (a: string, b: string, relation: string) => string | undefined,
): void {
  for (const c of claims.slice(0, 8)) {
    // 模型可能用称呼（“二叔”），换成记下的名字
    const ca = findCharacter(next.characters, c.a.trim());
    const cb = findCharacter(next.characters, c.b.trim());
    const a = ca?.name ?? c.a.trim();
    const b = cb?.name ?? c.b.trim();
    const en = english(c.relation);
    const limit = en ? 64 : RELATION_MAX;
    const relation = clip(cleanRelation(cleanRelation(c.relation, c.a.trim(), c.b.trim()), a, b), limit);
    const text = en ? a + ' is ' + b + '’s ' + relation : `${a}是${b}的${relation}`;
    if (!a || !b || !relation) continue;
    if (a === b) { rejected.push({ kind: '人物关系', text, reason: '两边是同一个人' }); continue; }
    // “抚养人/姨母”“同学或同事”“小姑（嫂子）”：模型自己也拿不准，或者两个说法都写上了
    if (/[/／?？（(]|或者?|可能|疑似/.test(relation)) { rejected.push({ kind: '人物关系', text, reason: '写了几种可能，正文没有交代清楚' }); continue; }
    if (!ca || !cb || !appearsIn(ca, sceneText) || !appearsIn(cb, sceneText)) {
      rejected.push({ kind: '人物关系', text, reason: '两个名字不都是这一场里出现的已知人物' });
      continue;
    }
    if (!quoteFound(c.evidence, sceneText)) {
      rejected.push({ kind: '人物关系', text, reason: `给的依据在正文里找不到：“${clip(c.evidence, 30)}”` });
      continue;
    }
    const line = authoredFor(authored, a, b, next);
    if (line) {
      if (!line.includes(relation)) rejected.push({ kind: '人物关系', text, reason: `作者写过这两人的关系（“${clip(line, 40)}”），以作者写的为准` });
      continue;
    }
    // 经过定位的原文保留完整区间。截短后既可能丢掉关系本身，也不能从网页准确跳回原句。
    const evidence = c.origin ? c.evidence : clip(c.evidence.trim(), 60);
    const cur = currentRelation(next.relations, a, b);
    // 一个包含另一个、多出来的字只是修饰，就算没变（“姐姐”“亲姐姐”）；反过来的方向字完全一样也算（“同事”“邻居”）
    if (cur && sameRelation(cur.relation, relation)) continue;
    if ((!en || !parseTerm(relation)) && currentRelation(next.relations, b, a)?.relation === relation) continue;
    const bad = check?.(a, b, relation);
    if (bad) { rejected.push({ kind: '人物关系', text, reason: bad }); continue; }
    // 同一种亲属换了个说法：没变。放在 check 后面：记下的那条和家谱对不上时（check 给了原因），换个说法再说一遍也要留一条说明
    if (cur && cur.relation.split(/[，,、；;]/).some((t) => sameKinTerm(t.trim(), relation))) continue;
    if (cur && cur.since === index) {
      // 同一场里的第二条：合成一条
      cur.relation = clip(cur.relation + (en ? ', ' : '，') + relation, limit * 2);
      if (c.origin && evidence !== cur.evidence && !cur.otherProofs?.some((p) => p.evidence === evidence)) {
        (cur.otherProofs ??= []).push({ origin: c.origin, evidence });
      }
      continue;
    }
    if (cur) cur.until = index;
    next.relations.push({ a, b, relation, since: index, evidence, ...(c.origin ? { origin: c.origin } : {}) });
  }
}

/** 放进提示词的一行。之前的关系也带上：变化本身也是要保持一致的事。 */
export function relationLine(r: Relation, prev?: Relation): string {
  return `- ${r.a}是${r.b}的${r.relation}${prev ? `（之前是${prev.relation}）` : ''}`;
}

export interface RelationItem {
  key: string;
  line: string;
  text: string;
  order: number;
  /** 这一条提到了哪个人 */
  mentions: (name: string) => boolean;
  authored: boolean;
}

/** 可以放进提示词的人物关系：作者写定的每一行，加上提取记下的、作者没写到的那几对现在的关系。 */
export function relationItems(state: State, authored: string[], en = false): RelationItem[] {
  const forms = (n: string) => {
    const c = findCharacter(state.characters, n);
    return c ? formsOf(c) : [n];
  };
  const items: RelationItem[] = authored.map((l, i) => ({
    key: `A${i + 1}`, line: `- ${l}`, text: l, order: Number.MAX_SAFE_INTEGER - authored.length + i,
    mentions: (n: string) => mentionedIn(l, forms(n)), authored: true,
  }));
  state.relations.forEach((r, i) => {
    if (r.until !== undefined || authoredFor(authored, r.a, r.b, state)) return;
    const prev = state.relations.filter((x) => x.until === r.since && sameDirection(x, r.a, r.b)).at(-1);
    items.push({
      key: `R${i + 1}`, line: en ? '- ' + r.a + ' is ' + r.b + '’s ' + r.relation + (prev ? ' (formerly ' + prev.relation + ')' : '') : relationLine(r, prev), text: `${r.a} ${r.b} ${r.relation} ${r.evidence ?? ''}`, order: r.since * 1000 + i,
      mentions: (n: string) => n === r.a || n === r.b, authored: false,
    });
  });
  return items;
}

/**
 * 必须放进来的关系：先放两个人都在这一场的，再放只有一个人在的；同样的情况下作者写的在前，新的在前。
 * 只有一个人在场的也要：不在场的那个人常常会被提起（“她死去的父亲”“你堂妹”）。
 */
export function relationPins(items: RelationItem[], names: string[]): string[] {
  const scored = items
    .map((it) => ({ it, n: names.filter((x) => it.mentions(x)).length }))
    .filter((x) => x.n > 0);
  scored.sort((x, y) => (y.n - x.n) || (Number(y.it.authored) - Number(x.it.authored)) || (y.it.order - x.it.order));
  // 只有一个人在场的最多固定放 ONE_SIDED_PINS 条：书长了以后主角的关系很多，全都固定放进去，
  // 最早记下的（“某某是她的父亲”）反而被挤掉，检索也没有名额把它找回来。剩下的按和这一场有没有关系挑
  const both = scored.filter((x) => x.n >= 2);
  const one = scored.filter((x) => x.n < 2).slice(0, ONE_SIDED_PINS);
  return [...both, ...one].map((x) => x.it.key);
}
const ONE_SIDED_PINS = 10;
