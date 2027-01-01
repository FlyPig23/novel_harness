import { writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { Book, emptyState, sceneRevision, StateSchema, type Hook, type State } from '../src/book.js';
import { applyExtract, extractSceneState, focusProgress, keepText, type Extract } from '../src/pipeline.js';
import { Memory } from '../src/retrieve.js';
import { splitAtSentences } from '../src/text.js';
import { activeAnswers, completedAnswer, focusTargets, hookQuestions, recordChanges, storyCorrections, threadFocus } from '../src/threads.js';
import { checkFact, claimProof, currentWorld, locate, modality, supersede } from '../src/world.js';
import { putBackFact, putBackHook, reanchorRemoved, removeFact, removeHook } from '../src/removed.js';
import { editParagraph, removeScene } from '../src/manuscript.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);
const extract = (p: Partial<Extract> = {}): Extract => ({
  characters: [], relations: [], newHooks: [], resolvedHooks: [], facts: [], summary: '门口起了风。', ...p,
});
const approve = (answer: string, evidence: string, key = 'H0') =>
  ({ key, verdict: 'confirmed', answer, evidence, missing: '' });
const open: Hook = { id: 'H1', text: '昨晚谁把匿名信投进信箱，又为什么这么做？', opened: 1, status: 'open' };
const origin = (text: string) => ({ text, offset: 0, revision: 'r1', index: 1 });
describe('a name in the cast is not proof of an unidentified person’s role', () => {
  it.each([
    ['小满', '小满坐在后舱。', '穿雨衣的姑娘把盒子放在桌上。', '小满送来的盒子里放了什么？', '送盒子的姑娘是不是小满？'],
    ['Mae', 'Mae was in the cabin. ', 'A girl in yellow left a box.', 'What was inside the box Mae brought?', 'Was it Mae who left the box?'],
    ['Ari', 'Ari watched the door. ', 'A man in a coat hid the bag.', 'Why did Ari hide the bag?', 'Did Ari hide the bag?'],
  ])('keeps the identity of %s open', (name, intro, evidence, invented, real) => {
    const initial = emptyState();
    initial.characters.push({ name, firstScene: 1, lastScene: 1, traits: '', status: '' });
    const first = extract({ newHooks: [invented, real].map(text => ({ text, evidence })) });
    const { next } = applyExtract(initial, first, intro + evidence, 2, 'imported');
    expect(next.hooks.map(h => h.text)).toEqual([real]);
    const explicit = name + ' ' + evidence;
    expect(applyExtract(initial, extract({ newHooks: [{ text: invented, evidence: explicit }] }),
      explicit, 2, 'imported').next.hooks[0]?.text).toBe(invented);
  });
});

describe('questions about a sound with an unknown origin', () => {
  it.each([
    ['屋里响了三声短哨。林晚合上了书。', '林晚为什么吹三声短哨并合上书？', '谁吹了三声短哨？'],
    ['楼道里传来敲门声。小雨抬头了。', '小雨为何敲门？', '小雨为何听见敲门声就抬头？'],
    ['Three whistles sounded. Dev put the bag away.', 'Why did Dev whistle and hide the bag?', 'Who gave the three whistles?'],
    ['There was a knock at the door. Mara froze.', 'Why did Mara knock at the door?', 'Why did Mara freeze at the knock?'],
  ])('rejects an invented act but keeps the open question for %s', (evidence, invented, real) => {
    const { next, rejected } = applyExtract(emptyState(), extract({
      newHooks: [invented, real].map(text => ({ text, evidence })),
    }), evidence, 1, 'imported');
    expect(next.hooks.map(h => h.text)).toEqual([real]);
    expect(rejected).toContainEqual(expect.objectContaining({ text: invented }));
  });

  it.each([
    ['小莫关了灯。暗里响了几声短哨。', '小莫关灯，吹了几声短哨。'],
    ['Dev switched the light off. A whistle sounded.', 'Dev switched the light off and whistled.'],
    ['There was a knock at the door. Lee waited.', 'Lee knocked at the door and waited.'],
  ])('falls back to the passage instead of assigning the sound to the nearest person in %s', (scene, summary) => {
    const { next, rejected } = applyExtract(emptyState(), extract({ summary }), scene, 1, 'imported');
    expect(next.scenes[0]?.summary).toContain(scene);
    expect(rejected).toContainEqual(expect.objectContaining({ kind: '摘要', text: summary }));
  });

  it.each([
    ['起先响了一声短哨，林晚又吹了一声短哨。', '林晚为什么吹哨？'],
    ['有人听到林晚在敲门。', '林晚为何敲门？'],
    ['The whistle sounded. Mara whistled back.', 'Why did Mara whistle back?'],
    ['The whistle sounded. Mara froze.', 'Why did Mara freeze at the whistle?'],
    ['There was a knock. Dev knocked on the door again.', 'Why did Dev knock on the door again?'],
  ])('accepts an explicit action or a reaction in %s', (evidence, text) => {
    const { next } = applyExtract(emptyState(), extract({ newHooks: [{ text, evidence }] }), evidence, 1, 'imported');
    expect(next.hooks[0]?.text).toBe(text);
  });
});

const seed = async () => {
  const book = await Book.create(await tempDir(), '匿名信');
  await book.setControlDoc('genre', '写实。');
  const s = emptyState();
  s.scenes.push({ index: 1, chars: 10, source: 'imported', summary: '信箱有封匿名信', createdAt: '旧书' });
  s.nextHookId = 2;
  s.hooks.push({ ...open });
  await book.commit('昨晚信箱里有一封匿名信。', s);
  return book;
};

async function save(book: Book, text: string, raw: Extract, checks: ReturnType<typeof approve>[]) {
  const llm = fake(raw, { checks });
  const prev = await book.state();
  const result = await extractSceneState(book, llm, prev, text, prev.scenes.length + 1, 'imported', { authored: [] });
  await book.commit(text, result.next);
  return { ...result, llm };
}

describe('记忆的原文、人物视角和有效期', () => {
  it.each([
    ['林晚的妹妹听清了船库口令', '', ''],
    ['林晚身旁的人听清了船库口令', '', ''],
    ['林晚带来的记者听清了船库口令', '', ''],
    ['林晚的妹妹没有听清船库口令', '', ''],
    ['林晚发现周叙听清了船库口令', '周叙', ''],
    ['周叙发现林晚听清了船库口令', '林晚', ''],
    ['林晚的确听清了船库口令', '林晚', ''],
    ['林晚和周叙都听清了船库口令', '林晚周叙', ''],
    ['林晚与周叙都还没听清船库口令', '', '林晚周叙'],
    ['林晚知道周叙还没听清船库口令', '', '周叙'],
    ['林晚不知道周叙是否听清了船库口令', '', ''],
    ['林晚让司机听清了船库口令', '', ''],
    ['林晚听清的不是船库口令，而是屋外车声', '', ''],
    ['林晚听清的不是屋外车声，而是船库口令', '林晚', ''],
    ['林晚听不清船库口令', '', '林晚'],
    ['林晚问周叙是否听清了船库口令', '', ''],
    ['林晚问周叙听清船库口令没有', '', ''],
    ['林晚站在旁边，周叙没听清船库口令', '', '周叙'],
    ['林晚终于从周叙的录音里听清了船库口令', '林晚', ''],
    ['周叙从林晚手里拿走的录音机里听清了船库口令', '周叙', ''],
  ])('按认知动作分清当事人、旁观者和消息来源 %s', (evidence, heard, missed) => {
    const state = emptyState();
    state.characters = ['林晚', '周叙'].map((name) => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 }));
    for (const { name: holder } of state.characters) {
      for (const [kind, group] of [['knows', heard], ['unaware', missed]] as const) {
        const text = holder + (kind === 'knows' ? '听清了' : '没听清') + '船库口令';
        const record = checkFact(state, origin(evidence), { holder, text, evidence, kind }, [], true);
        expect(!!record, text).toBe(group.includes(holder));
      }
    }
  });

  it('an explicit name in a relative clause can identify a different actor from a leading pronoun', () => {
    const s = emptyState();
    s.characters = ['林晚', '吴楚'].map(name => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 }));
    const proof = '她替丢了钥匙的林晚开门';
    const read = (evidence: string, text = '林晚丢了钥匙', verify = true, replaces?: string) =>
      checkFact(s, origin(evidence), { kind: 'world', text, evidence, replaces }, [], verify);
    expect(read(proof)).toMatchObject({ evidence: proof, text: '林晚丢了钥匙', origin: { start: 0, end: proof.length } });
    expect(read('他给摔伤了膝盖的吴楚找药', '吴楚摔伤了膝盖')).toMatchObject({ kind: 'world' });
    expect(read(proof, undefined, false)).toBeUndefined();
    expect(read(proof, undefined, true, 'F2')).toBeUndefined();
    expect(read(proof, '吴楚丢了钥匙')).toBeUndefined();
    expect(read(proof, '林晚开门')).toBeUndefined();
    for (const line of ['她说林晚丢了钥匙', '她替丢了钥匙的林晚的朋友开门', '她替差点丢了钥匙的林晚开门',
      '她替没丢了钥匙的林晚开门', '她给林晚开了门才丢了钥匙', '她替丢了钥匙的吴楚开门']) {
      expect(read(line)?.kind, line).not.toBe('world');
    }
  });

  it('checks a named English relative clause independently of a pronoun in the main clause', () => {
    const state = emptyState();
    state.characters = ['Dev', 'Mae'].map(name => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 }));
    const proof = 'She helped Dev, who had lost his keys, open the door.';
    const read = (evidence: string, text = 'Dev had lost his keys', verified = true, replaces?: string) =>
      checkFact(state, origin(evidence), { kind: 'world', text, evidence, replaces }, [], verified);
    expect(read(proof)).toMatchObject({ kind: 'world', evidence: proof, origin: { start: 0, end: proof.length } });
    expect(read(proof, undefined, false)).toBeUndefined();
    expect(read(proof, undefined, true, 'F2')).toBeUndefined();
    expect(read(proof, 'Dev had lost his phone')).toBeUndefined();
    for (const line of ['She helped Devon, who had lost his keys.', 'She helped Mae and Dev, who had lost his keys.',
      'She met Dev after he had lost his keys.', 'She found Dev, who had lost his keys twice.']) {
      expect(read(line)?.kind, line).not.toBe('world');
    }
  });

  it('keeps an explicit English motive for waiting, with no inference across sentences or a denial', () => {
    const cause = 'Afraid the whistle would drown her out';
    const linked = (prefix: string, gap: string, effect: string) => recordChanges(origin(prefix + cause + gap + effect + '.'),
      [{ cause, effect }], [], new Set([0]));
    const wait = 'Mae waited until it stopped to make the announcement';
    expect(linked('', ', ', wait)).toMatchObject([{ cause, effect: wait }]);
    expect(linked('', '. ', wait)).toEqual([]);
    expect(linked('Not ', ', ', wait)).toEqual([]);
    expect(linked('', ', ', 'Mae thought about waiting until it stopped')).toEqual([]);
    expect(linked('', ', ', 'Mae did not wait until it stopped')).toEqual([]);
  });

  it.each([
    ['孟青怕汽笛盖过人声，等笛声停了才开广播。', '汽笛盖过人声', '汽笛盖过人声', '孟青怕汽笛盖过人声'],
    ['小鹿担心航班取消。', '航班取消', '航班取消', '小鹿担心航班取消'],
    ['Afraid the whistle would drown her out, Mae waited until it stopped.', 'the whistle would drown her out', 'The whistle drowned her out', 'Afraid the whistle would drown her out'],
    ['Dev worried that the train was late.', 'the train was late', 'The train was late', 'Dev worried that the train was late'],
  ])('preserves a concern without asserting it happened in %s', (line, short, text, concern) => {
    const fact = (text: string, evidence: string) => checkFact(emptyState(), origin(line), { kind: 'world', text, evidence }, [], true);
    expect(fact(text, short)?.kind).not.toBe('world');
    expect(fact(text, concern)?.kind).not.toBe('world');
    expect(fact(concern, concern)?.kind).toBe('world');
  });

  it('preserves subsequent events outside a concern', () => {
    const text = '老周收起了雨伞';
    const line = '老周担心雨伞会落在店里，' + text + '。';
    expect(checkFact(emptyState(), origin(line), { kind: 'world', text, evidence: text }, [], true)?.kind).toBe('world');
  });

  it('only links a verified fear to an adjacent, completed wait, never to the feared event', () => {
    const cause = '怕雨声盖过敲门声', effect = '等雨停了才上楼';
    const linked = (prefix: string, gap = '，', proof = true, action = effect) => recordChanges(
      origin(prefix + cause + gap + action + '。'), [{ cause, effect: action }], [], new Set(proof ? [0] : []));
    expect(linked('小陆')).toMatchObject([{ cause, effect }]);
    expect(linked('小陆', '，', false)).toEqual([]);
    for (const prefix of ['小陆不是', '小陆并不', '小陆恐', '假如小陆', '听说小陆', '她以为小陆']) expect(linked(prefix), prefix).toEqual([]);
    for (const gap of ['。', '，小陆却', '，老刘坚持，', '。后来他']) expect(linked('小陆', gap), gap).toEqual([]);
    expect(linked('小陆', '，', true, '等雨停了准备上楼')).toEqual([]);
  });

  it('知道别人没有听清，不代表自己知道口令。两个层次保留在同一处证据里', () => {
    const state = emptyState();
    state.characters = ['林晚', '周叙'].map((name) => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 }));
    const evidence = '林晚知道周叙没听清口令';
    const claim = { kind: 'knows' as const, holder: '林晚', text: evidence, evidence };
    expect(checkFact(state, origin(evidence), claim, [], true)?.text).toBe(evidence);
    expect(checkFact(state, origin(evidence), { ...claim, text: '林晚知道口令' }, [], true)).toBeUndefined();
  });

  it('名字后的亲属不能替本人搬家或受伤，也不能据此关闭投信人的悬念', () => {
    const who = '林晚';
    const start = '林晚住在青榕路六号';
    const move = '林晚的母亲搬到了月桥街九号';
    const person = { name: who, status: '', traits: '', aliases: [] };
    const s = applyExtract(emptyState(), extract({
      characters: [person], facts: [{ text: start, evidence: start, kind: 'world' }],
    }), start, 1, 'imported').next;
    const source = { ...origin(move), index: 2, revision: 'r2' };
    const actual = checkFact(s, source, { text: move, evidence: move, kind: 'world' }, [], true)!;
    expect(supersede(s.facts[0]!, actual, s)).toBe(false);
    expect(s.facts[0]?.until).toBeUndefined();
    for (const [evidence, status, ok] of [
      ['林晚的母亲摔断了腿', '摔断了腿', false],
      ['林晚的腿受伤了', '受伤了', true],
      ['林晚的确摔断了腿', '摔断了腿', true],
      ['林晚在回家的路上摔断了腿', '摔断了腿', true],
      ['林晚的司机住在旧城', '住在旧城', false],
      ['林晚的父亲听清了口令', '听清了口令', false],
    ] as const) {
      const ex = extract({ characters: [{ ...person, status }], facts: [{ text: who + status, evidence, kind: 'world' }] });
      const next = applyExtract(s, ex, evidence, 2, 'imported').next;
      expect(next.characters[0]?.status, evidence).toBe(ok ? status : '');
      expect(next.facts.length, evidence).toBe(ok ? 2 : 1);
    }
    const text = '林晚的妹妹投了匿名信';
    const src = origin(text);
    const answered = (q: string, name: string) => completedAnswer(q, name, locate(src, text)!, src, s.characters);
    expect(answered('谁投了匿名信？', who)).toBe(false);
    expect(answered('谁的妹妹投了匿名信？', who)).toBe(true);
    expect(answered('谁投了匿名信？', '林晚的妹妹')).toBe(true);
  });

  it.each([
    ['两声长鸣是“停船”与“收网”的信号。', '“停船”与“收网”的信号', 'world'],
    ['她的口令是“雨过天青”。', '雨过天青', 'world'],
    ['所谓的“烟雾”只是水汽。', '所谓的“烟雾”只是水汽', 'world'],
    ['他们约定两短一长代表“赶快回家”。', '两短一长代表“赶快回家”', 'world'],
    ['她以为那是“撤退”的信号。', '那是“撤退”的信号', 'belief'],
    ['他谎称那是“撤退”的信号。', '那是“撤退”的信号', 'claim'],
    ['“那是‘撤退’的信号。”她说道。', '那是‘撤退’的信号', 'claim'],
    ['“听好。口令是“雨过天青”。记住了。”', '雨过天青', 'claim'],
    ['“大家赶快回家。”队长低声说。', '大家赶快回家', 'claim'],
  ])('区分引号里的术语和台词 %s', (line, quote, kind) => {
    const source = origin(line);
    const proof = locate(source, quote)!;
    expect(modality(source, proof.origin, proof.evidence)).toBe(kind);
  });

  it.each([
    ['林晚知道库房的位置，林晚没有听见船库的口令。', 'knows', '林晚知道船库的口令', false],
    ['林晚知道库房的位置，林晚没有听见船库的口令。', 'knows', '林晚知道库房的位置', true],
    ['林晚没有听见钟声，林晚听清了口令。', 'unaware', '林晚没听见口令', false],
    ['林晚没有听见钟声，林晚听清了口令。', 'knows', '林晚知道口令', true],
    ['林晚只知道开门的时间，周叙才知道口令。', 'knows', '林晚知道口令', false],
    ['林晚愣了一下，她只记得那座灯塔，却从未注意过脚下的具体位置。', 'unaware', '林晚未注意过灯塔的具体位置', true],
    ['林晚没有注意到岸边的记号，周叙却早已看清了。', 'knows', '林晚知道岸边的记号', false],
    ['林晚听清了四个字，偏偏没有听见口令。', 'knows', '林晚知道口令', false],
    ['林晚听清了船库的开门口令，四个字是雨过天青。', 'knows', '林晚知道船库的口令是雨过天青', true],
    ['林晚拿走铜钥匙，周叙得到了银钥匙。', 'world', '林晚得到了银钥匙', false],
    ['林晚拿走铜钥匙，周叙得到了银钥匙。', 'world', '林晚得到了铜钥匙', true],
    ['林晚把钥匙交给了周叙。', 'world', '周叙将钥匙交给林晚', false],
    ['林晚把钥匙交给了周叙。', 'world', '林晚将钥匙交给周叙', true],
    ['她看见门外周叙捡起了铜戒指。', 'world', '周叙捡起铜戒指', true],
    ['她看见周叙的父亲捡起了铜戒指。', 'world', '周叙捡起铜戒指', false],
    ['她把铜戒指交给周叙。', 'world', '周叙把铜戒指交给林晚', false],
    ['她看见周叙把铜戒指交给林晚。', 'world', '林晚把铜戒指交给周叙', false],
    ['她看见周叙把铜戒指交给林晚。', 'world', '周叙将铜戒指交给林晚', true],
    ['机器里不再是精密咬合的齿轮，而是一团湿冷且沉重的蓝色织物。', 'world', '机器内是一团湿冷的蓝色织物', true],
    ['机器里不再是精密咬合的齿轮，而是一团湿冷且沉重的蓝色织物。', 'world', '机器内是精密咬合的齿轮', false],
    ['机器里不再是精密咬合的齿轮，而是一团湿冷且沉重的蓝色织物。', 'world', '机器内是齿轮和织物', false],
    ['机器里不再是精密咬合的齿轮，而是一团湿冷且沉重的蓝色织物。', 'world', '机器内是红色织物', false],
    ['机器里不是齿轮，而是织物。林晚并没有拆开盒子。', 'world', '盒子里是织物', false],
  ] as const)('独立复核通过后仍按人物、认知内容和交接方向核对 %s → %s %s', (evidence, kind, text, ok) => {
    const state = emptyState();
    state.characters = ['林晚', '周叙'].map((name) => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 }));
    const fact = checkFact(state, origin(evidence), { kind, text, evidence, holder: kind === 'world' ? '' : '林晚' }, [], true);
    expect(!!fact).toBe(ok);
  });

  it.each([
    ['她没有悄悄离开码头。', '离开码头', '她离开码头', false],
    ['她没有亲自交出公章。', '交出公章', '她交出公章', false],
    ['她原本打算离开码头。', '离开码头', '她离开码头', false],
    ['她原本打算离开码头。', '她原本打算离开码头', '她离开码头', false],
    ['她原本打算离开码头。', '她原本打算离开码头', '她原本打算离开码头', true],
    ['她没等人，悄悄离开码头。', '离开码头', '她离开码头', true],
    ['她不得不离开码头。', '离开码头', '她离开码头', true],
    ['她将公章交给了管家。', '她将公章交给了管家', '她将公章交给了管家', true],
  ] as const)('摘录里的动作要连同前面的否定和计划一起读 %s %s', (line, evidence, text, accepted) => {
    const f = checkFact(emptyState(), origin(line), { kind: 'world', text, evidence }, [], true);
    expect(f?.kind === 'world').toBe(accepted);
  });

  it('同义否定仍能保留，不让丢失否定的结论混入', () => {
    const evidence = '林晚把唯一的原件交给了警方。因此她手里再没有可以交给法院的凭证。';
    const text = '林晚将唯一原件交给警方后，手中无法院凭证';
    const { next } = applyExtract(emptyState(), extract({
      facts: [{ text, evidence }, { text: '林晚手中仍有法院凭证', evidence }],
    }), evidence, 1, 'imported');
    expect(next.facts.map((v) => v.text)).toEqual([text]);
  });

  it('旧提取缺少分类时，不能只靠人名相同就记下另一个职业', () => {
    const text = '林晚是码头的售票员。';
    const { next } = applyExtract(emptyState(), extract({
      characters: [{ name: '林晚', aliases: [], status: '', traits: '' }],
      facts: [{ text: '林晚是医生', evidence: text }],
    }), text, 1, 'imported');
    expect(next.facts).toEqual([]);
  });

  it('复核器也误签时，单凭人名不能更改职业，保留明确的同义动作', async () => {
    const line = '林晚是码头售票员。';
    const other = '林晚把那封信投进了邮筒。';
    const { next } = await save(await seed(), line + other, extract({
      characters: [{ name: '林晚', aliases: [], status: '', traits: '' }],
      facts: [{ text: '林晚是外科医生', evidence: line, kind: 'world' },
        { text: '林晚投信', evidence: other, kind: 'world' }],
    }), [approve('林晚', line, 'F0'), approve('林晚投信', other, 'F1')]);
    expect(next.facts.map((f) => f.text)).toEqual(['林晚投信']);
  });

  it.each([
    ['林晚听清了船库的口令“雨过天青”。', true],
    ['林晚终于听清了船库的口令是“雨过天青”。', true],
    ['“林晚听清了船库的口令‘雨过天青’。”老金说。', false],
    ['林晚以为自己听清了船库的口令“雨过天青”。', false],
    ['林晚没能听清船库的口令“雨过天青”。', false],
  ] as const)('区分引号里的口令和人物转述 %s', async (line, expected) => {
    const { next } = await save(await seed(), line, extract({
      facts: [{ text: '林晚知道船库的口令', holder: '林晚', kind: 'knows', evidence: line }],
    }), [approve('口令', line, 'F0')]);
    expect(next.facts.some((f) => f.kind === 'knows')).toBe(expected);
  });

  it('不拿同一场别人的数字、相反的否定、含糊的引文和无关文字入库', () => {
    const text = '爷爷的电话是在两个月前。林晚带走了两把伞，老金带走了三把。周叙昨晚根本没有离开过码头。';
    const facts = [
      { text: '爷爷去世前一个月打了电话', evidence: '是在两个月前。' },
      { text: '林晚带走了三把伞', evidence: '林晚带走了两把伞' },
      { text: '林晚拿到钥匙', evidence: '老金带走了三把' },
      { text: '周叙昨晚离开了码头', evidence: '周叙昨晚根本没有离开过码头' },
      { text: '周叙离开码头', evidence: '离开过码头' },
    ];
    const { next, rejected } = applyExtract(emptyState(), extract({
      facts, summary: '周叙昨晚离开了码头。',
      characters: [{ name: '林晚', aliases: [], traits: '退休法医', status: '住进医院' }],
    }), text, 1, 'imported');
    expect(next.facts).toEqual([]);
    expect(next.characters[0]).toMatchObject({ name: '林晚', traits: '', status: '' });
    expect(rejected.filter((x) => x.kind === '事实')).toHaveLength(5);
    expect(next.scenes[0]!.summary).toContain('未通过核对');
  });

  it.each([
    ['“你把照片倒过来。”', '林晚在雨声中执行指令。', false],
    ['“好，我照做。”林晚没有动。', '林晚照做了。', false],
    ['周叙要求林晚照做。', '林晚照做。', false],
    ['周叙照做了。', '林晚照做。', false],
    ['林晚只是答应照做。', '林晚执行了命令。', false],
    ['林晚没有照做。', '林晚执行了指示。', false],
    ['周叙说：“去开门。”林晚没有动。', '周叙要求她照做。', true],
    ['“请你开门。”\n小晚依言开了门。', '林晚照做了。', true],
    ['林晚执行了命令。', '林晚听到命令后照做了。', true],
    ['他只是握着手机。', '通话结束时她在门口。', false],
    ['“我先挂了。”她没有挂断电话。', '电话挂了。', false],
    ['“别挂断电话。”他叮嘱她。', '林晚挂断了电话。', false],
    ['她正准备挂断电话。', '林晚挂断了电话。', false],
    ['白天拨过去会被直接挂断。', '通话结束了。', false],
    ['白天拨过去会听见忙音。', '通话结束了。', false],
    ['她还在听。', '白天打过去会被挂断。', true],
    ['林晚梦见通话结束了。', '通话结束了。', false],
    ['手机里传来轻微的呼吸声。', '林晚没有挂断电话。', true],
    ['那一头又归于死寂。她追问：“是谁？”', '电话在沉默中结束。', false],
    ['两人都没说话。', '通话在一阵尴尬的沉默之后告终。', false],
    ['电话最终在叹息声中结束。', '通话结束了。', true],
    ['他没有回答。', '电话那头的争执结束了。', true],
    ['他握着手机。', '她要求他挂断电话。', true],
    ['听筒里传来短促的忙音。', '通话结束了。', true],
    ['“再见。”\n周叙挂掉了手机。', '通话结束了。', true],
  ] as const)('摘要里的结果要有完成的动作，分清意图、口头答应和执行人 %s', (text, summary, ok) => {
    const state = emptyState();
    state.characters = ['林晚', '周叙'].map((name, i) => ({ name, aliases: i ? [] : ['小晚'],
      firstScene: 1, lastScene: 1, traits: '', status: '' }));
    const { next, rejected } = applyExtract(state, extract({ summary }), text, 1, 'imported', undefined, undefined, undefined, { offset: 27 });
    expect(next.scenes[0]!.summary).toBe(ok ? summary : '（原文节选）' + text.replace('\n', ' '));
    expect(rejected.filter((e) => e.kind === '摘要')).toHaveLength(ok ? 0 : 1);
  });

  it.each([
    ['周叙问：“哪天走？”\n林晚没有立刻回答。\n明天就要走了。', '周叙确认林晚明天出发。', true],
    ['“收到了吗？”小晚问，捂住了听筒，“里面写了什么？”\n周叙没有回答。', '林晚得知了信的内容。', true],
    ['周叙问：“哪天走？”林晚没有立刻回答。', '周叙问了出发时间。', false],
    ['周叙问：“哪天走？”林晚没有回答。', '周叙还不知道出发时间。', false],
    ['周叙问：“哪天走？”林晚没有回答。', '林晚确认自己要走。', false],
    ['周叙问：“哪天走？”林晚没有立刻回答。随后她开口：“明天。”', '周叙确认林晚明天出发。', false],
    ['周叙问：“哪天走？”林晚没有立刻回答。过了好一会儿，她告诉他明天出发。', '周叙确认林晚明天出发。', false],
    ['周叙问：“哪天走？”林晚并非没有回答。', '周叙确认林晚明天出发。', false],
    ['周叙问：“哪天走？”林晚没有回答。周叙看了车票，周叙确认林晚明天出发。', '周叙确认林晚明天出发。', false],
    ['周叙问：“真是明天走？”林晚没有回答，却点头了。', '周叙确认林晚明天出发。', false],
  ] as const)('不能把叙述当作人物收到的答复，提取和读旧书判定一致 %s / %s', async (text, summary, unconfirmed) => {
    const state = emptyState();
    state.characters = ['林晚', '周叙'].map((name, i) => ({ name, aliases: i ? [] : ['小晚'],
      firstScene: 1, lastScene: 1, traits: '', status: '' }));
    const { next, rejected } = applyExtract(state, extract({ summary }), text, 1, 'imported');
    const expected = next.scenes[0]!.summary;
    expect(rejected.some((item) => item.kind === '摘要')).toBe(unconfirmed);
    expect(expected.includes('提问后未见明确答复')).toBe(unconfirmed);
    if (unconfirmed) expect(expected).toContain(text.replace(/\n/g, ' '));
    else expect(expected).toBe(summary);
    const book = await Book.create(await tempDir(), '旧稿');
    next.scenes[0]!.summary = summary;
    await book.commit(text, next);
    const mem = await Memory.load(book, await book.state(), { passages: true, skipText: text });
    expect(mem.summaries.items[0]!.text).toBe(expected);
    expect(mem.summaries.items[0]!.line).toContain(expected);
    expect((await book.state()).scenes[0]!.summary).toBe(summary);
  });

  it.each([
    ['她站在窗前。或者说，这三天来她一直活在这个错误的日历里？', '她意识到自己在这三天里一直活在错误的日历中。', true],
    ['难道送药车已经离开山谷了？', '赵岩确认送药车已经离开山谷。', true],
    ['难道送药车已经离开山谷了？', '赵岩还没有确认送药车已经离开山谷。', false],
    ['难道送药车已经离开山谷了？', '赵岩知道送药车已经离开山谷吗？', false],
    ['难道送药车已经离开山谷了？', '赵岩想知道送药车是否已经离开山谷。', false],
    ['难道送药车已经离开山谷了？', '赵岩知道大巴车已在车站停稳了。', false],
    ['为什么送药车已经离开山谷了？', '赵岩发现送药车已经离开山谷。', false],
    ['“送药车已经离开山谷了？”\n“没错。”', '赵岩得知送药车已经离开山谷。', false],
    ['难道送药车已经离开山谷了？半小时后，赵岩确认送药车已经离开山谷。', '赵岩确认送药车已经离开山谷。', false],
  ] as const)('旁白里自问的事不能单凭这句就当作已经证实 %s / %s', async (text, summary, replace) => {
    const { next, rejected } = applyExtract(emptyState(), extract({ summary }), text, 1, 'imported');
    const expected = replace ? '（原文节选）' + text : summary;
    expect(next.scenes[0]!.summary).toBe(expected);
    expect(rejected.some((item) => item.kind === '摘要')).toBe(replace);
    const book = await Book.create(await tempDir(), '旧稿');
    next.scenes[0]!.summary = summary;
    await book.commit(text, next);
    const mem = await Memory.load(book, await book.state(), { passages: true, skipText: text });
    expect(mem.summaries.items[0]!.text).toBe(expected);
    expect((await book.state()).scenes[0]!.summary).toBe(summary);
  });

  it('长场景保留原问句、开头与结尾，再读时不把摘录当新结论', async () => {
    const text = '她记下号码6042。' + '🌧️窗外还在下雨。'.repeat(32)
      + '今天是十五号。或者说，这三天来她一直活在这个错误的日历里？' + '桌上还摊着一份报纸。'.repeat(15) + '“报纸是昨天的。”';
    const summary = '她记下号码6042，意识到自己在这三天里一直活在错误的日历中。';
    const { next } = applyExtract(emptyState(), extract({ summary }), text, 1, 'imported');
    const result = next.scenes[0]!.summary;
    expect(result).toContain('6042');
    expect(result).toContain('她一直活在这个错误的日历里？');
    expect(result).toContain('“报纸是昨天的。”');
    expect(result).not.toContain('意识到');
    expect(result.length).toBeLessThanOrEqual(160);
    const book = await Book.create(await tempDir(), '新稿');
    await book.commit(text, next);
    const mem = await Memory.load(book, next, { passages: true });
    expect(mem.summaries.items[0]!.text).toBe(result);
  });

  it('以原稿的 UTF-16 区间定位，不能模糊匹配、拼接或漏掉负号', () => {
    const s = origin('🧷  写着：-15℃。\r\n  字迹已经褪色。');
    const p = locate(s, '写着：-15℃。字迹已经褪色。')!;
    expect(p.origin.start).toBe(4);
    expect(s.text.slice(p.origin.start, p.origin.end)).toBe(p.evidence);
    expect(locate(s, '写着：15℃。字迹已经褪色。')).toBeUndefined();
    expect(locate(s, '写着……字迹已经褪色。')).toBeUndefined();
    expect(locate(origin('小河结冰了。小河结冰了。'), '小河结冰了')).toBeUndefined();
  });

  it.each([
    ['“昨晚是周叙亲手投的信。”他撒了谎。', 'claim'],
    ['昨晚是周叙亲手投的信。她醒来才发现这是一场梦。', 'dream'],
    ['林晚猜测昨晚是周叙亲手投的信。', 'belief'],
  ])('谎言、梦和猜测不能变成事实 %s', async (scene, kind) => {
    const book = await seed();
    const text = '昨晚是周叙亲手投的信';
    const { next } = applyExtract(await book.state(), extract({ facts: [{ text, evidence: text }] }), scene, 2, 'imported');
    expect(next.facts[0]!.kind).toBe(kind);
    const mem = await Memory.load(book, next);
    expect(mem.facts.items).toEqual([]);
    expect(mem.perspectives.items[0]!.line).toContain(text);
  });

  it('同场不等于听清，后来听清后只替代对应的知情状态，撤回恢复旧状态', async () => {
    const book = await seed();
    const clue = '林晚没有听见门内的口令';
    const knows = '林晚终于听清了门内的口令';
    const old = await save(book, clue, extract({ facts: [
      { kind: 'unaware', holder: '林晚', text: '林晚不知道口令', evidence: clue },
      { kind: 'knows', holder: '林晚', text: '林晚知道口令', evidence: clue },
    ] }), [approve('没有听见', clue, 'F0'), approve('听见', clue, 'F1')]);
    expect(old.next.facts).toHaveLength(1);
    const result = await save(book, knows, extract({ facts: [
      { kind: 'knows', holder: '林晚', text: '林晚知道口令', evidence: knows, replaces: 'F0' },
    ] }), [approve('终于听清', knows, 'F0')]);
    expect(result.next.facts[0]!.until).toMatchObject({ scene: 3, evidence: knows });
    expect(result.next.facts.map(currentWorld)).toEqual([false, false]);
    const mem = await Memory.load(book, result.next);
    expect(mem.perspectives.items.map((i) => i.line)).toEqual([expect.stringContaining('林晚知道口令')]);
    await book.undo();
    expect((await book.state()).facts).toEqual(old.next.facts);
  });

  it('物件转移需要明确的更正，不能拿说法或看不见的编号撤销旧事实', async () => {
    const book = await seed();
    const prev = '钥匙在林晚手里';
    const now = '钥匙转交到了周叙手里';
    await save(book, prev, extract({ facts: [{ text: prev, evidence: prev }] }), []);
    for (const replaces of ['F99', 'F0']) {
      const f = { kind: 'world' as const, text: now, evidence: now, replaces };
      const { next } = await save(book, now, extract({ facts: [f] }), [approve('转交', now, 'F0')]);
      expect(next.facts.filter(currentWorld).map((f) => f.text)).toEqual([replaces === 'F99' ? prev : now]);
    }
    const mem = await Memory.load(book, await book.state());
    expect(mem.facts.items.map((c) => c.key)).toEqual(['F1']);
  });

  it('两个人有相同的职业，复核通过也不能让第二个人覆盖第一个人', async () => {
    const book = await seed();
    const characters = ['苏阳', '柳叶'].map((name) => ({ name, aliases: [], traits: '', status: '' }));
    const prev = '苏阳在镇上当邮递员';
    const now = '柳叶在镇上当邮递员';
    await save(book, prev, extract({ characters, facts: [{ text: prev, evidence: prev }] }), []);
    const { next, rejected } = await save(book, now, extract({
      characters, facts: [{ text: now, evidence: now, kind: 'world', replaces: 'F0' }],
    }), [approve(now, now, 'F0')]);
    expect(next.facts[0]!.until).toBeUndefined();
    expect(rejected).toContainEqual(expect.objectContaining({ kind: '变更' }));
  });

  it.each([false, true])('证据被证实是伪造的，撤销引用它的因果；前场有多条证据时不猜指代 %s', async (ambiguous) => {
    const book = await seed();
    const cause = '证据与供述相互印证';
    const effect = '警方因此扣下了证人';
    const nextProof = '另一份物证也已送检';
    const text = cause + '，' + effect + '。' + (ambiguous ? nextProof : '');
    await save(book, text, extract({
      facts: [cause, ...(ambiguous ? [nextProof] : [])].map((item) => ({ text: item, evidence: item })),
      changes: [{ cause, effect }],
    }), [approve(cause, text, 'C0')]);
    const refutation = '技术组证实上一场的铁证是伪造的';
    const { next } = await save(book, refutation, extract({
      facts: [{ kind: 'world', text: refutation, evidence: refutation, replaces: 'F0' }],
    }), [approve(refutation, refutation, 'F0')]);
    const old = next.facts[0]!;
    expect(next.scenes[1]!.changes).toHaveLength(1);
    expect(currentWorld(old)).toBe(ambiguous);
    expect(storyCorrections(next).withdrawn.has('C2-0')).toBe(!ambiguous);
    if (!ambiguous) {
      expect(old.until?.reason).toBe('retracted');
      expect(storyCorrections(removeFact(next, old)).withdrawn.has('C2-0')).toBe(true);
    }
  });

  it('两段报号台词中间只有代词时保留原句和位置，不擅自补出姓名', () => {
    const evidence = '“听着，我现在给你报一个分机号。”他的语调平稳，像是在念一组普通的数字，“六、零、四、二。只在这个时间段有效。记下来，别挂断。”';
    const text = '周叙告知分机号为6042且限时有效';
    const check = (line: string, summary = text, verified = true) => checkFact(emptyState(), origin('雨停了。' + line),
      { text: summary, kind: 'claim', holder: '周叙', evidence: line }, [], verified);
    const fact = check(evidence);
    expect(fact).toMatchObject({ text: evidence, evidence, kind: 'claim',
      origin: { scene: 1, revision: 'r1', start: 4, end: 4 + evidence.length } });
    expect(fact?.holder).toBeUndefined();
    expect(check(evidence, text.replace('6042', '6024'))).toBeUndefined();
    expect(check(evidence, text, false)).toBeUndefined();
    expect(check(evidence.replace('他的语调平稳，像是在念一组普通的数字', '他顿了顿，林晚打断了他'))).toBeUndefined();
  });

  it.each([
    ['林晚说：“我记得那晚是你签的字。”', '林晚', '周叙承认那晚是他签的字', false],
    ['“我记得那晚是你签的字。”林晚说。', '小晚', '周队亲口承认那晚是他签的字', false],
    ['林晚说：“周叙，监控显示你三点刚进大厅。”', '林晚', '周叙声称三点刚进大厅', false],
    ['林晚说：“周叙，监控显示你三点刚进大厅。”', '周叙', '周叙声称三点刚进大厅', false],
    ['“周叙，刚才是你签的字。”林晚说。', '周队', '周叙承认刚才是他签的字', false],
    ['林晚说：“周叙没有承认那晚是他签的字。”', '林晚', '周叙承认那晚是他签的字', false],
    ['林晚说：“周队亲口承认那晚是他签的字。”', '林晚', '周叙承认那晚是他签的字', true],
    ['林晚说：“周叙三点刚进大厅。”', '林晚', '周叙三点刚进大厅', true],
    ['林晚说：“我记得那晚是你签的字。”', '小晚', '林晚说那晚是周叙签的字', true],
    ['周队说：“那晚确实是我签的字。”', '周叙', '周叙承认那晚是他签的字', true],
  ] as const)('说话人、被谈到的人和嵌套转述分别核对 %s / %s / %s', (evidence, holder, text, valid) => {
    const state = emptyState();
    state.characters = ['林晚', '周叙'].map((name, i) => ({ name, aliases: [i ? '周队' : '小晚'],
      firstScene: 1, lastScene: 1, traits: '', status: '' }));
    const rejected: { kind: string; text: string; reason: string; evidence?: string }[] = [];
    const f = checkFact(state, { ...origin('雨停了。' + evidence), offset: 80 }, { text, evidence, kind: 'claim', holder }, rejected, true);
    if (valid) {
      expect(f).toMatchObject({ kind: 'claim', holder: holder === '周叙' ? '周叙' : '林晚', text, evidence });
      expect(rejected).toEqual([]);
    } else {
      expect(f).toBeUndefined();
      expect(rejected).toContainEqual(expect.objectContaining({ text, evidence, reason: expect.stringContaining('说的') }));
    }
  });

  it.each([
    ['叶鸣低声说：“今天不再发船。”', '叶鸣', '今天不再发船。'],
    ['“今天不再发船。”叶鸣答道。', '叶鸣', '今天不再发船。'],
    ['“今天不再发船。”', undefined, '今天不再发船。'],
    ['孟河说：“叶鸣，今天不再发船。”', undefined, '叶鸣，今天不再发船。'],
  ] as const)('引号外有明确说话标记才记录说话人 %s', async (scene, holder, evidence) => {
    const book = await seed();
    const text = '叶鸣说今天不再发船';
    const { next } = await save(book, scene, extract({
      facts: [{ text, evidence, holder: '叶鸣', kind: 'claim' }],
    }), [approve('今天不再发船', evidence, 'F0')]);
    const f = next.facts[0]!;
    expect(f.kind).toBe('claim');
    expect(f.holder).toBe(holder);
    expect(f.text).toBe(holder ? text : evidence);
    expect(f.evidence).toBe(scene.slice(f.origin!.start, f.origin!.end));
    if (holder) expect(f.evidence).toContain(holder);
    expect((await Memory.load(book, next)).facts.items).toEqual([]);
  });
});

