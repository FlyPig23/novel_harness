import { describe, expect, it } from 'vitest';
import { emptyState, type State } from '../src/book.js';
import {
  authoredLines, cleanRelation, findCharacter, mergeCharacters, mergeRelations, relationItems, relationLine, relationPins, sameRelation,
  type MergeNote, type RelationClaim, type RelationReject,
} from '../src/relations.js';
import { Index, buildQuery, characterLine, namesIn, pick } from '../src/retrieve.js';

const SCENE = [
  '周叙把伞收起来，站在门口没进来。“你堂哥还好吗？”他问。',
  '林晚说：“他是我表哥，不是堂哥。”周叙是林晚的表哥这件事，她到今天也没告诉林晓。',
  '林晓在里屋喊了一声姐。',
].join('\n');

function state(): State {
  const s = emptyState();
  for (const name of ['林晚', '周叙', '林晓', '许医生']) s.characters.push({ name, traits: '', status: '', firstScene: 1, lastScene: 1 });
  return s;
}

const claim = (a: string, b: string, relation: string, evidence = '他是我表哥，不是堂哥'): RelationClaim => ({ a, b, relation, evidence });

function merge(s: State, claims: RelationClaim[], index = 2, authored: string[] = []) {
  const rejected: RelationReject[] = [];
  mergeRelations(s, claims, SCENE, index, authored, rejected);
  return rejected;
}

describe('作者写定的人物关系', () => {
  it('一行一条，去掉列表符号和空行', () => {
    expect(authoredLines('- 周叙是林晚的表哥\n\n2. 林晓是林晚的妹妹\n  * 许医生是林晚母亲的老同学  ')).toEqual([
      '周叙是林晚的表哥', '林晓是林晚的妹妹', '许医生是林晚母亲的老同学',
    ]);
  });
});

describe('cleanRelation：关系写成整句时只留关系', () => {
  it.each([
    ['周叙是林晚的表哥', '表哥'],
    ['是林晚的表哥', '表哥'],
    ['林晚的表哥', '表哥'],
    ['表哥。', '表哥'],
    ['表兄妹关系', '表兄妹'],
    ['表哥', '表哥'],
  ])('%s → %s', (raw, want) => expect(cleanRelation(raw, '周叙', '林晚')).toBe(want));
});

