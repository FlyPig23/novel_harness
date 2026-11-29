import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { describe, expect, it } from 'vitest';
import { addressCheck, buildFamily, callGuide, findCandidates, kinGuard, kinPaths, parseAuthored, parseTerm, verdict } from '../src/address.js';
import type { Character, Relation, State } from '../src/book.js';
import { Llm } from '../src/llm.js';

const ch = (name: string, aliases: string[] = []): Character => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const characters = [
  ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪', ['堂妹']),
  ch('沈立梅', ['小姑']), ch('韩舟'), ch('陆衡'),
];
const rel = (a: string, b: string, relation: string): Relation => ({ a, b, relation, since: 1 });
const stateWith = (relations: Relation[], chars = characters): State => ({
  version: 1, scenes: [], characters: chars, hooks: [], facts: [], relations, nextHookId: 1,
});
/** 测试书的作者写定的关系（eval/shen/relations.md 的一部分） */
const AUTHORED = [
  '沈立山是沈知秋的父亲，十二年前出车祸去世',
  '沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲',
  '周岚是沈立言的妻子，沈若溪的母亲，沈知秋的二婶',
  '沈立梅是沈知秋的小姑，韩舟的母亲',
  '韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公',
  '陆衡是沈知秋的前男友，现在是沈若溪的未婚夫',
  '林青（青姨）不是沈家的亲戚，把沈知秋带大',
];

function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}

describe('亲属称呼', () => {
  it('认得带排行的称呼；名字和泛称不算', () => {
    expect(kinPaths('二叔')).toEqual(['FB']);
    expect(kinPaths('小姑')).toEqual(['FZ']);
    expect(kinPaths('外公')).toEqual(['MF']);
    expect(kinPaths('老公')).toEqual(['H']);
    expect(kinPaths('表哥')).toHaveLength(3);
    expect(kinPaths('老许')).toBeUndefined();
    expect(kinPaths('青姨')).toBeUndefined();
    expect(kinPaths('沈立言')).toBeUndefined();
    expect(parseTerm('二叔')).toMatchObject({ rank: '二', base: '叔' });
    expect(parseTerm('叔叔')).toMatchObject({ base: '叔叔' });
  });
});

describe('作者写定的行', () => {
  it('拆出“谁是谁的什么人”，括号里的补充和后面省掉主语的部分都算；称呼规则单独记', () => {
    const p = parseAuthored('沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲', characters);
    expect(p.statements).toEqual([
      { x: '沈立言', e: '沈知秋', term: '二叔' }, { x: '沈立言', e: '沈立山', term: '弟弟' }, { x: '沈立言', e: '沈若溪', term: '父亲' },
    ]);
    const h = parseAuthored('韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公', characters);
    expect(h.statements.map((s) => s.e)).toEqual(['沈知秋', '沈若溪']);
    expect(h.rules).toEqual([{ speaker: '韩舟', other: '爷爷', term: '外公' }]);
    expect(parseAuthored('陆衡是沈知秋的前男友，现在是沈若溪的未婚夫', characters).statements.map((s) => s.term)).toEqual(['前男友', '未婚夫']);
  });

  it('认不出的名字、“不是”的句子跳过', () => {
    expect(parseAuthored('许平是爷爷当年的学生，律师，不是亲戚', characters).statements).toEqual([]);
    expect(parseAuthored('林青（青姨）不是沈家的亲戚，把沈知秋带大', characters).statements).toEqual([]);
  });
});

