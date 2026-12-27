/**
 * 代码审查里人物合并、人物关系那一组问题的回归测试（relations.ts）。
 * 每一组开头写的是当时出的问题；正文和提取结果都是手写的，不调用模型。
 */
import { describe, expect, it } from 'vitest';
import { emptyState, type Character, type Relation, type State } from '../src/book.js';
import { applyExtract, type Extract } from '../src/pipeline.js';
import {
  authoredFor, authoredLines, mentionedIn, mergeCharacters, mergeRelations, relationItems, relationPins,
  type CharacterClaim, type MergeNote, type RelationClaim, type RelationReject,
} from '../src/relations.js';

const ch = (name: string, extra: Partial<Character> = {}): Character => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1, ...extra });
const rel = (a: string, b: string, relation: string, since = 1): Relation => ({ a, b, relation, since });
const stateWith = (characters: Character[], relations: Relation[] = []): State => ({ ...emptyState(), characters, relations });
const people = (s: State) => s.characters.map((c) => `${c.name}${c.aliases?.length ? `（${c.aliases.join('、')}）` : ''}`);
const lines = (s: State) => s.relations.map((r) => `${r.a}是${r.b}的${r.relation}${r.until !== undefined ? `（到第${r.until}场）` : ''}`);

function mergeC(s: State, claims: (Partial<CharacterClaim> & { name: string })[], text: string, index = 5, authored?: string[]) {
  const rejected: RelationReject[] = [];
  const merged: MergeNote[] = [];
  const full = claims.map((c) => ({ status: '', traits: '', ...c }));
  if (authored) mergeCharacters(s, full, text, index, rejected, merged, authored);
  else mergeCharacters(s, full, text, index, rejected, merged);
  return { rejected, merged };
}

const extractOf = (characters: Extract['characters'], relations: Extract['relations'] = []): Extract => ({
  summary: '一段摘要', characters, newHooks: [], resolvedHooks: [], facts: [], relations,
});