describe('mergeRelations：只记正文里核对得上的关系', () => {
  it('check 给出原因的不记，原来那条关系也不关掉', () => {
    const s = state();
    s.relations.push({ a: '周叙', b: '林晚', relation: '表哥', since: 1 });
    const rejected: RelationReject[] = [];
    mergeRelations(s, [claim('周叙', '林晚', '堂哥'), claim('林晓', '林晚', '妹妹', '林晓在里屋喊了一声姐')], SCENE, 2, [], rejected,
      (_a, _b, r) => (r === '堂哥' ? '对不上' : undefined));
    expect(rejected).toEqual([{ kind: '人物关系', text: '周叙是林晚的堂哥', reason: '对不上' }]);
    expect(s.relations.map((r) => [r.a, r.b, r.relation, r.until])).toEqual([['周叙', '林晚', '表哥', undefined], ['林晓', '林晚', '妹妹', undefined]]);
  });

  it('两个人都是这一场出现的已知人物、依据能在正文里找到，才记下', () => {
    const s = state();
    const rejected = merge(s, [
      claim('周叙', '林晚', '是林晚的表哥'),
      claim('许医生', '林晚', '医生'),                       // 许医生不在这一场
      claim('王大锤', '林晚', '邻居'),                       // 不是已知人物
      claim('林晓', '林晚', '妹妹', '林晓是林晚的亲妹妹'),     // 依据是编的
      claim('林晚', '林晚', '自己'),
    ]);
    expect(s.relations).toEqual([{ a: '周叙', b: '林晚', relation: '表哥', since: 2, evidence: '他是我表哥，不是堂哥' }]);
    expect(rejected.map((r) => r.reason)).toEqual([
      '两个名字不都是这一场里出现的已知人物',
      '两个名字不都是这一场里出现的已知人物',
      expect.stringContaining('依据在正文里找不到'),
      '两边是同一个人',
    ]);
  });

  it('关系没变就不重复记：同一个方向一个包含另一个，反过来的方向字完全一样', () => {
    const s = state();
    merge(s, [claim('周叙', '林晚', '表哥')], 2);
    merge(s, [claim('周叙', '林晚', '亲表哥')], 3);
    merge(s, [claim('林晚', '周叙', '表哥')], 4);   // 方向反了、字一样：比如“同事”“邻居”，当成没变
    expect(s.relations).toHaveLength(1);
  });

  it('关系变了不覆盖：旧的记上到第几场为止，再加一条新的，提示词里带上之前的关系', () => {
    const s = state();
    merge(s, [claim('周叙', '林晚', '表哥')], 2);
    merge(s, [claim('周叙', '林晚', '前男友')], 5);
    expect(s.relations.map((r) => [r.relation, r.since, r.until])).toEqual([['表哥', 2, 5], ['前男友', 5, undefined]]);
    const items = relationItems(s, []);
    expect(items.map((i) => i.line)).toEqual(['- 周叙是林晚的前男友（之前是表哥）']);
  });

  it('多出来的字说明关系变了：男友→前男友、朋友→女朋友、前男友→男友 都要记下', () => {
    for (const [from, to] of [['男友', '前男友'], ['同事', '前同事'], ['未婚夫', '前未婚夫'], ['朋友', '女朋友'], ['前男友', '男友'], ['搭档', '曾经的搭档']] as const) {
      const s = state();
      merge(s, [claim('周叙', '林晚', from)], 2);
      merge(s, [claim('周叙', '林晚', to)], 9);
      expect(s.relations.map((r) => [r.relation, r.since, r.until]), `${from}→${to}`).toEqual([[from, 2, 9], [to, 9, undefined]]);
      expect(relationItems(s, []).map((i) => i.line), `${from}→${to}`).toEqual([`- 周叙是林晚的${to}（之前是${from}）`]);
    }
    // 只是修饰的不算变化
    for (const [from, to] of [['朋友', '好朋友'], ['同学', '老同学'], ['上司', '直属上司'], ['姐姐', '亲姐姐']] as const) {
      const s = state();
      merge(s, [claim('周叙', '林晚', from)], 2);
      merge(s, [claim('周叙', '林晚', to)], 9);
      expect(s.relations, `${from}→${to}`).toHaveLength(1);
      expect(sameRelation(from, to)).toBe(true);
    }
  });

  it('关系按方向记：反过来的说法另记一条，不关掉原来那条', () => {
    const s = state();
    merge(s, [claim('周叙', '林晚', '表哥')], 2);
    merge(s, [claim('林晚', '周叙', '表妹')], 3);
    expect(s.relations.map((r) => r.until)).toEqual([undefined, undefined]);
    expect(relationItems(s, []).map((i) => i.line)).toEqual(['- 周叙是林晚的表哥', '- 林晚是周叙的表妹']);
  });

  it('同一场里同一对人物两条，合成一条', () => {
    const s = state();
    merge(s, [claim('周叙', '林晚', '表哥'), claim('周叙', '林晚', '房东')], 2);
    expect(s.relations).toHaveLength(1);
    expect(s.relations[0]!.relation).toBe('表哥，房东');
  });

  it('作者写定过的两个人不记；和作者写的不一样时留一条说明', () => {
    const s = state();
    const authored = ['周叙是林晚的表哥，林晚还不知道'];
    const rejected = merge(s, [claim('周叙', '林晚', '表哥'), claim('林晓', '周叙', '表哥', '林晓在里屋喊了一声姐')], 2, authored);
    expect(s.relations.map((r) => `${r.a}是${r.b}的${r.relation}`)).toEqual(['林晓是周叙的表哥']);
    expect(rejected).toEqual([]);
    const differ = merge(s, [claim('周叙', '林晚', '堂哥')], 3, authored);
    expect(differ[0]!.reason).toContain('以作者写的为准');
    expect(s.relations).toHaveLength(1);
  });
});