describe('家谱', () => {
  it('推出谁是谁的什么人：隔一层的舅舅、婶婶、丈夫的侄女都推得出', () => {
    const { family } = buildFamily(stateWith([]), AUTHORED);
    expect(family.kin('沈若溪', '沈立言')).toEqual(['F']);
    expect(family.kin('沈若溪', '周岚')).toEqual(['M']);
    expect(family.kin('沈知秋', '沈立言')).toEqual(['FB']);
    expect(family.kin('沈知秋', '周岚')).toEqual(['FBW']);
    expect(family.kin('韩舟', '沈立言')).toEqual(['MB']);
    expect(family.kin('韩舟', '周岚')).toEqual(['MBW']);
    expect(family.kin('沈立言', '沈若溪')).toEqual(['D']);
    expect(family.kin('周岚', '沈知秋')).toEqual(['HBC']);         // 没写过知秋是男是女
    expect(family.kin('沈若溪', '沈知秋')).toEqual(['FBC']);
    expect(family.kin('陆衡', '沈立言')).toEqual([]);            // 不是亲戚
  });

  it('称呼带出年纪和排行：二叔比父亲小、排第二，堂妹、表弟比自己小', () => {
    const { family } = buildFamily(stateWith([]), AUTHORED);
    expect(family.isOlder('沈立山', '沈立言')).toBe(true);
    expect(family.isOlder('沈立梅', '沈立山')).toBe(false);       // 小姑：父亲的妹妹
    expect(family.isOlder('沈知秋', '沈若溪')).toBe(true);
    expect(family.isOlder('韩舟', '沈若溪')).toBe(false);
    expect(family.isOlder('沈立言', '沈立梅')).toBeUndefined();   // 没写
    expect(family.rankOf('沈立言')).toBe('二');
    expect(family.describe('韩舟', '沈立言')).toEqual({ rel: '舅舅', call: '二舅' });
    expect(family.describe('韩舟', '周岚')).toEqual({ rel: '舅妈', call: '二舅妈' });
    expect(family.describe('沈知秋', '沈立言')).toEqual({ rel: '叔叔', call: '二叔' });
    expect(family.describe('沈若溪', '沈立言')).toEqual({ rel: '父亲', call: '爸' });
  });

  it('作者写成外人的（前男友、不是亲戚），提取从叫错的正文里记下的亲属关系不用', () => {
    const state = stateWith([rel('沈立言', '陆衡', '二伯'), rel('沈立言', '韩舟', '舅舅')], [...characters, ch('林青', ['青姨'])]);
    const { family } = buildFamily(state, [...AUTHORED, '林青（青姨）不是沈家的亲戚，把沈知秋带大']);
    expect(family.kin('陆衡', '沈立言')).toEqual([]);
    expect(family.kin('韩舟', '沈立言')).toEqual(['MB']);
    expect(parseAuthored('林青（青姨）不是沈家的亲戚，把沈知秋带大', state.characters).subjects).toEqual(['林青']);
  });

  it('称呼是主角的叫法：关系和称呼对得上两条以上，就按主角的角度记其余的亲属称呼', () => {
    const info = buildFamily(stateWith([
      rel('沈立梅', '沈知秋', '小姑'), rel('沈若溪', '沈知秋', '堂妹'), rel('韩舟', '沈立梅', '儿子'),
    ]), []);
    expect(info.viewpoint).toBe('沈知秋');
    // 沈立言只记了称呼“二叔”：按沈知秋的角度，他和小姑是兄妹，所以是韩舟的舅舅
    expect(info.family.kin('韩舟', '沈立言')).toEqual(['MB']);
    expect(buildFamily(stateWith([rel('沈立梅', '沈知秋', '小姑')]), []).viewpoint).toBeUndefined();
  });

  it('占位的人可能就是这个人时不下结论', () => {
    const info = buildFamily(stateWith([
      rel('沈立言', '沈立山', '弟弟'), rel('沈立梅', '沈知秋', '小姑'), rel('沈若溪', '沈知秋', '堂妹'),
    ]), []);
    const v = (s: string, form: string, target: string) => verdict(s, { quote: '', at: 0, pos: 0, form, target }, info);
    // 只知道沈立言是沈立山的弟弟：沈立山可能是知秋的父亲，也可能是伯伯
    expect(v('沈知秋', '爸', '沈立山')).toBeUndefined();
    expect(v('沈知秋', '大伯', '沈立山')).toBeUndefined();
    // 堂妹的父亲是知秋父亲的兄弟，可能就是二叔，也可能是别的伯伯
    expect(v('沈若溪', '爸', '沈立言')).toBeUndefined();
    expect(v('沈若溪', '二叔', '沈立言')).toBeUndefined();
    // 小姑是女的，不可能是堂妹的父亲：肯定是姑姑
    expect(v('沈若溪', '小姑', '沈立梅')).toBeUndefined();
    expect(v('沈若溪', '二姐', '沈立梅')?.claim).toBe('沈若溪管姑姑沈立梅叫“二姐”，该叫“小姑”');
  });

  it('后记的亲属关系和先记的对不上，不进家谱：韩舟先记成小姑的儿子，后来又记成二叔的儿子', () => {
    // 测试书“从正文记”那本：第 8 场叙述写错了，提取照记；记进去以后，检查要韩舟管二舅叫“爸”
    const info = buildFamily(stateWith([
      rel('沈立梅', '沈知秋', '小姑'), rel('沈若溪', '沈知秋', '堂妹'), rel('韩舟', '沈立梅', '儿子'),
      { ...rel('韩舟', '沈立言', '儿子'), since: 8 },
    ]), []);
    expect(info.dropped).toEqual([{ x: '韩舟', e: '沈立言', term: '儿子', reason: '韩舟的父母沈立言和沈立梅会是兄弟姐妹' }]);
    expect(info.family.kin('韩舟', '沈立言')).toEqual(['MB']);
    expect(verdict('韩舟', { quote: '', at: 0, pos: 0, form: '二叔', target: '沈立言' }, info)?.claim).toBe('韩舟管舅舅沈立言叫“二叔”，该叫“二舅”');
  });

  it('先记的为准：作者写的、先提取的都比后提取的优先', () => {
    // 作者写了若溪的母亲是周岚
    const two = buildFamily(stateWith([rel('沈立梅', '沈若溪', '母亲')]), AUTHORED);
    expect(two.dropped.map((d) => d.reason)).toEqual(['周岚和沈立梅会被当成同一个人']);
    expect(two.family.kin('沈若溪', '周岚')).toEqual(['M']);
    // 顺序反过来，丢的就是另一条
    const swapped = buildFamily(stateWith([
      rel('沈立梅', '沈知秋', '小姑'), rel('沈若溪', '沈知秋', '堂妹'), { ...rel('韩舟', '沈立言', '儿子'), since: 1 },
      { ...rel('韩舟', '沈立梅', '儿子'), since: 2 },
    ]), []);
    expect(swapped.dropped.map((d) => `${d.x}是${d.e}的${d.term}`)).toEqual(['韩舟是沈立梅的儿子']);
  });

  it('年纪、排行和记下的相反，也不记：若溪是知秋的堂妹，就不能又是堂姐；二叔不能又是三舅', () => {
    const info = buildFamily(stateWith([rel('沈知秋', '沈若溪', '堂妹'), rel('沈立言', '韩舟', '三舅')]), AUTHORED);
    expect(info.dropped.map((d) => `${d.x}是${d.e}的${d.term}：${d.reason}`)).toEqual([
      '沈知秋是沈若溪的堂妹：年纪或排行和已经记下的相反',
      '沈立言是韩舟的三舅：年纪或排行和已经记下的相反',
    ]);
    expect(info.family.isOlder('沈知秋', '沈若溪')).toBe(true);
    expect(info.family.rankOf('沈立言')).toBe('二');
  });

  it('走到自己也算对不上：沈立言是若溪的父亲，就不能又是她的三叔', () => {
    const info = buildFamily(stateWith([rel('沈立言', '沈若溪', '三叔')]), AUTHORED);
    expect(info.dropped.map((d) => d.reason)).toEqual(['沈立言会是自己的亲戚']);
    expect(info.family.rankOf('沈立言')).toBe('二');
  });
});

