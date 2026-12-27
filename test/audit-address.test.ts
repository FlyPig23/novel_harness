/**
 * 代码审查里家谱和称呼检查那一组问题的回归测试（address.ts、kin.ts）。
 * 每一组开头写的是当时出的问题；人物关系和模型的回答都是手写的，不调用真的模型。
 */
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { describe, expect, it } from 'vitest';
import { addressCheck, buildFamily, callGuide, findCandidates, kinGuard, kinPaths, parseAuthored, parseTerm, verdict, type FamilyInfo } from '../src/address.js';
import type { Character, Relation, State } from '../src/book.js';
import { Llm } from '../src/llm.js';
import { applyExtract, type Extract } from '../src/pipeline.js';
import { authoredLines } from '../src/relations.js';

const ch = (name: string, aliases: string[] = []): Character => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const rel = (a: string, b: string, relation: string, since = 1, until?: number): Relation => ({ a, b, relation, since, ...(until !== undefined ? { until } : {}) });
const stateWith = (relations: Relation[], characters: Character[]): State => ({
  version: 1, scenes: [], characters, hooks: [], facts: [], relations, nextHookId: 1,
});
const say = (info: FamilyInfo, speaker: string, form: string, target: string) => verdict(speaker, { quote: '', at: 0, pos: 0, form, target }, info);
const extractOf = (characters: Extract['characters'], relations: Extract['relations'] = []): Extract => ({
  summary: '一段摘要', characters, newHooks: [], resolvedHooks: [], facts: [], relations,
});

function fakeLlm(responses: string[]) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return { llm: new Llm(models, faux.getModel(), true), faux };
}

/** 沈家：视角人物沈知秋，二叔、小姑按她的叫法记了称呼 */
const SHEN = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('沈立梅', ['小姑']), ch('沈若溪'), ch('韩舟'), ch('陈建')];

describe('血亲关系被“老板”“担保人”这种新交代的关系关掉以后，家谱里还要有', () => {
  // 第 9 场正文交代沈知秋到二叔的茶庄上班、父亲做担保人：提取报了“老板”“担保人”，原来的“二叔”“父亲”被记上到第 9 场为止
  const relations = [
    rel('沈立山', '沈知秋', '父亲', 1, 9), rel('沈立言', '沈知秋', '二叔', 1, 9), rel('沈立梅', '沈知秋', '小姑'),
    rel('沈立言', '沈知秋', '老板', 9), rel('沈立山', '沈知秋', '担保人', 9),
  ];

  it('视角人物、父亲和二叔的亲属连线都在，和它矛盾的新关系照样拦得住', () => {
    const state = stateWith(relations, SHEN);
    const info = buildFamily(state, []);
    expect(info.viewpoint).toBe('沈知秋');
    expect(info.family.kin('沈知秋', '沈立山')).toEqual(['F']);
    expect(info.family.kin('沈知秋', '沈立言')).toEqual(['FB']);
    expect(info.family.rankOf('沈立言')).toBe('二');
    expect(info.dropped).toEqual([]);
    expect(kinGuard(state, [])('陈建', '沈知秋', '父亲')).toBe('和已经记下的亲属关系对不上：沈立山和陈建会被当成同一个人');
  });

  it('后来同一个方向又记了亲属称呼的是改口（妹妹→表妹、父亲→养父、哥哥→干哥哥），旧的不用', () => {
    const chars = [ch('林晚'), ch('林晓'), ch('周叙'), ch('陈建')];
    const sister = buildFamily(stateWith([rel('林晓', '林晚', '妹妹', 1, 2), rel('林晓', '林晚', '表妹', 2)], chars), []);
    expect(sister.family.kin('林晚', '林晓')).toEqual([]);
    for (const now of ['养父', '干爹', '名义上的父亲', '继父']) {
      const state = stateWith([rel('周叙', '林晚', '父亲', 1, 5), rel('周叙', '林晚', now, 5)], chars);
      expect(buildFamily(state, []).family.kin('林晚', '周叙'), now).not.toContain('F');
      // 身世揭开以后，真正的父亲记得下来
      expect(kinGuard(state, [])('陈建', '林晚', '父亲'), now).toBeUndefined();
    }
  });

  it('后来说成恋人的（哥哥→男朋友）也是改口：男朋友的父亲不是自己的父亲，两人结婚记得下来', () => {
    const chars = [ch('林晚'), ch('周叙'), ch('周建国')];
    for (const now of ['男朋友', '男友', '恋人', '对象', '前男友']) {
      const state = stateWith([rel('周叙', '林晚', '哥哥', 2, 6), rel('周建国', '周叙', '父亲', 3), rel('周叙', '林晚', now, 6)], chars);
      const info = buildFamily(state, []);
      expect(info.family.kin('林晚', '周叙'), now).toEqual([]);
      expect(info.family.kin('林晚', '周建国'), now).toEqual([]);
      expect(kinGuard(state, [])('周叙', '林晚', '丈夫'), now).toBeUndefined();
    }
  });

  it('新交代的是师父、师兄、老板娘这种带着亲属的字、说的不是亲属的关系：原来的血亲照样在', () => {
    const chars = [ch('林晚'), ch('许平'), ch('许安')];
    for (const now of ['师父', '师兄', '老板娘', '主治大夫', '公司老板', '前女友的上司']) {
      const info = buildFamily(stateWith([rel('许平', '林晚', '舅舅', 1, 6), rel('许平', '林晚', now, 6)], chars), []);
      expect(info.family.kin('林晚', '许平'), now).toEqual(['MB']);
    }
    // 中间又换过一次说法，也算
    const twice = buildFamily(stateWith([rel('许平', '林晚', '舅舅', 1, 6), rel('许平', '林晚', '师父', 6, 9), rel('许平', '林晚', '仇人', 9)], chars), []);
    expect(twice.family.kin('林晚', '许平')).toEqual(['MB']);
    // 后来说成了称呼表里没有的亲戚（表舅、干舅舅）：是改口，旧的不用
    for (const now of ['表舅', '干舅舅', '远房亲戚', '养父', '干儿子的爹']) {
      const info = buildFamily(stateWith([rel('许平', '林晚', '舅舅', 1, 6), rel('许平', '林晚', now, 6)], chars), []);
      expect(info.family.kin('林晚', '许平'), now).toEqual([]);
    }
  });

  it('被关掉的配偶、姻亲关系不用（丈夫→前夫、未婚夫→同事）；一条里的非亲属部分也不用', () => {
    const chars = [ch('林晚'), ch('周叙'), ch('许平')];
    const ex = buildFamily(stateWith([rel('周叙', '林晚', '丈夫', 1, 6), rel('周叙', '林晚', '前夫', 6)], chars), []);
    expect(ex.family.kin('林晚', '周叙')).not.toContain('H');
    const colleague = buildFamily(stateWith([rel('周叙', '林晚', '丈夫', 1, 6), rel('周叙', '林晚', '同事', 6)], chars), []);
    expect(colleague.family.kin('林晚', '周叙')).toEqual([]);
    const mixed = buildFamily(stateWith([rel('许平', '林晚', '舅舅，房东', 1, 6), rel('许平', '林晚', '债主', 6)], chars), []);
    expect(mixed.family.kin('林晚', '许平')).toEqual(['MB']);
  });

  it('整条流程（applyExtract）：第 9 场交代了老板、担保人以后，第 10 场“陈建是沈知秋的父亲”仍被拒收', () => {
    const before = stateWith([rel('沈立山', '沈知秋', '父亲'), rel('沈立言', '沈知秋', '二叔'), rel('沈立梅', '沈知秋', '小姑')], SHEN);
    const t9 = '沈知秋到沈立言的茶庄上班，沈立言成了沈知秋的老板。沈立山给沈知秋做了担保人。';
    const s9 = applyExtract(before, extractOf([], [
      { a: '沈立言', b: '沈知秋', relation: '老板', evidence: '沈立言成了沈知秋的老板' }, { a: '沈立山', b: '沈知秋', relation: '担保人', evidence: '沈立山给沈知秋做了担保人' },
    ]), t9, 9, 'generated').next;
    expect(buildFamily(s9, []).viewpoint).toBe('沈知秋');
    expect(s9.relations.filter((r) => r.since === 9).map((r) => r.relation)).toEqual(['老板', '担保人']);
    const statement = '陈建站在门口，说他才是沈知秋的父亲。沈知秋没有理他。';
    const alleged = applyExtract(s9, extractOf([], [{ a: '陈建', b: '沈知秋', relation: '父亲', evidence: '他才是沈知秋的父亲' }]), statement, 10, 'generated');
    expect(alleged.rejected[0]!.reason).toContain('直接证明');
    const t10 = '陈建是沈知秋的父亲。';
    const r = applyExtract(s9, extractOf([], [{ a: '陈建', b: '沈知秋', relation: '父亲', evidence: '陈建是沈知秋的父亲' }]), t10, 10, 'generated');
    expect(r.rejected.map((x) => x.reason)).toEqual(['和已经记下的亲属关系对不上：沈立山和陈建会被当成同一个人']);
  });
});