describe('放进提示词的人物关系', () => {
  it('作者写到的两个人，提示词里只用作者的；提取记下的不再出现', () => {
    const s = state();
    merge(s, [claim('周叙', '林晚', '堂哥')], 2);
    const items = relationItems(s, ['周叙是林晚的表哥']);
    expect(items.map((i) => i.line)).toEqual(['- 周叙是林晚的表哥']);
  });

  it('先放两个人都在场的，再放只有一个人在场的；同样的情况下作者写的在前，新的在前', () => {
    const s = state();
    s.relations.push(
      { a: '林晓', b: '林晚', relation: '妹妹', since: 2 },
      { a: '许医生', b: '林晚', relation: '医生', since: 3 },
      { a: '许医生', b: '周叙', relation: '老同学', since: 4 },
    );
    const items = relationItems(s, ['周叙是林晚的表哥']);
    const keyOf = (line: string) => items.find((i) => i.line === line)!.key;
    expect(relationPins(items, ['林晚', '周叙'])).toEqual([
      keyOf('- 周叙是林晚的表哥'),
      keyOf('- 许医生是周叙的老同学'),
      keyOf('- 许医生是林晚的医生'),
      keyOf('- 林晓是林晚的妹妹'),
    ]);
    // 只给一个人：和他无关的不放
    expect(relationPins(items, ['林晓'])).toEqual([keyOf('- 林晓是林晚的妹妹')]);
  });

  it('只有一个人在场的关系很多时，固定放的只有最新的 10 条：早先记下的靠检索找回来，不会被挤掉', () => {
    const s = state();
    s.relations.push({ a: '周叙', b: '林晚', relation: '父亲', since: 2, evidence: '周叙是她的父亲' });
    for (let i = 0; i < 40; i++) {
      s.characters.push({ name: `路人${i}`, traits: '', status: '', firstScene: 3, lastScene: 3 });
      s.relations.push({ a: `路人${i}`, b: '林晚', relation: '邻居', since: 3 + i });
    }
    const items = relationItems(s, []);
    const pins = relationPins(items, ['林晚']);
    expect(pins).toHaveLength(10);
    const father = items.find((i) => i.line === '- 周叙是林晚的父亲')!;
    expect(pins).not.toContain(father.key);
    // 按“她死去的父亲”去找，这一条能进 500 字的人物关系
    const r = pick(new Index(items), { max: 500, query: buildQuery([{ text: '她在灯塔下想起死去的父亲', weight: 1 }]), pinned: pins });
    expect(r.lines).toContain('- 周叙是林晚的父亲');
    // 两个人都在场的不受这个限制
    expect(relationPins(items, ['林晚', ...Array.from({ length: 15 }, (_, i) => `路人${i}`)]).length).toBe(15 + 10);
  });

  it('relationLine 没有之前的关系时只写现在的', () => {
    expect(relationLine({ a: '周叙', b: '林晚', relation: '表哥', since: 2 })).toBe('- 周叙是林晚的表哥');
  });
});