describe('伏笔从推进到结案再被推翻', () => {
  it('删场后按原问题找主线，不把暂缓要求给碰巧用上旧编号的新问题', () => {
    const state = emptyState();
    const line = '暂不揭晓 H1 ' + open.text;
    state.hooks.push({ ...open, text: '是谁故意点燃了仓库？' });
    expect(threadFocus(state, line, '').held.size).toBe(0);
    state.hooks.push({ ...open, id: 'H4' });
    const focus = threadFocus(state, line, '');
    expect([...focus.held]).toEqual(['H4']);
    expect(focus.priority.map((h) => h.id)).toEqual(['H4']);
    expect(focusTargets(state, line)).toBe('暂不揭晓 H4 ' + open.text);
    expect([...threadFocus(state, '暂不揭晓 H1', '').held]).toEqual(['H1']);
  });

  const who = '监控证实，昨晚投信的人是老金。';
  const why = '他投信是为了逼林晚搬走。';
  const retract = '鉴定证实那段录像是伪造的，投信人的身份仍不清楚。';
  const answer = (part: number, text: string, evidence: string, kind: 'progress' | 'answer' | 'retract' = 'answer') =>
    extract({ hookUpdates: [{ id: 'H1', kind, part, text, evidence }] });

  it('同场的单问和复合问题可共用完全相同的身份取证，动机、他人行动和另一个昨晚不能跟着结案', async () => {
    const book = await seed();
    const state = await book.state();
    state.hooks.push(
      { ...open, id: 'H2', text: '昨晚究竟谁把匿名信投进信箱？' },
      { ...open, id: 'H3', text: '昨晚谁把匿名信写好？' },
      { ...open, id: 'H4', text: '昨晚谁把匿名信投进信箱？', opened: 2 },
    );
    state.nextHookId = 5;
    state.scenes.push({ index: 2, createdAt: 'r2', source: 'imported', chars: 4, summary: '又过一天' });
    await book.commit('又过一天。', state);
    const data = extract({ hookUpdates: state.hooks.map(({ id }) =>
      ({ id, kind: 'answer', part: 1, text: '老金', evidence: who })) });
    const unconfirmed = await save(book, who, data, []);
    expect(unconfirmed.next.hooks.every((h) => !h.events?.length)).toBe(true);
    const { next, llm } = await save(book, who, data, [approve('老金', who)]);
    const prompt = llm.calls.find((c) => c.step === 'verify-story')!.prompt;
    expect(prompt.match(/^H\d+ 是否明确回答/gm)).toHaveLength(3);
    expect(next.hooks.map((h) => h.status)).toEqual(['open', 'resolved', 'open', 'open']);
    expect(next.hooks.map((h) => [...activeAnswers(h).keys()])).toEqual([[1], [1], [], []]);
  });

  it('分两场回答复合悬念，撤销一问保留另一问；撤回、删除、放回都能恢复证据', async () => {
    const book = await seed();
    expect(hookQuestions(open)).toHaveLength(2);
    const identity = await save(book, who, answer(1, '老金', who), [approve('老金', who)]);
    expect(identity.next.hooks[0]!.status).toBe('open');
    expect(focusProgress(open.text, identity.next)[0]!.done).toBeUndefined();
    const motive = await save(book, why, answer(2, '逼林晚搬走', why), [approve('逼林晚搬走', why)]);
    expect(motive.next.hooks[0]).toMatchObject({ status: 'resolved', resolved: 3 });
    const reversal = await save(book, retract, answer(1, '录像是伪造的', retract, 'retract'), [approve('伪造的', retract)]);
    const hook = reversal.next.hooks[0]!;
    expect(reversal.llm.calls[0]!.prompt).toContain('老金');
    expect(hook.status).toBe('open');
    expect(hook.resolved).toBeUndefined();
    expect([...activeAnswers(hook).keys()]).toEqual([2]);
    expect(hook.events?.map((e) => e.origin.scene)).toEqual([2, 3, 4]);
    await book.updateState((s) => removeHook(s, hook));
    await book.undo();
    const after = await book.updateState((s) => putBackHook(s, hook).state);
    expect(after.hooks).toEqual(motive.next.hooks);
    await book.undo();
    expect((await book.state()).hooks).toEqual(identity.next.hooks);
  });

  it('撤销栏复述了旧动机时，仍要独立核对新反证，记录推翻的原因', async () => {
    const book = await seed();
    await save(book, who, answer(1, '老金', who), [approve('老金', who)]);
    await save(book, why, answer(2, '逼林晚搬走', why), [approve('逼林晚搬走', why)]);
    const reason = '老金从未打算让林晚搬家';
    for (const [evidence, old, confirmed] of [
      [why, '逼林晚搬走', true], [reason, '为了买房', true], [reason, '逼林晚搬走', false],
    ] as const) {
      const step = await save(book, evidence, answer(2, old, evidence, 'retract'), confirmed ? [approve(evidence, evidence)] : []);
      expect(step.next.hooks[0]!.status).toBe('resolved');
    }
    const step = await save(book, reason, answer(2, '逼林晚搬走', reason, 'retract'), [approve('从未打算', reason)]);
    const h = step.next.hooks[0]!;
    expect(step.llm.calls.at(-1)?.prompt).toContain('明确推翻原答案“逼林晚搬走”');
    expect([...activeAnswers(h).keys()]).toEqual([1]);
    expect(h.events?.at(-1)).toMatchObject({ kind: 'retract', part: 2, text: reason, evidence: reason });
  });

  it('不能仅凭编号、一个无关回答、否定的答复或不完整核对结案', async () => {
    const book = await seed();
    const a = answer(1, '老金', who);
    const no = { ...approve('老金', who), verdict: 'partial', missing: '只有笔迹' };
    for (const checks of [[], [no], [approve('老张', who)], [approve('老金', who), no]]) {
      const { next } = await save(book, who, a, checks);
      expect(activeAnswers(next.hooks[0]!).size).toBe(0);
    }
    const bad = applyExtract(await book.state(), extract({ resolvedHooks: ['H1'] }), why, 8, 'imported');
    expect(bad.next.hooks[0]!.status).toBe('open');
    expect(bad.rejected[0]!.reason).toContain('只有编号');
  });

  it.each(['同处', '两处', '重复', '排练', '不同回答'])('台词两边的引文可以互补，必须是同一处完整答复 %s', async (caseName) => {
    const book = await seed();
    const state = await book.state();
    state.hooks[0]!.text = '林晚怎样答复调岗的提议？';
    const start = caseName === '排练' ? '林晚对着镜子排练。' : '林晚把调令还给了主任。';
    const answerText = '我拒绝这次调岗';
    const line = '“' + answerText + '。”';
    const end = '她亲口说出了最后的决定。';
    const single = start + line + end;
    const text = caseName === '两处' ? start + line + '主任关上门。' + line + end
      : caseName === '重复' ? single + '主任重复了一遍。' + line : single;
    const llm = fake(extract({
      hookUpdates: [{ id: 'H1', kind: 'answer', part: 1, text: answerText, evidence: line + end }],
    }), { checks: [approve(caseName === '不同回答' ? '同意调岗' : answerText, caseName === '重复' ? line : start + line)] });
    const result = await extractSceneState(book, llm, state, text, 2, 'imported', { authored: [] });
    const h = result.next.hooks[0]!;
    if (caseName === '同处') {
      expect(h.status).toBe('resolved');
      expect(h.events).toMatchObject([{ text: answerText, spoken: true, evidence: single, origin: { start: 0, end: single.length } }]);
    } else expect(h.events).toBeUndefined();
  });

  it('人物解释约定称呼时记为人物答复，不能据此证明谁实际到过那里', async () => {
    const question = '信里约定的“老码头”具体在哪里？';
    const where = '东桥下面的石阶';
    const quote = '向导明确回答：“' + where + '。”';
    const prompt = '“你们说的‘老码头’指的是哪里？”';
    const full = prompt + quote;
    for (const [scene, q] of [
      [full, '逃犯现在躲在哪里？'], [quote, question], ['“‘石桥’指的是哪里？”' + quote, question],
      [full + '其实向导骗了他。', question], ['她在梦里听到有人问。' + full, question],
    ] as const) {
      const source = origin(scene);
      expect(completedAnswer(q, where, locate(source, quote)!, source)).toBe(false);
    }
    const book = await Book.create(await tempDir(), '去码头');
    const s = emptyState();
    s.scenes.push({ index: 1, chars: 8, summary: question, source: 'imported', createdAt: 'r1' });
    s.hooks.push({ ...open, text: question });
    s.nextHookId = 2;
    await book.commit('有人提起老码头。', s);
    const no = await save(book, full, answer(1, where, quote), []);
    expect(no.next.hooks[0]?.status).toBe('open');
    const { next } = await save(book, full, answer(1, where, quote), [approve(where, quote)]);
    expect(next.hooks[0]?.events?.at(-1)).toMatchObject({ kind: 'answer', spoken: true, text: where, evidence: quote });
    expect(next.hooks[0]?.status).toBe('resolved');
    const memory = await Memory.load(book, next);
    expect(memory.closedHooks.items[0]?.line).toContain('人物答复');
    expect(memory.facts.items).toHaveLength(0);
  });

  it('两轮都定位了同一处动作，复核认为证据还不完整时只保留待核原句', async () => {
    const book = await seed();
    const quote = '老金在信箱边摘下了手套';
    const candidate = answer(1, '老金', quote);
    const partial = { ...approve('', quote), verdict: 'partial', missing: '没看到投信动作' };
    const { next } = await save(book, quote + '。', candidate, [partial]);
    const h = next.hooks[0]!;
    expect(h.status).toBe('open');
    expect(activeAnswers(h).size).toBe(0);
    expect(h.events).toMatchObject([{ part: 1, kind: 'progress', text: quote, tentative: true }]);
    expect((await Memory.load(book, next)).hooks.items[0]!.line).toContain('待核线索：' + quote);
    const withAnswer = await save(book, who, answer(1, '老金', who), [approve('老金', who)]);
    expect(activeAnswers(withAnswer.next.hooks[0]!).get(1)!.text).toBe('老金');
    expect((await Memory.load(book, withAnswer.next)).hooks.items[0]!.line).not.toContain('待核线索');
  });

  it('尚未决定、传言、猜测和梦境不能通过部分核对变成确切进展', async () => {
    const book = await seed();
    for (const quote of ['据说是老金投了信', '她猜想昨夜是老金投信', '梦里老金投了信']) {
      const check = { ...approve('', quote), verdict: 'partial', missing: '没有确证' };
      const { next } = await save(book, quote, answer(1, '老金', quote), [check]);
      expect(next.hooks[0]!.events).toBeUndefined();
    }
    for (const unknown of ['仍未查明投信人的身份', '新件何时到、哪天能够恢复生产，谁也说不准', '投信时间仍不清楚', '尚无结论']) {
      const { next } = await save(book, unknown, answer(1, unknown, unknown, 'progress'), [approve(unknown, unknown)]);
      expect(next.hooks[0]!.events).toBeUndefined();
    }
    const changed = '录像已经修复，投信时间仍不清楚';
    const { next } = await save(book, changed, answer(1, changed, changed, 'progress'), [approve(changed, changed)]);
    expect(next.hooks[0]!.events?.[0]?.kind).toBe('progress');
  });

  it.each([
    ['老金拾起了门口的匿名信。', 'world', false, true],
    ['老金拾起了门口的匿名信。', 'world', true, false],
    ['老金拾起了门口的匿名信。', '无事实', false, false],
    ['老金拾起了门口的匿名信。', 'claim', false, false],
    ['老金拾起了门口的雨伞。', 'world', false, false],
    ['老金梦见自己拾起了匿名信。', 'world', false, false],
  ] as const)('复核否决答案后，只有已收录的同一件事能附为待核原句 %s %s 删过=%s', async (line, kind, removed, cited) => {
    const book = await seed();
    const state = await book.state();
    const facts = kind === '无事实' ? [] : [{ kind, text: line.slice(0, -1), evidence: line }];
    if (removed) state.removed = { facts: facts.map((f) => ({ ...f, scene: 2 })), hooks: [] };
    const update = { id: 'H1', part: 1, kind: 'answer' as const, text: '老金', evidence: line };
    const llm = fake(extract({ facts, hookUpdates: [update] }), {
      checks: [{ ...approve('', line), verdict: 'false', missing: '拾到信并不能证明投信人' }],
    });
    const { next, rejected } = await extractSceneState(book, llm, state, line, 2, 'imported', { authored: [] });
    expect(rejected.some((r) => r.kind === '悬念变化')).toBe(true);
    const h = next.hooks[0]!;
    expect(h.status).toBe('open');
    expect(activeAnswers(h).size).toBe(0);
    if (cited) {
      expect(h.events).toMatchObject([{ text: line, tentative: true, kind: 'progress', origin: next.facts[0]!.origin }]);
    } else expect(h.events).toBeUndefined();
  });

  it('进展不能结案；作者指定的线索先出现，久未推进的其他线索轮换', async () => {
    const book = await seed();
    const proof = '录像只拍到了戴手套的左手。';
    const { next } = await save(book, proof, answer(1, '戴手套的左手', proof, 'progress'), [approve('戴手套的左手', proof)]);
    expect(next.hooks[0]!.events?.[0]!.kind).toBe('progress');
    expect(next.hooks[0]!.status).toBe('open');
    const s: State = { ...next, hooks: Array.from({ length: 15 }, (_, i) => ({ ...open, id: 'H' + (i + 1), text: '线索' + i })) };
    s.scenes.at(-1)!.index = 50;
    const focused = threadFocus(s, '推进 H5', '');
    expect(focused.priority.map((x) => x.id)).toEqual(['H5']);
    expect(focused.older).toHaveLength(2);
  });

  it('即使规划从不采纳建议，新线索不断出现，30 条旧悬念也能在 15 轮内都获得机会', () => {
    const s = emptyState();
    for (let index = 1; index <= 6; index++) {
      s.scenes.push({ index, source: 'imported', summary: '', chars: 1, createdAt: String(index) });
    }
    s.hooks = Array.from({ length: 30 }, (_, i) => ({ ...open, id: 'H' + (i + 1), text: '旧问题' + i }));
    const initial = s.hooks.map((h) => h.id);
    const shown: string[] = [];
    for (let index = 7; index <= 21; index++) {
      const ids = threadFocus(s, '', '').older.map((h) => h.id);
      shown.push(...ids);
      s.scenes.push({ index, source: 'generated', summary: '', chars: 1, createdAt: String(index), suggestedHooks: ids });
      s.hooks.push({ ...open, id: 'H' + (s.hooks.length + 1), text: '新问题' + index, opened: index });
    }
    expect(shown).toEqual(initial);
    expect(threadFocus(s, '推进主线 H1 旧问题0', '').priority.map((h) => h.id)).toEqual(['H1']);
  });

  it('删场后轮换建议跟着旧问题改号，删除的主线不会误算成下一条的计划', async () => {
    const book = await seed();
    const evidence = '柜子背后发现一只蓝色手套';
    const clue = { text: '谁把蓝色手套藏在柜子背后？', evidence };
    const second = extract({ newHooks: [clue] });
    const { next } = await save(book, evidence, second, []);
    expect(next.hooks.at(-1)?.id).toBe('H2');
    next.scenes.push({ index: 3, createdAt: 'r3', source: 'generated', chars: 3, summary: '天黑了',
      suggestedHooks: ['H2'], plannedHooks: ['H1'] });
    await book.commit('天黑了。', next);
    await removeScene(book, async () => fake(second, extract()), { index: 1, revision: '旧书' }, { index: 3, revision: 'r3' });
    const saved = await book.state();
    expect(saved.hooks[0]).toMatchObject({ id: 'H1', text: clue.text });
    expect(saved.scenes.at(-1)?.suggestedHooks).toEqual(['H1']);
    expect(saved.scenes.at(-1)?.plannedHooks).toBeUndefined();
  });

  it('成稿因果只保留经过核对的两处原文，改动、删场后重新定位', async () => {
    const book = await seed();
    const cause = '林晚把唯一的信封交给了警方';
    const effect = '因此她手里没有了原件';
    const text = '🧷  ' + cause + '。\r\n' + effect + '。';
    const change = extract({ changes: [{ cause, effect }], facts: [{ text: cause, evidence: cause }] });
    await keepText(book, fake(change, { checks: [approve(cause, effect, 'C0')] }), text);
    const s = await book.state();
    expect(s.scenes[1]!.changes?.[0]!.effectAt.start).toBe(text.indexOf(effect));
    const first = text.split('\r')[0]!;
    const replacement = '窗外起风了。' + first;
    const make = async () => fake(change, { checks: [approve(cause, effect, 'C0')] });
    const target = { index: 2, revision: sceneRevision(s.scenes[1]!) };
    await editParagraph(book, make, target, { start: 0, end: first.length, original: first, replacement });
    const edited = await book.state();
    const anchor = edited.facts[0]!.origin!;
    expect(anchor.revision).toBe(sceneRevision(edited.scenes[1]!));
    expect((await book.sceneText(2)).slice(anchor.start, anchor.end)).toBe(cause);
    await removeScene(book, make, { index: 1, revision: '旧书' }, { index: 2, revision: anchor.revision });
    const moved = await book.state();
    expect(moved.scenes[0]!.changes![0]!.effectAt).toMatchObject({ scene: 1, revision: moved.scenes[0]!.revision });
  });
});