describe('带排行的父母、祖辈、配偶称呼是另一种亲戚，不按去掉排行的称呼算', () => {
  it('二爷爷、大娘、小妈、老爷、二太太、大丈夫不当亲属称呼；叔伯姑舅姨、兄弟姐妹、子女的排行照旧', () => {
    for (const t of ['二爷爷', '三奶奶', '大爷', '二爷', '老爷', '大娘', '二娘', '大妈', '小妈', '小爸', '老太太', '二太太', '大姥爷', '小外公', '二公公', '小老婆', '大丈夫']) {
      expect(parseTerm(t), t).toBeUndefined();
      expect(kinPaths(t), t).toBeUndefined();
    }
    // “老”加在父母、祖辈、岳父母前面只是说上了年纪，还是同一个人；“老爷爷”“老奶奶”“老公公”“老婆婆”照旧不认
    expect(parseTerm('老母亲')).toEqual({ base: '母亲', paths: ['M'] });
    for (const [t, p] of [['老父亲', 'F'], ['老祖母', 'FM'], ['老外婆', 'MM'], ['老岳父', 'WF'], ['老岳母', 'WM'], ['老丈母娘', 'WM']] as const) expect(kinPaths(t), t).toEqual([p]);
    for (const t of ['老爷爷', '老奶奶', '老公公', '老婆婆', '二父亲', '大母亲', '小岳父']) expect(parseTerm(t), t).toBeUndefined();
    expect(parseTerm('二叔')).toEqual({ rank: '二', base: '叔', paths: ['FB'] });
    expect(parseTerm('小姑')).toMatchObject({ rank: '小', base: '姑', paths: ['FZ'] });
    expect(parseTerm('大哥')).toMatchObject({ rank: '大', base: '哥', paths: ['B'] });
    expect(parseTerm('三姨')).toMatchObject({ rank: '三', paths: ['MZ'] });
    expect(parseTerm('二舅妈')).toMatchObject({ rank: '二', paths: ['MBW'] });
    expect(parseTerm('小儿子')).toMatchObject({ rank: '小', paths: ['S'] });
    expect(parseTerm('大女儿')).toMatchObject({ rank: '大', paths: ['D'] });
    expect(parseTerm('大孙子')).toMatchObject({ rank: '大', paths: ['SS'] });
    // 称呼表里的整词不受影响
    for (const [t, p] of [['老爸', 'F'], ['老妈', 'M'], ['老爹', 'F'], ['老娘', 'M'], ['老婆', 'W'], ['老公', 'H'], ['老丈人', 'WF'], ['爷爷', 'FF'], ['太太', 'W']] as const) {
      expect(parseTerm(t), t).toEqual({ base: t, paths: [p] });
    }
  });

  const chars = [ch('沈知秋'), ch('沈立山'), ch('沈立言'), ch('沈德昌'), ch('沈德盛')];

  it('已经记了爷爷，“沈德盛是沈知秋的二爷爷”收得下，爷爷还是原来那一位', () => {
    const state = stateWith([rel('沈立山', '沈知秋', '父亲'), rel('沈德昌', '沈知秋', '爷爷')], chars);
    expect(kinGuard(state, [])('沈德盛', '沈知秋', '二爷爷')).toBeUndefined();
    const info = buildFamily({ ...state, relations: [...state.relations, rel('沈德盛', '沈知秋', '二爷爷', 4)] }, []);
    expect(info.family.kin('沈知秋', '沈德昌')).toEqual(['FF']);
    expect(info.family.kin('沈知秋', '沈德盛')).toEqual([]);
    expect(info.dropped).toEqual([]);
  });

  it('先记了二爷爷，不把他当成亲爷爷：真正的爷爷收得下，二叔管他叫“二叔”不被判成叫错', () => {
    const state = stateWith([rel('沈立山', '沈知秋', '父亲'), rel('沈德盛', '沈知秋', '二爷爷'), rel('沈立言', '沈立山', '弟弟')], chars);
    const info = buildFamily(state, []);
    expect(info.family.kin('沈立言', '沈德盛')).toEqual([]);
    expect(kinGuard(state, [])('沈德昌', '沈知秋', '爷爷')).toBeUndefined();
    expect(say(info, '沈立言', '二叔', '沈德盛')).toBeUndefined();
    expect(callGuide(info, [{ speaker: '沈立言', target: '沈德盛' }], ['沈立言', '沈德盛', '沈知秋'])).toBe('');
  });

  it('大娘、小妈、大爷不占母亲、爷爷的位置', () => {
    const names = [ch('石头'), ch('石大山'), ch('李桂兰'), ch('石大河'), ch('王翠'), ch('赵小梅')];
    const both = kinGuard(stateWith([rel('石大山', '石头', '父亲'), rel('李桂兰', '石头', '母亲')], names), []);
    expect([both('王翠', '石头', '大娘'), both('赵小梅', '石头', '小妈'), both('石大河', '石头', '大爷')]).toEqual([undefined, undefined, undefined]);
    // 没记母亲时先记了大娘：真正的母亲后来照样收得下
    const state = stateWith([rel('石大山', '石头', '父亲'), rel('王翠', '石头', '大娘', 2)], names);
    expect(buildFamily(state, []).family.kin('石头', '王翠')).toEqual([]);
    expect(kinGuard(state, [])('李桂兰', '石头', '母亲')).toBeUndefined();
  });

  it('“小姑”用在丈夫的妹妹身上：已经知道她是丈夫的妹妹，就不再记成父亲的妹妹', () => {
    const people = [ch('周岚'), ch('沈立言'), ch('沈立梅'), ch('沈若溪'), ch('周建国')];
    const base = [rel('周岚', '沈立言', '妻子'), rel('沈立梅', '沈立言', '妹妹', 2), rel('沈若溪', '周岚', '女儿', 2)];
    expect(buildFamily(stateWith(base, people), []).family.kin('周岚', '沈立梅')).toEqual(['HZ']);
    expect(kinGuard(stateWith(base, people), [])('沈立梅', '周岚', '小姑')).toBeUndefined();
    const info = buildFamily(stateWith([...base, rel('沈立梅', '周岚', '小姑', 3), rel('周建国', '周岚', '父亲', 4)], people), []);
    expect(info.family.kin('周岚', '沈立梅')).toEqual(['HZ']);
    expect(info.dropped).toEqual([]);
    // 以前沈立梅成了周建国的妹妹，沈立言也跟着成了周建国的兄弟，管岳父叫“爸”被判成叫错
    expect(info.family.kin('沈立言', '周建国')).toEqual(['WF']);
    expect(say(info, '沈立言', '爸', '周建国')).toBeUndefined();
    // 作者写的行也一样
    const authored = buildFamily(stateWith([], people), ['周岚是沈立言的妻子', '沈立梅是沈立言的妹妹', '沈立梅是周岚的小姑']);
    expect(authored.family.kin('周岚', '沈立梅')).toEqual(['HZ']);
    // 真的是父亲的妹妹时照旧
    const fz = buildFamily(stateWith([rel('沈立梅', '沈若溪', '小姑')], people), []);
    expect(fz.family.kin('沈若溪', '沈立梅')).toEqual(['FZ']);
  });
});