describe('kinGuard：提取时不收对不上的亲属关系', () => {
  it('和已记的对不上就给原因；收下的接着拿来比；对得上的、不是亲属关系的照收', () => {
    const guard = kinGuard(stateWith([rel('沈立梅', '沈知秋', '小姑'), rel('沈若溪', '沈知秋', '堂妹')]), []);
    expect(guard('韩舟', '沈立梅', '儿子')).toBeUndefined();
    expect(guard('韩舟', '沈立言', '儿子')).toBe('和已经记下的亲属关系对不上：韩舟的父母沈立言和沈立梅会是兄弟姐妹');
    expect(guard('沈立言', '韩舟', '二伯')).toBe('和已经记下的亲属关系对不上：韩舟的父母会是兄弟姐妹');
    expect(guard('沈立言', '韩舟', '舅舅')).toBeUndefined();
    expect(guard('陆衡', '沈若溪', '未婚夫')).toBeUndefined();
  });

  it('只记了“是谁的儿子”、还不知道那位是父亲还是母亲：舅舅、叔叔这种对的关系照收', () => {
    const son = kinGuard(stateWith([rel('韩舟', '沈立梅', '儿子'), rel('沈立山', '沈立梅', '哥哥')]), []);
    expect(son('沈立山', '韩舟', '舅舅')).toBeUndefined();
    const daughter = kinGuard(stateWith([rel('沈知秋', '沈立山', '女儿'), rel('沈立言', '沈立山', '弟弟')]), []);
    expect(daughter('沈立言', '沈知秋', '二叔')).toBeUndefined();
    // 真对不上的照样不收：已经知道沈立梅是母亲，她的哥哥就不会是伯伯
    const known = kinGuard(stateWith([rel('沈立梅', '韩舟', '母亲'), rel('沈立山', '沈立梅', '哥哥')]), []);
    expect(known('沈立山', '韩舟', '伯伯')).toMatch(/对不上/);
  });

  it('再婚：先记了生母，后来记父亲的妻子是另一个人，两条都收', () => {
    const chars = [ch('沈若溪'), ch('沈立言'), ch('陈慧'), ch('周岚')];
    const guard = kinGuard(stateWith([rel('沈立言', '沈若溪', '父亲'), rel('陈慧', '沈若溪', '母亲')], chars), []);
    expect(guard('周岚', '沈立言', '妻子')).toBeUndefined();
  });

  it('一条里有几个称呼，一起收或者都不收', () => {
    const guard = kinGuard(stateWith([]), AUTHORED);
    expect(guard('沈若溪', '沈立梅', '侄女，女儿')).toMatch(/对不上/);
    expect(guard('沈若溪', '沈立梅', '侄女')).toBeUndefined();
  });

  it('作者写成外人的人不比（建家谱时本来就不用）', () => {
    const guard = kinGuard(stateWith([]), AUTHORED);
    expect(guard('沈立言', '陆衡', '父亲')).toBeUndefined();
  });
});