describe('称呼：同一个人的几种叫法', () => {
  const TEXT = '二叔沈立言站在门边。二婶周岚端着茶盘出来。“二叔，”沈知秋说，“我回来了。”老许在院子里抽烟。小姑没来。';
  const base = (): State => {
    const s = emptyState();
    s.characters.push({ name: '沈知秋', traits: '侄女', status: '', firstScene: 1, lastScene: 1 });
    return s;
  };
  const run = (s: State, claims: { name: string; aliases?: string[] }[], text = TEXT, index = 2) => {
    const rejected: RelationReject[] = [];
    const merged: MergeNote[] = [];
    mergeCharacters(s, claims.map((c) => ({ status: '', traits: '', ...c })), text, index, rejected, merged);
    return { rejected, merged };
  };

  it('记下称呼；太泛的、正文里没有的、和别人名字只差几个字的不记', () => {
    const s = base();
    const { rejected } = run(s, [{ name: '沈立言', aliases: ['二叔', '叔叔', '立言', '老沈', '知秋'] }]);
    expect(findCharacter(s.characters, '二叔')?.name).toBe('沈立言');
    // “立言”是名字的一部分，正文里有“沈立言”就算出现过
    expect(s.characters.find((c) => c.name === '沈立言')!.aliases).toEqual(['二叔', '立言']);
    expect(rejected).toEqual([{ kind: '称呼', text: '沈立言：知秋', reason: '和沈知秋的名字太像，分不清是谁' }]);
  });

  it('只给了名字的一部分：当成同一个人，记成称呼；是好几个人名字的一部分就分不清；一个字的名字不记', () => {
    const s = base();
    run(s, [{ name: '沈若溪', aliases: ['堂妹'] }, { name: '沈立言' }, { name: '沈立梅' }], '堂妹沈若溪进门。沈立言和沈立梅都在。', 2);
    const { rejected } = run(s, [{ name: '若溪' }, { name: '沈立' }, { name: '周' }], '若溪说：“姐。”沈立没说话。周端上菜。', 5);
    expect(s.characters.map((c) => c.name)).toEqual(['沈知秋', '沈若溪', '沈立言', '沈立梅', '沈立']);
    const r = s.characters.find((c) => c.name === '沈若溪')!;
    expect(r.aliases).toEqual(['堂妹', '若溪']);
    expect(r.lastScene).toBe(5);
    expect(rejected).toEqual([{ kind: '人物', text: '周', reason: '名字只有一个字，分不清是谁' }]);
  });

  it('名字不在正文里、称呼在，也算出场', () => {
    const s = base();
    run(s, [{ name: '沈立言', aliases: ['二叔'] }]);
    const { rejected } = run(s, [{ name: '沈立言' }], '二叔把账本扔在柜台上。', 3);
    expect(rejected).toEqual([]);
    expect(s.characters.find((c) => c.name === '沈立言')!.lastScene).toBe(3);
  });

  it('原来按称呼记的人物，给了名字以后改用名字，原来的叫法当称呼，人物关系里的名字也跟着改', () => {
    const s = base();
    s.characters.push({ name: '二叔', traits: '父亲的弟弟', status: '在灵堂', firstScene: 1, lastScene: 1 });
    s.relations.push({ a: '二叔', b: '沈知秋', relation: '叔叔', since: 1 });
    const { merged } = run(s, [{ name: '沈立言', aliases: ['二叔'] }]);
    expect(merged).toEqual([{ from: '二叔', into: '沈立言' }]);
    expect(s.characters.map((c) => c.name)).toEqual(['沈知秋', '沈立言']);
    const c = s.characters[1]!;
    expect(c.aliases).toEqual(['二叔']);
    expect([c.traits, c.firstScene, c.lastScene]).toEqual(['父亲的弟弟', 1, 2]);
    expect(s.relations[0]!.a).toBe('沈立言');
  });

  it('两条都已经记下的，合成一条，以这一次给的名字为准', () => {
    const s = base();
    s.characters.push(
      { name: '沈立言', traits: '管茶庄', status: '', firstScene: 3, lastScene: 3 },
      { name: '二叔', traits: '父亲的弟弟', status: '生气', firstScene: 1, lastScene: 4 },
    );
    run(s, [{ name: '沈立言', aliases: ['二叔'] }], TEXT, 5);
    expect(s.characters.map((c) => c.name)).toEqual(['沈知秋', '沈立言']);
    const c = s.characters[1]!;
    expect([c.aliases, c.traits, c.firstScene, c.lastScene]).toEqual([['二叔'], '管茶庄；父亲的弟弟', 1, 5]);
  });

  it('人物关系里用称呼的，换成记下的名字；按名字找人时称呼也算', () => {
    const s = base();
    run(s, [{ name: '沈立言', aliases: ['二叔'] }, { name: '周岚', aliases: ['二婶'] }]);
    const rejected: RelationReject[] = [];
    mergeRelations(s, [{ a: '二婶', b: '二叔', relation: '妻子', evidence: '二婶周岚端着茶盘出来' }], TEXT, 2, [], rejected);
    expect(rejected).toEqual([]);
    expect(s.relations.map((r) => `${r.a}是${r.b}的${r.relation}`)).toEqual(['周岚是沈立言的妻子']);
    // 作者用称呼写的关系，也算写到了这两个人
    expect(relationItems(s, ['二婶是二叔的老婆']).map((i) => i.line)).toEqual(['- 二婶是二叔的老婆']);
    expect(relationPins(relationItems(s, ['二婶是二叔的老婆']), ['周岚'])).toEqual(['A1']);
  });
});

describe('提示词里的人物和按名字找人', () => {
  it('人物那一行带上称呼；文字里出现称呼也能找到这个人', () => {
    const s = emptyState();
    s.characters.push({ name: '沈立言', aliases: ['二叔'], traits: '父亲的弟弟', status: '生气', firstScene: 1, lastScene: 1 });
    expect(characterLine(s.characters[0]!)).toBe('- 沈立言（也叫二叔）：父亲的弟弟；现状：生气');
    expect(namesIn(s, '二叔把账本扔给她')).toEqual(['沈立言']);
  });
});