describe('人物的称呼不一定是视角人物的叫法：正文写明了另一种关系，以写明的为准', () => {
  // 沈立山第一次出场时，弟弟妹妹叫他“大哥”，模型就给了称呼“大哥”；视角人物是沈知秋
  const chars = [ch('沈知秋'), ch('沈立山', ['大哥']), ch('沈立言', ['二叔']), ch('沈立梅', ['小姑']), ch('沈若溪'), ch('韩舟')];
  const base = [rel('沈立言', '沈知秋', '二叔'), rel('沈立梅', '沈知秋', '小姑')];

  it('称呼是“大哥”的沈立山：“沈立山是沈知秋的父亲”收得下；收下以后家谱里他是父亲，不再按称呼当成哥哥', () => {
    const state = stateWith(base, chars);
    // 还没有写明的关系时，照旧按称呼猜
    expect(buildFamily(state, []).family.kin('沈知秋', '沈立山')).toEqual(['B']);
    const guard = kinGuard(state, []);
    expect(guard('沈立山', '沈知秋', '父亲')).toBeUndefined();
    // 同一场后面的关系接着和它比：父亲已经是沈立山了
    expect(guard('韩舟', '沈知秋', '父亲')).toBe('和已经记下的亲属关系对不上：沈立山和韩舟会被当成同一个人');
    expect(guard('沈立言', '沈立山', '弟弟')).toBeUndefined();
    const info = buildFamily(stateWith([...base, rel('沈立山', '沈知秋', '父亲', 3)], chars), []);
    expect(info.viewpoint).toBe('沈知秋');
    expect(info.family.kin('沈知秋', '沈立山')).toEqual(['F']);
    expect(info.dropped).toEqual([]);
    expect(say(info, '沈知秋', '爸', '沈立山')).toBeUndefined();
    expect(say(info, '沈立言', '大哥', '沈立山')).toBeUndefined();
  });

  it('去掉称呼重建家谱时，这一场前面已经收下的关系还在：同一场的第二个母亲照样拦得住', () => {
    const guard = kinGuard(stateWith(base, [...chars, ch('许曼'), ch('林青')]), []);
    expect(guard('许曼', '沈知秋', '母亲')).toBeUndefined();
    // 这一句要去掉沈立山的称呼“大哥”、重建家谱才收得下
    expect(guard('沈立山', '沈知秋', '父亲')).toBeUndefined();
    expect(guard('林青', '沈知秋', '母亲')).toBe('和已经记下的亲属关系对不上：许曼和林青会被当成同一个人');
  });

  it('整条流程（applyExtract）：父亲第一次出场时被弟弟妹妹叫“大哥”，后面的场次交代父女关系，记得下来', () => {
    let s = stateWith([], []);
    const step = (ex: Extract, text: string, index: number) => { const r = applyExtract(s, ex, text, index, 'generated'); s = r.next; return r.rejected; };
    const c = (name: string, aliases: string[] = []) => ({ name, aliases, status: '', traits: '' });
    step(extractOf([c('沈知秋'), c('沈立言', ['二叔']), c('沈立梅', ['小姑'])], [
      { a: '沈立言', b: '沈知秋', relation: '二叔', evidence: '沈立言是沈知秋的二叔' }, { a: '沈立梅', b: '沈知秋', relation: '小姑', evidence: '沈立梅是沈知秋的小姑' },
    ]), '沈知秋进了门。二叔沈立言站在门边，小姑沈立梅在厨房。沈立言是沈知秋的二叔，沈立梅是沈知秋的小姑。', 1);
    step(extractOf([c('沈立山', ['大哥']), c('沈立言'), c('沈立梅')]), '沈立山从里屋出来。“大哥，这事你得拿个主意。”沈立言说。沈立梅也喊了一声大哥。沈立山没有说话。', 2);
    expect(s.characters.map((x) => [x.name, x.aliases])).toEqual([['沈知秋', undefined], ['沈立言', ['二叔']], ['沈立梅', ['小姑']], ['沈立山', ['大哥']]]);
    expect(buildFamily(s, []).viewpoint).toBe('沈知秋');
    const rejected = step(extractOf([c('沈知秋'), c('沈立山')], [{ a: '沈立山', b: '沈知秋', relation: '父亲', evidence: '沈立山是沈知秋的父亲' }]),
      '沈知秋在父亲面前站住。沈立山是沈知秋的父亲，这一点谁也改不了。', 3);
    expect(rejected).toEqual([]);
    expect(s.relations.map((r) => `${r.a}是${r.b}的${r.relation}`)).toEqual(['沈立言是沈知秋的二叔', '沈立梅是沈知秋的小姑', '沈立山是沈知秋的父亲']);
    expect(buildFamily(s, []).family.kin('沈知秋', '沈立山')).toEqual(['F']);
    // 之后反过来说也对得上
    expect(step(extractOf([c('沈知秋'), c('沈立山')], [{ a: '沈知秋', b: '沈立山', relation: '女儿', evidence: '沈知秋是沈立山的女儿' }]), '沈知秋是沈立山的女儿。沈立山点头。', 4)).toEqual([]);
  });

  it('反过来说的也算写明：“沈知秋是沈立山的女儿”收得下，收下以后称呼“大哥”不再拿来猜', () => {
    // 存档里父母子女的关系多半是这么记的（“韩舟是沈立梅的儿子”）
    const state = stateWith(base, chars);
    const guard = kinGuard(state, []);
    expect(guard('沈知秋', '沈立山', '女儿')).toBeUndefined();
    // 同一场后面的接着和它比：沈立山是她的父亲或母亲，就不能又是她的哥哥、舅舅
    expect(guard('沈立山', '沈知秋', '哥哥')).toMatch(/对不上/);
    expect(guard('沈立山', '沈立言', '哥哥')).toBeUndefined();
    const info = buildFamily(stateWith([...base, rel('沈知秋', '沈立山', '女儿', 3)], chars), []);
    expect(info.dropped).toEqual([]);
    // 只说了“女儿”，沈立山是父亲还是母亲还不知道（P）
    expect(info.family.kin('沈知秋', '沈立山')).toEqual(['P']);
    expect(say(info, '沈知秋', '爸', '沈立山')).toBeUndefined();
    expect(say(info, '沈知秋', '大哥', '沈立山')?.claim).toMatch(/^沈知秋管.*沈立山叫“大哥”/);
    // 作者这么写的也一样
    expect(buildFamily(stateWith(base, chars), ['沈知秋是沈立山的女儿']).family.kin('沈知秋', '沈立山')).toEqual(['P']);
    // 和称呼说的是同一种亲戚、只是反过来说：称呼照旧用（年纪相反照旧拦）
    const cousin = [ch('沈知秋'), ch('沈立言', ['二叔']), ch('沈立梅', ['小姑']), ch('沈若溪', ['堂妹']), ch('沈立山', ['爸爸'])];
    expect(kinGuard(stateWith(base, cousin), [])('沈知秋', '沈若溪', '堂妹')).toBe('和已经记下的亲属关系对不上：年纪或排行和已经记下的相反');
    expect(kinGuard(stateWith(base, cousin), [])('沈知秋', '沈若溪', '堂姐')).toBeUndefined();
    expect(kinGuard(stateWith(base, cousin), [])('沈知秋', '沈立山', '女儿')).toBeUndefined();
    // 称呼“爸爸”和写明的“女儿”说的是一回事：称呼照旧用，沈立山是父亲
    expect(buildFamily(stateWith([...base, rel('沈知秋', '沈立山', '女儿', 3)], cousin), []).family.kin('沈知秋', '沈立山')).toEqual(['F']);
  });

  it('作者写明的也一样：relations.md 写了“沈立山是沈知秋的父亲”，称呼“大哥”不拿来猜', () => {
    const info = buildFamily(stateWith(base, chars), ['沈立山是沈知秋的父亲']);
    expect(info.family.kin('沈知秋', '沈立山')).toEqual(['F']);
    expect(info.dropped).toEqual([]);
  });

  it('“女儿”“儿子”“丈夫”“太太”这种称呼说的是和别人的关系，不是叫法：不当成视角人物的女儿、丈夫', () => {
    const people = [ch('沈知秋'), ch('沈立言', ['二叔']), ch('沈立梅', ['小姑']), ch('沈若溪', ['女儿']), ch('韩舟', ['儿子']), ch('周岚', ['太太']), ch('陆衡', ['丈夫'])];
    const info = buildFamily(stateWith([...base, rel('沈若溪', '沈立言', '女儿', 2)], people), []);
    expect(info.viewpoint).toBe('沈知秋');
    expect(info.family.kin('沈知秋', '沈若溪')).toEqual(['FBD']);
    expect(info.family.has('韩舟')).toBe(false);
    expect(info.family.has('周岚')).toBe(false);
    expect(info.family.has('陆衡')).toBe(false);
    expect(info.dropped).toEqual([]);
    // 以前：“沈若溪管母亲沈知秋叫“姐”，该叫“妈””
    expect(say(info, '沈若溪', '姐', '沈知秋')).toBeUndefined();
  });

  it('旧式家庭的“老爷”“太太”：父亲、母亲的关系不被称呼挤掉', () => {
    const people = [ch('顾明月'), ch('顾廷山', ['老爷']), ch('秦婉', ['太太']), ch('顾廷海', ['二叔']), ch('顾廷芳', ['小姑'])];
    const state = stateWith([
      rel('顾廷海', '顾明月', '二叔'), rel('顾廷芳', '顾明月', '小姑'), rel('顾廷山', '顾明月', '父亲', 2), rel('秦婉', '顾明月', '母亲', 2), rel('顾廷海', '顾廷山', '弟弟', 3),
    ], people);
    const info = buildFamily(state, []);
    expect(info.viewpoint).toBe('顾明月');
    expect(info.dropped).toEqual([]);
    expect([info.family.kin('顾明月', '顾廷山'), info.family.kin('顾明月', '秦婉'), info.family.kin('顾廷海', '顾廷山')]).toEqual([['F'], ['M'], ['B']]);
    expect(say(info, '顾廷海', '大哥', '顾廷山')).toBeUndefined();
    expect(say(info, '顾明月', '爸', '顾廷山')).toBeUndefined();
  });

  it('称呼照样管得住的：别人和这个人的关系、反方向的说法、已经写明同一种关系的', () => {
    const people = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('沈若溪', ['堂妹']), ch('沈立梅', ['小姑']), ch('韩舟')];
    const two = [rel('沈立梅', '沈知秋', '小姑'), rel('沈若溪', '沈知秋', '堂妹')];
    // 第三方：韩舟是小姑的儿子，就不能又是二叔的儿子（二叔只有称呼）
    const guard = kinGuard(stateWith(two, people), []);
    expect(guard('韩舟', '沈立梅', '儿子')).toBeUndefined();
    expect(guard('韩舟', '沈立言', '儿子')).toBe('和已经记下的亲属关系对不上：韩舟的父母沈立言和沈立梅会是兄弟姐妹');
    // 反方向的“沈知秋是沈若溪的堂妹”不关掉若溪的称呼“堂妹”：年纪相反，照旧不收
    expect(kinGuard(stateWith(two, people), [])('沈知秋', '沈若溪', '堂妹')).toBe('和已经记下的亲属关系对不上：年纪或排行和已经记下的相反');
    // 已经写明沈立言是二叔（不只是称呼）：说成父亲、舅舅照旧不收
    const stated = () => kinGuard(stateWith([...two, rel('沈立言', '沈知秋', '二叔')], people), []);
    expect(stated()('沈立言', '沈知秋', '父亲')).toMatch(/对不上/);
    expect(stated()('沈立言', '沈知秋', '舅舅')).toMatch(/对不上/);
    // 已经记了真正的父亲：只有称呼的二叔也不会被说成父亲
    const father = kinGuard(stateWith([...two, rel('沈立山', '沈知秋', '父亲')], people), []);
    expect(father('沈立言', '沈知秋', '父亲')).toBe('和已经记下的亲属关系对不上：沈立山和沈立言会被当成同一个人');
    // 走法和称呼对得上、只是排行不一样的（二叔→三叔），不算“另一种关系”，照旧拦
    expect(kinGuard(stateWith(two, people), [])('沈立言', '沈知秋', '三叔')).toMatch(/对不上/);
  });

  it('让出来的边界：一个人只有称呼、家谱里没有别的依据时，正文写明的关系算数（哪怕正文其实写错了）', () => {
    const people = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('沈若溪', ['堂妹']), ch('沈立梅', ['小姑']), ch('韩舟')];
    const two = [rel('沈立梅', '沈知秋', '小姑'), rel('沈若溪', '沈知秋', '堂妹')];
    expect(kinGuard(stateWith(two, people), [])('沈立言', '沈知秋', '舅舅')).toBeUndefined();
    expect(kinGuard(stateWith(two, people), [])('沈立言', '沈知秋', '父亲')).toBeUndefined();
  });
});