describe('callGuide：重写提示里各人该怎么叫', () => {
  const info = buildFamily(stateWith([]), AUTHORED);
  const f = (speaker: string, target: string) => ({ speaker, target });

  it('被叫错的人，出场的家里人各怎么叫；叫错的人，怎么叫出场的其他家里人', () => {
    // 测试书第 8 场：只说韩舟该叫“二舅”，下一版知秋也跟着叫“二舅”，韩舟又管母亲叫“小姑”
    expect(callGuide(info, [f('韩舟', '沈立言')], ['沈知秋', '韩舟', '沈立梅']))
      .toBe('说到沈立言，韩舟叫“二舅”，沈知秋叫“二叔”；说到沈立梅，韩舟叫“妈”');
    // 前几版的合在一起：若溪的也写上
    expect(callGuide(info, [f('韩舟', '沈立言'), f('沈若溪', '周岚')], ['沈知秋', '韩舟', '沈若溪']))
      .toBe('说到沈立言，韩舟叫“二舅”，沈若溪叫“爸”，沈知秋叫“二叔”；说到周岚，韩舟叫“二舅妈”，沈若溪叫“妈”，沈知秋叫“二婶”；说到沈若溪，韩舟叫“表姐”');
  });

  it('叫法拿不准的不写：若溪的父亲可能是二叔，也可能是别的伯伯', () => {
    const loose = buildFamily(stateWith([
      rel('沈立言', '沈立山', '弟弟'), rel('沈立梅', '沈知秋', '小姑'), rel('沈若溪', '沈知秋', '堂妹'),
    ]), []);
    expect(callGuide(loose, [f('沈若溪', '沈立言')], ['沈若溪', '沈知秋'])).toBe('说到沈立言，沈知秋叫“二叔”');
  });

  it('作者规则里的叫法（爷爷）不是家里的人，只写叫错的人怎么叫别人；没有可写的是空字符串', () => {
    expect(callGuide(info, [{ ...f('韩舟', '爷爷'), rule: info.rules[0]! }], ['韩舟', '沈立梅'])).toBe('说到沈立梅，韩舟叫“妈”');
    expect(callGuide(info, [f('陆衡', '沈立言')], ['陆衡'])).toBe('');
  });
});