describe('两个人物共用一个不带名字的称呼（队长、护士、老板娘），不是同一个人', () => {
  it('新人物也被叫“队长”：不把原来的队长改名，人物关系不动，这个称呼也不记给新人物', () => {
    const s = stateWith(
      [ch('赵刚', { aliases: ['队长'], traits: '一队队长', status: '在山上搜救' }), ch('林晚', { status: '在山脚等' })],
      [rel('赵刚', '林晚', '丈夫')],
    );
    // 这一场正文里没有“赵刚”
    const text = '二队的李强推门进来。有人喊了一声队长，李强点点头，把名单放在桌上。林晚没有抬头。';
    const { rejected, merged } = mergeC(s, [{ name: '李强', aliases: ['队长'], status: '刚到指挥部', traits: '二队队长' }], text, 7);
    expect(merged).toEqual([]);
    expect(people(s)).toEqual(['赵刚（队长）', '林晚', '李强']);
    expect(s.characters[0]).toMatchObject({ traits: '一队队长', status: '在山上搜救', lastScene: 1 });
    expect(s.characters[2]).toMatchObject({ name: '李强', traits: '二队队长', status: '刚到指挥部', firstScene: 7 });
    expect(lines(s)).toEqual(['赵刚是林晚的丈夫']);
    expect(rejected).toEqual([{ kind: '称呼', text: '李强：队长', reason: '赵刚也被这么叫，不当成同一个人' }]);
  });

  it('同一场里两个新人物都带称呼“护士”：记成两个人', () => {
    const s = stateWith([]);
    const text = '夜班只有两个护士。王芳在登记，刘婷推着药车过来。“护士，三床的药呢？”家属问王芳。';
    const { merged } = mergeC(s, [{ name: '王芳', aliases: ['护士'], traits: '夜班护士' }, { name: '刘婷', aliases: ['护士'], traits: '新来的' }], text, 3);
    expect(merged).toEqual([]);
    expect(people(s)).toEqual(['王芳（护士）', '刘婷']);
  });

  it('两个早就记下的人物：后来另一个人也被叫“老板娘”，不合并，各自的关系不挪', () => {
    const s = stateWith(
      [ch('孙丽', { aliases: ['老板娘'], traits: '面馆老板娘' }), ch('钱芳', { traits: '周叙的母亲' }), ch('周叙')],
      [rel('孙丽', '周叙', '房东'), rel('钱芳', '周叙', '母亲', 2)],
    );
    const text = '裁缝铺里，钱芳正在量布。“老板娘，这件什么时候能取？”客人问。钱芳说后天。周叙在门口等。';
    const { rejected, merged } = mergeC(s, [{ name: '钱芳', aliases: ['老板娘'] }, { name: '周叙' }], text, 9);
    expect(merged).toEqual([]);
    expect(people(s)).toEqual(['孙丽（老板娘）', '钱芳', '周叙']);
    expect(lines(s)).toEqual(['孙丽是周叙的房东', '钱芳是周叙的母亲']);
    expect(rejected.map((r) => r.reason)).toEqual(['孙丽也被这么叫，不当成同一个人']);
  });

  it.each(['经理', '掌柜', '公子', '夫人', '大人', '将军', '主任', '教授', '村长', '班长', '校长', '司机'])('“%s”这类职务、身份称呼都一样', (title) => {
    const s = stateWith([ch('甲某某', { aliases: [title], traits: '甲的特点', status: '甲的现状' })]);
    const { merged } = mergeC(s, [{ name: '乙某某', aliases: [title], status: '乙的现状' }], `乙某某走了进来，大家都叫他${title}。`);
    expect(merged).toEqual([]);
    expect(people(s)).toEqual([`甲某某（${title}）`, '乙某某']);
    expect(s.characters[0]!.status).toBe('甲的现状');
  });

  it('带着同一个姓的称呼照旧合并：“周老板（老周）”给了真名周志远、“老许（许律师）”就是许平', () => {
    const a = stateWith([ch('周老板', { aliases: ['老周'], traits: '开茶馆' })], [rel('周老板', '林晚', '房东')]);
    a.characters.push(ch('林晚'));
    expect(mergeC(a, [{ name: '周志远', aliases: ['老周'] }], '老周，也就是周志远，把门关上。林晚在里屋。').merged).toEqual([{ from: '周老板', into: '周志远' }]);
    expect(people(a)).toEqual(['周志远（老周、周老板）', '林晚']);
    expect(lines(a)).toEqual(['周志远是林晚的房东']);
    const b = stateWith([ch('老许', { aliases: ['许律师'] })]);
    expect(mergeC(b, [{ name: '许平', aliases: ['许律师'] }], '许律师许平把文件递过来。').merged).toEqual([{ from: '老许', into: '许平' }]);
    expect(people(b)).toEqual(['许平（许律师、老许）']);
  });

  it('同姓的两个人共用按姓起的称呼（父子都叫“老许”、两位“王老师”）：对方记的是全名，不合并', () => {
    const s = stateWith([ch('林晚'), ch('许平', { aliases: ['老许'], traits: '茶馆老板' }), ch('王建国', { aliases: ['王老师'], traits: '退休班主任' })],
      [rel('许平', '林晚', '父亲的学生')]);
    const text = '许国栋从里屋出来，街坊都管他叫老许。学生们围着王芳喊“王老师”。林晚把茶杯放下。';
    const { rejected, merged } = mergeC(s, [{ name: '许国栋', aliases: ['老许'], traits: '许平的父亲' }, { name: '王芳', aliases: ['王老师'] }], text, 10);
    expect(merged).toEqual([]);
    expect(people(s)).toEqual(['林晚', '许平（老许）', '王建国（王老师）', '许国栋', '王芳']);
    expect(lines(s)).toEqual(['许平是林晚的父亲的学生']);
    expect(rejected.map((r) => `${r.text}｜${r.reason}`)).toEqual(['许国栋：老许｜许平也被这么叫，不当成同一个人', '王芳：王老师｜王建国也被这么叫，不当成同一个人']);
  });

  it('同姓的人共用一个不带这个姓的称呼（周老板也叫“掌柜”，新来的周志远也被叫“掌柜”）：不合并，周老板不改名', () => {
    // surnamePlaceholder 要求称呼里也有这个姓：只看“周老板”去掉姓是泛称的话，同姓的两个人共用“掌柜”就被合成一个
    const s = stateWith([ch('林晚'), ch('周老板', { aliases: ['掌柜'], traits: '茶馆的东家' })], [rel('周老板', '林晚', '房东')]);
    const { rejected, merged } = mergeC(s, [{ name: '周志远', aliases: ['掌柜'], traits: '新来的账房' }], '周志远把算盘一推，伙计们都喊他掌柜。林晚没有出声。', 7);
    expect(merged).toEqual([]);
    expect(people(s)).toEqual(['林晚', '周老板（掌柜）', '周志远']);
    expect(lines(s)).toEqual(['周老板是林晚的房东']);
    expect(rejected).toEqual([{ kind: '称呼', text: '周志远：掌柜', reason: '周老板也被这么叫，不当成同一个人' }]);
  });

  it('称呼里的字只是碰巧和名字一样（“将军”和李军、“老大”和老王）：不合并', () => {
    const a = stateWith([ch('张将军', { aliases: ['将军'] })]);
    expect(mergeC(a, [{ name: '李军', aliases: ['将军'] }], '李军进了大帐，众人齐声喊将军。').merged).toEqual([]);
    expect(people(a)).toEqual(['张将军（将军）', '李军']);
    const b = stateWith([ch('老李', { aliases: ['老大'] })]);
    expect(mergeC(b, [{ name: '老王', aliases: ['老大'] }], '老王一拍桌子，手下都叫他老大。').merged).toEqual([]);
    expect(people(b)).toEqual(['老李（老大）', '老王']);
  });

  it('整条流程（applyExtract）：第 7 场的另一个队长不顶替第 1 场记下的赵刚', () => {
    const t1 = '赵刚是搜救一队的队长，林晚的丈夫。“队长，雨太大了。”有人喊。赵刚没有回头。林晚站在山脚下等他。';
    const first = applyExtract(emptyState(), extractOf(
      [{ name: '赵刚', aliases: ['队长'], status: '在山上搜救', traits: '一队队长' }, { name: '林晚', aliases: [], status: '在山脚等', traits: '赵刚的妻子' }],
      [{ a: '赵刚', b: '林晚', relation: '丈夫', evidence: '赵刚是搜救一队的队长，林晚的丈夫' }],
    ), t1, 1, 'generated');
    const t7 = '二队的李强推门进来。有人喊了一声队长，李强点点头，把名单放在桌上。林晚没有抬头。';
    const r = applyExtract(first.next, extractOf(
      [{ name: '李强', aliases: ['队长'], status: '刚到指挥部', traits: '二队队长' }, { name: '林晚', aliases: [], status: '在等消息', traits: '' }],
    ), t7, 7, 'generated');
    expect(r.merged).toEqual([]);
    expect(people(r.next)).toEqual(['赵刚（队长）', '林晚', '李强']);
    expect(lines(r.next)).toEqual(['赵刚是林晚的丈夫']);
    expect(r.rejected).toContainEqual({ kind: '称呼', text: '李强：队长', reason: '赵刚也被这么叫，不当成同一个人' });
  });
});