describe('作者用一句不是亲属的话写到家里人，不等于这个人是外人', () => {
  // 亲属关系全靠从正文里记（relations.md 的模板写着“不写也可以”），作者只写了一两句别的
  const chars = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('沈若溪'), ch('沈立梅', ['小姑']), ch('韩舟'), ch('陆衡'), ch('林青', ['青姨'])];
  const relations = [
    rel('沈立山', '沈知秋', '父亲'), rel('沈立言', '沈知秋', '二叔'), rel('沈若溪', '沈立言', '女儿', 2), rel('沈立梅', '沈知秋', '小姑', 3), rel('韩舟', '沈立梅', '儿子', 4),
  ];
  const state = stateWith(relations, chars);
  /** 家谱的几个要紧处：视角人物、家里有名字的人、主角叫二叔、若溪管父亲叫二叔（真错）、第二个父亲拦不拦 */
  const shape = (authored: string[], s = state) => {
    const info = buildFamily(s, authored);
    return {
      viewpoint: info.viewpoint,
      named: info.family.named().sort().join('、'),
      ownUncle: say(info, '沈知秋', '二叔', '沈立言')?.claim,
      wrong: say(info, '沈若溪', '二叔', '沈立言')?.claim,
      secondFather: kinGuard(s, authored)('沈立言', '沈知秋', '父亲'),
    };
  };
  const plain = shape([]);

  it('没写作者行时的样子（对照）', () => {
    expect(plain).toEqual({
      viewpoint: '沈知秋', named: '沈知秋、沈立山、沈立梅、沈立言、沈若溪、韩舟', ownUncle: undefined,
      wrong: '沈若溪管父亲沈立言叫“二叔”，该叫“爸”', secondFather: '和已经记下的亲属关系对不上：沈立山和沈立言会被当成同一个人',
    });
  });

  it.each([
    '沈知秋是陆衡的前女友，三年前分手', '陆衡是沈知秋的前男友，三年前分手', '沈立言是茶庄现在的当家人', '沈知秋是这本书的主角',
    '沈知秋和陆衡三年前分手', '沈知秋不是陆衡的女朋友', '沈立言是沈知秋的老板',
  ])('只写了“%s”：家谱和没写时一样', (line) => {
    expect(shape([line])).toEqual(plain);
  });

  it('作者另有一行亲属时也一样：“老板”“监护人”这类工作、身份上的关系不算外人的依据；“不是不关心家人”不算明说不是亲戚', () => {
    for (const line of ['沈立言是沈知秋的老板', '沈立言是沈知秋的监护人', '沈立言不是不关心家人，只是嘴硬', '沈立言不是那种不顾家人的人']) {
      expect(shape(['沈立山是沈知秋的父亲', line]), line).toEqual(plain);
    }
    expect(parseAuthored('沈立言不是不关心家人，只是嘴硬', chars).denied).toEqual([]);
    expect(parseAuthored('沈立言不是那种不顾家人的人', chars).denied).toEqual([]);
    expect(parseAuthored('林青不是沈知秋的亲人', chars).denied).toEqual(['林青']);
  });

  it('整条流程（applyExtract）：写了“沈知秋是陆衡的前女友”，第二个父亲照样拒收', () => {
    const ex = extractOf([], [{ a: '沈立言', b: '沈知秋', relation: '父亲', evidence: '沈立言才是沈知秋的父亲' }]);
    const r = applyExtract(state, ex, '有人说沈立言才是沈知秋的父亲。沈知秋不信。', 9, 'generated', undefined, { authored: ['沈知秋是陆衡的前女友，三年前分手'] });
    expect(r.rejected.map((x) => x.reason)).toEqual(['和已经记下的亲属关系对不上：沈立山和沈立言会被当成同一个人']);
    expect(r.next.relations.filter((x) => x.b === '沈知秋' && x.relation === '父亲').map((x) => x.a)).toEqual(['沈立山']);
  });

  it('称呼检查（假模型标说话人）：主角叫“二叔”不再被当成外人乱叫', async () => {
    const authored = ['沈知秋是陆衡的前女友，三年前分手'];
    const { llm } = fakeLlm([JSON.stringify({ lines: [{ n: 1, speaker: '沈知秋' }] })]);
    const scene = '沈知秋推开门：“二叔，账本我带来了。”沈立言抬起头。';
    const r = await addressCheck(llm, '{{lines}}{{names}}', state, buildFamily(state, authored), scene, ['沈知秋', '沈立言']);
    expect(r.issues).toEqual([]);
  });

  it('真正的外人照旧是外人：作者明说不是亲戚的、写成家里人的前男友的、只被正文带出过一条亲属关系的', () => {
    // 叫错的正文带出来的亲属关系（陆衡说“二伯”“小姑”）
    const wrong = [...relations, rel('沈立言', '陆衡', '二伯', 5), rel('沈立梅', '陆衡', '小姑', 6), rel('沈立言', '林青', '二叔', 5), rel('沈立梅', '林青', '小姑', 6)];
    const s = stateWith(wrong, chars);
    // (a) 明说不是亲戚：带出来几条都不算
    for (const line of ['林青（青姨）不是沈家的亲戚，把沈知秋带大', '林青是沈家的保姆，不是亲戚', '林青不是沈家人']) {
      const info = buildFamily(s, [line]);
      expect(info.family.kin('林青', '沈立言'), line).toEqual([]);
      expect(kinGuard(s, [line])('沈立山', '林青', '父亲'), line).toBeUndefined();
    }
    // (b) 写成“作者写成亲戚的人”的前男友：带出来几条都不算
    const authored = ['沈立山是沈知秋的父亲', '陆衡是沈知秋的前男友，现在是沈若溪的未婚夫'];
    expect(buildFamily(s, authored).family.kin('陆衡', '沈立言')).toEqual([]);
    expect(buildFamily(s, authored).family.kin('沈知秋', '沈立言')).toEqual(['FB']);
    // (c) 没有这两种证据、带出来的亲属关系又不到两个人：照旧当外人
    const one = stateWith([...relations, rel('沈立言', '陆衡', '二伯', 5)], chars);
    expect(buildFamily(one, ['陆衡是沈知秋的前男友']).family.kin('陆衡', '沈立言')).toEqual([]);
    expect(kinGuard(one, ['陆衡是沈知秋的前男友'])('沈立山', '陆衡', '父亲')).toBeUndefined();
  });

  it('让出来的边界：没有上面两种证据、正文又带出了两个人以上的亲属关系，就当成家里人', () => {
    const s = stateWith([...relations, rel('沈立言', '陆衡', '二伯', 5), rel('沈立梅', '陆衡', '小姑', 6)], chars);
    expect(buildFamily(s, ['陆衡是这本书的反派']).family.has('陆衡')).toBe(true);
  });

  it('被“老板”“担保人”关掉的血亲关系也算数（和上面“血亲关系被关掉”那一组合起来）', () => {
    const closed = stateWith([
      rel('沈立山', '沈知秋', '父亲', 1, 9), rel('沈立言', '沈知秋', '二叔', 1, 9), rel('沈立梅', '沈知秋', '小姑', 3),
      rel('沈立言', '沈知秋', '老板', 9), rel('沈立山', '沈知秋', '担保人', 9),
    ], chars);
    const info = buildFamily(closed, ['沈知秋是陆衡的前女友，三年前分手']);
    expect(info.viewpoint).toBe('沈知秋');
    expect(info.family.kin('沈知秋', '沈立山')).toEqual(['F']);
  });

  it('parseAuthored 多给一项 denied：作者明说不是亲戚的人；别的否定不算', () => {
    expect(parseAuthored('林青（青姨）不是沈家的亲戚，把沈知秋带大', chars)).toEqual({ statements: [], rules: [], subjects: ['林青'], denied: ['林青'] });
    expect(parseAuthored('陆衡是沈知秋的前男友，不是亲戚', chars).denied).toEqual(['陆衡']);
    expect(parseAuthored('沈知秋不是陆衡的女朋友', chars)).toMatchObject({ subjects: ['沈知秋'], denied: [] });
    expect(parseAuthored('沈若溪不是沈立言亲生的', chars).denied).toEqual([]);
    expect(parseAuthored('沈立言是沈知秋的二叔', chars).denied).toEqual([]);
  });
});