describe('证据的关联范围', () => {
  it('同一反证能撤销答案并记下否定结论，即使旧卡省略了动作的修饰词', async () => {
    const book = await seed();
    const a = '昨晚亲手把匿名信投进信箱的人是老金。';
    const characters = [{ name: '老金', status: '', traits: '', aliases: [] }];
    const identity = '老金是投匿名信的人';
    await save(book, a, extract({
      characters, facts: [{ kind: 'world', text: identity, evidence: a }],
      hookUpdates: [{ part: 1, id: 'H1', kind: 'answer', text: '老金', evidence: a }],
    }), [approve('老金', a), approve(identity, a, 'F0')]);
    const denial = '不可能亲手投信';
    const proof = '老金昨晚身在国外，' + denial;
    const scene = '技术组发现录像造假。' + proof + '。';
    const result = await save(book, scene, extract({
      facts: [{ kind: 'world', text: '老金' + denial, evidence: denial, replaces: 'F0' }],
      hookUpdates: [{ part: 1, id: 'H1', kind: 'retract', text: denial, evidence: proof }],
    }), [approve(denial, proof), approve(proof, scene, 'F0')]);
    expect(result.next.facts[0]!.until).toMatchObject({ scene: 3, reason: 'retracted', evidence: proof });
    const current = result.next.facts.filter(currentWorld);
    expect(current).toHaveLength(1);
    expect(current[0]).toMatchObject({ text: '老金' + denial, evidence: proof, origin: { scene: 3, start: scene.indexOf(proof) } });
    expect(result.next.hooks[0]?.status).toBe('open');
  });

  it.each([
    ['林晚和周叙都在外地，', true],
    ['林晚的朋友还在外地，', true],
    ['周叙说起林晚，', true],
    ['林晚还在外地。', true],
    ['林晚还在外地，', false],
  ])('只有独立核对给出唯一明确的姓名时才能补回否定分句的主语 %s', async (before, full) => {
    const book = await seed();
    const characters = ['林晚', '周叙'].map((name) => ({ name, status: '', traits: '', aliases: [] }));
    await save(book, '林晚和周叙在门口停下。', extract({ characters }), []);
    const evidence = '不可能亲手投信';
    const { next } = await save(book, before + evidence + '。', extract({
      facts: [{ kind: 'world', text: '林晚' + evidence, evidence }],
    }), [approve(evidence, (full ? before : '') + evidence, 'F0')]);
    expect(next.facts.filter(currentWorld)).toHaveLength(0);
  });

  it('同段中的搬家不会清空另一人的状态，保留表情符号与回车换行的准确位置', () => {
    const old = '林晚住在紫荆街。';
    const unrelated = '周叙伤了左臂。';
    const text = '🚲\r\n' + old + '\r\n' + unrelated;
    const proof = locate(origin(text), old + '\r\n' + unrelated)!;
    const scoped = claimProof(proof, unrelated);
    expect(scoped.evidence).toBe(unrelated);
    expect(text.slice(scoped.origin.start, scoped.origin.end)).toBe(unrelated);
    const state = emptyState();
    state.characters = [['林晚', old], ['周叙', unrelated]].map(([name, status]) => ({
      name: name!, traits: '', status: status!, statusProof: proof, firstScene: 1, lastScene: 1,
    }));
    const moved = '林晚搬到团结路。';
    const after = locate({ ...origin(moved), index: 2, revision: 'r2' }, moved)!;
    expect(supersede({ scene: 1, text: old, ...proof }, { scene: 2, text: moved, ...after }, state)).toBe(true);
    expect(state.characters.map((c) => c.status)).toEqual(['', unrelated]);
    expect(state.priorDescriptions?.map((c) => c.value)).toEqual([old]);
  });

  it('答案在引文里出现两次，或下一句靠代词承接时，不能只截第一句', () => {
    for (const text of ['面罩下面是老金。老金亲手投了信。', '面罩下面是老金。他亲手投了信。', '面罩下面是老金。于是他投了信。']) {
      const whole = locate(origin(text), text)!;
      expect(claimProof(whole, '老金')).toEqual(whole);
    }
  });

  it.each(['暴雨冲垮了公路桥。', '暴雨冲垮公路桥'])('一段引文有两件独立的事，推翻投信人不能撤销“%s”', async (bridge) => {
    const book = await seed();
    const a = '完整录像拍到了投信人老金。';
    const b = '所以警方传唤了老金。';
    const c = '暴雨冲垮了公路桥。';
    const d = '所以林晚被困在了对岸。';
    const whole = a + c;
    const former = await save(book, whole + d + b, extract({
      hookUpdates: [{ part: 1, id: 'H1', kind: 'answer', text: '老金', evidence: whole }],
      facts: [{ text: a, evidence: whole }, { text: bridge, evidence: whole }],
      changes: [{ cause: a, effect: b }, { cause: c, effect: d }],
    }), [approve('老金', whole), approve(a, whole, 'F0'), approve(bridge, whole, 'F1'),
      approve(a, a + c + d + b, 'C0'), approve(c, c + d, 'C1')]);
    expect(former.next.facts).toHaveLength(2);
    expect(former.next.scenes.at(-1)!.changes).toHaveLength(2);
    expect(activeAnswers(former.next.hooks[0]!).get(1)?.evidence).toBe(whole);
    const correction = '警方证实投信录像是伪造的，老金不可能亲手投信。';
    const changed = await save(book, correction, extract({
      hookUpdates: [{ part: 1, id: 'H1', kind: 'retract', text: '不可能亲手投信', evidence: correction }],
    }), [approve('不可能亲手投信', correction)]);
    const now = await Memory.load(book, changed.next);
    expect(changed.next.facts.filter(currentWorld).map((i) => i.text)).toEqual([bridge]);
    expect(now.facts.items.map((i) => i.key)).toEqual(['F1']);
    expect([...storyCorrections(changed.next).withdrawn.keys()]).toEqual(['C2-0']);
    expect(now.outcomes.items.map((i) => i.key)).toEqual(['C2-1']);
  });

  it('结构化复核给每个编号留一个位置，防止反复生成最后一项直到截断', async () => {
    const book = await seed();
    const text = '暴雨冲毁了唯一的木桥，救援队只好绕道北岸。';
    const llm = fake(extract({
      facts: [{ text: '木桥已毁', kind: 'world', evidence: '暴雨冲毁了唯一的木桥' }],
      changes: [{ cause: '暴雨冲毁了唯一的木桥', effect: '救援队只好绕道北岸' }],
    }), { checks: [] });
    const call = llm.call.bind(llm);
    let schema;
    llm.call = async (req) => {
      if (req.step === 'verify-story') schema = req.json?.schema;
      return call(req);
    };
    await extractSceneState(book, llm, await book.state(), text, 2, 'imported', { authored: [] });
    expect(schema).toMatchObject({ properties: {
      checks: { maxItems: 2, items: { properties: { key: { enum: ['F0', 'C0'] } } } },
      duplicates: { maxItems: 1 },
    } });
  });

  it.each([false, true])('核对重复输出整批结论时只读一次，局部冲突只拒绝对应那项 %s', async (conflict) => {
    const a = '监控拍到老金把匿名信投进了信箱。';
    const b = '老金的雨伞挂在门口。';
    const answer = approve('老金', a);
    const fact = approve('老金的雨伞', b, 'F0');
    const other = conflict ? { ...answer, verdict: 'uncertain', missing: '看不清是谁' } : { ...answer };
    const { next } = await save(await seed(), a + b, extract({
      hookUpdates: [{ id: 'H1', part: 1, kind: 'answer', text: '老金', evidence: a }],
      facts: [{ text: '老金的雨伞在门口', kind: 'world', evidence: b }],
    }), [answer, fact, other, { ...fact }, answer]);
    expect(next.hooks[0]!.events?.length ?? 0).toBe(conflict ? 0 : 1);
    expect(next.facts).toHaveLength(1);
  });

  it('悬念答案和核对引文略去换行时，按原稿还原逐字摘录', async () => {
    const line = '录像拍到投信人是老金，\r\n  邮局的夜班门卫。';
    const evidence = line.replace(/\s/gu, '');
    const text = '老金，邮局的夜班门卫';
    const { next } = await save(await seed(), line, extract({
      hookUpdates: [{ part: 1, id: 'H1', kind: 'answer', text, evidence }],
    }), [approve('老金', evidence)]);
    const answer = activeAnswers(next.hooks[0]!).get(1);
    expect(answer?.text).toBe('老金，\r\n  邮局的夜班门卫');
    expect(answer?.evidence).toBe(line);
  });

  it('复核把问题正文抄进编号时忽略这一项，同一批其他正确编号照常处理', async () => {
    const book = await seed();
    const a = '林晚交出了唯一的合同原件';
    const b = '法院因此驳回了申请';
    const { next, rejected } = await save(book, a + '。' + b + '。', extract({
      facts: [{ kind: 'world', text: '林晚交出合同原件', evidence: a }],
      changes: [{ cause: a, effect: b }],
    }), [approve(a, a, 'F0 world'), approve(a, a + '。' + b, 'C0 “' + b + '”确已发生吗？'), approve(a, b, 'C0')]);
    expect(next.facts).toEqual([]);
    expect(rejected.some((r) => r.kind === '事实')).toBe(true);
    expect(next.scenes.at(-1)!.changes).toHaveLength(1);
  });

  it('同一段原文支撑的旧事实和推论随答案失效，其他场景的旧事保留', async () => {
    const book = await seed();
    const a = '完整录像拍到了投信人老金。';
    const b = '所以警方传唤了老金。';
    const c = '老金昨晚在国外，不可能亲手投信。';
    const former = await save(book, a + b, extract({
      hookUpdates: [{ part: 1, id: 'H1', kind: 'answer', text: '老金', evidence: a }],
      facts: [{ text: a, evidence: a }, { text: b, evidence: b }], changes: [{ cause: a, effect: b }],
    }), [approve('老金', a), approve(a, a + b, 'C0')]);
    expect(former.next.facts).toHaveLength(2);
    const changed = await save(book, c, extract({
      hookUpdates: [{ part: 1, id: 'H1', kind: 'retract', text: '不可能亲手投信', evidence: c }],
    }), [approve('不可能亲手投信', c)]);
    const now = await Memory.load(book, changed.next);
    expect(now.facts.items.map((i) => i.key)).toEqual(['F1']);
    expect(now.outcomes.items).toHaveLength(0);
    expect(storyCorrections(changed.next).withdrawn.get('C2-0')?.evidence).toBe(c);
    const noCard = { ...changed.next, facts: [] };
    const oldQuote = async (s: State) => (await Memory.load(book, s, { passages: true })).passages.items.find((p) => p.key === 'P2-1')!;
    expect((await oldQuote(noCard)).line).toContain('第3场被推翻');
    expect((await oldQuote(former.next)).line).not.toContain('被推翻');
    const hidden = removeHook(changed.next, changed.next.hooks[0]!);
    expect((await oldQuote(hidden)).line).toContain('第3场被推翻');
    expect((await Memory.load(book, hidden)).outcomes.items).toHaveLength(0);
    const midway = { ...former.next, removed: hidden.removed };
    expect(storyCorrections(midway).withdrawn.size).toBe(0);
    expect(storyCorrections(midway).expired.size).toBe(0);
    const replaced = structuredClone(hidden);
    replaced.scenes[2]!.revision = '另一版';
    expect(storyCorrections(replaced).withdrawn.size).toBe(0);
    expect(now.summaries.items.at(-2)!.line).toContain('第3场改变');
    expect(changed.next.facts[0]!.until?.scene).toBe(3);
    await book.undo();
    expect((await book.state()).facts).toEqual(former.next.facts);
  });

  it('原样收下长稿时，下一场能用上尚未提交的前一场证据，保留 CRLF 和缩进', async () => {
    const book = await Book.create(await tempDir(), '渡口', { importChunk: 500 });
    await book.setControlDoc('genre', '写实。');
    const cause = '唯一的渡口已经停航';
    const effect = '因此最后一车货只好绕道';
    const first = '🧷  ' + '水面静得出奇。'.repeat(62) + cause + '。\r\n';
    const second = '  ' + effect + '。' + '山路曲折。'.repeat(38) + '\r\n';
    const llm = fake(
      extract({ facts: [{ text: cause, evidence: cause }] }),
      extract({ changes: [{ cause: 'F0', effect }] }),
      { checks: [approve(cause, effect, 'C0')] },
    );
    await keepText(book, llm, first + second);
    const { scenes } = await book.state();
    expect(scenes).toHaveLength(2);
    expect(scenes[1]!.changes?.[0]).toMatchObject({
      cause, effect,
      causeAt: { scene: 1, start: first.indexOf(cause), revision: sceneRevision(scenes[0]!) },
      effectAt: { scene: 2, start: second.indexOf(effect), revision: sceneRevision(scenes[1]!) },
    });
    expect((await book.sceneText(1)) + await book.sceneText(2)).toBe(first + second);
    await book.undo();
    expect((await book.state()).scenes).toHaveLength(1);
    expect(await book.sceneText(1)).toBe(first);
  });

  it('跨场因果的两端各指向自己的修订，不能伪造前因或把另一个场次的编号拿来用', async () => {
    const book = await seed();
    const a = '林晚把原件交给了警方';
    const b = '于是她失去了唯一的证据';
    const c = '因为拿不出原件，法院驳回了申请';
    const d = '楼下的夜班车已经开走';
    const prior = await save(book, a + '。' + b + '。', extract({ changes: [{ cause: a, effect: b }] }),
      [approve(a, b, 'C0')]);
    const result = await save(book, c + '。' + d + '。', extract({
      changes: [{ cause: 'C2-0', effect: c }, { cause: 'C8-4', effect: d }, { cause: c, effect: d }],
    }), [approve(b, c, 'C0'), approve('夜班车', d, 'C1'), approve('驳回', c, 'C2')]);
    expect(result.llm.calls[0]!.prompt).toContain('C2-0');
    const links = result.next.scenes.at(-1)!.changes!;
    expect(links).toHaveLength(1);
    expect(links[0]!.causeAt).toEqual(prior.next.scenes.at(-1)!.changes![0]!.effectAt);
    expect(links[0]!.effectAt.scene).toBe(3);
    expect(result.rejected.filter((r) => r.kind === '因果')).toHaveLength(2);
  });

  it('前场末句可以紧接本场开头。中间隔了别的事件时必须明确指向前因', async () => {
    const book = await seed();
    const prior = '林晚的渡船因此停航了';
    await save(book, prior + '。', extract({
      facts: [{ text: prior, evidence: prior }], characters: [{ name: '林晚', traits: '', status: '', aliases: [] }],
    }), []);
    const read = async (effect: string, prefix = '') => {
      const link = extract({ changes: [{ cause: 'F0', effect }] });
      const llm = fake(link, { checks: [approve(prior, effect, 'C0')] });
      const state = await book.state();
      const { next } = await extractSceneState(book, llm, state, prefix + effect, state.scenes.length + 1, 'imported', null);
      return { llm, changes: next.scenes.at(-1)!.changes };
    };
    const direct = await read('林晚因此只好改乘火车');
    expect(direct.changes?.[0]?.cause).toBe(prior);
    expect(direct.llm.calls[1]!.prompt).toContain('末句和本场开头紧接');
    const interrupted = await read('林晚因此只好改乘火车', '公路已经关闭。');
    expect(interrupted.changes).toBeUndefined();
    await save(book, '村子里停了电。', extract(), []);
    expect((await read('林晚因此只好点起蜡烛')).changes).toBeUndefined();
    const distant = await read('因为渡船停航，林晚只好改乘火车');
    expect(distant.changes?.[0]?.cause).toBe(prior);
    expect(distant.llm.calls[1]!.prompt).toContain('中间另有情节');
  });

  it('两问分开核对，上一句点名、下一句代词作主语时保留完整证据', async () => {
    const book = await seed();
    const a = '老金的脸清晰可辨。';
    const b = '他亲手把那封匿名信投进了林晚的信箱。';
    const proof = a + b;
    const row = await save(book, proof, extract({
      hookUpdates: [{ id: 'H1', kind: 'answer', part: 1, text: '老金', evidence: proof }],
    }), [approve('老金', b)]);
    expect(row.next.hooks[0]!.events?.[0]!.evidence).toBe(proof);
    expect(row.next.hooks[0]!.status).toBe('open');
    expect(row.llm.calls.at(-1)!.prompt).not.toContain('又为什么这么做');
  });

  it.each([
    ['昨晚，老金站在信箱前。', '老金', '动作', true],
    ['昨晚，老金站在信箱前。', '老金', '姓名', false],
    ['昨晚，老金站在信箱前。', '大金', '动作', false],
    ['老金和大金站在信箱前。', '老金', '动作', false],
    ['大金站在信箱前。', '老金', '动作', false],
    ['老金站在信箱前。\n', '老金', '动作', false],
    ['林晚梦见老金到了门口。', '老金', '动作', false],
  ] as const)('只摘代词时，唯一的前句主语、独立答案和动作必须一致 %s %s %s', async (prefix, answer, review, ok) => {
    const book = await seed();
    const action = '他亲手把匿名信投进了信箱。';
    const text = prefix + action;
    const row = await save(book, text, extract({
      characters: ['老金', '大金', '林晚'].map((name) => ({ name, traits: '', status: '', aliases: [] })),
      hookUpdates: [{ id: 'H1', kind: 'answer', part: 1, text: '老金', evidence: action }],
    }), [approve(answer, review === '动作' ? action : prefix)]);
    const event = activeAnswers(row.next.hooks[0]!).get(1);
    if (ok) {
      expect(event).toMatchObject({ text: '老金', evidence: text, origin: { start: 0, end: text.length } });
    } else expect(event).toBeUndefined();
    expect(row.next.hooks[0]!.status).toBe('open');
  });

  it('号称推进但只有提问，核对没有通过时不更新进度', async () => {
    const book = await seed();
    const a = '匿名信到底是谁投的？';
    const { next } = await save(book, a, extract({
      hookUpdates: [{ id: 'H1', kind: 'progress', part: 1, text: '匿名信', evidence: a }],
    }), []);
    expect(next.hooks[0]!.events).toBeUndefined();
  });

  it('新旧资料兼容，数字与引文明显冲突的旧记录不继续进入现实，带引号的物品标记仍可检索', async () => {
    const book = await seed();
    const state = await book.state();
    state.facts.push({ scene: 1, text: '送货时间是上个月十七号', evidence: '时间是上个月十五号' },
      { scene: 1, text: '钥匙刻有字母“X”', evidence: '钥匙柄上刻有字母“X”。' });
    const mem = await Memory.load(book, state);
    expect(mem.facts.items.map((i) => i.key)).toEqual(['F1']);
    expect(mem.perspectives.items[0]!.line).toContain('未证实');
    expect(state.facts[0]!.kind).toBeUndefined();
  });

  it('港口和救援船、停产原因和复产日期分开追踪', () => {
    for (const text of ['失联的逃生舱最终由哪艘船救回，送到哪个港口？', '窑厂停产的真正原因是什么，哪一天恢复了生产？']) {
      expect(hookQuestions({ ...open, text })).toHaveLength(2);
    }
  });

  it.each([
    ['工厂哪天恢复生产？', '维修队当天来了12人。', '12人', false],
    ['工厂哪天恢复生产？', '十月初三工厂恢复生产。', '十月初三', true],
    ['工厂哪天恢复生产？', '工厂于２０２５年５月３日恢复生产。', '２０２５年５月３日', true],
    ['他何时离开？', '他在凌晨离开了大门。', '凌晨', true],
    ['谁拿走了扳手？', '工头昨晚并没有拿走扳手。', '工头', false],
    ['谁拿走了扳手？', '工头站在门口。他从未拿走扳手。', '工头', false],
    ['谁拿走了扳手？', '工头从来没有亲手拿走扳手。', '工头', false],
    ['谁拿走了扳手？', '工头并未亲手拿走扳手。', '工头', false],
    ['谁没有拿走扳手？', '工头没有拿走扳手。', '工头', true],
    ['谁拿走了扳手？', '工头只打算拿走扳手。', '工头', false],
    ['谁打算拿走扳手？', '工头只打算拿走扳手。', '工头', true],
    ['谁拿走了扳手？', '工头没有等人，直接拿走了扳手。', '工头', true],
    ['谁拿走了扳手？', '工头拿走了扳手，却没碰螺丝刀。', '工头', true],
    ['谁拿走了扳手？', '如果工头拿走了扳手，机器就不能开了。', '工头', false],
    ['谁拿走了扳手？', '工头可能拿走了扳手。', '工头', false],
    ['谁拿走了扳手？', '工头拿走了扳手。', '工头', true],
    ['最终名次是多少？', '校队暂列第二，下周才决赛。', '第二', false],
    ['坐标指向何处？', '纸条上并没有新的坐标。', '没有新的坐标', false],
  ] as const)('核对结案用词 %s %s', (question, line, answer, ok) => {
    const src = origin(line);
    expect(completedAnswer(question, answer, locate(src, line)!, src)).toBe(ok);
  });
});