describe('提取结果里一条错的称呼，不能把两个记着关系的人物合成一个', () => {
  const SCENE = [
    '第二天一早，林晚又去了茶馆。许平已经到了，面前摆着两杯凉透的茶。',
    '“你父亲的笔记，我只看过前半本。”许平把一个牛皮纸袋推过来，“后半本在周叙手里。”',
    '林晚没有接。茶馆里的周叙隔着玻璃看了她一眼，又低下头去。',
  ].join('\n');
  const base = () => stateWith(
    [ch('林晚', { traits: '女，三十岁，记者' }), ch('许平', { traits: '男，六十岁，林晚父亲的学生' }), ch('周叙', { traits: '茶馆老板' })],
    [rel('许平', '林晚', '父亲的学生'), rel('周叙', '许平', '老朋友')],
  );

  it('林晚的称呼里写了“许平”，两人之间记着关系：不合并，人物和关系原样，留一条说明', () => {
    const s = base();
    const { rejected, merged } = mergeC(s, [{ name: '林晚', aliases: ['许平'], status: '拿到纸袋' }], SCENE, 2);
    expect(merged).toEqual([]);
    expect(people(s)).toEqual(['林晚', '许平', '周叙']);
    expect(s.characters[0]!.traits).toBe('女，三十岁，记者');
    expect(lines(s)).toEqual(['许平是林晚的父亲的学生', '周叙是许平的老朋友']);
    expect(rejected).toEqual([{ kind: '称呼', text: '林晚：许平', reason: '林晚和许平之间记有关系，不当成同一个人' }]);
    // 这一场别的内容照常记
    expect(s.characters[0]).toMatchObject({ status: '拿到纸袋', lastScene: 2 });
  });

  it('关系是反过来记的（林晚是许平的什么人）也一样', () => {
    const reversed = stateWith([ch('林晚'), ch('许平')], [rel('林晚', '许平', '老师的女儿')]);
    expect(mergeC(reversed, [{ name: '林晚', aliases: ['许平'] }], SCENE, 2).merged).toEqual([]);
    expect(people(reversed)).toEqual(['林晚', '许平']);
  });

  it('整条流程（applyExtract）：人物表里还是两个人，另一条关系也不会被改写成“周叙是林晚的老朋友”', () => {
    const r = applyExtract(base(), extractOf([{ name: '林晚', aliases: ['许平'], status: '拿到纸袋，追出茶馆', traits: '' }, { name: '周叙', aliases: [], status: '隔着玻璃看林晚', traits: '' }]), SCENE, 2, 'generated');
    expect(r.merged).toEqual([]);
    expect(people(r.next)).toEqual(['林晚', '许平', '周叙']);
    expect(lines(r.next)).toEqual(['许平是林晚的父亲的学生', '周叙是许平的老朋友']);
    expect(r.rejected).toContainEqual({ kind: '称呼', text: '林晚：许平', reason: '林晚和许平之间记有关系，不当成同一个人' });
  });

  it('没从正文记下关系、作者在 relations.md 里把两人写在同一行：也不合并', () => {
    const s = stateWith([ch('林晚'), ch('许平'), ch('周叙')]);
    const { rejected, merged } = mergeC(s, [{ name: '林晚', aliases: ['许平'] }], SCENE, 2, ['许平是林晚父亲的学生，两人十年没见']);
    expect(merged).toEqual([]);
    expect(people(s)).toEqual(['林晚', '许平', '周叙']);
    // 理由说的是实情：两人之间没有记关系，是作者那一行拦的；指出是哪一行、怎么写才算同一个人
    expect(rejected.map((r) => r.reason)).toEqual(['作者在 relations.md 里把林晚和许平写在同一行（“许平是林晚父亲的学生，两人十年没见”），不当成同一个人；确实是同一个人的话，把这一行改成“林晚就是许平”']);
    // 不传作者写的行（旧的调用方式）时照旧
    const old = stateWith([ch('林晚'), ch('许平'), ch('周叙')]);
    expect(mergeC(old, [{ name: '林晚', aliases: ['许平'] }], SCENE, 2).merged).toEqual([{ from: '许平', into: '林晚' }]);
  });

  it('作者那一行写的就是同一个人的两个叫法（“林青（青姨）”“二叔沈立言”）：照旧合并', () => {
    const a = stateWith([ch('林青', { traits: '把沈知秋带大' }), ch('青姨', { traits: '住在后院' })]);
    expect(mergeC(a, [{ name: '林青', aliases: ['青姨'] }], '青姨就是林青，她在后院晒茶。', 6, ['林青（青姨）不是沈家的亲戚，把沈知秋带大']).merged)
      .toEqual([{ from: '青姨', into: '林青' }]);
    expect(people(a)).toEqual(['林青（青姨）']);
    const b = stateWith([ch('沈立言', { traits: '管茶庄' }), ch('二叔', { traits: '父亲的弟弟' })]);
    expect(mergeC(b, [{ name: '沈立言', aliases: ['二叔'] }], '二叔沈立言站在门边。', 6, ['二叔沈立言是茶庄现在的当家人', '沈立言是沈知秋的二叔（沈立山的弟弟）']).merged)
      .toEqual([{ from: '二叔', into: '沈立言' }]);
    // 名字加粗了也一样
    const bold = stateWith([ch('沈立言'), ch('二叔')]);
    expect(mergeC(bold, [{ name: '沈立言', aliases: ['二叔'] }], '二叔沈立言站在门边。', 6, ['**二叔**沈立言是茶庄现在的当家人']).merged).toEqual([{ from: '二叔', into: '沈立言' }]);
    // 另有一行把两人写成两个人的，就不合并
    const c = stateWith([ch('沈立言'), ch('二叔')]);
    expect(mergeC(c, [{ name: '沈立言', aliases: ['二叔'] }], '二叔沈立言站在门边。', 6, ['二叔沈立言是茶庄现在的当家人', '二叔是沈立言的弟弟']).merged).toEqual([]);
  });

  it('作者写明两条是同一个人（“老周就是周志远”“周志远，人称老周”“沈知秋管沈立言叫二叔”）：照旧合并；后面跟着“的……”的说的是两个人', () => {
    const merge = (line: string) => {
      const s = stateWith([ch('周志远', { traits: '茶馆老板' }), ch('老周', { traits: '常在门口下棋' })]);
      return mergeC(s, [{ name: '周志远', aliases: ['老周'] }], '老周，也就是周志远，把门关上。', 6, [line]).merged;
    };
    for (const l of ['老周就是周志远', '老周也就是周志远，开茶馆的', '周志远，人称老周', '周志远也叫老周。', '周志远外号叫老周', '周志远的外号是老周', '老周是周志远', '老周（就是周志远）在街口开茶馆']) {
      expect(merge(l), l).toEqual([{ from: '老周', into: '周志远' }]);
    }
    for (const l of ['老周就是周志远的父亲', '老周是周志远的房东', '周志远叫老周过来', '老周和周志远是同乡', '周志远人称老周的徒弟', '开门的不是老周，是周志远', '来的不是老周，就是周志远', '老周是周志远（茶馆老板）的房东']) {
      expect(merge(l), l).toEqual([]);
    }
    // 称呼规则“谁管谁叫什么”也是在说这两个叫法是同一个人
    const kin = (line: string) => mergeC(stateWith([ch('沈知秋'), ch('沈立言'), ch('二叔')]), [{ name: '沈立言', aliases: ['二叔'] }], '二叔沈立言站在门边。', 6, [line]).merged;
    expect(kin('沈知秋管沈立言叫二叔')).toEqual([{ from: '二叔', into: '沈立言' }]);
    expect(kin('沈立言叫二叔去看账')).toEqual([]);
    expect(kin('沈立言叫二叔，二叔没应声')).toEqual([]);
  });

  it('作者写明是同一个人的常见写法：带引号、“是同一个人”、“=”“即”“本名”、“都叫他……”、“是……的外号”，都照旧合并', () => {
    const merge = (line: string) => {
      const s = stateWith([ch('周志远', { traits: '茶馆老板' }), ch('老周', { traits: '常在门口下棋' }), ch('林晚')]);
      return mergeC(s, [{ name: '周志远', aliases: ['老周'] }], '老周，也就是周志远，把门关上。', 6, [line]);
    };
    for (const l of [
      '周志远，人称“老周”', '周志远（外号“老周”）', '“老周”就是周志远', '老周和周志远是同一个人', '老周、周志远是同一个人', '周志远和老周其实是一个人',
      '老周=周志远', '老周 = 周志远', '老周：周志远', '老周即周志远', '老周（即周志远）', '老周本名周志远', '老周全名周志远', '老周名叫周志远', '老周其实就是周志远', '老周指的是周志远',
      '周志远又称老周', '周志远，别名老周', '周志远是茶馆老板，街坊都叫他老周', '周志远，街坊都管他叫老周', '周志远在茶馆里被叫作老周', '老周是周志远的外号', '周志远的绰号是“老周”',
      '沈知秋管周志远叫“老周”', '老周就是周志远！',
    ]) {
      expect(merge(l).merged, l).toEqual([{ from: '老周', into: '周志远' }]);
    }
    // 说的是两个人的照旧不合并；理由里带着那一行
    for (const l of ['老周和周志远是同乡', '老周=周志远的房东', '老周是周志远的房东', '周志远是林晚的房东，林晚都叫他老周的徒弟', '老周是林晚的房东，林晚管他叫周志远的师父', '周志远叫老周，老周没应声']) {
      const r = merge(l);
      expect(r.merged, l).toEqual([]);
      expect(r.rejected.map((x) => x.reason), l).toEqual([`作者在 relations.md 里把周志远和老周写在同一行（“${l.length > 30 ? `${l.slice(0, 30)}…` : l}”），不当成同一个人；确实是同一个人的话，把这一行改成“周志远就是老周”`]);
    }
    // “……都叫他老许”里的“他”是中间提到的另一个人时不算
    const two = stateWith([ch('林晚', { aliases: ['晚晚'] }), ch('许平', { aliases: ['老许'] })]);
    expect(mergeC(two, [{ name: '林晚', aliases: ['许平'] }], '林晚又去了茶馆。许平已经到了。', 2, ['林晚是许平的学生，大家都叫他老许']).merged).toEqual([]);
    // “是……的”后面收尾的叫法说的就是前一个人；后面还有字的（“林青是青姨的妹妹”）是两个人
    const qing = (line: string) => mergeC(stateWith([ch('林青'), ch('青姨')]), [{ name: '林青', aliases: ['青姨'] }], '青姨就是林青，她在后院晒茶。', 6, [line]).merged;
    expect(qing('林青是把沈知秋带大的青姨，不是沈家的亲戚')).toEqual([{ from: '青姨', into: '林青' }]);
    expect(qing('林青是青姨的妹妹')).toEqual([]);
    // 称呼规则的几种写法
    const kin = (line: string) => mergeC(stateWith([ch('沈知秋'), ch('沈立言'), ch('二叔')]), [{ name: '沈立言', aliases: ['二叔'] }], '二叔沈立言站在门边。', 6, [line]).merged;
    for (const l of ['沈知秋管沈立言叫“二叔”', '沈知秋称沈立言为二叔', '沈知秋把沈立言叫做二叔', '沈知秋的二叔叫沈立言', '沈立言是沈知秋的二叔！', '沈立言是沈知秋的二叔。二叔管着茶庄', '二叔指的是沈立言']) {
      expect(kin(l), l).toEqual([{ from: '二叔', into: '沈立言' }]);
    }
  });

  it('名和全名各记了一条（“若溪”“沈若溪”）：作者只写了全名的行不算把两人写在同一行，照旧合并', () => {
    const merge = (authored: string[]) => {
      const s = stateWith([ch('沈知秋'), ch('若溪', { firstScene: 2 }), ch('沈若溪', { firstScene: 4 })]);
      const r = mergeC(s, [{ name: '沈若溪', aliases: ['若溪'] }], '沈知秋回头喊：“若溪！”沈若溪跑了过来。', 5, authored);
      return { ...r, people: people(s) };
    };
    for (const authored of [['沈若溪是沈知秋的堂妹'], ['沈若溪是沈知秋的堂妹', '陆衡是沈若溪的未婚夫'], ['沈若溪是沈知秋的堂妹', '若溪就是沈若溪'], ['沈若溪（若溪）是沈知秋的堂妹'], ['沈若溪是沈知秋的堂妹，沈知秋叫她若溪']]) {
      const r = merge(authored);
      expect(r.merged, authored.join('｜')).toEqual([{ from: '若溪', into: '沈若溪' }]);
      expect(r.people).toEqual(['沈知秋', '沈若溪（若溪）']);
    }
    // 名和全名真的分开写成两个人的，照旧不合并
    const apart = merge(['若溪是沈若溪的丫鬟']);
    expect(apart.merged).toEqual([]);
    expect(apart.people).toEqual(['沈知秋', '若溪', '沈若溪']);
  });

  it('两条人物共用的叫法分不出作者说的是谁，不拿来当“写在同一行”的依据', () => {
    // 老许、许平两条都带着“许律师”：作者那一行只写了“许律师”，没有把这两条写成两个人
    const a = stateWith([ch('许平', { aliases: ['许律师'] }), ch('老许', { aliases: ['许律师'] }), ch('林晚')]);
    expect(mergeC(a, [{ name: '许平', aliases: ['老许'] }], '老许就是许平，他把文件递给林晚。', 6, ['许律师是林晚父亲的学生']).merged).toEqual([{ from: '老许', into: '许平' }]);
    expect(people(a)).toEqual(['许平（许律师、老许）', '林晚']);
    // 沈立言已经带着称呼“二叔”，另有一条人物就叫“二叔”
    const b = stateWith([ch('沈立言', { aliases: ['二叔'] }), ch('二叔')]);
    expect(mergeC(b, [{ name: '沈立言', aliases: ['二叔'] }], '二叔沈立言站在门边。', 6, ['二叔是茶庄现在的当家人']).merged).toEqual([{ from: '二叔', into: '沈立言' }]);
    expect(people(b)).toEqual(['沈立言（二叔）']);
  });

  it('一个新名字同时带着两个已知人物的名字当称呼，而这两个人之间记着关系：只认第一个', () => {
    const s = base();
    const { rejected, merged } = mergeC(s, [{ name: '陈默', aliases: ['许平', '林晚'] }], '陈默推门进来，先说自己是许平，又说自己是林晚。', 4);
    expect(merged).toEqual([{ from: '许平', into: '陈默' }]);
    expect(people(s)).toEqual(['林晚', '陈默（许平）', '周叙']);
    expect(rejected.map((r) => r.reason)).toEqual(['许平和林晚之间记有关系，不当成同一个人']);
  });

  it('原来按称呼记的人物给了真名、两条都记下的合成一条：没有记关系的照旧合并', () => {
    const s = stateWith([ch('沈知秋'), ch('二叔', { traits: '父亲的弟弟' })], [rel('二叔', '沈知秋', '叔叔')]);
    expect(mergeC(s, [{ name: '沈立言', aliases: ['二叔'] }], '二叔沈立言站在门边。沈知秋没说话。', 2, ['沈立言是沈知秋的二叔']).merged).toEqual([{ from: '二叔', into: '沈立言' }]);
    expect(lines(s)).toEqual(['沈立言是沈知秋的叔叔']);
  });
});