describe('解析作者写的行：说的是谁要认得出来，认不出来的不安到别人头上', () => {
  const chars = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪'), ch('沈立梅', ['小姑']), ch('韩舟'), ch('陆衡'), ch('许平'), ch('林青')];
  const parse = (l: string) => parseAuthored(l, chars).statements.map((s) => `${s.x}是${s.e}的${s.term}`);

  it('常见的连接词、副词开头的小句（“不仅是……，还是……”“之前是……”“实际是……”）接着说上一个人', () => {
    expect(parse('沈立言是沈知秋的二叔，不仅是沈若溪的父亲，还是周岚的丈夫')).toEqual(['沈立言是沈知秋的二叔', '沈立言是沈若溪的父亲', '沈立言是周岚的丈夫']);
    for (const w of ['不但', '不只', '不光', '实际', '实际上', '此外', '之前', '过去', '早年', '生前', '同样', '另', '其次', '按辈分', '论辈分', '说起来', '此人', '这个人', '始终', '毕竟', '到底', '竟然', '恰好']) {
      expect(parse(`沈立言是沈知秋的二叔，${w}是沈若溪的父亲`), w).toEqual(['沈立言是沈知秋的二叔', '沈立言是沈若溪的父亲']);
    }
    // 改变意思、打折扣的说法照旧不当成写定的事实；认不出的主语照旧不安到上一个人头上
    for (const w of ['对外', '名义上', '至少', '可能', '据说', '苏婉']) expect(parse(`沈立言是沈知秋的二叔，${w}是沈若溪的父亲`), w).toEqual(['沈立言是沈知秋的二叔']);
  });

  it('“他女儿沈若溪是……”“妻子周岚是……”：亲属称呼后面跟着名字，说的是这个名字的人，不是上一个主语', () => {
    expect(parse('沈立言是沈知秋的二叔，他女儿沈若溪是沈知秋的堂妹')).toEqual(['沈立言是沈知秋的二叔', '沈若溪是沈知秋的堂妹']);
    expect(parse('沈立言是沈知秋的二叔，女儿沈若溪是沈知秋的堂妹，韩舟的表姐')).toEqual(['沈立言是沈知秋的二叔', '沈若溪是沈知秋的堂妹', '沈若溪是韩舟的表姐']);
    expect(parse('沈立言是沈知秋的二叔，妻子周岚是沈知秋的二婶')).toEqual(['沈立言是沈知秋的二叔', '周岚是沈知秋的二婶']);
    expect(parse('沈立山是沈知秋的父亲，沈立山的弟弟沈立言是茶庄的当家人，沈若溪的父亲')).toEqual(['沈立山是沈知秋的父亲', '沈立言是沈若溪的父亲']);
    // 这样认出来的人也算这一行写到的人
    expect(parseAuthored('沈立言是沈知秋的二叔，他女儿沈若溪是沈知秋的堂妹', chars).subjects).toEqual(['沈立言', '沈若溪']);
  });

  it('“是”前面有字、却认不出是谁的小句（转述、猜测、别的东西）整句跳过，后面省掉主语的也不再接着记', () => {
    expect(parse('林青以为沈立言是沈知秋的父亲')).toEqual([]);
    expect(parse('沈知秋怀疑陆衡是沈若溪的哥哥')).toEqual([]);
    expect(parse('沈立言是沈知秋的二叔，听说陆衡是沈若溪的未婚夫')).toEqual(['沈立言是沈知秋的二叔']);
    expect(parse('沈立言是沈知秋的二叔，老同学许平是沈立山的律师，韩舟的舅舅')).toEqual(['沈立言是沈知秋的二叔']);
    expect(parse('沈立言是沈知秋的二叔，沈若溪是他的女儿')).toEqual(['沈立言是沈知秋的二叔']);
    // “是”前面是空的，或者只有“他”“也”“但”“现在”“后来”这些字：接着说上一个人（照旧）
    expect(parse('沈立言是沈知秋的二叔，也是沈若溪的父亲')).toEqual(['沈立言是沈知秋的二叔', '沈立言是沈若溪的父亲']);
    expect(parse('沈立言是沈知秋的二叔，他是沈若溪的父亲')).toEqual(['沈立言是沈知秋的二叔', '沈立言是沈若溪的父亲']);
    expect(parse('沈立言是沈知秋的二叔，他也是沈若溪的父亲')).toEqual(['沈立言是沈知秋的二叔', '沈立言是沈若溪的父亲']);
    expect(parse('沈立梅是沈知秋的小姑，同时她还是韩舟的母亲')).toEqual(['沈立梅是沈知秋的小姑', '沈立梅是韩舟的母亲']);
    expect(parse('沈立言是沈知秋的二叔，可是沈若溪不认他，周岚的丈夫')).toEqual(['沈立言是沈知秋的二叔', '沈立言是周岚的丈夫']);
    for (const adverb of ['更', '既', '亦', '正', '便', '原', '本', '实际上也', '事实上', '确实', '至今仍', '婚后', '最初']) {
      expect(parse(`沈立言是沈知秋的二叔，${adverb}是沈若溪的父亲`), adverb).toEqual(['沈立言是沈知秋的二叔', '沈立言是沈若溪的父亲']);
    }
    // 猜测、转述的说法不在其内：照旧跳过
    for (const hedge of ['可能', '据说', '自称', '好像', '听说']) {
      expect(parse(`沈立言是沈知秋的二叔，${hedge}是沈若溪的父亲`), hedge).toEqual(['沈立言是沈知秋的二叔']);
    }
    expect(parseAuthored('陆衡是沈知秋的前男友，但不是亲戚', chars).denied).toEqual(['陆衡']);
    expect(parseAuthored('陆衡是沈知秋的前男友，他并不是沈家的亲戚', chars).denied).toEqual(['陆衡']);
    expect(parseAuthored('陆衡是沈知秋的前男友，两人不是亲戚', chars).denied).toEqual(['陆衡']);
    for (const adverb of ['根本', '从来', '压根', '当然', '绝', '也绝对', '其实完全']) {
      expect(parseAuthored(`陆衡是沈知秋的前男友，${adverb}不是亲戚`, chars).denied, adverb).toEqual(['陆衡']);
    }
    // 以这些字开头的名字照样认得
    const odd = [...chars, ch('也平'), ch('他山')];
    expect(parseAuthored('沈立言是沈知秋的二叔，也平是沈知秋的表哥，他山是沈知秋的堂弟', odd).statements.map((x) => x.x)).toEqual(['沈立言', '也平', '他山']);
    expect(parse('陆衡是沈知秋的前男友，后来是沈若溪的未婚夫')).toEqual(['陆衡是沈知秋的前男友', '陆衡是沈若溪的未婚夫']);
    expect(parse('沈立言是沈知秋的二叔，沈知秋小时候是他带大的')).toEqual(['沈立言是沈知秋的二叔']);
  });

  it('括号里的补充紧跟在谁的名字后面，说的就是谁；别的照旧算这一行的主语', () => {
    expect(parse('韩舟是沈立梅（沈知秋的小姑）的儿子')).toEqual(['韩舟是沈立梅的儿子', '沈立梅是沈知秋的小姑']);
    expect(parse('韩舟是沈立梅的儿子（沈知秋的表弟）')).toEqual(['韩舟是沈立梅的儿子', '韩舟是沈知秋的表弟']);
    expect(parse('沈立言（沈立山的弟弟）是沈知秋的二叔')).toEqual(['沈立言是沈知秋的二叔', '沈立言是沈立山的弟弟']);
    expect(parse('周岚是沈立言（沈知秋的二叔）的妻子，沈若溪的母亲')).toEqual(['周岚是沈立言的妻子', '沈立言是沈知秋的二叔', '周岚是沈若溪的母亲']);
  });

  it('现有测试钉住的几种写法，解析结果不变', () => {
    expect(parse('沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲')).toEqual(['沈立言是沈知秋的二叔', '沈立言是沈立山的弟弟', '沈立言是沈若溪的父亲']);
    expect(parse('韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公')).toEqual(['韩舟是沈知秋的表弟', '韩舟是沈若溪的表弟']);
    expect(parse('周岚是沈立言的妻子，沈若溪的母亲，沈知秋的二婶')).toEqual(['周岚是沈立言的妻子', '周岚是沈若溪的母亲', '周岚是沈知秋的二婶']);
    expect(parse('陆衡是沈知秋的前男友，现在是沈若溪的未婚夫')).toEqual(['陆衡是沈知秋的前男友', '陆衡是沈若溪的未婚夫']);
    expect(parseAuthored('许平是爷爷当年的学生，律师，不是亲戚', chars)).toEqual({ statements: [], rules: [], subjects: ['许平'], denied: ['许平'] });
    expect(parseAuthored('韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公', chars).rules).toEqual([{ speaker: '韩舟', other: '爷爷', term: '外公' }]);
  });

  it('名字两边的星号（Markdown 加粗、斜体）不妨碍认人', () => {
    expect(parse('**韩舟**是沈立梅的儿子')).toEqual(['韩舟是沈立梅的儿子']);
    expect(parse('*韩舟*是**沈立梅**的儿子')).toEqual(['韩舟是沈立梅的儿子']);
  });

  it('家谱：以前“韩舟是沈立梅（沈知秋的小姑）的儿子”让韩舟成了沈知秋的叔叔', () => {
    const state = stateWith([], chars);
    const authored = ['沈立山是沈知秋的父亲', '韩舟是沈立梅（沈知秋的小姑）的儿子'];
    const info = buildFamily(state, authored);
    expect(info.family.kin('沈知秋', '沈立梅')).toEqual(['FZ']);
    expect(info.family.kin('沈知秋', '韩舟')).toEqual(['FZS']);
    expect(say(info, '韩舟', '表姐', '沈知秋')).toBeUndefined();
    expect(say(info, '沈知秋', '表弟', '韩舟')).toBeUndefined();
    // 以前这句真话被拒：“沈立梅会成为自己的长辈”
    expect(kinGuard(state, authored)('沈立梅', '沈立山', '妹妹')).toBeUndefined();
    // 以前多出一条“沈立言是沈知秋的堂妹”：二叔被记成比侄女小，沈若溪不在家谱里
    const two = buildFamily(state, ['沈立山是沈知秋的父亲', '沈立言是沈知秋的二叔，他女儿沈若溪是沈知秋的堂妹']);
    expect(two.family.kin('沈知秋', '沈若溪')).toEqual(['FBD']);
    expect(two.family.kin('沈知秋', '沈立言')).toEqual(['FB']);
    expect(two.family.isOlder('沈知秋', '沈立言')).toBeUndefined();
    expect(two.family.isOlder('沈知秋', '沈若溪')).toBe(true);
  });

  it('用全角编号写的作者行照样进家谱（以前一条都解析不出来，真叫错了也查不出）', () => {
    const state = stateWith([], chars);
    const info = buildFamily(state, authoredLines('1）沈立山是沈知秋的父亲\n2）沈立言是沈知秋的二叔，沈若溪的父亲'));
    expect(info.family.named().sort()).toEqual(['沈知秋', '沈立山', '沈立言', '沈若溪']);
    expect(say(info, '沈若溪', '二叔', '沈立言')?.claim).toBe('沈若溪管父亲沈立言叫“二叔”，该叫“爸”');
  });
});