describe('别名和没有说全的证据', () => {
  const people = ['林晚', '周叙'].map((name) => ({ name, traits: '', status: '', aliases: [] }));
  it('明确的地名故事可以从新名字找回旧名字，再改名仍沿用原身份', async () => {
    const book = await seed();
    const a = '北堤也叫旧码头。';
    const b = '旧码头改名为青石湾。';
    const link = (name: string, alias: string, evidence: string) => ({ type: 'place' as const, name, alias, evidence });
    const raw = extract({
      entityLinks: [link('北堤', '旧码头', a), link('旧码头', '青石湾', b)],
      facts: [{ text: '北堤藏着一箱信', evidence: '北堤藏着一箱信' }],
    });
    const { next } = await save(book, '北堤藏着一箱信。' + a + b, raw, []);
    expect(next.entityLinks?.map((x) => x.id)).toEqual(['place:北堤', 'place:北堤']);
    const mem = await Memory.load(book, next);
    expect(mem.query([{ text: '青石湾', weight: 1 }]).has('北堤')).toBe(true);
    const falseClaim = extract({ entityLinks: [link('北堤', '南街', '北堤在南街的对面')] });
    const bad = await save(book, '北堤在南街的对面。', falseClaim, []);
    expect(bad.next.entityLinks).toEqual(next.entityLinks);
    await book.undo();
    await book.undo();
    expect((await book.state()).entityLinks).toBeUndefined();
  });

  it('代词只有一个明确的前句主体才补引文，两个人在一起不猜', async () => {
    const raw = '她听清了口令。';
    const claim = extract({ characters: people, facts: [{ text: '林晚知道口令', kind: 'knows', holder: '林晚', evidence: raw }] });
    for (const [before, count] of [['林晚推开门。', 1], ['林晚和周叙推开门。', 0]] as const) {
      const result = await save(await seed(), before + raw, claim, [approve('听清', raw, 'F0')]);
      expect(result.next.facts.length).toBe(count);
      if (count) expect(result.next.facts[0]!.evidence).toBe(before + raw);
    }
  });

  it('两人同行时，截短或补全“他捡到戒指”都不足以确定归属，复核同意也不能入库', () => {
    const state = emptyState();
    state.characters = ['老金', '周叙'].map((name) => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 }));
    const action = '他捡到一枚铜戒指';
    for (const [before, owner, ok] of [
      ['周叙和老金走到河边。', '周叙', false], ['周叙和老金走到河边。', '老金', false],
      ['周叙独自走到河边。', '老金', false], ['周叙独自走到河边。', '周叙', true],
      ['周叙独自走到河边。\n', '周叙', false],
    ] as const) {
      for (const evidence of [action, before + action]) {
        const fact = checkFact(state, origin(before + action), { text: owner + action.slice(1), kind: 'world', evidence }, [], true);
        if (ok) expect(fact).toMatchObject({ kind: 'world', evidence: before + action });
        else if (evidence === action) expect(fact).toMatchObject({ kind: 'uncertain', text: action, evidence: action });
        else expect(fact).toBeUndefined();
      }
    }
  });

  it('未证实的代词线索不进事实区，不准替代旧记录，也不能让被拒的主语借摘要回来', async () => {
    const book = await seed();
    const evidence = '她读到档案号4027';
    const text = '林晚读到档案号4027';
    const raw = '林晚推开了门。\n' + evidence + '。';
    const proposal = { text, evidence };
    const data = extract({ characters: people, facts: [proposal], summary: text });
    const { next } = await save(book, raw, data, []);
    const memory = await Memory.load(book, next);
    expect(next.facts).toHaveLength(1);
    expect(next.facts[0]).toMatchObject({ text: evidence, evidence, kind: 'uncertain' });
    expect(next.scenes.at(-1)?.summary).not.toContain(text);
    expect(memory.facts.items).toHaveLength(0);
    expect(memory.perspectives.items[0]?.line).toContain('未证实：' + evidence);
    expect(checkFact(next, origin(raw), { ...proposal, replaces: 'F0' }, [], true)).toBeUndefined();
    expect(checkFact(next, origin(raw), { ...proposal, text: '林晚销毁档案号4027' }, [], true)).toBeUndefined();
  });

  it('连续的同一代词、承接上句的结果和点明身份的前句可以一起定位', () => {
    const state = emptyState();
    state.characters = ['老金', '林晚'].map((name) => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 }));
    for (const [before, evidence, text, holder] of [
      ['把信送到林晚手里的人是老金。', '他这么做是为了逼林晚搬走', '老金的目的是逼林晚搬走', ''],
      ['林晚交出唯一的原件。', '因此她手里再没有可以交给法院的凭证', '林晚手里没有凭证', ''],
      ['林晚躲在墙后。她拿出手机，', '她也听清了口令', '林晚知道口令', '林晚'],
    ] as const) {
      const fact = checkFact(state, origin(before + evidence), { text, kind: holder ? 'knows' : 'world', holder, evidence }, [], true);
      expect(fact?.evidence).toBe(before + evidence);
      expect(fact?.origin).toMatchObject({ start: 0, end: before.length + evidence.length });
    }
  });

  it('不拿同一人名把两件事串成一次更正', async () => {
    const book = await seed();
    const a = '林晚手里有信封';
    const b = '林晚丢了钥匙';
    await save(book, a, extract({ characters: people, facts: [{ text: a, evidence: a }] }), []);
    const { next, rejected } = await save(book, b, extract({ facts: [{ kind: 'world', text: b, evidence: b, replaces: 'F0' }] }),
      [approve('丢了钥匙', b, 'F0')]);
    expect(next.facts[0]!.until).toBeUndefined();
    expect(rejected.some((r) => r.kind === '变更')).toBe(true);
  });

  it('“信以为真”要带回相信的具体内容，同一段中没有提到的细节不能补造', () => {
    const state = emptyState();
    state.characters = ['林晚', '周叙'].map((name) => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 }));
    const evidence = '林晚却信以为真';
    const f = { text: '林晚相信匿名信是周叙投的', evidence, kind: 'belief' as const, holder: '林晚' };
    const speech = '“是我投的匿名信。”周叙对林晚说了谎。';
    for (const before of ['', '周叙说自己去了码头。', speech + '\n']) {
      expect(checkFact(state, origin(before + evidence), f, [], true)).toBeUndefined();
    }
    const full = speech + evidence;
    expect(checkFact(state, origin(full), f, [], true)).toMatchObject({ kind: 'belief', evidence: full });
    expect(checkFact(state, origin(full), { ...f, text: '林晚相信钥匙在周叙手上' }, [], true)).toBeUndefined();
  });

  it('不能把顾宁尚未得知的事情换成另一件，允许在同一段补齐指代依据', () => {
    const state = emptyState();
    const evidence = '只有顾宁尚未得知';
    const text = '顾宁的亲生父亲就是林嵩。鉴定结果指向同一个人，' + evidence;
    const f = { kind: 'unaware' as const, holder: '顾宁', text: '顾宁尚未得知生父是林嵩', evidence };
    expect(checkFact(state, origin(text), f, [], true)?.evidence).toBe(text);
    expect(checkFact(state, origin(text), { ...f, text: '顾宁尚未得知铜戒指的位置' }, [], true)).toBeUndefined();
  });

  it('航道、轨道后的逗号不表示有人讲话，保留真正的转述', () => {
    for (const [evidence, kind] of [['风暴封住所有航道', 'world'], ['积雪盖住轨道', 'world'], ['船长低声说道', 'claim']] as const) {
      const fact = checkFact(emptyState(), origin(evidence + '，巡航船正在返回。'), {
        text: evidence, evidence, kind: 'world',
      }, []);
      expect(fact?.kind).toBe(kind);
    }
  });

  it('两个人在同一句里各做了一件事，不能交换动作，不能拿否定的人名交差', async () => {
    const book = await seed();
    const scene = '林晚收起信封，周叙打开雨伞。';
    const proof = '亲手投信的人并不是老金。';
    const { next } = await save(book, scene + proof, extract({
      characters: people, facts: [{ text: '林晚打开雨伞', evidence: scene }],
      hookUpdates: [{ id: 'H1', part: 1, kind: 'answer', text: '老金', evidence: proof }],
    }), [approve('老金', proof)]);
    expect(next.facts).toHaveLength(0);
    expect(next.hooks[0]!.events).toBeUndefined();
  });

  it.each([
    ['老金站在门口。周叙把匿名信投进了信箱。', false],
    ['老金站在门口。他并未把匿名信投进信箱。', false],
    ['老金站在门口。他把匿名信投进了信箱。', true],
  ] as const)('即便核对也给错了姓名，仍要检查实际做这件事的人 %s', async (line, ok) => {
    const { next } = await save(await seed(), line, extract({
      characters: ['老金', '周叙'].map((name) => ({ name, traits: '', status: '', aliases: [] })),
      hookUpdates: [{ id: 'H1', part: 1, kind: 'answer', text: '老金', evidence: line }],
    }), [approve('老金', line)]);
    expect(activeAnswers(next.hooks[0]!).has(1)).toBe(ok);
  });
});

