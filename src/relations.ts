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
import type { Character, Relation, State } from './book.js';
import { clip, quoteFound } from './text.js';

// ---------- 称呼 ----------

/** 太泛的叫法：很多人都能这么叫，不能拿来认人 */
const GENERIC = new Set([
  '他', '她', '姐', '哥', '妹', '弟', '妈', '爸', '姐姐', '哥哥', '妹妹', '弟弟', '妈妈', '爸爸', '母亲', '父亲',
  '老师', '先生', '小姐', '女士', '师傅', '大夫', '医生', '阿姨', '叔叔', '老板', '孩子', '姑娘', '老人', '老头', '老太太',
  '男人', '女人', '少年', '少女', '对方', '那人', '来人', '警察', '律师',
]);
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

/** 这个人物的名字和全部称呼。 */
export const formsOf = (c: Character): string[] => [c.name, ...(c.aliases ?? [])].filter((x) => x.length >= 2);

/** 按名字或称呼找人物。 */
export function findCharacter(characters: Character[], name: string): Character | undefined {
  return characters.find((c) => c.name === name) ?? characters.find((c) => c.aliases?.includes(name));
}

/** 正文里有没有出现这个人物（名字或者称呼）。 */
export const appearsIn = (c: Character, text: string): boolean => formsOf(c).some((f) => text.includes(f)) || text.includes(c.name);

export interface CharacterClaim { name: string; aliases?: string[]; status: string; traits: string }
export interface MergeNote { from: string; into: string }

/** 把 other 合进 target：称呼、出场范围、特点都留着，人物关系里的名字也换过来。 */
function absorb(next: State, target: Character, other: Character): void {
  target.aliases = [...new Set([...(target.aliases ?? []), other.name, ...(other.aliases ?? [])])].filter((a) => a !== target.name);
  target.firstScene = Math.min(target.firstScene, other.firstScene);
  if (other.lastScene > target.lastScene) {
    target.lastScene = other.lastScene;
    if (other.status) target.status = other.status;
  }
  if (other.traits && !target.traits.includes(other.traits)) target.traits = clip(target.traits ? `${target.traits}；${other.traits}` : other.traits, 80);
  next.characters.splice(next.characters.indexOf(other), 1);
  for (const r of next.relations) {
    if (r.a === other.name) r.a = target.name;
    if (r.b === other.name) r.b = target.name;
  }
  next.relations = next.relations.filter((r) => r.a !== r.b);
}

/**
 * 把提取出来的人物合并进 next.characters（直接修改 next）。和不记称呼时的区别：
 * - 按名字或称呼找已知人物；名字不在正文里、称呼在，也算这个人出场了。
 * - 称呼要在这一场的正文里出现过，不能太泛（“姐”“老师”），也不能和别的人物的名字只差几个字（“若溪”和“沈若溪”）。
 * - 某个称呼正好是另一个已知人物的名字或称呼，就是模型在说这两个是同一个人：合成一条，以这一次给的名字为准。
 *   两个都要在这一场的正文里出现过。
 * - 名字只是某一个已知人物名字的一部分（“若溪”和“沈若溪”），也是同一个人，记成称呼；一个字的名字不记。
 */