describe('拿不准的关系不记', () => {
  it('写了几种可能的（“抚养人/姨母”“同学或同事”“小姑（嫂子）”）不记', () => {
    const s = state();
    const rejected = merge(s, [
      claim('周叙', '林晚', '表哥/堂哥'), claim('林晓', '林晚', '妹妹或表妹', '林晓在里屋喊了一声姐'), claim('周叙', '林晓', '表哥（邻居）'),
    ]);
    expect(s.relations).toEqual([]);
    expect(rejected.map((r) => r.reason)).toEqual(Array(3).fill('写了几种可能，正文没有交代清楚'));
  });
});

describe('亲属称呼只在第一次出场时记', () => {
  const TEXT = '“表姐。”沈若溪站在门口。沈知秋抬起头。“知秋姐，”沈若溪说，“老沈让我来的。”';
  it('已经记下的人物，后来才出现的亲属称呼不记；别的叫法照记', () => {
    const s = emptyState();
    s.characters.push({ name: '沈知秋', traits: '', status: '', firstScene: 1, lastScene: 1 }, { name: '沈若溪', traits: '', status: '', firstScene: 1, lastScene: 1 });
    const rejected: RelationReject[] = [];
    mergeCharacters(s, [{ name: '沈知秋', aliases: ['表姐', '知秋姐', '老沈'], status: '', traits: '' }], TEXT, 5, rejected, []);
    expect(s.characters[0]!.aliases).toEqual(['老沈']);
    expect(rejected.map((r) => r.text)).toEqual(['沈知秋：表姐', '沈知秋：知秋姐']);
  });

  it('两个人被同一个人叫“表姐”：不是同一个人，不合并，关系也不挪', () => {
    const s = emptyState();
    s.characters.push(
      { name: '沈知秋', traits: '', status: '', firstScene: 1, lastScene: 1 },
      { name: '沈若溪', aliases: ['表姐'], traits: '', status: '', firstScene: 1, lastScene: 1 },
      { name: '陆衡', traits: '', status: '', firstScene: 1, lastScene: 1 },
    );
    s.relations.push({ a: '陆衡', b: '沈若溪', relation: '未婚夫', since: 1 });
    const rejected: RelationReject[] = [];
    const merged: MergeNote[] = [];
    mergeCharacters(s, [{ name: '沈知秋', aliases: ['表姐'], status: '', traits: '' }], '“表姐。”韩舟对沈知秋说。沈若溪站在门口。', 5, rejected, merged);
    expect(merged).toEqual([]);
    expect(s.characters.map((c) => c.name)).toEqual(['沈知秋', '沈若溪', '陆衡']);
    expect(s.relations[0]).toMatchObject({ a: '陆衡', b: '沈若溪' });
    expect(rejected.map((r) => r.text)).toEqual(['沈知秋：表姐']);
  });

  it('新人物的称呼撞上别人的“二叔”“女儿”：记成新人物，不把原来那个人改名', () => {
    const s = emptyState();
    s.characters.push({ name: '沈立言', aliases: ['二叔'], traits: '', status: '', firstScene: 1, lastScene: 1 }, { name: '周晓', aliases: ['女儿'], traits: '', status: '', firstScene: 1, lastScene: 1 });
    const merged: MergeNote[] = [];
    mergeCharacters(s, [{ name: '陆建国', aliases: ['二叔'], status: '', traits: '' }, { name: '许念', aliases: ['女儿'], status: '', traits: '' }],
      '陆建国进了门，孩子们都叫他二叔。许念是许医生的女儿。沈立言和周晓没来。', 6, [], merged);
    expect(merged).toEqual([]);
    expect(s.characters.map((c) => c.name)).toEqual(['沈立言', '周晓', '陆建国', '许念']);
    expect(s.characters[0]!.aliases).toEqual(['二叔']);
  });

  it('第一次出场时的亲属称呼照记（“二叔沈立言”）', () => {
    const s = emptyState();
    mergeCharacters(s, [{ name: '沈立言', aliases: ['二叔'], status: '', traits: '' }], '二叔沈立言站在门边。', 1, [], []);
    expect(s.characters[0]!.aliases).toEqual(['二叔']);
  });
});