describe('对话里出现某个人物的亲属称呼，不一定是在叫他', () => {
  const AUTHORED = [
    '沈立山是沈知秋的父亲，十二年前出车祸去世', '沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲', '周岚是沈立言的妻子，沈若溪的母亲，沈知秋的二婶',
    '沈立梅是沈知秋的小姑，韩舟的母亲', '韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公', '陆衡是沈知秋的前男友，现在是沈若溪的未婚夫',
  ];
  const chars = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪', ['堂妹']), ch('沈立梅', ['小姑']), ch('韩舟'), ch('陆衡')];
  const state = stateWith([], chars);
  const info = buildFamily(state, AUTHORED);
  const forms = (quote: string, s = state, i = info) => findCandidates(`“${quote}”`, s, i).map((c) => [c.form, c.target ?? '?']);

  it('别人家的、别人的：“陆家二叔”“你那个二叔”“人家二叔”“我同学的二叔”“别人家的小姑”不查', () => {
    for (const q of [
      '陆家二叔明天来提亲。', '隔壁老王家二叔的车停在门口。', '老王家的二叔昨天来过。', '你那个二叔，嘴可真硬。', '他那个二叔不好对付。', '你这位二叔可不简单。',
      '她们那个二叔又来了。', '人家二叔都来了。', '人家的二叔多大方。', '别人二叔都给压岁钱。', '别人家的小姑可没这么凶。', '谁家二叔这么说话？', '谁的二叔在外面？',
      '我同学的二叔是医生。', '我朋友的小姑也在那家医院。', '房东的二叔昨天来收租。', '我对象的二叔想见见你。', '娘家二叔托人带了话。',
    ]) expect(forms(q), q).toEqual([]);
  });

  it('自己家的、照旧要查的：前面是“我”“咱家”“自家”，或者“的”前面不是人', () => {
    for (const q of [
      '二叔最近总不回家。', '我二叔最近总不回家。', '我的二叔昨天来过。', '咱家的二叔最讲究。', '我们家二叔说了算。', '咱二叔可不好惹。', '自家二叔还能害你？',
      '昨天来的二叔又走了。', '刚进门的二叔脸色不好。', '你去把二叔叫来。', '那个二叔是谁？', '别跟二叔顶嘴。',
    ]) expect(forms(q), q).toEqual([['二叔', '沈立言']]);
    // 原来就不查的照旧不查
    for (const q of ['你二叔明天来。', '知秋姐的二叔明天来。', '陆衡他二叔明天来提亲。', '你们家二叔什么时候到？', '表姐的二叔昨天来过。']) {
      expect(forms(q).filter(([f]) => f === '二叔'), q).toEqual([]);
    }
  });

  it('单独出现、要问模型指的是谁的称呼（“二伯”“二姐”）和名字后面跟称呼的（“若溪姐”）也一样', () => {
    expect(forms('陆家二伯明天来提亲。')).toEqual([]);
    expect(forms('人家二姐都嫁人了。')).toEqual([]);
    expect(forms('你那个二伯靠不住。')).toEqual([]);
    expect(forms('二伯明天来。')).toEqual([['二伯', '?']]);
    expect(forms('咱家二伯明天来。')).toEqual([['二伯', '?']]);
    expect(forms('陆家若溪姐也来了。')).toEqual([]);
    expect(forms('若溪姐也来了。')).toEqual([['姐', '沈若溪']]);
  });

  it('“女儿”“儿子”“丈夫”“太太”这种称呼说的是和别人的关系，不是叫法：对话里出现不当成在叫这个人', () => {
    const withDaughter = stateWith([], chars.map((c) => (c.name === '沈若溪' ? ch('沈若溪', ['女儿']) : c.name === '周岚' ? ch('周岚', ['太太', '二婶']) : c)));
    const i = buildFamily(withDaughter, AUTHORED);
    expect(forms('我女儿从小就倔。', withDaughter, i)).toEqual([]);
    expect(forms('太太，车备好了。', withDaughter, i)).toEqual([]);
    expect(forms('二婶，车备好了。', withDaughter, i)).toEqual([['二婶', '周岚']]);
    const wang = stateWith([], [ch('王维', ['丈夫']), ch('沈曼', ['老婆']), ch('王小川', ['儿子'])]);
    const wi = buildFamily(wang, ['王维是沈曼的丈夫', '王小川是王维的儿子']);
    expect(forms('男子汉大丈夫，说到做到。', wang, wi)).toEqual([]);
    expect(forms('我老婆做的菜，我儿子最爱吃。', wang, wi)).toEqual([]);
  });

  it('称呼检查（假模型如实标说话人）：这几句不再报，真叫错的照样报', async () => {
    const check = async (scene: string, speaker: string, names: string[]) => {
      const { llm } = fakeLlm([JSON.stringify({ lines: [{ n: 1, speaker }] })]);
      const r = await addressCheck(llm, '{{characters}}{{scene}}', state, info, scene, names);
      return { claims: r.issues.map((x) => x.claim), calls: llm.calls.length };
    };
    // 没有可查的称呼，连模型都不问
    expect(await check('沈若溪说：“陆家二叔明天来提亲。”', '沈若溪', ['沈若溪'])).toEqual({ claims: [], calls: 0 });
    expect(await check('韩舟对沈知秋说：“你那个二叔，嘴可真硬。”', '韩舟', ['韩舟', '沈知秋'])).toEqual({ claims: [], calls: 0 });
    expect(await check('韩舟说：“别人家的小姑可没这么凶。”', '韩舟', ['韩舟'])).toEqual({ claims: [], calls: 0 });
    expect(await check('沈若溪说：“二叔明天来。”', '沈若溪', ['沈若溪'])).toEqual({ claims: ['沈若溪管父亲沈立言叫“二叔”，该叫“爸”'], calls: 1 });
  });
});