describe('作者行里出现的亲属称呼，不等于写到了带这个称呼的人物', () => {
  const family = () => stateWith(
    [ch('沈知秋', { aliases: ['表姐'] }), ch('韩舟'), ch('沈若溪'), ch('沈立言', { aliases: ['二叔'] }), ch('陆衡'), ch('陆建国'), ch('周岚', { aliases: ['二婶'] })],
    [rel('韩舟', '沈知秋', '表弟', 2)],
  );
  const TEXT = '沈知秋把借据推到韩舟面前，他欠她三万块。沈立言拍了拍陆衡的肩，说以后就是一家人了。';
  const record = (s: State, claims: RelationClaim[], authored: string[]) => {
    const rejected: RelationReject[] = [];
    mergeRelations(s, claims, TEXT, 5, authored, rejected);
    return rejected;
  };

  it('“沈若溪是韩舟的表姐”说的是沈若溪，不算写到了也被叫“表姐”的沈知秋', () => {
    const s = family();
    const authored = ['沈若溪是韩舟的表姐'];
    expect(authoredFor(authored, '沈知秋', '韩舟', s)).toBeUndefined();
    expect(authoredFor(authored, '沈若溪', '韩舟', s)).toBe('沈若溪是韩舟的表姐');
    // 已经记下的这一对的关系照样放进提示词；作者那一行也不因为撞了称呼被固定给沈知秋
    const items = relationItems(s, authored);
    expect(items.map((i) => i.line)).toEqual(['- 沈若溪是韩舟的表姐', '- 韩舟是沈知秋的表弟']);
    expect(relationPins(items, ['沈知秋'])).toEqual(['R1']);
    // 正文新交代的关系记得下来
    const rejected = record(s, [{ a: '沈知秋', b: '韩舟', relation: '债主', evidence: '他欠她三万块' }], authored);
    expect(rejected).toEqual([]);
    expect(lines(s)).toEqual(['韩舟是沈知秋的表弟', '沈知秋是韩舟的债主']);
  });

  it('“陆建国是陆衡的二叔，开车行的”不算写到了沈立言和陆衡', () => {
    const s = family();
    const authored = ['陆建国是陆衡的二叔，开车行的'];
    expect(authoredFor(authored, '沈立言', '陆衡', s)).toBeUndefined();
    expect(record(s, [{ a: '沈立言', b: '陆衡', relation: '岳父', evidence: '以后就是一家人了' }], authored)).toEqual([]);
    expect(lines(s)).toContain('沈立言是陆衡的岳父');
  });

  it('称呼不在“某某的……”后面收尾的位置，照旧算写到了这个人', () => {
    const s = family();
    // 句首、后面跟着“的”：说的就是二婶、二叔这两个人
    expect(authoredFor(['二婶是二叔的老婆'], '周岚', '沈立言', s)).toBe('二婶是二叔的老婆');
    expect(authoredFor(['韩舟管二叔叫二舅'], '韩舟', '沈立言', s)).toBe('韩舟管二叔叫二舅');
    expect(authoredFor(['沈知秋的二叔不知道陆衡来过'], '沈立言', '陆衡', s)).toBe('沈知秋的二叔不知道陆衡来过');
    // 名字本身出现了，称呼在什么位置都不要紧
    expect(authoredFor(['沈立言是沈知秋的二叔，陆衡的老板'], '沈立言', '陆衡', s)).toBeDefined();
    expect(mentionedIn('陆建国是陆衡的二叔（开车行的）', ['沈立言', '二叔'])).toBe(false);
    expect(mentionedIn('陆建国是陆衡的二叔', ['沈立言', '二叔'])).toBe(false);
    expect(mentionedIn('陆建国是陆衡的二叔；二叔不知道', ['沈立言', '二叔'])).toBe(true);
    // 加粗的星号不算字（作者的行原样留着星号）
    expect(mentionedIn('陆建国是陆衡的**二叔**，开车行的', ['沈立言', '二叔'])).toBe(false);
    expect(mentionedIn('**二叔**是茶庄现在的当家人', ['沈立言', '二叔'])).toBe(true);
    expect(authoredFor(['**陆建国**是**陆衡**的**二叔**'], '沈立言', '陆衡', s)).toBeUndefined();
    // 不看谁在叫的称呼（“老许”“许律师”）按包含算
    expect(mentionedIn('沈知秋是遗嘱的受益人，老许的委托人', ['许平', '老许'])).toBe(true);
  });
});