describe('称呼对不对', () => {
  const info = buildFamily(stateWith([rel('沈立梅', '沈立言', '妹妹')]), AUTHORED);
  const state = stateWith([]);
  const cand = (scene: string) => findCandidates(scene, state, info);
  const v = (s: string, form: string, target: string) => verdict(s, { quote: '', at: 0, pos: 0, form, target }, info);

  it('女儿管父亲叫“二叔”算错；外孙按规则不能叫“爷爷”；外甥管舅舅叫“二叔”也算错', () => {
    const [c] = cand('“二叔最近总不回家。”');
    expect(c).toMatchObject({ form: '二叔', target: '沈立言', pos: 0 });
    expect(verdict('沈若溪', c!, info)?.claim).toBe('沈若溪管父亲沈立言叫“二叔”，该叫“爸”');
    expect(verdict('韩舟', c!, info)?.fact).toBe('沈立言是韩舟的舅舅');
    const [g] = cand('“爷爷以前带我们来过。”');
    expect(verdict('韩舟', g!, info)?.claim).toBe('韩舟说到爷爷叫成了“爷爷”，该叫“外公”（只是韩舟这么叫）');
    expect(verdict('沈若溪', g!, info)).toBeUndefined();
  });

  it('主角自己、妻子、妹妹、外人、本人这么叫都不算', () => {
    const [c] = cand('“二叔最近总不回家。”');
    for (const s of ['沈知秋', '周岚', '沈立梅', '陆衡', '沈立言']) expect(verdict(s, c!, info), s).toBeUndefined();
  });

  it('不是记下的称呼也查：二伯、二姐、二哥、婶、妹妹', () => {
    expect(v('韩舟', '二伯', '沈立言')?.claim).toBe('韩舟管舅舅沈立言叫“二伯”，该叫“二舅”');
    expect(v('沈知秋', '二伯', '沈立言')?.claim).toBe('沈知秋管叔叔沈立言叫“二伯”，该叫“二叔”');   // 他是父亲的弟弟
    expect(v('沈知秋', '二姐', '沈立梅')?.claim).toBe('沈知秋管姑姑沈立梅叫“二姐”，该叫“小姑”');
    expect(v('沈知秋', '二哥', '沈立言')).toBeDefined();
    expect(v('沈立言', '二姐', '沈立梅')?.claim).toBe('沈立言管妹妹沈立梅叫“二姐”');
    expect(v('沈立梅', '二哥', '沈立言')).toBeUndefined();
    expect(v('沈立梅', '大哥', '沈立言')).toBeDefined();                                        // 他排第二
    expect(v('韩舟', '婶', '周岚')?.claim).toBe('韩舟管舅妈周岚叫“婶”，该叫“二舅妈”');
    expect(v('周岚', '二哥', '沈立言')?.claim).toBe('周岚管丈夫沈立言叫“二哥”');
    expect(v('周岚', '哥', '沈立言')).toBeUndefined();                                           // 夫妻之间叫“哥”
    expect(v('周岚', '妹妹', '沈知秋')?.claim).toBe('周岚管侄女沈知秋叫“妹妹”');
    expect(v('周岚', '姐', '沈知秋')).toBeUndefined();                                           // 跟着女儿叫
    expect(v('沈若溪', '姐', '沈知秋')).toBeUndefined();
    expect(v('韩舟', '表姐', '沈若溪')).toBeUndefined();
    expect(v('韩舟', '表妹', '沈若溪')).toBeDefined();
  });

  it('记下的称呼出现在更长的词里不算：小姑娘、小姑子、二叔公、堂妹夫', () => {
    for (const s of ['“那个小姑娘是谁？”', '“她小姑子昨天来过。”', '“二叔公昨天来过。”', '“堂妹夫在外面等着。”']) expect(cand(s), s).toEqual([]);
    expect(cand('“小姑昨天来过。”')).toMatchObject([{ form: '小姑', target: '沈立梅' }]);
  });

  it('“某人的二叔”说的是那个人的亲戚：名字、名字加称呼、亲属称呼后面跟“的”都不查；“我的”“昨天来的”照查', () => {
    for (const s of ['“知秋姐的二叔不就是我二舅吗？”', '“知秋的二叔昨天来过。”', '“沈知秋家的二叔昨天来过。”', '“表姐的二叔昨天来过。”']) {
      expect(cand(s).filter((c) => c.form === '二叔'), s).toEqual([]);
    }
    for (const s of ['“我的二叔昨天来过。”', '“昨天来的二叔又走了。”', '“咱家的二叔最讲究。”']) {
      expect(cand(s).map((c) => c.form), s).toContain('二叔');
    }
  });

  it('只用“表弟”这种说不清哪一支的称呼记过的人：是亲戚，不按外人查，判断不了就不报', () => {
    const partial = buildFamily(stateWith([rel('沈立言', '沈知秋', '二叔'), rel('韩舟', '沈知秋', '表弟')]), []);
    expect(partial.family.has('韩舟')).toBe(false);
    expect(partial.unplaced?.has('韩舟')).toBe(true);
    const say = (speaker: string, form: string, target: string) => verdict(speaker, { quote: '', at: 0, pos: 0, form, target }, partial);
    expect(say('韩舟', '二舅', '沈立言')).toBeUndefined();
    // 真正的外人照旧：带排行、家里没人这么叫的才报
    expect(say('陆衡', '二伯', '沈立言')?.claim).toContain('家里没有人这么叫');
  });

  it('同一个孩子的父亲和母亲当成夫妻：堂哥管我的母亲叫“婶婶”说得通', () => {
    const chars = [ch('沈若川'), ch('周岚'), ch('沈知远')];
    const fam = buildFamily(stateWith([rel('周岚', '沈若川', '母亲'), rel('沈知远', '沈若川', '堂哥')], chars), []);
    const say = (speaker: string, form: string, target: string) => verdict(speaker, { quote: '', at: 0, pos: 0, form, target }, fam);
    expect(say('沈知远', '婶婶', '周岚')).toBeUndefined();
    expect(say('沈知远', '伯母', '周岚')).toBeUndefined();
    expect(say('沈知远', '姑姑', '周岚')).toBeDefined();
  });

  it('只记了母亲、母亲有丈夫：丈夫的哥哥是“大伯”', () => {
    const chars = [ch('韩舟'), ch('沈立梅'), ch('韩建'), ch('韩建国')];
    const fam = buildFamily(stateWith([], chars), ['沈立梅是韩舟的母亲', '韩建是沈立梅的丈夫', '韩建国是韩建的哥哥']);
    const say = (speaker: string, form: string, target: string) => verdict(speaker, { quote: '', at: 0, pos: 0, form, target }, fam);
    expect(say('韩舟', '大伯', '韩建国')).toBeUndefined();
    expect(say('韩舟', '舅舅', '韩建国')).toBeDefined();
  });

  it('明确记下继父或继母时，不把配偶推成孩子的亲生父母，也不指定孩子必须怎么叫', () => {
    const chars = [ch('林小雨'), ch('沈曼'), ch('王维')];
    const parentage = ['沈曼是林小雨的母亲', '王维是沈曼的丈夫'];
    for (const fam of [
      buildFamily(stateWith([], chars), [...parentage, '王维是林小雨的继父']),
      buildFamily(stateWith([rel('林小雨', '王维', '继女')], chars), parentage),
    ]) {
      expect(fam.family.kin('林小雨', '王维')).not.toContain('F');
      for (const form of ['叔叔', '爸']) expect(verdict('林小雨', { quote: '', at: 0, pos: 0, form, target: '王维' }, fam)).toBeUndefined();
      expect(callGuide(fam, [{ speaker: '林小雨', target: '王维' }], ['林小雨', '王维'])).toBe('');
      expect(fam.family.callOf('林小雨', '沈曼')).toBe('妈');
    }
    const fam = buildFamily(stateWith([rel('沈曼', '林小雨', '继母')], chars), ['王维是林小雨的父亲', '沈曼是王维的妻子']);
    expect(fam.family.kin('林小雨', '沈曼')).not.toContain('M');
    expect(verdict('林小雨', { quote: '', at: 0, pos: 0, form: '姨', target: '沈曼' }, fam)).toBeUndefined();
    expect(fam.family.callOf('林小雨', '沈曼')).toBeUndefined();
  });

  it('有共同孩子的前夫妻不会被推成现任配偶', () => {
    const chars = [ch('林小雨'), ch('沈曼'), ch('王维')];
    const fam = buildFamily(stateWith([], chars), ['王维是林小雨的父亲', '沈曼是林小雨的母亲', '王维是沈曼的前夫']);
    expect(fam.family.kin('沈曼', '王维')).not.toContain('H');
    expect(fam.family.kin('王维', '沈曼')).not.toContain('W');
  });

  it('提取的关系和作者写定的继亲冲突时，以作者为准；同一场新记的继亲也参与核对', () => {
    const chars = [ch('林小雨'), ch('王维')];
    const known = buildFamily(stateWith([rel('王维', '林小雨', '继父')], chars), ['王维是林小雨的父亲']);
    expect(known.family.describe('林小雨', '王维')).toMatchObject({ rel: '父亲', call: '爸' });
    expect(known.dropped.map((item) => item.term)).toContain('继父');
    const guard = kinGuard(stateWith([], chars), []);
    expect(guard('王维', '林小雨', '继父')).toBeUndefined();
    expect(guard('王维', '林小雨', '父亲')).toMatch(/继父母/);
  });

  it('外人只查带排行的，家里有人这么叫就算对', () => {
    expect(v('陆衡', '二伯', '沈立言')?.claim).toBe('陆衡管沈立言叫“二伯”，家里没有人这么叫，沈知秋叫“二叔”');
    expect(v('陆衡', '二舅', '沈立言')).toBeUndefined();     // 韩舟这么叫
    expect(v('陆衡', '大伯', '沈立言')).toBeUndefined();     // 客气话
    expect(v('陆衡', '叔叔', '沈立言')).toBeUndefined();
  });

  it('找对话里的称呼：名字后面跟的指这个人，单独的要问；“你二叔”、叙述、客气话、合称不算', () => {
    expect(cand('“周岚婶说过，别去后山。”')).toMatchObject([{ form: '婶', target: '周岚', pos: 2 }]);
    expect(cand('“知秋姐，你等等。”')).toMatchObject([{ form: '姐', target: '沈知秋' }]);
    const [b] = cand('“二伯昨晚又上山了。”');
    expect(b).toMatchObject({ form: '二伯', pos: 0 });
    expect(b!.target).toBeUndefined();
    expect(cand('“你二叔最近总不回家。”')).toEqual([]);
    expect(cand('二叔最近总不回家。')).toEqual([]);
    for (const s of ['“小姐，你找谁？”', '“姐妹们都来了。”', '“阿姨好。”', '“师兄来了。”', '“老弟，喝一杯。”', '“那姑娘是谁？”']) expect(cand(s), s).toEqual([]);
    // 说完马上改口的、“你若溪姐”这种听话人的叫法，不查
    expect(cand('“我看见二哥……不，是外公。”')).toEqual([]);
    expect(cand('“关于二叔……”韩舟顿了顿，“我是说，舅舅那晚的事。”').map((c) => c.form)).toEqual(['舅舅']);
    expect(cand('“二叔，不是我说你。”').map((c) => c.form)).toEqual(['二叔']);
    // 省略号、破折号后面直接换成另一种亲戚的叫法，也是改口；同一种叫法重复、中间没有省略号破折号的，不算
    expect(cand('“你在听吗？二叔——爸在打电话。”')).toEqual([]);
    expect(cand('“二叔……爸在打电话。”')).toEqual([]);
    expect(cand('“二叔……”她顿了顿，“爸在打电话。”')).toEqual([]);
    expect(cand('“二叔……二叔！”')).toMatchObject([{ form: '二叔', pos: 0 }]);   // 同一句同一个称呼只问一次，问的是第一个
    expect(cand('“二叔，爸在打电话。”').map((c) => c.form)).toEqual(['二叔']);
    expect(cand('“当时是你若溪姐把你赶下来的。”')).toEqual([]);
  });
});