describe('人物和原文变化后的证据', () => {
  it('逗号后省略主语时保留上文姓名，不能拿另一人的动作借给她', async () => {
    const book = await seed();
    const before = '林晚此刻正在外地，';
    const line = '对投信人的身份毫不知情';
    const characters = ['林晚', '周叙'].map((name) => ({ name, traits: '', status: '', aliases: [] }));
    const { next } = await save(book, before + line + '。', extract({ characters, facts: [
      { holder: '林晚', kind: 'unaware', text: '林晚' + line, evidence: line },
    ] }), [approve('毫不知情', before + line, 'F0')]);
    expect(next.facts[0]).toMatchObject({ holder: '林晚', kind: 'unaware', evidence: before + line });
  });

  it('两人在一起也分别记录听见、没听见的人，复核同意也不能交换', async () => {
    const evidence = '林晚没听清口令，周叙听清了口令。';
    const facts = (['林晚', '周叙'] as const).flatMap((holder) => [
      { kind: 'knows' as const, holder, text: holder + '知道口令', evidence },
      { kind: 'unaware' as const, holder, text: holder + '不知道口令', evidence },
    ]);
    const characters = ['林晚', '周叙'].map((name) => ({ name, traits: '', status: '', aliases: [] }));
    const { next } = await save(await seed(), evidence, extract({ characters, facts }),
      facts.map((f, i) => approve(f.holder, evidence, 'F' + i)));
    expect(next.facts.map((f) => f.text)).toEqual(['林晚不知道口令', '周叙知道口令']);
  });

  it('旧页面不标分类时同名记录不能误删，新页面能精确选旧记录', () => {
    const state = emptyState();
    const legacy = { scene: 1, text: '楼顶有一把锁' };
    state.facts.push(legacy, { ...legacy, kind: 'world' });
    expect(() => removeFact(state, legacy)).toThrow('同名');
    const ref = { ...legacy, perspective: null, holder: null };
    const removed = removeFact(state, ref);
    expect(removed.facts.map((f) => f.kind)).toEqual(['world']);
    expect(putBackFact(removed, ref).facts[1]).toEqual(legacy);
  });

  it('恢复删除记录时检查原句上下文，旧证据变成梦境就不能用它结案', () => {
    const state = emptyState();
    const evidence = '昨晚投信的人是老金';
    const proof = locate(origin(evidence), evidence)!;
    state.removed = {
      facts: [{ text: evidence, kind: 'world', scene: 1, ...proof }],
      hooks: [{ ...open, text: '谁投的信？', status: 'resolved', resolved: 1, events: [{ part: 1, kind: 'answer', text: '老金', ...proof }] }],
    };
    reanchorRemoved(state, { ...origin(evidence + '。她醒来才发现这是一场梦。'), revision: 'r2' });
    expect(state.removed.facts[0]!.kind).toBe('uncertain');
    expect(state.removed.hooks[0]!.status).toBe('open');
  });

  it('同一修订的磁盘原文已被手改也不能伪造前因；重建中则查即将发布的新稿', async () => {
    const book = await seed();
    const a = '林晚交出了唯一的原件';
    const b = '因此法院拒绝受理';
    const before = await save(book, a, extract({ facts: [{ text: a, evidence: a }] }), []);
    await writeFile(book.scenePath(2), '林晚仍保留着原件。\n');
    const link = extract({ changes: [{ cause: 'F0', effect: b }] });
    const review = { checks: [approve(a, b, 'C0')] };
    const wrong = await extractSceneState(book, fake(link, review), before.next, b, 3, 'imported', null);
    expect(wrong.next.scenes.at(-1)!.changes).toBeUndefined();
    const right = await extractSceneState(book, fake(link, review), before.next, b, 3, 'imported', null,
      undefined, [], { revision: 'r3', replay: true, pendingScenes: new Map([[2, a]]) });
    expect(right.next.scenes.at(-1)!.changes?.[0]!.cause).toBe(a);
    const other = await extractSceneState(book, fake(link, { checks: [approve('诉讼时效已经届满', b, 'C0')] }),
      before.next, b, 3, 'imported', null, undefined, [], { revision: 'r3', replay: true, pendingScenes: new Map([[2, a]]) });
    expect(other.next.scenes.at(-1)!.changes).toBeUndefined();
  });

  it('复核误把反问当作推翻或推进，不改已有答案', async () => {
    const book = await seed();
    const statement = '这封信确实是老金亲手投进信箱的。';
    const prior = await save(book, statement, extract({ hookUpdates: [
      { id: 'H1', part: 1, kind: 'answer', text: '老金', evidence: statement },
    ] }), [approve('老金', statement)]);
    const evidence = '老金真的没有投信吗？';
    const now = await save(book, evidence, extract({ hookUpdates: [
      { id: 'H1', part: 1, kind: 'retract', text: '没有投信', evidence },
      { id: 'H1', part: 2, kind: 'progress', text: '没有投信', evidence },
    ] }), [approve('没有投信', evidence), approve('没有投信', evidence, 'H1')]);
    expect(prior.next.hooks[0]!.events).toHaveLength(1);
    expect(now.next.hooks[0]!.events).toEqual(prior.next.hooks[0]!.events);
  });
});