export function mergeCharacters(
  next: State, claims: CharacterClaim[], sceneText: string, index: number, rejected: RelationReject[], merged: MergeNote[],
): void {
  for (const c of claims) {
    const name = c.name.trim();
    if (!name) continue;
    // 一个字的名字（正文写漏了字的“周端上最后一道菜”）分不清是谁，按名字找人时也用不上
    if (name.length < 2) { rejected.push({ kind: '人物', text: name, reason: '名字只有一个字，分不清是谁' }); continue; }
    let target = findCharacter(next.characters, name);
    // 只给了名字的一部分（已知人物叫“沈若溪”，这次给的是“若溪”）：是同一个人，这个叫法记成称呼。
    // 测试书从第 5 场起把“若溪”记成了另一个人物，若溪说的话就对不上沈若溪的人物关系了。
    // 是好几个人名字的一部分（“沈立”）就分不清，照旧记成新人物
    let partOf = false;
    if (!target && !GENERIC.has(name)) {
      const longer = next.characters.filter((x) => formsOf(x).some((f) => f.length > name.length && f.includes(name)));
      if (longer.length === 1) { target = longer[0]; partOf = true; }
    }
    if (!sceneText.includes(name) && !(target && appearsIn(target, sceneText))) {
      rejected.push({ kind: '人物', text: name, reason: '正文里没有这个名字' });
      continue;
    }
    const aliases: string[] = [];
    const same: Character[] = [];
    for (const raw of new Set((c.aliases ?? []).map((a) => a.trim()))) {
      if (!raw || raw === name || target?.name === raw) continue;
      if (raw.length < 2 || raw.length > ALIAS_MAX || GENERIC.has(raw) || !sceneText.includes(raw)) continue;
      const other = findCharacter(next.characters, raw);
      if (other && other !== target) {
        // 只是和另一个人的称呼撞了，而且是看谁在叫的称呼（韩舟管沈若溪、沈知秋都叫“表姐”）：不是同一个人，不合并。
        // 撞的是对方的名字（已知人物就叫“二叔”，这次给了真名），才是在说两个是同一个人
        if (other.name !== raw && speakerRelative(raw)) {
          rejected.push({ kind: '称呼', text: `${name}：${raw}`, reason: `${other.name}也被这么叫，要看是谁在叫，不当成同一个人` });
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
    if (target && !same.length) {
      for (const a of aliases.filter((x) => KINSHIP.test(x) && !target!.aliases?.includes(x))) {
        rejected.push({ kind: '称呼', text: `${target.name}：${a}`, reason: '后来才出现的亲属称呼不记，要看是谁在叫' });
      }
      aliases.splice(0, aliases.length, ...aliases.filter((x) => !KINSHIP.test(x) || target!.aliases?.includes(x)));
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

/** relations.md 里作者写的每一行，去掉列表符号。 */
export function authoredLines(doc: string): string[] {
  return doc.split('\n').map((l) => l.replace(/^\s*(?:[-*•·]|\d+[.、)])\s*/, '').trim()).filter(Boolean);
}

/** 作者写定的哪一行同时提到了这两个人（名字或者称呼）。 */
export function authoredFor(authored: string[], a: string, b: string, state?: State): string | undefined {
  const forms = (n: string) => {
    const c = state && findCharacter(state.characters, n);
    return c ? formsOf(c) : [n];
  };
  const fa = forms(a);
  const fb = forms(b);
  return authored.find((l) => fa.some((f) => l.includes(f)) && fb.some((f) => l.includes(f)));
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
  const [longer, shorter] = x.length >= y.length ? [x, y] : [y, x];
  if (!shorter || !longer.includes(shorter)) return false;
  const extra = longer.replace(shorter, '');
  if (CHANGED.test(extra)) return false;
  if (/^[男女]$/.test(extra) && /朋友$|^友$/.test(shorter)) return false;
  return true;
}

/**
 * 把提取出来的关系合并进 next.relations（直接修改 next），被拒绝的记进 rejected。
 * 规则：
 * - 两个名字都得是已知人物（包括这一场新出场的），而且都在正文里出现；依据要能在正文里找到。
 * - 作者写定过的一对，不记；提取的和作者写的不一样时记一条说明。
 * - 关系按方向记。同一个方向和现在的关系一样（见 sameRelation）就不记，不一样就把旧的记上到这一场为止，再加新的。
 *   反过来的方向字完全一样的（“同事”“邻居”）也不记；字不一样的另记一条，不关掉原来那条。
 * - 同一场里同一个方向出现两条，合成一条（“前女友，同事”）。
 * - check 给出原因的不记：亲属关系和已经记下的对不上（address.ts 的 kinGuard）。原来那条关系也不关掉。
 */
export function mergeRelations(
  next: State, claims: RelationClaim[], sceneText: string, index: number, authored: string[], rejected: RelationReject[],
  check?: (a: string, b: string, relation: string) => string | undefined,
): void {
  for (const c of claims.slice(0, 8)) {
    // 模型可能用称呼（“二叔”），换成记下的名字
    const ca = findCharacter(next.characters, c.a.trim());
    const cb = findCharacter(next.characters, c.b.trim());
    const a = ca?.name ?? c.a.trim();
    const b = cb?.name ?? c.b.trim();
    const relation = clip(cleanRelation(cleanRelation(c.relation, c.a.trim(), c.b.trim()), a, b), RELATION_MAX);
    const text = `${a}是${b}的${relation}`;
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
    const evidence = clip(c.evidence.trim(), 60);
    const cur = currentRelation(next.relations, a, b);
    // 一个包含另一个、多出来的字只是修饰，就算没变（“姐姐”“亲姐姐”）；反过来的方向字完全一样也算（“同事”“邻居”）
    if (cur && sameRelation(cur.relation, relation)) continue;
    if (currentRelation(next.relations, b, a)?.relation === relation) continue;
    const bad = check?.(a, b, relation);
    if (bad) { rejected.push({ kind: '人物关系', text, reason: bad }); continue; }
    if (cur && cur.since === index) {
      // 同一场里的第二条：合成一条
      cur.relation = clip(`${cur.relation}，${relation}`, RELATION_MAX * 2);
      continue;
    }
    if (cur) cur.until = index;
    next.relations.push({ a, b, relation, since: index, evidence });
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
export function relationItems(state: State, authored: string[]): RelationItem[] {
  const forms = (n: string) => {
    const c = findCharacter(state.characters, n);
    return c ? formsOf(c) : [n];
  };
  const items: RelationItem[] = authored.map((l, i) => ({
    key: `A${i + 1}`, line: `- ${l}`, text: l, order: Number.MAX_SAFE_INTEGER - authored.length + i,
    mentions: (n: string) => forms(n).some((f) => l.includes(f)), authored: true,
  }));
  state.relations.forEach((r, i) => {
    if (r.until !== undefined || authoredFor(authored, r.a, r.b, state)) return;
    const prev = state.relations.filter((x) => x.until === r.since && sameDirection(x, r.a, r.b)).at(-1);
    items.push({
      key: `R${i + 1}`, line: relationLine(r, prev), text: `${r.a} ${r.b} ${r.relation} ${r.evidence ?? ''}`, order: r.since * 1000 + i,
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