describe('名字以亲属字结尾的人物（张妈、龙哥、青姨）是名字，不是看谁在叫的称呼', () => {
  it('作者写“沈知秋的奶妈是沈家的张妈”：算写到了张妈，这一对不再从正文里记，固定放的也是作者那一行', () => {
    const authored = ['沈知秋的奶妈是沈家的张妈', '周叙的老板是城南的龙哥', '沈知秋从小跟着后院的青姨'];
    const s = stateWith([ch('沈知秋'), ch('张妈'), ch('周叙'), ch('龙哥'), ch('林青', { aliases: ['青姨'] })]);
    expect(authoredFor(authored, '张妈', '沈知秋', s)).toBe('沈知秋的奶妈是沈家的张妈');
    expect(authoredFor(authored, '龙哥', '周叙', s)).toBe('周叙的老板是城南的龙哥');
    expect(authoredFor(authored, '林青', '沈知秋', s)).toBe('沈知秋从小跟着后院的青姨');
    const rejected: RelationReject[] = [];
    mergeRelations(s, [
      { a: '张妈', b: '沈知秋', relation: '姨婆', evidence: '沈知秋叫了一声姨婆' }, { a: '龙哥', b: '周叙', relation: '兄弟', evidence: '好兄弟' },
    ], '张妈端着药碗进来，沈知秋叫了一声姨婆。周叙站在门口，龙哥拍着他的肩说：好兄弟。', 7, authored, rejected);
    expect(lines(s)).toEqual([]);
    expect(rejected.map((r) => r.text)).toEqual(['张妈是沈知秋的姨婆', '龙哥是周叙的兄弟']);
    const items = relationItems(s, authored);
    expect(relationPins(items, ['张妈'])).toEqual(['A1']);
    expect(relationPins(items, ['龙哥'])).toEqual(['A2']);
  });

  it('哪些算名字、哪些算称呼', () => {
    // 名字：姓或名加一个亲属字，职务
    for (const f of ['张妈', '龙哥', '青姨', '福伯', '王婆', '堂主', '张大妈', '沈二叔']) expect(mentionedIn(`阿宁最信得过城南的${f}`, [f]), f).toBe(true);
    // 称呼：称呼表里的、带排行的、“表”“堂”“师”“干”开头的、几个亲属字连着的；人物的名字本身就是称呼（占位的“二叔”）也一样
    for (const f of ['二叔', '表姐', '小姑', '大爷', '二爷爷', '大妈', '师兄', '干妈', '表叔', '堂嫂', '姑奶奶', '姨婆', '师父', '女儿']) expect(mentionedIn(`陆建国是陆衡的${f}`, [f]), f).toBe(false);
    // 称呼后面是叹号、问号、冒号、省略号、破折号，或者带着引号，也是收尾的位置
    for (const l of ['陆建国是陆衡的二叔！', '陆建国是陆衡的二叔？', '陆建国是陆衡的二叔：开车行的', '陆建国是陆衡的二叔——开车行的', '陆建国是陆衡的二叔…', '陆建国是陆衡的“二叔”']) {
      expect(mentionedIn(l, ['沈立言', '二叔']), l).toBe(false);
    }
  });

  it('作者把沈知秋和张妈写在同一行：提取结果给沈知秋写了称呼“张妈”也不合并（和名字叫“张敏”时一样）', () => {
    const s = stateWith([ch('沈知秋'), ch('张妈'), ch('周叙')]);
    const { merged } = mergeC(s, [{ name: '沈知秋', aliases: ['张妈'] }], '张妈端着药碗进来，沈知秋接了过去。', 5, ['沈知秋的奶妈是沈家的张妈']);
    expect(merged).toEqual([]);
    expect(people(s)).toEqual(['沈知秋', '张妈', '周叙']);
  });
});