describe('跟着谁的角度叫：没写明是夫妻的父母、跟着孙辈叫的祖辈', () => {
  it('只记了“父亲”“母亲”、没单独记夫妻：妻子跟着丈夫叫、丈夫跟着妻子叫都算对', () => {
    const names = ['沈知秋', '沈立山', '许静', '沈立言', '沈立梅', '韩建', '许国强', '王丽', '沈德盛', '沈德昌'].map((n) => ch(n));
    const base = [
      rel('沈立山', '沈知秋', '父亲'), rel('许静', '沈知秋', '母亲'), rel('沈立言', '沈立山', '弟弟', 2), rel('沈立梅', '沈立山', '妹妹', 2), rel('韩建', '沈立梅', '丈夫', 3),
      rel('许国强', '许静', '哥哥', 3), rel('王丽', '许国强', '妻子', 4), rel('沈德昌', '沈立山', '父亲', 4), rel('沈德盛', '沈德昌', '弟弟', 5),
    ];
    const cases: [string, string, string][] = [
      ['许静', '妹夫', '韩建'], ['许静', '二弟', '沈立言'], ['许静', '叔叔', '沈德盛'], ['许静', '爸', '沈德昌'],
      ['沈立山', '嫂子', '王丽'], ['沈立山', '大嫂', '王丽'], ['沈立山', '大哥', '许国强'], ['许静', '小妹', '沈立梅'],
    ];
    for (const [title, rels] of [['没记夫妻', base], ['记了夫妻', [...base, rel('许静', '沈立山', '妻子', 6)]]] as const) {
      const info = buildFamily(stateWith([...rels], names), []);
      expect(info.family.kin('许静', '沈立山'), title).toEqual(['H']);
      for (const [s, form, x] of cases) expect(say(info, s, form, x)?.claim, `${title}：${s}管${x}叫${form}`).toBeUndefined();
      expect(info.family.views('许静', '韩建').sort(), title).toEqual(['沈知秋', '沈立山', '许静']);
      // 真叫错的照样查得出：小叔子不是妹夫，公公不是叔叔
      expect(say(info, '许静', '妹夫', '沈立言')?.claim, title).toBeDefined();
      expect(say(info, '许静', '叔叔', '沈德昌')?.claim, title).toBeDefined();
    }
  });

  const AUTHORED = ['沈立山是沈知秋的父亲', '沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲', '沈立梅是沈知秋的小姑，韩舟的母亲', '周桂芬是沈立山的母亲'];
  const chars = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('沈若溪'), ch('沈立梅', ['小姑']), ch('韩舟'), ch('周桂芬')];
  const state = stateWith([], chars);
  const info = buildFamily(state, AUTHORED);

  it('奶奶对孙女说“快叫二叔”、对外孙说“舅舅来接你了”：跟着孙辈叫自己的儿女，算对', () => {
    expect(info.family.kin('周桂芬', '沈立言')).toEqual(['S']);
    expect(info.family.views('周桂芬', '沈立言').sort()).toEqual(['周桂芬', '沈知秋', '沈立山', '沈立梅', '沈立言', '沈若溪', '韩舟']);
    expect(say(info, '周桂芬', '二叔', '沈立言')).toBeUndefined();
    expect(say(info, '周桂芬', '小姑', '沈立梅')).toBeUndefined();
    expect(say(info, '周桂芬', '舅舅', '沈立言')).toBeUndefined();
    expect(say(info, '周桂芬', '二舅', '沈立言')).toBeUndefined();
    // 哪个孙辈都不这么叫的照样算错
    expect(say(info, '周桂芬', '二伯', '沈立言')?.claim).toBe('周桂芬管儿子沈立言叫“二伯”');
    expect(say(info, '周桂芬', '姑父', '沈立言')?.claim).toBe('周桂芬管儿子沈立言叫“姑父”');
    expect(say(info, '周桂芬', '舅妈', '沈立梅')?.claim).toBe('周桂芬管女儿沈立梅叫“舅妈”');
  });

  it('收紧的那一层还在：姑姑、婶婶不能跟着侄女叫别的晚辈（没有孙辈的人不受影响）', () => {
    const shen = [
      '沈立山是沈知秋的父亲，十二年前出车祸去世', '沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲', '周岚是沈立言的妻子，沈若溪的母亲，沈知秋的二婶',
      '沈立梅是沈知秋的小姑，韩舟的母亲', '韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公',
    ];
    const people = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪', ['堂妹']), ch('沈立梅', ['小姑']), ch('韩舟')];
    const i = buildFamily(stateWith([rel('沈立梅', '沈立言', '妹妹')], people), shen);
    expect(say(i, '周岚', '妹妹', '沈知秋')?.claim).toBe('周岚管侄女沈知秋叫“妹妹”');
    expect(say(i, '周岚', '姐', '沈知秋')).toBeUndefined();
    expect(say(i, '沈立梅', '表姐', '沈若溪')).toBeUndefined();   // 跟着儿子韩舟叫
    expect(say(i, '沈立梅', '表妹', '沈若溪')?.claim).toBeDefined();
    expect(say(i, '沈立梅', '堂妹', '沈若溪')?.claim).toBeDefined();   // 不能跟着侄女知秋叫
  });

  it('称呼检查（假模型如实标说话人）：奶奶这几句不再报', async () => {
    const run = async (scene: string, response: object, names: string[]) => {
      const { llm } = fakeLlm([JSON.stringify(response)]);
      return (await addressCheck(llm, '{{characters}}{{scene}}', state, info, scene, names)).issues.map((x) => x.claim);
    };
    expect(await run('周桂芬拉着沈知秋的手：“知秋，快叫二叔。”沈立言笑了。', { lines: [{ n: 1, speaker: '周桂芬' }] }, ['周桂芬', '沈知秋', '沈立言'])).toEqual([]);
    expect(await run('周桂芬对沈知秋说：“你去问问小姑，饭好了没有。”沈立梅在厨房应了一声。', { lines: [{ n: 1, speaker: '周桂芬' }] }, ['周桂芬', '沈知秋', '沈立梅'])).toEqual([]);
    expect(await run('周桂芬对韩舟说：“舅舅来接你了，快去换鞋。”沈立言站在门口。',
      { lines: [{ n: 1, speaker: '周桂芬', refers: [{ term: '舅舅', who: '沈立言' }] }] }, ['周桂芬', '韩舟', '沈立言'])).toEqual([]);
    // 真叫错的照样报：若溪管父亲叫“二叔”
    expect(await run('沈若溪说：“二叔，吃饭了。”沈立言放下报纸。', { lines: [{ n: 1, speaker: '沈若溪' }] }, ['沈若溪', '沈立言'])).toEqual(['沈若溪管父亲沈立言叫“二叔”，该叫“爸”']);
  });
});