describe('人物卡与正文共用同一份依据', () => {
  it('把醒来的动作和醒来后的事实留在现实里，不给梦中行为改分类', () => {
    const dream = '林晚梦见自己搬到了雾桥路三号。';
    const wake = '林晚从梦中醒来。';
    const real = '林晚仍住在青榕路六号。';
    const source = origin(dream + wake + real);
    const state = emptyState();
    const facts = [dream, wake, real].map((evidence) =>
      checkFact(state, source, { kind: 'world', text: evidence, evidence }, [], true));
    expect(facts.map((f) => f?.kind)).toEqual(['dream', 'world', 'world']);
    const flashback = '林晚梦见自己站在钟楼，梦里她从梦中醒来。';
    expect(checkFact(state, origin(flashback), { kind: 'world', text: flashback, evidence: flashback }, [], true)?.kind).toBe('dream');
    const sameLine = '林晚把钥匙扔进了河里。';
    expect(checkFact(state, origin(sameLine + '醒来后才知道原来是一个梦。'),
      { kind: 'world', text: sameLine, evidence: sameLine }, [], true)?.kind).toBe('dream');
  });

  it('上一句的主语把钥匙交还房东，不能把交还写成房东的动作', () => {
    const status = '她把旧宅的钥匙交还房东';
    const characters = ['林晚', '房东'].map((name) => ({ name, status, traits: '', aliases: [] }));
    const scene = '林晚搬去了另一处街区。' + status + '。';
    const { next } = applyExtract(emptyState(), extract({ characters }), scene, 1, 'imported');
    expect(next.characters.find((p) => p.name === '房东')?.status).toBe('');
    expect(next.characters.find((p) => p.name === '林晚')?.status).toBe(status);
  });

  it('同一状态不重复归档。改变后保留两端原句，撤回后恢复，当前提示里不带旧伤', async () => {
    const book = await seed();
    const change = (status: string) => save(book, '林晚' + status + '。',
      extract({ characters: [{ name: '林晚', status, traits: '', aliases: [] }] }), []);
    await change('右手受伤');
    const same = await change('右手受伤');
    expect(same.next.priorDescriptions).toBeUndefined();
    const healthy = await change('伤口已经愈合');
    expect(healthy.next.priorDescriptions).toMatchObject([{
      name: '林晚', field: 'status', value: '右手受伤', origin: { scene: 2 }, evidence: '林晚右手受伤',
      until: { evidence: '林晚伤口已经愈合', origin: { scene: 4 } },
    }]);
    const memory = await Memory.load(book, healthy.next);
    expect(memory.characters.items[0]!.line).not.toContain('右手受伤');
    expect(memory.characters.items[0]!.line).toContain('伤口已经愈合');
    await book.undo();
    expect((await book.state()).characters).toEqual(same.next.characters);
    expect((await book.state()).priorDescriptions).toBeUndefined();
  });

  it('同段连续代词指向同一人时保留短期伤情，跨段失去指代时不继承', () => {
    const characters = [{ name: '林晚', traits: '驻站记者', status: '她受了伤', aliases: [] }];
    const start = '林晚推开木门。她是驻站记者。';
    for (const join of ['', '\n']) {
      const text = start + join + '她受了伤。';
      const { next } = applyExtract(emptyState(), extract({ characters }), text, 1, 'imported');
      expect(next.characters[0]!.traits).toBe('驻站记者');
      expect(next.characters[0]!.status).toBe(join ? '' : '她受了伤');
      if (!join) expect(next.characters[0]!.statusProof!.evidence).toBe(text.slice(0, -1));
    }
  });

  it('代词指代明确时连到上一句，被推翻的答案不能从人物卡带回去', async () => {
    const book = await seed();
    const text = '监控里，老金的脸清晰可辨。他亲手把那封匿名信投进了林晚的信箱。';
    const evidence = '他亲手把那封匿名信投进了林晚的信箱';
    const characters = ['老金', '林晚'].map((name) => ({ name, traits: '', status: name === '老金' ? evidence : '', aliases: [] }));
    const prior = await save(book, text, extract({
      characters, facts: [{ kind: 'world', text: '老金亲手投信到林晚的信箱', evidence }],
      hookUpdates: [{ id: 'H1', part: 1, kind: 'answer', text: '老金', evidence: text }],
    }), [approve('老金', text), approve(evidence, evidence, 'F0')]);
    const c = prior.next.characters[0]!;
    expect(c.status).toBe(evidence);
    expect(c.statusProof?.evidence).toBe(text.slice(0, -1));
    expect(prior.next.facts[0]!.evidence).toContain('老金的脸');
    const change = '调查组确认，监控是人工伪造的，老金昨晚身在国外。';
    const corrected = await save(book, change, extract({
      hookUpdates: [{ id: 'H1', part: 1, kind: 'retract', text: '监控是人工伪造的', evidence: change }],
    }), [approve('伪造', change)]);
    expect(corrected.next.characters[0]!.status).toBe('');
    expect(corrected.next.characters[0]!.statusProof).toBeUndefined();
    expect(corrected.next.priorDescriptions).toMatchObject([{
      value: evidence, origin: { scene: 2 }, until: { origin: { scene: 3 }, evidence: change },
    }]);
    expect(corrected.next.facts[0]!.until?.scene).toBe(3);
    await book.undo();
    expect((await book.state()).characters[0]!.statusProof).toEqual(c.statusProof);
  });

  it('不能把另一个人的状态或两人同框后不明所指的代词记到人物卡上', () => {
    for (const text of ['林晚在场，周叙已经受伤。', '周叙和林晚一起出门。她已经受伤。']) {
      const characters = ['林晚', '周叙'].map((name) => ({ name, traits: '', status: name === '林晚' ? '已经受伤' : '', aliases: [] }));
      const { next } = applyExtract(emptyState(), extract({ characters }), text, 1, 'imported');
      expect(next.characters[0]!.status).toBe('');
      expect(next.characters[0]!.statusProof).toBeUndefined();
    }
  });
});