describe('新人物的名字只是别人名字或称呼里的几个字，不能就并进那个人', () => {
  it('名字的最后一个字正好是亲属用字（招弟、巧姐、文伯）：照旧是去掉姓的名字，并进全名；整个词是称呼的（大爷、大妈、师兄、三妹）不并', () => {
    const s = stateWith([ch('王招弟'), ch('贾巧姐'), ch('周文伯'), ch('张大爷', { status: '在村口' }), ch('李大妈', { status: '在摆摊' }), ch('大师兄', { status: '下山了' }), ch('刘三妹', { status: '在后厨' })]);
    const text = '招弟、巧姐和文伯都来了。大爷坐在门口，大妈在择菜，师兄在练剑，三妹没有来。';
    const { merged } = mergeC(s, [{ name: '招弟' }, { name: '巧姐' }, { name: '文伯' }, { name: '大爷', status: '坐在门口' }, { name: '大妈', status: '在择菜' }, { name: '师兄', status: '在练剑' }, { name: '三妹', status: '没来' }], text, 5);
    expect(merged).toEqual([{ from: '招弟', into: '王招弟' }, { from: '巧姐', into: '贾巧姐' }, { from: '文伯', into: '周文伯' }]);
    expect(people(s)).toEqual(['王招弟（招弟）', '贾巧姐（巧姐）', '周文伯（文伯）', '张大爷', '李大妈', '大师兄', '刘三妹', '大爷', '大妈', '师兄', '三妹']);
    expect(s.characters.slice(3, 7).map((c) => c.status)).toEqual(['在村口', '在摆摊', '下山了', '在后厨']);
  });


  const known = () => stateWith([
    ch('阿宁'), ch('林奶奶', { traits: '隔壁邻居', status: '在村口' }), ch('陈平安', { traits: '镖师', status: '押镖去了北边' }),
    ch('小姑父', { status: '在镇上' }), ch('沈若溪', { aliases: ['堂妹'] }), ch('周大舅', { aliases: ['表姐夫'] }),
  ]);
  // 这一场正文里没有林奶奶、陈平安、小姑父的全名
  const TEXT = '阿宁赶回家时，奶奶躺在病床上，已经认不出人。小姑在灶下烧火。城里传来消息，陈平被关进了大牢。若溪说：“姐。”表姐没有来。';

  it('“奶奶”不是林奶奶，“陈平”不是陈平安，“小姑”不是小姑父：都记成新人物，原来那几个人的现状不动', () => {
    const s = known();
    const { rejected, merged } = mergeC(s, [
      { name: '奶奶', status: '躺在病床上，已经认不出人' }, { name: '陈平', status: '被关进大牢' }, { name: '小姑', status: '在烧火' }, { name: '表姐', status: '没来' },
    ], TEXT, 5);
    expect(merged).toEqual([]);
    expect(rejected).toEqual([]);
    expect(s.characters.slice(0, 6).map((c) => [c.name, c.aliases, c.status, c.lastScene])).toEqual([
      ['阿宁', undefined, '', 1], ['林奶奶', undefined, '在村口', 1], ['陈平安', undefined, '押镖去了北边', 1],
      ['小姑父', undefined, '在镇上', 1], ['沈若溪', ['堂妹'], '', 1], ['周大舅', ['表姐夫'], '', 1],
    ]);
    expect(s.characters.slice(6).map((c) => [c.name, c.status, c.firstScene])).toEqual([
      ['奶奶', '躺在病床上，已经认不出人', 5], ['陈平', '被关进大牢', 5], ['小姑', '在烧火', 5], ['表姐', '没来', 5],
    ]);
  });

  it('去掉姓的名字照旧是同一个人（“若溪”就是沈若溪），并且留一条合并的提示', () => {
    const s = known();
    const { merged } = mergeC(s, [{ name: '若溪', status: '站在门口' }], TEXT, 5);
    expect(merged).toEqual([{ from: '若溪', into: '沈若溪' }]);
    expect(s.characters).toHaveLength(6);
    expect(s.characters[4]).toMatchObject({ name: '沈若溪', aliases: ['堂妹', '若溪'], status: '站在门口', lastScene: 5 });
    // 记成称呼以后，下一次直接按称呼找到，不再提示
    expect(mergeC(s, [{ name: '若溪' }], TEXT, 6).merged).toEqual([]);
  });

  it('两个字的姓、同名不同姓的两个人、正文里没有的名字', () => {
    const s = stateWith([ch('欧阳修文'), ch('沈若溪'), ch('林若溪')]);
    const { rejected, merged } = mergeC(s, [{ name: '修文' }, { name: '若溪' }, { name: '知秋' }], '修文和若溪在廊下说话。', 3);
    expect(merged).toEqual([{ from: '修文', into: '欧阳修文' }]);
    // 沈若溪、林若溪分不清是哪一个：照旧记成新人物
    expect(people(s)).toEqual(['欧阳修文（修文）', '沈若溪', '林若溪', '若溪']);
    expect(rejected).toEqual([{ kind: '人物', text: '知秋', reason: '正文里没有这个名字' }]);
  });

  it('去掉姓的名字和全名这一场都没出现：照旧不收，也不留合并的提示', () => {
    const s = stateWith([ch('沈知秋', { status: '在茶庄' }), ch('沈若溪')]);
    const { rejected, merged } = mergeC(s, [{ name: '知秋', status: '出门了' }], '若溪一个人在廊下坐着。', 3);
    expect(merged).toEqual([]);
    expect(rejected).toEqual([{ kind: '人物', text: '知秋', reason: '正文里没有这个名字' }]);
    expect(s.characters[0]).toMatchObject({ name: '沈知秋', status: '在茶庄', lastScene: 1 });
    expect(s.characters[0]!.aliases).toBeUndefined();
  });

  it('只认去掉一两个字的姓：名字比它长出三个字以上的（“城南当铺的掌柜”之于“掌柜”）不并', () => {
    const s = stateWith([ch('城南当铺的掌柜', { status: '在柜上算账' }), ch('阿宁')]);
    const { merged } = mergeC(s, [{ name: '掌柜', status: '迎了出来' }], '阿宁进了客栈，掌柜迎了出来。', 5);
    expect(merged).toEqual([]);
    expect(people(s)).toEqual(['城南当铺的掌柜', '阿宁', '掌柜']);
    expect(s.characters[0]).toMatchObject({ status: '在柜上算账', lastScene: 1 });
  });

  it('称呼表里有、但不以叔伯姑舅这些字结尾的亲属称呼（姥姥、太太、女儿）也一样，不并进“王姥姥”“周太太”', () => {
    const s = stateWith([ch('阿宁'), ch('王姥姥', { status: '在村口' }), ch('周太太', { status: '在打牌' }), ch('陈女儿')]);
    const { merged, rejected } = mergeC(s, [{ name: '姥姥', status: '病了' }, { name: '太太', status: '出门了' }, { name: '女儿' }], '阿宁回家时，姥姥病了。太太出门了，女儿在写字。', 5);
    expect(merged).toEqual([]);
    expect(rejected).toEqual([]);
    expect(people(s)).toEqual(['阿宁', '王姥姥', '周太太', '陈女儿', '姥姥', '太太', '女儿']);
    expect(s.characters.slice(1, 3).map((c) => c.status)).toEqual(['在村口', '在打牌']);
  });

  it('整条流程（applyExtract）：林奶奶和陈平安的现状不被别人的覆盖', () => {
    const r = applyExtract(known(), extractOf([
      { name: '奶奶', aliases: [], status: '躺在病床上，已经认不出人', traits: '阿宁的奶奶' }, { name: '陈平', aliases: [], status: '被关进大牢', traits: '' },
    ], [{ a: '陈平', b: '阿宁', relation: '发小', evidence: '陈平被关进了大牢' },
      { a: '陈平', b: '阿宁', relation: '发小', evidence: '陈平是阿宁的发小' }]), TEXT + '陈平是阿宁的发小。', 5, 'generated');
    expect(r.rejected.some((item) => item.kind === '人物关系' && item.reason.includes('直接证明'))).toBe(true);
    const by = (n: string) => r.next.characters.find((c) => c.name === n)!;
    expect([by('林奶奶').status, by('林奶奶').lastScene, by('陈平安').status, by('陈平安').aliases]).toEqual(['在村口', 1, '押镖去了北边', undefined]);
    expect(by('奶奶')).toMatchObject({ status: '躺在病床上，已经认不出人', firstScene: 5 });
    expect(lines(r.next)).toEqual(['陈平是阿宁的发小']);
  });
});