describe('名字后面的客气话（“知秋小姐”“韩舟小哥”）不是亲属称呼', () => {
  const chars = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('韩舟'), ch('许平')];
  // 小家庭：只有父亲和二叔，同辈里没有比她小的
  const state = stateWith([rel('沈立山', '沈知秋', '父亲'), rel('沈立言', '沈知秋', '二叔'), rel('韩舟', '沈知秋', '表弟')], chars);
  const info = buildFamily(state, ['沈立山是沈知秋的父亲', '沈立言是沈立山的弟弟']);
  const forms = (quote: string) => findCandidates(`“${quote}”`, state, info).map((c) => [c.form, c.target ?? '?']);

  it('“知秋小姐”“沈知秋小姐”“立山小哥”“立言小弟”没有候选；真的称呼照旧有', () => {
    for (const q of ['知秋小姐，请在这里签字。', '沈知秋小姐到了吗？', '我们知秋小姐可算回来了。', '立山小哥，帮个忙。', '立言小弟，别来无恙。', '小姐，你找谁？']) expect(forms(q), q).toEqual([]);
    expect(forms('知秋姐，你等等。')).toEqual([['姐', '沈知秋']]);
    expect(forms('知秋小妹，你等等。')).toEqual([['小妹', '沈知秋']]);
    expect(forms('立言叔，喝茶。')).toEqual([['叔', '沈立言']]);
    expect(forms('立山大哥，喝茶。')).toEqual([['大哥', '沈立山']]);
  });

  it('称呼检查（假模型如实标说话人）：律师说“知秋小姐”不再报“家里没有人这么叫”', async () => {
    const { llm } = fakeLlm([JSON.stringify({ lines: [{ n: 1, speaker: '许平' }, { n: 2, speaker: '沈立言' }] })]);
    const scene = '许平把文件递过来：“知秋小姐，请在这里签字。”沈立言笑道：“我们知秋小姐可算回来了。”';
    const r = await addressCheck(llm, '{{characters}}{{scene}}', state, info, scene, ['许平', '沈知秋', '沈立言']);
    expect(r.issues).toEqual([]);
    expect(llm.calls).toHaveLength(0);
  });
});

describe('模型标的说话人要在这一场出场的人里', () => {
  const AUTHORED = [
    '沈立山是沈知秋的父亲，十二年前出车祸去世', '沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲', '周岚是沈立言的妻子，沈若溪的母亲，沈知秋的二婶',
    '沈立梅是沈知秋的小姑，韩舟的母亲', '韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公',
  ];
  const chars = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪', ['堂妹']), ch('沈立梅', ['小姑']), ch('韩舟')];
  const state = stateWith([], chars);
  const info = buildFamily(state, AUTHORED);
  const scene = '韩舟压低声音：“二伯昨晚又上山了。”';
  const check = async (speaker: string, names: string[]) => {
    const { llm } = fakeLlm([JSON.stringify({ lines: [{ n: 1, speaker, refers: [{ term: '二伯', who: '沈立言' }] }] })]);
    return addressCheck(llm, '{{characters}}{{scene}}', state, info, scene, names);
  };

  it('标成不在场的人：当作没标出来，这一句不判（以前按那个人的关系报了一条张冠李戴的）', async () => {
    const r = await check('沈若溪', ['韩舟']);
    expect(r.issues).toEqual([]);
    expect(r.speakers).toEqual({});
    // 被提到的人不必在场：指的是谁照样记
    expect(r.referents).toEqual({ '1:二伯': '沈立言' });
    // 【人物】里列了别的在场的人、没列沈若溪时也一样
    expect((await check('沈若溪', ['沈知秋', '沈立言', '韩舟'])).issues).toEqual([]);
  });

  it('正文只写名（“若溪”）、人物表里只有全名：标对了的说话人照旧采用', async () => {
    const full = stateWith([], [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪'), ch('沈立梅', ['小姑']), ch('韩舟')]);
    const text = '若溪把茶盘放下，低着头说：“二叔，账本我放在桌上了。”沈立言没有抬头。沈知秋和韩舟站在门口。';
    const ask = async (speaker: string) => {
      const { llm } = fakeLlm([JSON.stringify({ lines: [{ n: 1, speaker, refers: [] }] })]);
      // names 是 namesIn 给的：只认全名和记下的称呼，没有沈若溪
      return addressCheck(llm, '{{characters}}{{scene}}', full, buildFamily(full, AUTHORED), text, ['沈知秋', '沈立言', '韩舟']);
    };
    const r = await ask('沈若溪');
    expect(r.speakers).toEqual({ 1: '沈若溪' });
    expect(r.issues.map((x) => x.claim)).toEqual(['沈若溪管父亲沈立言叫“二叔”，该叫“爸”']);
    // 正文里连名都没有的人照旧不采用
    expect((await ask('沈立山')).speakers).toEqual({});
  });

  it('标对了照旧报；用称呼标出来的在场人物也认', async () => {
    const r = await check('韩舟', ['韩舟']);
    expect(r.issues.map((x) => x.claim)).toEqual(['韩舟管舅舅沈立言叫“二伯”，该叫“二舅”']);
    expect(r.speakers).toEqual({ 1: '韩舟' });
    const byAlias = await check('堂妹', ['沈若溪', '韩舟']);
    expect(byAlias.speakers).toEqual({ 1: '沈若溪' });
    expect(byAlias.issues.map((x) => x.claim)).toEqual(['沈若溪管父亲沈立言叫“二伯”，该叫“爸”']);
  });
});

describe('跟着配偶叫：两个孩子各有各的母亲、哪一个都没记成妻子', () => {
  it('找走法时两位母亲都当成他的妻子，跟着叫也两位都算（不看谁先记下）', () => {
    const names = ['沈知秋', '沈知夏', '沈立山', '许静', '苏婉', '许德', '许仁', '苏德', '苏仁'].map((n) => ch(n));
    const rels = [
      rel('沈立山', '沈知秋', '父亲'), rel('许静', '沈知秋', '母亲'), rel('沈立山', '沈知夏', '父亲', 2), rel('苏婉', '沈知夏', '母亲', 2),
      rel('许德', '许静', '父亲', 3), rel('许仁', '许德', '弟弟', 3), rel('苏德', '苏婉', '父亲', 4), rel('苏仁', '苏德', '弟弟', 4),
    ];
    for (const order of [rels, [...rels].reverse().map((r, i) => ({ ...r, since: i + 1 }))]) {
      const info = buildFamily(stateWith(order, names), []);
      expect(info.family.kin('沈立山', '许仁')).toEqual(['WFB']);
      expect(info.family.kin('沈立山', '苏仁')).toEqual(['WFB']);
      for (const x of ['许德', '许仁', '苏德', '苏仁']) expect(info.family.views('沈立山', x).sort(), x).toEqual(['沈知夏', '沈知秋', '沈立山', '苏婉', '许静']);
      for (const [form, x] of [['爸', '许德'], ['爸', '苏德'], ['叔叔', '许仁'], ['叔叔', '苏仁']] as const) expect(say(info, '沈立山', form, x), `沈立山管${x}叫${form}`).toBeUndefined();
      // 自己这边的亲戚不跟着配偶叫
      expect(info.family.views('沈立山', '沈知秋').sort()).toEqual(['沈知夏', '沈知秋', '沈立山']);
    }
  });
});