describe('整场里的梦境和引语', () => {
  const pad = '炉子里的火灭了。窗外一片漆黑。\r\n'.repeat(420);
  const move = '沈杉搬进了长汀街的公寓';
  const cause = '桥头落下巨石';
  const effect = '因此全镇断了粮';
  const answer = '老金把匿名信投进了信箱';
  const central = move + '。' + cause + '，' + effect + '。' + answer + '。';

  it.each([
    ['沈杉梦见自己登上了船。有人喊：“醒来！”', '沈杉猛地从梦中醒来。', 'dream', '梦境'],
    ['沈杉说：“我告诉你当时发生了什么。', '谁也没有想到。”', 'claim', '引语'],
    ['沈杉说：“我告诉你当时发生了什么。\r\n　“第二件事说来话长。', '“谁也没有想到。”', 'claim', '引语'],
    ['沈杉梦见屋里下起雨来。她醒来后起身出门。', '她拎着篮子。', 'world', ''],
    ['沈杉昨晚没有梦见那条船。', '后来她在夜里醒来。', 'world', ''],
    ['沈杉说：“我梦见一条船。”', '她在电话铃声中醒来。', 'world', ''],
  ] as const)('即使模型只看到中间六千字也要按整场取证 %s', async (opening, ending, kind, note) => {
    const book = await seed();
    const text = '  🏡' + opening + '\r\n' + pad + central + '\r\n' + pad + ending;
    const chunks = splitAtSentences(text.trim(), 6000);
    expect(chunks).toHaveLength(3);
    expect(chunks[1]).toContain(central);
    const claim = { text: move, evidence: move, kind: 'world' as const };
    const interior = extract({
      summary: move,
      characters: [{ name: '沈杉', traits: '', status: '搬进了长汀街的公寓', aliases: [] }],
      facts: [claim], changes: [{ cause, effect }],
      hookUpdates: [{ id: 'H1', part: 1, text: '老金', evidence: answer, kind: 'answer' }],
    });
    const llm = fake(extract(), interior, { checks: [approve('老金', answer), approve(cause, central, 'C0')] }, extract());
    const { next } = await extractSceneState(book, llm, await book.state(), text, 2, 'imported', { authored: [] });
    const real = kind === 'world';
    const fact = next.facts[0]!;
    expect(fact.kind).toBe(kind);
    expect(text.slice(fact.origin!.start, fact.origin!.end)).toBe(move);
    expect(next.characters[0]!.status).toBe(real ? '搬进了长汀街的公寓' : '');
    expect(next.scenes.at(-1)?.changes?.length ?? 0).toBe(real ? 1 : 0);
    expect(activeAnswers(next.hooks[0]!).has(1)).toBe(real);
    await book.commit(text, next);
    const mem = await Memory.load(book, await book.state(), { passages: true });
    expect(mem.facts.items.some((item) => item.text.includes(move))).toBe(real);
    const chunk = mem.passages.items.find((item) => item.text.includes(move))!;
    expect(chunk.text).not.toMatch(/承接梦境|承接引语/);
    if (real) expect(chunk.line).not.toMatch(/承接梦境|承接引语/);
    else {
      expect(chunk.line).toContain('承接' + note);
      expect(mem.summaries.items.at(-1)!.line).toContain('（' + note + '）');
    }
  });

  it('没有梦醒边界时不把同场余下的叙事全部当成梦，跨段默念不算说出口', () => {
    const long = '沈杉提起昨天梦见的老街。' + pad + move;
    expect(checkFact(emptyState(), origin(long), { text: move, evidence: move }, [])?.kind).toBe('world');
    const thought = '沈杉心想：“' + pad + move + pad + '”';
    expect(checkFact(emptyState(), origin(thought), { text: move, kind: 'claim', evidence: move }, [])).toBeUndefined();
  });

  it.each([
    ['沈杉没有梦见那座桥。', '。', 'world'],
    ['沈杉说：“我梦见一只猫。”', '。', 'world'],
    ['梦里她搬到了岛上，醒来后', '。', 'world'],
    ['沈杉梦见了奶奶，闹钟一响她就醒了。', '。', 'world'],
    ['沈杉梦见的那座桥竟然真的存在。', '。', 'world'],
    ['沈杉回到家。', '，夜里她做了一个梦。', 'world'],
    ['沈杉梦见了奶奶，', '，还把钥匙给了大家。', 'dream'],
    ['梦里有个声音大喊：“醒来！”', '。她从梦里惊醒。', 'dream'],
    ['林欢梦见', '。醒来时她发现自己还在旅店。', 'dream'],
    ['', '，这只是一场梦。', 'dream'],
  ])('同一句的梦与现实划界 %s …… %s', (before, after, kind) => {
    const src = origin(before + move + after);
    expect(modality(src, locate(src, move)!.origin, move)).toBe(kind);
  });
});

describe('把意向、实际状态和关系分别核对', () => {
  const characters = ['邵清', '孟平', '苏兰', '裴川'].map((name) => ({ name, aliases: [], status: '', traits: '' }));
  const cast = () => ({ ...emptyState(), characters: characters.map((c) => ({ ...c, firstScene: 1, lastScene: 1 })) });
  it.each([
    ['邵清本想坐船回家。', '坐船回家', false],
    ['邵清希望去北京读书。', '去北京读书', false],
    ['邵清计划明年移居北方。', '移居北方', false],
    ['邵清差一点摔断右腿。', '摔断右腿', false],
    ['邵清差点摔断右腿。', '差点摔断右腿', true],
    ['邵清打算去看孟平，却在门口摔断了右腿。', '摔断右腿', true],
    ['邵清跟孟平道过谢，便回了家。', '回家', true],
    ['邵清让孟平道过谢，便回了家。', '回家', false],
    ['邵清与孟平一起进城，摔断了腿。', '摔断腿', false],
    ['邵清打算报警。', '打算报警', true],
    ['孟平是邵清的姐姐。', '姐姐', false],
  ] as const)('人物卡不能把未遂或别人的动作记成当前状态 %s %s', (line, status, ok) => {
    const ex = extract({ characters: [{ ...characters[0]!, status, traits: status }] });
    const p = applyExtract(cast(), ex, line, 2, 'imported').next.characters[0]!;
    expect(!!p.statusProof).toBe(ok);
    expect(p.status).toBe(ok ? status : '');
    if (!ok) expect(p.traits).toBe('');
  });

  it.each([
    ['邵清本来打算搬到一起，家具已经买好。', '邵清搬到一起', 'world', false],
    ['邵清打算去医院，邵清在门口摔断了腿。', '邵清摔断了腿', 'world', true],
    ['邵清即将知道秘密。', '邵清知道秘密', 'knows', false],
    ['邵清差点听清了保险柜的密码。', '邵清听清了保险柜的密码', 'knows', false],
    ['邵清知道孟平打算回家。', '邵清知道孟平回家', 'knows', false],
    ['邵清知道孟平打算回家。', '邵清知道孟平打算回家', 'knows', true],
    ['邵清本想离开，却听清了密码。', '邵清听清了密码', 'knows', true],
    ['孟平是邵清的姐姐。', '邵清是孟平的姐姐', 'world', false],
    ['孟平的姐姐就是邵清。', '邵清是孟平的姐姐', 'world', true],
  ] as const)('同一个限制也适用于复核过的知情记录与事实 %s %s', (line, text, kind, ok) => {
    const candidate = { text, holder: kind === 'knows' ? '邵清' : '', kind, evidence: line };
    expect(!!checkFact(cast(), origin(line), candidate, [], true)).toBe(ok);
  });

  const claim = (relation: string, evidence: string) => ({ a: '邵清', b: '孟平', relation, evidence });
  it.each([
    ['孟平是邵清的姐姐。', '姐姐', false],
    ['邵清的姐姐是孟平。', '姐姐', false],
    ['邵清是孟平的亲姐姐。', '姐姐', true],
    ['孟平的姐姐叫邵清。', '姐姐', true],
    ['邵清是苏兰的姐姐，孟平是裴川的邻居。', '姐姐', false],
    ['邵清是苏兰的姐姐。孟平站在门口。', '姐姐', false],
    ['邵清见到了孟平的姐姐。', '姐姐', false],
    ['孟平的姐姐给了邵清一把钥匙。', '姐姐', false],
    ['邵清不是孟平的姐姐。', '姐姐', false],
    ['邵清是孟平的女朋友。', '朋友', false],
    ['邵清是孟平的前女友。', '女友', false],
    ['邵清是孟平的前女友。', '前女友', true],
    ['孟平是邵清的邻居。', '邻居', true],
    ['邵清和孟平是同事。', '同事', true],
  ] as const)('关系取证分清方向、过去与现在 %s %s', (line, relation, ok) => {
    const ex = extract({ relations: [claim(relation, line)] });
    expect(applyExtract(cast(), ex, line, 2, 'imported').next.relations.length).toBe(ok ? 1 : 0);
  });

  it('同一场两条关系合并后保留两处证据。即便原句超出建议长度也能原样定位', () => {
    const first = '她在窗口等了很久，'.repeat(8) + '邵清是孟平的姐姐。';
    const second = '邵清还是孟平的上司。';
    const line = '🏠' + first + '\r\n' + second;
    const ex = extract({ relations: [claim('姐姐', first), claim('上司', second)] });
    const state = StateSchema.parse(applyExtract(cast(), ex, line, 2, 'imported', undefined, undefined, undefined,
      { offset: 12, revision: 'r2' }).next);
    const r = state.relations[0]!;
    expect(r.relation).toBe('姐姐，上司');
    const claims = [r, ...(r.otherProofs ?? [])];
    expect(claims.map((p) => p.evidence)).toEqual([first, second]);
    for (const p of claims) {
      expect(p.origin).toMatchObject({ scene: 2, revision: 'r2' });
      expect(line.slice(p.origin!.start - 12, p.origin!.end - 12)).toBe(p.evidence);
    }
  });
});