describe('同一种亲属换个说法，不是关系变了', () => {
  const TEXT = '沈知秋到茶庄的时候，沈立山和沈立言都在。爸爸没有说话，叔叔把账本推了过来。';
  const family = (relations: Relation[]) => stateWith([ch('沈知秋'), ch('沈立山'), ch('沈立言')], relations);
  const say = (s: State, a: string, relation: string, check?: (a: string, b: string, r: string) => string | undefined) => {
    const rejected: RelationReject[] = [];
    mergeRelations(s, [{ a, b: '沈知秋', relation, evidence: '沈立山和沈立言都在' }], TEXT, 9, [], rejected, check);
    return rejected;
  };

  it.each([['父亲', '爸爸'], ['父亲', '爸'], ['二叔', '叔叔'], ['二叔', '二叔叔'], ['叔叔', '叔父']])('已经记了“%s”，后来写成“%s”：还是原来那一条，不记成“到这一场为止”', (had, now) => {
    const s = family([rel('沈立山', '沈知秋', had)]);
    expect(say(s, '沈立山', now)).toEqual([]);
    expect(s.relations).toEqual([{ a: '沈立山', b: '沈知秋', relation: had, since: 1 }]);
    expect(relationItems(s, []).map((i) => i.line)).toEqual([`- 沈立山是沈知秋的${had}`]);
  });

  it('先问 check：记下的那条和家谱对不上时，换个说法再说一遍照样留一条说明，原来那条不动', () => {
    const s = family([rel('沈立山', '沈知秋', '父亲')]);
    const why = '和已经记下的亲属关系对不上：陈建和沈立山会被当成同一个人';
    expect(say(s, '沈立山', '爸爸', () => why)).toEqual([{ kind: '人物关系', text: '沈立山是沈知秋的爸爸', reason: why }]);
    expect(lines(s)).toEqual(['沈立山是沈知秋的父亲']);
  });

  it('同一场合成一条的（“二叔，老板”）里有这种亲属，也算没变', () => {
    const s = family([rel('沈立言', '沈知秋', '二叔，老板')]);
    say(s, '沈立言', '叔叔');
    expect(lines(s)).toEqual(['沈立言是沈知秋的二叔，老板']);
  });

  it('走法一样、长幼或排行不一样的不算换说法：先让 check 去拦，拦不住的照旧按变化记', () => {
    for (const [had, now] of [['哥哥', '弟弟'], ['二叔', '三叔'], ['伯伯', '叔叔'], ['表哥', '表弟']] as const) {
      // check 给了原因：不记，原来那条不动
      const guarded = family([rel('沈立言', '沈知秋', had)]);
      expect(say(guarded, '沈立言', now, () => '年纪或排行和已经记下的相反').map((r) => r.reason), `${had}→${now}`).toEqual(['年纪或排行和已经记下的相反']);
      expect(lines(guarded), `${had}→${now}`).toEqual([`沈立言是沈知秋的${had}`]);
      // check 判断不了：和以前一样，旧的记上到这一场为止，不悄悄丢掉新说法
      const open = family([rel('沈立言', '沈知秋', had)]);
      expect(say(open, '沈立言', now)).toEqual([]);
      expect(lines(open), `${had}→${now}`).toEqual([`沈立言是沈知秋的${had}（到第9场）`, `沈立言是沈知秋的${now}`]);
    }
  });

  it('新说法多了排行（叔叔→二叔）、换成另一种亲戚（妹妹→表妹）、不是亲属称呼（表哥→前男友）：照旧按变化记', () => {
    for (const [had, now] of [['叔叔', '二叔'], ['妹妹', '表妹'], ['表哥', '前男友'], ['丈夫', '前夫'], ['未婚夫', '丈夫']] as const) {
      const s = family([rel('沈立言', '沈知秋', had)]);
      say(s, '沈立言', now);
      expect(lines(s), `${had}→${now}`).toEqual([`沈立言是沈知秋的${had}（到第9场）`, `沈立言是沈知秋的${now}`]);
    }
  });
});