describe('addressCheck', () => {
  const info = buildFamily(stateWith([]), AUTHORED);
  const state = stateWith([]);
  const T = '【人物】\n{{characters}}\n【正文】\n{{scene}}';

  it('只问可能叫错的那几句是谁说的，说话人对得上才算错', async () => {
    const scene = '沈若溪推门进来。“二叔今天又去后山了。”沈知秋问：“二叔一个人去的？”';
    const { llm, faux } = fakeLlm([JSON.stringify({ lines: [{ n: 1, speaker: '沈若溪' }, { n: 2, speaker: '沈知秋' }] })]);
    const r = await addressCheck(llm, T, state, info, scene, ['沈若溪', '沈知秋', '沈立言']);
    expect(faux.getPendingResponseCount()).toBe(0);
    expect(llm.calls[0]!.prompt).toContain('〔1〕“二叔今天又去后山了。”');
    expect(llm.calls[0]!.prompt).toContain('〔2〕“二叔一个人去的？”');
    expect(llm.calls[0]!.prompt).toContain('沈立言（也叫二叔）');
    expect(r.findings.map((f) => [f.n, f.speaker])).toEqual([[1, '沈若溪']]);
    expect(r.issues).toEqual([{ type: '称呼', fact: '沈立言是沈若溪的父亲', claim: '沈若溪管父亲沈立言叫“二叔”，该叫“爸”', evidence: '二叔今天又去后山了。' }]);
  });

  it('单独的称呼加〖〗问指的是谁，家里的人都列出来', async () => {
    const scene = '韩舟压低声音：“二伯昨晚又上山了。”';
    const { llm } = fakeLlm([JSON.stringify({ lines: [{ n: 1, speaker: '韩舟', refers: [{ term: '二伯', who: '沈立言' }] }] })]);
    const r = await addressCheck(llm, T, state, info, scene, ['韩舟']);
    expect(llm.calls[0]!.prompt).toContain('〔1〕“〖二伯〗昨晚又上山了。”');
    expect(llm.calls[0]!.prompt).toContain('沈立言（也叫二叔）');
    expect(r.referents).toEqual({ '1:二伯': '沈立言' });
    expect(r.issues.map((i) => i.claim)).toEqual(['韩舟管舅舅沈立言叫“二伯”，该叫“二舅”']);
  });

  it('模型说不出指的是谁，就不算', async () => {
    const { llm } = fakeLlm([JSON.stringify({ lines: [{ n: 1, speaker: '韩舟', refers: [{ term: '二伯', who: '不确定' }] }] })]);
    const r = await addressCheck(llm, T, state, info, '“二伯昨晚又上山了。”', ['韩舟']);
    expect(r.candidates).toHaveLength(1);
    expect(r.issues).toEqual([]);
  });

  it('出场的人里没有谁会叫错，就不调用模型', async () => {
    const { llm } = fakeLlm([]);
    const r = await addressCheck(llm, T, state, info, '沈知秋问：“二叔一个人去的？”', ['沈知秋', '陆衡'], 'address');
    expect(llm.calls).toHaveLength(0);
    expect(r.candidates).toEqual([]);
  });

  it('标说话人拿不到合法结果：当作没查', async () => {
    const { llm } = fakeLlm(['不是JSON', '不是JSON', '不是JSON']);
    const r = await addressCheck(llm, T, state, info, '“二叔今天又去后山了。”', ['沈若溪']);
    expect(r.issues).toEqual([]);
    expect(r.error).toContain('JSON');
  });
});