describe('人物给出说法，叙述另有解释', () => {
  const spoken = '“是热胀冷缩。”工头回答。';
  const reason = '地下水冻胀导致整排地砖开裂。';
  const match = { question: 'Q0', evidence: 'E0' };
  async function read(matches = [match], line = reason, question = '地砖为什么开裂？', checked = true) {
    const book = await seed();
    const state = await book.state();
    state.hooks[0]!.text = question;
    const text = '  🧱门外。' + spoken + '\n' + line;
    const ex = extract({
      hookUpdates: [{ id: 'H1', part: 1, kind: 'answer', text: '热胀冷缩', evidence: spoken }],
      facts: line ? [{ kind: 'world', text: line.includes('运河') ? '运河封航是暴风导致的' : '地砖开裂是地下水冻胀导致的', evidence: line }] : [],
    });
    const checks = [approve('热胀冷缩', spoken)];
    if (line && checked) checks.push(approve(line === reason ? '地下水冻胀' : line, line, 'F0'));
    const llm = fake(ex, { checks }, { matches });
    const { next } = await extractSceneState(book, llm, state, text, 2, 'imported', { authored: [] });
    return { text, llm, next, hook: next.hooks[0]! };
  }

  it('复核只能选已确认的原句，保留场号、版本和未裁剪的原文位置', async () => {
    const { text, llm, next, hook } = await read();
    expect(llm.calls.map((c) => c.step)).toEqual(['extract', 'verify-story', 'verify-reason']);
    expect(hook.status).toBe('resolved');
    expect(activeAnswers(hook).get(1)).toMatchObject({ text: reason, evidence: reason, origin: {
      scene: 2, revision: sceneRevision(next.scenes[1]!), start: text.indexOf(reason), end: text.length,
    } });
    expect(next.facts.map((f) => f.text)).toEqual(['地砖开裂是地下水冻胀导致的']);
  });

  async function differing(line: string, answer: string, selected = 'R0-0', removed = false, attribution = spoken) {
    const book = await seed();
    const state = await book.state();
    state.hooks[0]!.text = '地砖为什么开裂？';
    if (removed) state.removed = { facts: [{ scene: 2, text: reason, evidence: reason.slice(0, -1) }], hooks: [] };
    const text = '  🧱门外。' + attribution + '\n' + line;
    const ex = extract({ hookUpdates: [{ id: 'H1', part: 1, kind: 'answer', text: '热胀冷缩', evidence: attribution }] });
    const llm = fake(ex, { checks: [approve(answer, line)] }, { matches: selected ? [{ question: 'Q0', evidence: selected }] : [] });
    const { next } = await extractSceneState(book, llm, state, text, 2, 'imported', { authored: [] });
    return { text, llm, next, hook: next.hooks[0]! };
  }

  it('一人摘台词，一人摘远处的叙述，只能从后者完整引用的解释中再次核对', async () => {
    const paragraph = '门口还在漏水。' + reason + '暴风导致运河封航。';
    const { text, llm, next, hook } = await differing(paragraph, '还在漏水。' + reason + '暴风导致运河封航。');
    expect(llm.calls.map((c) => c.step)).toEqual(['extract', 'verify-story', 'verify-reason']);
    const choices = llm.calls[2]!.prompt.split('【可选叙述】')[1]!.split('【本场全文】')[0]!.trim();
    expect(choices).toBe('R0-0 ' + reason);
    expect(activeAnswers(hook).get(1)).toMatchObject({ text: reason, evidence: reason, origin: {
      scene: 2, revision: sceneRevision(next.scenes[1]!), start: text.indexOf(reason), end: text.indexOf(reason) + reason.length,
    } });
    expect(next.facts).toEqual([]);
  });

  it.each(['', 'E0', 'R1-0'])('叙述没有通过追加核对时仍然待答 %s', async (key) => {
    const { llm, hook } = await differing(reason, reason, key);
    expect(llm.calls.at(-1)?.step).toBe('verify-reason');
    expect(hook.status).toBe('open');
    expect(hook.events).toBeUndefined();
  });

  it.each([
    ['工头猜测' + reason, reason],
    ['工头猜测' + reason, '工头猜测' + reason],
    ['工头梦见' + reason + '随后醒来。', '工头梦见' + reason],
    ['工头提醒：“' + reason + '”', reason],
    ['“' + reason + '”', '“' + reason + '”'],
    [reason + reason, reason],
    [reason.slice(0, -1) + '的说法被推翻了。', reason.slice(0, -1)],
    ['地下水冻胀将会导致整排地砖开裂。', '地下水冻胀将会导致整排地砖开裂。'],
    ['报告否认' + reason, '报告否认' + reason],
    ['地下水冻胀导致整排地砖开裂的说法已被推翻。', '地下水冻胀导致整排地砖开裂的说法已被推翻。'],
    [reason, reason, true],
    [reason, reason, false, '工头把“是热胀冷缩。”咽了回去。'],
  ] as const)('引文中的猜测、梦境、未说出口的话和删除项不进入再次核对 %s', async (line, answer, removed?: boolean, attribution?: string) => {
    const { llm, hook } = await differing(line, answer, 'R0-0', removed, attribution);
    expect(llm.calls.map((c) => c.step)).toEqual(['extract', 'verify-story']);
    expect(hook.status).toBe('open');
  });

  it.each([
    { matches: [] }, { matches: [{ ...match, evidence: 'E8' }] },
    { matches: [{ ...match, question: 'Q2' }] }, { matches: [match, match] },
  ])('跳过、编号不对或选择重复时保持开放 $matches', async ({ matches }) => {
    const { llm, hook } = await read(matches);
    expect(llm.calls.at(-1)!.step).toBe('verify-reason');
    expect(hook.status).toBe('open');
    expect(hook.events).toBeUndefined();
  });

  it.each([
    ['', '地砖为什么开裂？', true],
    ['暴风导致运河封航。', '地砖为什么开裂？', true],
    ['林晚推测地下水冻胀导致整排地砖开裂。', '地砖为什么开裂？', true],
    [reason, '地砖为什么开裂？', false],
    [reason, '地砖是谁打碎的？', true],
  ] as const)('没有已核实的同一问题的解释就不加调用 %s %s', async (line, question, checked) => {
    const { llm, hook } = await read([match], line, question, checked);
    expect(llm.calls.map((c) => c.step)).toEqual(['extract', 'verify-story']);
    expect(hook.status).toBe('open');
    expect(hook.events).toBeUndefined();
  });
});

describe('因果方向', () => {
  it('咽回去的答复不能变成角色说法或悬念答案，后文真正答复仍可采信', () => {
    const unsaid = '林晚把准备当面答复的那句“同意调岗”硬生生咽了回去。';
    const said = '林晚当面回答：“同意调岗。”';
    const source = origin(unsaid + said);
    const q = '她最后的答复是什么？';
    expect(completedAnswer(q, '同意调岗', locate(source, unsaid)!, source)).toBe(false);
    expect(completedAnswer(q, '同意调岗', locate(source, said)!, source)).toBe(true);
    const rejected: Parameters<typeof checkFact>[3] = [];
    expect(checkFact(emptyState(), source, { kind: 'claim', holder: '林晚', evidence: unsaid, text: '林晚同意调岗' }, rejected, true)).toBeUndefined();
    expect(rejected[0]!.reason).toContain('没有说出口');
  });
  it.each([
    ['手术延期了', '，', '是因为手术室突发停电', '。'],
    ['他们取消了婚礼', '，因为', '暴雨冲毁了公路桥', '。'],
    ['船队之所以返航', '，正是由于', '浓雾封锁了港口', '。'],
    ['车站彻底关闭', '。', '原因是轨道被洪水淹没', '。'],
  ] as const)('先叙述结果“%s”时，因果沿语义方向保存，前后两端都能回原文', async (effect, join, cause, end) => {
    const text = effect + join + cause + end;
    const { next } = await save(await seed(), text, extract({ changes: [{ cause, effect }, { cause: effect, effect: cause }] }),
      [approve(cause, text, 'C0'), approve(effect, text, 'C1')]);
    const changes = next.scenes.at(-1)!.changes!;
    expect(changes).toHaveLength(1);
    const c = changes[0]!;
    expect(c).toMatchObject({ cause, effect });
    expect(text.slice(c.causeAt.start, c.causeAt.end)).toBe(cause);
    expect(text.slice(c.effectAt.start, c.effectAt.end)).toBe(effect);
  });
  it.each([
    ['手术延期了', '，并不是因为', '手术室突发停电', '。'],
    ['手术延期了', '，', '手术室突发停电', '。'],
    ['手术延期了', '，随后', '手术室因此停用', '。'],
    ['手术延期了', '。', '因为暴雨冲毁了桥墩', '，所以车队只能绕路。'],
    ['手术延期了', '。病人失踪，', '是因为有人泄密', '。'],
    ['手术延期了', '，', '可能是因为手术室突发停电', '。'],
  ] as const)('不把后面的原因移植给无关结果 %s%s%s%s', async (effect, join, cause, end) => {
    const text = effect + join + cause + end;
    const { next } = await save(await seed(), text, extract({ changes: [{ cause, effect }] }), [approve(cause, text, 'C0')]);
    expect(next.scenes.at(-1)!.changes).toBeUndefined();
  });
  it.each([true, false])('复核者按原文顺序摘录，仍要独立答对原因 %s', async (agrees) => {
    const effect = '村里的诊所关了门', cause = '暴雨冲毁了屋顶';
    const { next } = await save(await seed(), effect + '，是因为' + cause + '。', extract({ changes: [{ cause, effect }] }),
      [approve(agrees ? cause : effect, effect + '……' + cause, 'C0')]);
    expect(!!next.scenes.at(-1)!.changes?.length).toBe(agrees);
  });
  it.each([
    ['完整录像里老金的脸清晰可辨', '他亲手把匿名信投进信箱', false],
    ['他这样做是为了救她', '让她赶在火灾前离开', false],
    ['为了低价买下房子', '录像和账本因此相互印证', false],
    ['他把门打开了', '街上的巴士刚好驶来', false],
    ['如果桥被冲毁了', '因此他们只好绕道', false],
    ['周叙对林晚说了谎', '林晚却信以为真', true],
    ['周叙对林晚说了谎', '林晚似乎信以为真', false],
    ['周叙对林晚说了谎', '老金猜测林晚信以为真', false],
    ['林晚交出唯一的原件', '她并没有因此失去申诉资格', false],
    ['林晚交出唯一的原件', '她并未因此失去申诉资格', false],
    ['林晚交出唯一的原件', '因此她失去了诉讼的证据', true],
    ['林晚交出唯一的原件', '因此她打算另找证人', false],
    ['洪水冲毁了桥墩', '公路因此将被封闭', false],
    ['洪水冲毁了桥墩', '公路因此一度面临封闭风险', false],
    ['洪水冲毁了桥墩', '公路因此没有按时通车', true],
    ['抢修队加固了桥墩', '公路因此没有封闭', true],
    ['洪水冲毁了桥墩', '公路因此不得不封闭', true],
    ['窗户漏风进了雨', '她只好将被子搬到里间', true],
    ['浓雾封锁了航道', '他们只好返回原来的码头', true],
    ['浓雾封锁了航道', '正因如此他们返回了码头', true],
  ] as const)('复核同意也要区分实际因果、动机和先后顺序 %s → %s', async (cause, effect, ok) => {
    const text = cause + '。' + effect + '。';
    const { next, llm } = await save(await seed(), text, extract({ changes: [{ cause, effect }] }), [
      approve(cause, text, 'C0'),
    ]);
    expect(llm.calls.at(-1)!.prompt.split('【成稿】')[0]).not.toContain(cause);
    expect(!!next.scenes.at(-1)!.changes?.length).toBe(ok);
  });
  it('复核只拿结果复述一遍，没有确认是哪一个原因就不收', async () => {
    const cause = '暴雨切断了航道';
    const effect = '他们只好靠岸';
    const { next } = await save(await seed(), cause + '。' + effect + '。', extract({ changes: [{ cause, effect }] }),
      [approve(effect, effect, 'C0')]);
    expect(next.scenes.at(-1)!.changes).toBeUndefined();
  });
  it.each(['整段', '两端'] as const)('复核引用%s但认定了另一个原因，不把同段的事件串错', async (mode) => {
    const cause = '暴雨冲毁了公路桥';
    const real = '手术室突然断电';
    const effect = '手术因此只好延期';
    const text = cause + '。' + real + '，' + effect + '。';
    const evidence = mode === '整段' ? text : cause + '……' + effect;
    const { next } = await save(await seed(), text, extract({ changes: [{ cause, effect }] }),
      [approve(real, evidence, 'C0')]);
    expect(next.scenes.at(-1)!.changes).toBeUndefined();
  });
  it('核对引文可省略换行，因果两端仍然指回原稿的准确位置', async () => {
    const cause = '林晚交出唯一的合同';
    const effect = '她因此失去了原件';
    const text = cause + '。\r\n  ' + effect + '。';
    const evidence = text.replace(/\s/gu, '');
    const { next } = await save(await seed(), text, extract({ changes: [{ cause, effect }] }),
      [approve(cause, evidence, 'C0')]);
    expect(next.scenes.at(-1)!.changes?.[0]?.effectAt.start).toBe(text.indexOf(effect));
  });
  it('核对引文只能略去空白，不能跳过否定词', async () => {
    const cause = '林晚交出唯一的合同';
    const effect = '她因此失去了原件';
    const text = cause + '。但并非' + effect + '。';
    const evidence = cause + '。' + effect + '。';
    const { next } = await save(await seed(), text, extract({ changes: [{ cause, effect }] }),
      [approve(cause, evidence, 'C0')]);
    expect(next.scenes.at(-1)!.changes).toBeUndefined();
  });
  it('复核引文有前文的否定，提取出的结果即使字面命中也不能通过', async () => {
    const cause = '林晚交出唯一的合同';
    const effect = '她因此失去了原件';
    const text = cause + '。但并非' + effect + '。';
    const { next } = await save(await seed(), text, extract({ changes: [{ cause, effect }] }),
      [approve(cause, text, 'C0')]);
    expect(next.scenes.at(-1)!.changes).toBeUndefined();
  });
});