describe('作者写的行前面的编号、列表符号', () => {
  it('全角括号的编号、带圈的数字、加号也是列表符号；原来认的照旧', () => {
    expect(authoredLines('1）甲是乙的父亲\n2）  丙是丁的母亲\n①戊是己的朋友\n⑳ 庚是辛的同学\n+ 壬是癸的师父\n3．子是丑的邻居')).toEqual([
      '甲是乙的父亲', '丙是丁的母亲', '戊是己的朋友', '庚是辛的同学', '壬是癸的师父', '子是丑的邻居',
    ]);
    expect(authoredLines('- 周叙是林晚的表哥\n\n2. 林晓是林晚的妹妹\n  * 许医生是林晚母亲的老同学  \n3、甲是乙的父亲\n4) 丙是丁的母亲\n• 戊是己的朋友\n· 庚是辛的同学')).toEqual([
      '周叙是林晚的表哥', '林晓是林晚的妹妹', '许医生是林晚母亲的老同学', '甲是乙的父亲', '丙是丁的母亲', '戊是己的朋友', '庚是辛的同学',
    ]);
  });

  it('加粗的名字（**韩舟**）开头的行不再被削掉一个星号；作者写的字原样留着', () => {
    expect(authoredLines('**韩舟**是沈立梅的儿子\n- **沈立言**是沈知秋的二叔\n陆衡**不知道**沈知秋回来了')).toEqual([
      '**韩舟**是沈立梅的儿子', '**沈立言**是沈知秋的二叔', '陆衡**不知道**沈知秋回来了',
    ]);
  });

  it('以数字、“一”“二”开头的名字和称呼不当成编号（“二叔是……”“一、……”不处理）', () => {
    expect(authoredLines('二叔是茶庄的当家人\n3号是陆衡的代号\n一、沈立言是沈知秋的二叔')).toEqual(['二叔是茶庄的当家人', '3号是陆衡的代号', '一、沈立言是沈知秋的二叔']);
  });

  it('用全角编号写的行，写定的一对照样认得出，提示词里不带编号', () => {
    const s = stateWith([ch('沈知秋'), ch('沈立言'), ch('沈若溪')], [rel('沈若溪', '沈立言', '女儿')]);
    const authored = authoredLines('1）沈立言是沈知秋的二叔\n2）沈若溪是沈知秋的堂妹');
    expect(authoredFor(authored, '沈立言', '沈知秋', s)).toBe('沈立言是沈知秋的二叔');
    expect(relationItems(s, authored).map((i) => i.line)).toEqual(['- 沈立言是沈知秋的二叔', '- 沈若溪是沈知秋的堂妹', '- 沈若溪是沈立言的女儿']);
  });
});
