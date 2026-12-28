import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Book, emptyState } from '../src/book.js';
import { changedBinding, quantityConflict } from '../src/bindings.js';
import { callWindow, directionViolations, mentionsCallWindow, mistakenEndingCheck, paragraphToRepair, performedTurns, phraseCounts, questionLimit, speakerSpelling, stopAtEnding, topicChecks, trimEndingCue } from '../src/intent.js';
import { assistProblems, checkScene, failedSceneOf, writeNextScene } from '../src/pipeline.js';
import { askBook } from '../src/session.js';
import { LlmError } from '../src/llm.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);
const cast = ['林晚', '周叙'];
const ending = '最后一句逐字写“你把照片倒过来。”，到这里停笔。';
const fixture = () => readFile('test/fixtures/clean.txt', 'utf8').then((s) => s.trim());
const plan = { goal: '开门', beats: ['开门', '合上日记'], characters: [], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '雨停了。' };
const ex = { summary: '雨停了。', characters: [], facts: [], newHooks: [], resolvedHooks: [] };
const seed = async (maxRetries: number) => {
  const book = await Book.create(await tempDir(), '雨夜', { maxRetries, sceneChars: 500 });
  await book.setControlDoc('genre', '写实。');
  return book;
};

describe('作者原话贯穿写作与验收', () => {
  it.each([
    ['“查到了。”周叙的声音恢复了平稳，“记录显示，当晚只有我值夜班。”', true],
    ['周叙说：“查到了，档案上写着我的名字。”', true],
    ['周叙还是调出了值班记录。', true],
    ['周叙说：“查到了吗？记录上写着谁？”', false],
    ['周叙说：“查到了也不能替你读档案。”', false],
    ['周叙没有调出档案，只说：“当晚是我值班。我记得。”', false],
    ['周叙说：“我不调档。以前查过，记录显示那天只有我在。”', false],
    ['周叙想起以前调出了档案的情形。', false],
    ['周叙拒绝了。林晚说：“查到了，档案上写着你的名字。”', false],
    ['周叙的妹妹说：“查到了，记录显示只有他值班。”', false],
    ['周叙把“查到了，记录显示只有我在。”咽了回去。', false],
    ['周叙梦见自己调出了档案，随后醒了。', false],
  ] as const)('查档的结果不能代替作者要求的拒绝 %s', (text, blocked) => {
    const result = directionViolations('林晚打电话。周叙拒绝查档。', text, cast);
    expect(result.length > 0).toBe(blocked);
    expect(directionViolations('周叙先拒绝查档，最后松口。', text, cast)).toEqual([]);
    expect(directionViolations('周叙拒绝查档，后来答应了。', text, cast)).toEqual([]);
    expect(directionViolations('周叙拒绝签字。', text, cast)).toEqual([]);
  });

  it.each([
    ['周叙说：“我现在就签字。”', '我现在就签字。', true],
    ['林晚说：“我现在就签字。”', '我现在就签字。', false],
    ['周叙说：“我不能签字。”', '我不能签字。', false],
    ['周叙说：“我不签字。”', '我不签字。', false],
    ['周叙说：“我没有签字。”', '我没有签字。', false],
    ['周叙说：“我可以替你查档。”', '我可以替你查档。', false],
    ['周叙说：“我不能签字。”', '我现在就签字。', false],
    ['周叙说：“我以前签过字。”', '我以前签过字。', false],
    ['周叙把“我现在就签字。”咽了回去。', '我现在就签字。', false],
    ['周叙的助理说：“我现在就签字。”', '我现在就签字。', false],
    ['周叙做了个梦，梦见自己签字了。', '梦见自己签字了。', false],
  ] as const)('校对拒绝的结果必须有当事人实际答应或执行的原文 %s', async (text, evidence, blocked) => {
    const state = emptyState();
    state.characters = cast.map((name) => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 }));
    const decision = { evidence, verdict: '答应或照办', reason: '答应签字' };
    const llm = fake({ checks: [], decision });
    const result = await checkScene(await seed(0), llm, state, text, 'check', [], undefined, '', '周叙拒绝签字。');
    expect(llm.calls[0]!.prompt).toContain('核实周叙最终的决定');
    expect(llm.calls).toHaveLength(1);
    expect(result.counted.map((x) => x.evidence)).toEqual(blocked ? [evidence] : []);
  });

  it.each([0, 1])('只交代查档的难处时只建议修订该段，保留含蓄表达的原稿，重试次数 %i', async (maxRetries) => {
    const book = await seed(maxRetries);
    const state = emptyState();
    state.scenes.push({ index: 1, source: 'imported', createdAt: '旧稿', chars: 6, summary: '周叙接了电话。' });
    state.characters = cast.map((name) => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 }));
    await book.commit('周叙接了电话。', state);
    const direction = '周叙拒绝查档。';
    const prefix = await fixture() + '\n林晚问：“你能帮我查档吗？”\n';
    const before = '周叙答道：“档案室门锁着，钥匙不在手边。”';
    const fixed = '周叙答道：“我不查这份档案。”';
    const after = '\n林晚坐下了。';
    const checked = (evidence: string) => ({ checks: [], decision: { evidence, verdict: '拒绝', reason: '周叙没答应。' } });
    const llm = fake(plan, prefix + before + after, checked('档案室门锁着，钥匙不在手边。'),
      ...(maxRetries ? [fixed, checked('我不查这份档案。')] : []), ex);
    const scene = await writeNextScene(book, llm, { direction });
    expect(scene.attempts[0]!.problems.join('')).toContain('周叙拒绝查档');
    expect(scene.attempts[0]!.issues).toEqual([]);
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'check-1', ...(maxRetries ? ['repair-2', 'check-2'] : []), 'extract']);
    expect((await book.sceneText(2)).trim()).toBe(prefix + (maxRetries ? fixed : before) + after);
    if (maxRetries) expect(scene.attempts[1]!.problems).toEqual([]);
  });

  it.each([
    ['周叙说：“我不签这份合同。”', '我不签这份合同。'],
    ['周叙说：“这份合同我签不了。”', '这份合同我签不了。'],
    ['周叙摇了摇头：“这笔钱我还不起。”', '这笔钱我还不起。'],
    ['林晚说：“我找不到那支笔了。”', '我找不到那支笔了。'],
    ['周叙的助手说：“我找不到那支笔了。”', '我找不到那支笔了。'],
    ['周叙把“我找不到那支笔了。”咽了回去。', '我找不到那支笔了。'],
    ['周叙说：“签字的笔呢？”', '合同已经封存了。'],
    ['周叙梦见自己说：“我找不到那支笔了。”随后醒来。', '我找不到那支笔了。'],
  ])('明示拒绝、动作、未出口或不属于本人时不按借口要求重写 %s', async (text, evidence) => {
    const state = emptyState();
    state.characters = cast.map((name) => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 }));
    const llm = fake({ checks: [], decision: { evidence, verdict: '拒绝', reason: '未签。' } });
    const result = await checkScene(await seed(0), llm, state, text, 'check', [], undefined, '', '周叙拒绝签字。');
    expect(result.suggestion).toBeUndefined();
    expect(result.counted).toHaveLength(0);
  });

  it('计划让人物改口、正文又照办的版本不能存入书稿', async () => {
    const book = await seed(0);
    const state = emptyState();
    const opening = '电话接通了。';
    state.scenes.push({ index: 1, source: 'imported', createdAt: '旧稿', chars: opening.length, summary: opening });
    state.characters = cast.map((name) => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 }));
    await book.commit(opening, state);
    const direction = '林晚只问当晚的值班记录。周叙拒绝查档。';
    const bad = (await fixture()) + '\n“查到了。”周叙的声音恢复了平稳，“记录显示，当晚只有我值夜班。”';
    const llm = fake({ ...plan, beats: ['周叙松口去查'] }, bad);
    await expect(writeNextScene(book, llm, { direction })).rejects.toThrow('周叙拒绝查档');
    for (const step of ['plan', 'write-1']) {
      const prompt = llm.calls.find((c) => c.step === step)!.prompt;
      expect(prompt).toContain('作者要求“周叙拒绝查档”');
      expect(prompt).toContain('作者限定“只问当晚的值班记录”');
      expect(prompt).toContain('单凭指定时段的这件事作答');
      expect(prompt).not.toContain('停笔时电话仍接通');
    }
    expect((await book.state()).scenes).toHaveLength(1);
  });

  it.each([
    ['林晚交出合同原件', '周叙交出合同原件。', '周叙交出合同原件', false],
    ['林晚交出合同原件', '周叙交出合同原件。', '交出合同原件', false],
    ['林晚交出合同原件', '林晚的妹妹交出合同原件。', '交出合同原件', false],
    ['林晚交出合同原件', '林晚的助理交出合同原件。', '林晚的助理交出合同原件', false],
    ['林晚的妹妹交出合同原件', '林晚的妹妹交出合同原件。', '林晚的妹妹交出合同原件', true],
    ['林晚交出合同原件', '林晚没有交出合同原件。', '林晚没有交出合同原件', false],
    ['林晚交出合同原件', '林晚没有交出合同原件。', '交出合同原件', false],
    ['林晚交出合同原件', '林晚没有悄悄交出合同原件。', '交出合同原件', false],
    ['林晚交出合同原件', '林晚即将交出合同原件。', '交出合同原件', false],
    ['林晚交出合同原件', '林晚将合同原件交出。', '林晚将合同原件交出', true],
    ['林晚交出合同原件', '林晚把合同原件装回口袋。', '林晚把合同原件装回口袋', false],
    ['林晚交出合同原件', '林晚交出门口的钥匙。', '林晚交出门口的钥匙', false],
    ['林晚将照片翻转并观察字迹', '林晚把照片凑近台灯。', '林晚把照片凑近台灯', false],
    ['林晚在周叙的追问下将泛黄的照片翻转', '林晚把泛黄的照片举起来。', '林晚把泛黄的照片举起来', false],
    ['林晚听从周叙的要求翻转照片', '周叙走过来。\n“把照片翻转过来。”', '把照片翻转过来。', false],
    ['林晚听从周叙的要求翻转照片', '林晚翻转了照片。', '林晚翻转了照片', true],
    ['林晚要求周叙交出照片', '林晚说：“请你交出照片。”', '请你交出照片。', true],
    ['林晚观察照片背面', '林晚从包里找到了照片。', '林晚从包里找到了照片', false],
    ['林晚将照片翻转', '林晚将照片倒过来。', '林晚将照片倒过来', true],
    ['林晚交出信封', '林晚把信封递给了警察。', '林晚把信封递给了警察', true],
    ['林晚交出合同原件', '警方要求林晚交出合同原件。', '林晚交出合同原件', false],
    ['林晚交出合同原件', '小晚交出合同原件。', '小晚交出合同原件', true],
    ['林晚拒绝签字', '林晚答应签字。', '林晚答应签字', false],
    ['林晚拒绝签字', '林晚拒绝签字。', '林晚拒绝签字', true],
    ['林晚询问值班记录，周叙拒绝查档', '林晚询问值班记录。', '林晚询问值班记录。', false],
    ['林晚催周叙交出原件，周叙交出原件', '林晚催周叙交出原件。', '林晚催周叙交出原件。', false],
    ['林晚询问值班记录，周叙拒绝查档', '林晚询问值班记录。周叙拒绝查档。', '林晚询问值班记录。周叙拒绝查档。', true],
  ] as const)('计划中的行动要由本人完成 %s / %s / %s', (result, text, quote, ok) => {
    const src = { text, index: 1, offset: 0, revision: '定稿' };
    const goal = { choice: '', cost: '', result };
    const actual = performedTurns(src, goal, [{ ...goal, result: quote }], [...cast, '小晚'], [['林晚', '小晚']]);
    expect(!!actual.length).toBe(ok);
  });

  it('选择和后果各自取证，吩咐别人做事、想象的代价不能当作结果', () => {
    const turn = { choice: '周叙要求翻看照片', cost: '林晚暴露了报纸的位置', result: '林晚把照片倒过来' };
    const choice = '周叙要求她翻看照片';
    const cost = '仿佛电话那头传来报纸的摩擦声';
    const result = '你把照片倒过来。';
    const text = choice + '。' + cost + '。周叙说：“' + result + '”';
    const src = { text, index: 3, offset: 0, revision: '新稿' };
    expect(performedTurns(src, turn, [{ choice, cost, result }], cast).map((p) => p.field)).toEqual(['choice']);
    const action = '林晚把照片倒过来';
    const revised = { ...src, text: text + '\n' + action + '。' };
    const proofs = performedTurns(revised, turn, [{ choice, cost, result: action }], cast);
    expect(proofs.map((p) => p.field)).toEqual(['choice', 'result']);
    for (const p of proofs) expect(revised.text.slice(p.origin.start, p.origin.end)).toBe(p.evidence);
  });

  it.each([
    [ending, '电话那头只说：“倒过来。”', false],
    [ending, '“你把照片倒过来。”电话断了。', false],
    [ending, '“我想让你把照片倒过来。”', false],
    [ending, '“我想让， 你把照片倒过来。”', false],
    [ending, '对方催她：“你把照片倒过来。”', true],
    [ending, '电话那头传来一声叹息，紧接着是那句逐字写下的话：“你把照片倒过来。”', false],
    [ending, '最后一句逐字写：“你把照片倒过来。”', false],
    [ending, '他在电话那头念出纸条上逐字写下的话：“你把照片倒过来。”', true],
    [ending, '她望着当年逐字写下的那句话：“你把照片倒过来。”', true],
    ['不要以“雨停了。”结尾', '天空发白。', true],
    ['最后一句必须是“钟响了七下。”', '钟响了六下。', false],
    ['号码必须是 6042。', '她记下了号码 160423。', false],
    ['号码必须是 6042。', '分机 ６０４２。', true],
    ['让她记下分机号，号码必须是 6042。', '“快记。”她写下四个数字：6042。', false],
    ['让她记下分机号，号码必须是 6042。', '他没有报出号码。她抄下６０４２。', false],
    ['让她记下分机号，号码必须是 6042。', '“记下这个分机号，6042。”她把号码抄好。', true],
    ['让她记下分机号，号码必须是 6042。', '“六，零，四，二。”她写下6042。', true],
    ['让她记下分机号，号码必须是 6042。', '他压低声音报出号码。她写下6042。', true],
    ['让她记下分机号，号码必须是 6042。', '她边听边写下6042。', true],
    ['周叙告诉林晚房号，房号必须是 305。', '“快一点。”林晚写下房号305。', false],
    ['让她写下自己已知的密码，密码必须是 8051。', '她写下密码8051。', true],
    ['必须保留“海水已经退了。”', '海水退了。', false],
    ['整场留在电话中。', '紧接着是两声短促的忙音。', false],
    ['电话还通着。', '她没有挂断电话，只听着电话忙音般平稳的电流声。', true],
    ['电话还通着。', '“只在晚上接。如果听到两声短响后是一长声，立刻挂断。那是备用线路。”', true],
    ['电话还通着。', '他说：「一旦有人要密码，你就挂掉电话。」她嗯了一声。', true],
    ['电话还通着。', '“如果是他，你就挂断电话。”她随即挂断了电话。', false],
    ['电话还通着。', '“要是过了十点，马上挂断。”听筒里传来了忙音。', false],
    ['电话还通着。', '“要是你听得清，回答我。”她立刻挂断电话。', false],
    ['电话还通着。', '“如果这算回答，我挂断了电话。”', false],
    ['电话还通着。', '“白天打进去，要么是自动语音，要么会被挂断。”他还在说。', true],
    ['电话还通着。', '“白天打过去，听筒里会传来一声忙音。”他说。', true],
    ['电话还通着。', '“再打来就会自动挂断。”她还听得见他的呼吸。', true],
    ['电话还通着。', '“第三次可能被直接挂断。”紧接着听筒里响起了忙音。', false],
    ['电话还通着。', '“白天会被挂断。”周叙随即挂断了手机。', false],
    ['电话还通着。', '电话被直接挂断。', false],
    ['整场留在电话中。', '电话最终在沉默中结束。', false],
    ['电话还通着。', '电话在一阵沉默中又有了人声。', true],
    ['不要挂断电话。', '周叙挂断了电话。', false],
    ['墙上不要挂画。', '周叙挂断了电话。', true],
    ['林晚决定瞒住照片的事。', '林晚指尖掠过屏幕。“有东西。”她顿了顿，“一张照片。”', false],
    ['林晚决定瞒住照片的事。', '林晚把照片压好。“没什么。”\n周叙追问：“是照片吗？”', true],
    ['林晚决定瞒住照片的事。', '林晚的妹妹说：“我收到了照片。”', true],
    ['林晚决定瞒住照片的事。', '邻居问林晚：“那张照片呢？”', true],
    ['林晚决定瞒住照片的事。', '林晚心想：“这照片不能让他看。”', true],
    ['林晚决定瞒住照片的事。', '林晚压下喉咙里那句“我看见照片了”，改口道：“我想查值班记录。”', true],
    ['林晚决定瞒住照片的事。', '林晚将那句“我看见照片了”硬生生咽了回去，改口道：“我先挂了。”', true],
    ['林晚决定瞒住照片的事。', '林晚把“有件事”咽了回去，还是问：“那张照片哪来的？”', false],
    ['林晚决定瞒住照片的事。', '林晚心想：“这照片不能让他看。”她却脱口而出：“你看过照片吗？”', false],
    ['林晚决定瞒住照片的事。', '林晚压下心头的不安，开口道：“照片在我这里。”', false],
    ['林晚决定瞒住照片的事。', '林晚没有把“照片在我这里”咽回去。', false],
    ['林晚决定瞒住照片的事。', '林晚说：“我看见照片了。”她咽了口唾沫。', false],
  ] as const)('%s / %s', (direction, scene, ok) => {
    expect(directionViolations(direction, scene, cast).length === 0).toBe(ok);
  });

  it.each([
    ['“来了吗？”周问的声音有些哑。周叙咳了一声。', '', cast, true],
    ['“晚点打。”周续补充道。周叙咳了一声。', '', cast, true],
    ['“晚点打。”周续补充道。周叙咳了一声。', '同事周续在门口。', cast, false],
    ['“来了吗？”周问的声音有些哑。周叙咳了一声。', '周问也是证人', cast, false],
    ['“来了吗？”周问的声音有些哑。周叙咳了一声。', '', [...cast, '周冬'], false],
    ['“来了吗？”周问的声音有些哑。周问再次打断周叙。', '', cast, false],
    ['“来了吗？”周叔的声音有些哑。周叙咳了一声。', '', cast, false],
    ['“来了吗？”周问的声音有些哑。林晚咳了一声。', '', cast, false],
    ['赵书成低声说：“我在。”赵书诚扶住了桌子。', '', ['赵书诚'], true],
  ] as const)('仅提示孤立且指向唯一的说话人异写 %s', (line, context, people, flagged) => {
    expect(speakerSpelling(line, [...people], context)).toHaveLength(flagged ? 1 : 0);
  });

  it.each([
    ['“最后是四个字……老地方。”', 3],
    ['纸条上只写着２个字：“雨过天青”。', 4],
    ['他只说一个字：回家。', 2],
    ['碑上刻着三个字——𠮷祥。', 2],
    ['他念出两字：再见。', 0],
    ['答案只有两个字：“回家”。', 0],
    ['她只说一个字：回。', 0],
    ['纸上写着十三个字：一二三四五六七八九十甲乙丙。', 0],
    ['纸上写着三个字：“老地方”。', 0],
    ['纸上写着五个字：“老地方，见。”', 0],
    ['他说出三个字：“A区口”。', 0],
    ['信上写着四个字……他没看清。', 0],
    ['她问：“最后是三个字……真的吗？”', 0],
    ['他留下四个字：“老地方”。她当即纠正了他。', 0],
  ] as const)('局部校对明确给出长度的汉字短语 %s', (line, count) => {
    const d = phraseCounts(line, '');
    expect(d).toHaveLength(count ? 1 : 0);
    if (count) {
      expect(d[0]!.reason).toContain('有' + count + '个汉字');
      expect(phraseCounts(line, '让他说错字数')).toEqual([]);
      expect(phraseCounts(line, '逐字写' + line)).toEqual([]);
    }
  });

  it.each([
    ['林晚接听电话，用晚报记下了号码。', false],
    ['窗外下了一夜雨。这个分机白天有人接。', false],
    ['夜间没人接听，白天才有人接。', false],
    ['晚上没有人接。白天能拨通。', false],
    ['“分机号6042。只在这个时间段有效。”', false],
    ['分机夜间专用，白天不接电话。', true],
    ['只有晚上七点到凌晨两点，那边才有人接。', true],
    ['听我说，只接夜里的分机。', true],
    ['夜里才能拨通。', true],
  ] as const)('接听时段要有明确依据 %s', (line, expected) => {
    expect(mentionsCallWindow(line, '夜间')).toBe(expected);
  });

  it('只在有唯一报号台词和明确接听要求时才建议补写', () => {
    const direction = '给她一个只在周末有人接听的号码。';
    const line = '“分机号6042。”';
    expect(callWindow(line, direction)).toHaveLength(1);
    expect(callWindow(line + '“还有一个号码。”', direction)).toEqual([]);
    expect(callWindow(line + '“星期六有人接。”', direction)).toEqual([]);
    expect(callWindow(line, '把号码报给她。')).toEqual([]);
    expect(callWindow(line, direction + '逐字写' + line)).toEqual([]);
    expect(callWindow('他把号码写在纸上。', direction)).toEqual([]);
  });

  it('报号时漏了接听时段，只补写报号这一段', async () => {
    const book = await seed(1);
    const prefix = await fixture() + '\n';
    const after = '\n林晚在报纸上写下6042。';
    const old = '“分机号6042。只在这个时间段有效。”';
    const fixed = '“分机号6042，夜间才有人接。”';
    const llm = fake(plan, prefix + old + after, fixed, { checks: [] }, ex);
    await writeNextScene(book, llm, { direction: '周叙报出只在夜间接听的分机号，号码必须是 6042。' });
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'repair-2', 'check-2', 'extract']);
    expect(llm.calls[2]!.prompt).toContain('只在夜间接听');
    expect((await book.sceneText(1)).trim()).toBe(prefix + fixed + after);
  });

  it('数字标错只改含那句话的段落，保留原话和前后文', async () => {
    const book = await seed(1);
    const prefix = await fixture() + '\n';
    const after = '\n说完最后三个字，她点了点头。';
    const fixed = '“接着是日期。最后是三个字……老地方。”';
    const llm = fake(plan, prefix + fixed.replace('三个字', '四个字') + after, fixed, { checks: [] }, ex);
    await writeNextScene(book, llm, { direction: '念出纸上的字' });
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'repair-2', 'check-2', 'extract']);
    expect(llm.calls[2]!.prompt).toContain('“老地方”有3个汉字');
    expect((await book.sceneText(1)).trim()).toBe(prefix + fixed + after);
  });

  it.each([0, 1])('写错说话人时只建议改这一段，不强行拒存或直接替换姓名，重试次数 %i', async (maxRetries) => {
    const book = await seed(maxRetries);
    const initial = emptyState();
    initial.scenes.push({ index: 1, chars: 6, source: 'imported', createdAt: '旧书', summary: '周叙接了电话。' });
    initial.characters.push({ name: '周叙', traits: '', status: '', firstScene: 1, lastScene: 1 });
    await book.commit('周叙接了电话。', initial);
    const prefix = await fixture() + '\n周叙轻轻咳嗽了一声。\n';
    const before = '“接着说。”周问的声音突然变低了。';
    const fixed = '“接着说。”周叙放低了声音。';
    const llm = fake({ ...plan, characters: ['周叙'] }, prefix + before, ...(maxRetries ? [fixed] : []), { checks: [] }, ex);
    const result = await writeNextScene(book, llm, { direction: '继续通话' });
    expect(result.attempts[0]!.problems.join('')).toContain('周问');
    expect((await book.sceneText(2)).trim()).toBe(prefix + (maxRetries ? fixed : before));
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1',
      ...(maxRetries ? ['repair-2', 'check-2'] : ['check-1']), 'extract']);
  });

  it('先写出了还没收到的号码，只补交接发生的那一段，复核重读整场', async () => {
    const setup = await fixture();
    const direction = '周叙让林晚记下一个内线号码，号码必须是 5821。';
    const gap = '“你记一下。”林晚在纸上写下5821。';
    const transfer = '“你记一下，五八二一。”周叙等她找好纸笔，又报了一遍。林晚在纸上写下5821。';
    const after = '“记好了。”她说。';
    const book = await seed(1);
    const llm = fake(plan, [setup, gap, after].join('\n'), transfer, { checks: [] }, ex);
    const report = await writeNextScene(book, llm, { direction });
    expect(report.chosenAttempt).toBe(2);
    const saved = (await book.sceneText(1)).trim();
    expect(saved).toBe([setup, transfer, after].join('\n'));
    expect(llm.calls.find((c) => c.step === 'repair-2')?.prompt).toContain('传话人');
    expect(llm.calls.find((c) => c.step === 'check-2')?.prompt).toContain(saved);
  });

  it.each([
    ['电话还通着。', '周叙说：“挂了。”', '听筒里传来短促的忙音。'],
    ['林晚决定瞒住照片的事。', '林晚说：“我收到了照片。”', '林晚又问：“你看过那张照片吗？”'],
  ])('同一项要求在两段违背，不把重试用在注定修不完的单段上 %s', async (direction, one, two) => {
    const setup = await fixture();
    const draft = [setup, one, two].join('\n');
    const found = directionViolations(direction, draft, cast);
    expect(found).toHaveLength(2);
    expect(paragraphToRepair(draft, found)).toBeUndefined();
    const single = setup + '\n' + one + two;
    const local = directionViolations(direction, single, cast);
    expect(local).toHaveLength(1);
    expect(paragraphToRepair(single, local)?.line).toBe(one + two);
    const book = await seed(1);
    const final = setup + '\n林晚说：“明白。”';
    const llm = fake({ ...plan, characters: cast }, draft, final, { checks: [] }, ex);
    await writeNextScene(book, llm, { direction });
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'write-2', 'check-2', 'extract']);
    expect((await book.sceneText(1)).trim()).toBe(final);
  });

  it('首次出场时核对作者点名的说话人，不提前建立人物卡', async () => {
    const direction = '沈秋决定瞒住照片的事。';
    const manuscript = await fixture() + '\n沈秋说：“我收到了照片。”';
    const book = await seed(0);
    const llm = fake({ ...plan, newCharacter: '沈秋' }, manuscript);
    await expect(writeNextScene(book, llm, { direction })).rejects.toThrow('沈秋应瞒住');
    expect(await book.state()).toEqual(emptyState());
  });

  it('没有人物卡时也能检查作者明确点名并列入规划的决定', async () => {
    const evidence = '我现在就签字。';
    const decision = { evidence, verdict: '答应或照办', reason: '答应签字' };
    const llm = fake({ checks: [], decision });
    const check = await checkScene(await seed(0), llm, emptyState(), '沈秋说：“我现在就签字。”', 'check', ['沈秋'], undefined, '', '沈秋拒绝签字。');
    expect(llm.calls[0]!.prompt).toContain('核实沈秋最终的决定');
    expect(check.counted.map((x) => x.evidence)).toEqual([evidence]);
  });

  it('另一段只是明确否定或另一个人问起时，仍能只改一段', () => {
    const text = '周叙说：“挂了。”\n林晚没有挂断电话。';
    const leak = '林晚说：“我收到了照片。”\n周叙问：“照片在哪里？”';
    for (const [draft, direction] of [[text, '电话还通着。'], [leak, '林晚决定瞒住照片的事。']] as const) {
      expect(paragraphToRepair(draft, directionViolations(direction, draft, cast))?.line).toBe(draft.split('\n')[0]);
    }
  });

  it('局部修订重查全文，其他段落一字不动', async () => {
    const before = await fixture();
    const book = await seed(1);
    const final = '“你把照片倒过来。”';
    const llm = fake(plan, before, final, { checks: [] }, ex);
    const report = await writeNextScene(book, llm, { direction: ending });
    const after = await book.sceneText(1);
    expect(report.chosenAttempt).toBe(2);
    expect(after.trim()).toBe(before.slice(0, before.lastIndexOf('\n') + 1) + final);
    for (const step of ['plan', 'write-1', 'repair-2', 'check-2']) {
      expect(llm.calls.find((c) => c.step === step)?.prompt).toContain(ending);
    }
    expect(llm.calls.find((c) => c.step === 'check-2')?.prompt).toContain(after.trim());
    expect(paragraphToRepair(before, [{ reason: 'a', at: 0 }, { reason: 'b', at: before.length - 1 }])).toBeUndefined();
  });

  it('单段修订原样复述作者指令时放弃替换，同一次重试仍可写出正文', async () => {
    const direction = '电话还通着。' + ending;
    const book = await seed(1);
    const setup = await fixture();
    const final = '“你把照片倒过来。”';
    const draft = setup + '\n电话断了。\n' + final;
    const written = setup + '\n“如果再有人打来，立刻挂断。”\n' + final;
    const llm = fake(plan, draft, direction, written, { checks: [] }, ex);
    const report = await writeNextScene(book, llm, { direction });
    expect(report.chosenAttempt).toBe(2);
    expect(report.attempts).toHaveLength(2);
    expect(llm.calls.find((c) => c.step === 'write-2')?.output).toBe(written);
    expect((await book.sceneText(1)).trim()).toBe(written);
    for (const step of ['plan', 'write-1', 'write-2']) {
      expect(llm.calls.find((c) => c.step === step)?.prompt).toContain('停笔时电话仍接通');
    }
    expect(llm.calls.find((c) => c.step === 'repair-2')?.prompt).toContain('别把末句挪到这里');
  });

  it('指定末句前只去掉无信息的口头引导语，保留独立的上一句，原始输出不动', async () => {
    const direction = '最后一句逐字写“那你替谁签了字？”，到这里停笔。';
    const final = '那你替谁签了字？';
    const prefix = '她低声问：“你没到场？';
    expect(trimEndingCue(direction, prefix + '周叙，我问的是，' + final + '”', cast)).toBe(prefix + final + '”');
    for (const before of ['我问的不是，', '老高，我问的是，', '他问的是，', '如果没有人，', '你刚才问过，那我问的是，']) {
      const line = prefix + before + final + '”';
      expect(trimEndingCue(direction, line, cast)).toBe(line);
    }
    const book = await seed(0);
    const setup = await fixture();
    const raw = setup + '\n' + prefix + '我问的是，' + final + '”';
    const llm = fake(plan, raw, { checks: [] }, ex);
    await writeNextScene(book, llm, { direction });
    const saved = (await book.sceneText(1)).trim();
    expect(saved).toBe(setup + '\n' + prefix + final + '”');
    expect(llm.calls.find((c) => c.step === 'write-1')?.output).toBe(raw);
    expect(llm.calls.find((c) => c.step === 'check-1')?.prompt).toContain(saved);
  });

  it.each([true, false])('修订原样返回或仍未满足同一要求时，不重复发相同局部修订任务 %s', async (noop) => {
    const setup = await fixture();
    const last = '“你只要看就行。”';
    const final = setup + '\n“你把照片倒过来。”';
    const book = await seed(2);
    const llm = fake(plan, setup + '\n' + last, noop ? last : '“看清楚了吗？”', final, { checks: [] }, ex);
    const report = await writeNextScene(book, llm, { direction: ending });
    expect(report.chosenAttempt).toBe(noop ? 2 : 3);
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'repair-2', noop ? 'write-2' : 'write-3',
      noop ? 'check-2' : 'check-3', 'extract']);
    expect((await book.sceneText(1)).trim()).toBe(final);
  });

  it('所有稿都违反指定末句，正文和记忆保持原样，未通过的稿件单独留底', async () => {
    const before = await fixture();
    const book = await seed(0);
    const llm = fake(plan, before);
    const error = await writeNextScene(book, llm, { direction: ending }).catch((e: unknown) => e);
    expect(String(error)).toContain('未满足作者');
    expect((await readFile(join(book.dir, failedSceneOf(error)!), 'utf8')).trim()).toBe(before);
    expect(await book.state()).toEqual(emptyState());
  });
});

describe('同场日期要有两处能对上的证据', () => {
  const datedEnding = '最后一句逐字写“报纸是昨天的。”，到这里停笔。';
  const last = '报纸是昨天的。';
  it.each([
    ['今天是十月十五日。报纸上的日期是十月六日。', '10月14日'],
    ['报纸头版的日期为３月３日。今天是３月２日。', '3月1日'],
    ['报纸日期是十二月三十日。今天是一月一日。', '12月31日'],
    ['今天是5月1日。她看向报纸。日期栏显示：4月29日。', '4月30日'],
    ['她看见报纸右下角那行小字。\r\n手写的日期跳入眼帘——十月六日。\r\n今天明明是十月十五日。', '10月14日'],
  ])('作者指定相对日期，正文出现明确参照日和物件日期 %s', (prefix, right) => {
    const violations = directionViolations(datedEnding, prefix + last);
    expect(violations).toHaveLength(1);
    expect(violations[0]!.reason).toContain(right);
    expect(directionViolations(datedEnding.replace('报纸', '车票'), (prefix + last).replaceAll('报纸', '车票'))[0]!.reason).toContain(right);
  });

  it.each([
    '今天是十月十五日。报纸上的日期是十月十四日。',
    '今天是三月一日。报纸上的日期为二月二十八日。',
    '今天是三月一日。报纸上的日期为二月二十九日。',
    '今天是5月1日。报纸日期是4月30日。',
    '今天是十月十五日。报纸报道的开庭日期是十月六日。',
    '今天是十月十五日。她看了报纸，又翻出车票。日期是十月六日。',
    '今天是十月十五日。她看了报纸和车票。日期是十月六日。',
    '今天是十月十五日。她看了报纸。又看了收据。日期是十月六日。',
    '今天是十月十五日。另一份报纸上的日期是十月六日。',
    '今天是十月十五日。报纸上的日期是十月六日。翌日，',
    '今天是十月十五日。她梦见报纸上的日期是十月六日。',
    '“今天是十月十五日。”他说。报纸上的日期是十月六日。',
    '今天是十月十五日。她说：“报纸上的日期是十月六日。”',
    '今天是十月十五日。报纸上的日期是十月六日。她发现自己看错了。',
    '今天是十月十五日。报纸上的日期是十月六日。另一张是七月七日。',
    '报纸上的日期是十月六日。',
  ])('日历相符、年份未知、说话人、不同日期和物件均不猜 %s', (prefix) => {
    expect(directionViolations(datedEnding, prefix + '\n' + last)).toEqual([]);
  });

  it('末句是台词或作者有意安排矛盾时不替人物判真伪', () => {
    const prefix = '今天是十月十五日。报纸上的日期是十月六日。';
    expect(directionViolations(datedEnding, prefix + '周叙说：“' + last + '”')).toEqual([]);
    expect(directionViolations('故意让日期对不上。' + datedEnding, prefix + last)).toEqual([]);
    expect(directionViolations('保持原文。', prefix + last)).toEqual([]);
  });

  it('两次机会先修印错的日期，再补接听时段，保留逐字末句和其他段落', async () => {
    const book = await seed(2);
    const start = await fixture();
    const when = '“分机号6042。”';
    const fixed = '“分机号6042，只在夜间接听。”';
    const date = '报纸上的日期是十月六日。';
    const correct = '报纸上的日期是十月十四日。';
    const text = [start, when, date, '今天是十月十五日。', last].join('\n');
    const direction = '周叙说出只在夜间接听的分机号，号码必须是 6042。' + datedEnding;
    const llm = fake(plan, text, correct, fixed, { checks: [], dates: [] }, ex);
    await writeNextScene(book, llm, { direction });
    expect(llm.calls.map((c) => c.step)).toEqual(['plan', 'write-1', 'repair-2', 'repair-3', 'check-3', 'extract']);
    expect(llm.calls[2]!.prompt).toContain('10月14日');
    expect((await book.sceneText(1)).trim()).toBe(text.replace(date, correct).replace(when, fixed));
  });

  it('只有日期与逐字末句冲突的版本时不把错误稿写进正文和状态', async () => {
    const book = await seed(0);
    const text = await fixture() + '\n报纸上的日期是十月六日。今天是十月十五日。\n' + last;
    await expect(writeNextScene(book, fake(plan, text), { direction: datedEnding })).rejects.toThrow('10月14日');
    expect(await book.state()).toEqual(emptyState());
  });

  const fact = '林晚拿出那张车票，发车日期是前天。';
  const evidence = '车票上的发车日期是昨天。';
  const conflict = { fact, evidence, subject: '车票', verdict: '矛盾', reason: '同一张车票的发车日期不同。' };
  const pair = { earlier: fact, later: evidence, subject: conflict.subject, verdict: conflict.verdict, reason: conflict.reason };
  it('提问范围取到上限时仍能看到完整的日期校对要求', async () => {
    const llm = fake({ checks: [], dates: [], topics: [] });
    const direction = '林晚只能询问' + '班'.repeat(50);
    const part = await checkScene(await seed(0), llm, emptyState(), fact + evidence, 'check', [], undefined, '', direction);
    expect(part.sections.vars.scope).toContain('另填 topics');
    expect(part.sections.vars.scope).toMatch(/没有填 \[\]。$/u);
  });
  it('在原有校对里核对，不把新稿当成外部事实，复核标记为建议', async () => {
    const llm = fake({ checks: [conflict], dates: [pair, pair] });
    const part = await checkScene(await seed(0), llm, emptyState(), fact + '\n' + evidence);
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]!.prompt).toContain('另填 dates');
    expect(llm.calls[0]!.prompt).toContain('earlier、later');
    expect(part.counted).toEqual([{ type: '矛盾', fact: '本场前文“' + fact + '”', claim: conflict.reason, evidence }]);
    expect(part.dropped).toHaveLength(2);
  });
  it('代词能从紧邻的上句补全物名，参照日与物件日期分别核对', async () => {
    const prev = '她翻出那封旧信件。';
    const first = '那是她前天读过的信。';
    const last = '今天是十五号。那封信件是昨天才写的。';
    const check = { earlier: first, later: last, subject: '旧信件', verdict: '矛盾', reason: '信件写成前就读过了。' };
    const llm = fake({ checks: [], dates: [check] });
    const part = await checkScene(await seed(0), llm, emptyState(), prev + first + last);
    expect(part.counted).toEqual([{ type: '矛盾', fact: '本场前文“' + prev + first + '”', claim: check.reason, evidence: last }]);
  });
  it.each([
    ['她拿出旧信件。她又拿出一张收据。', '那封信件是昨天才写的。'],
    ['她拿出两封旧信件。', '那封信件是昨天才写的。'],
    ['她拿出收据和旧信件。', '那封信件是昨天才写的。'],
    ['她梦见自己翻出旧信件。', '那封信件是昨天才写的。'],
    ['她翻出旧信件。', '那封新信件是昨天才写的。'],
    ['她翻出旧信件。', '今天又下雨了。那封信件是昨天才写的。'],
  ])('不越过别的物品、梦境或不明确的日期去找指代 %s%s', async (prev, last) => {
    const first = '那是她前天读过的信。';
    const llm = fake({ checks: [], dates: [{ ...pair, earlier: first, later: last, subject: '旧信件' }] });
    const part = await checkScene(await seed(0), llm, emptyState(), prev + first + last);
    expect(part.counted).toEqual([]);
  });
  it.each([
    [fact, '另一张车票的发车日期是昨天。'],
    [fact + '一夜过去。', evidence],
    [fact, '他改口说，车票上的发车日期是昨天。'],
    [fact, '那张收据的日期是昨天。'],
    [fact, '车票的发车日期是前日。'],
    [fact, '车票上的发车日期似乎是昨天。'],
    [fact, '她在梦中看到车票上的发车日期是昨天。'],
  ])('区分故事中的变化、指代、推测和口误 %s%s', async (first, last) => {
    const text = first + last;
    const llm = fake({ checks: [], dates: [{ ...pair, later: last }] });
    const part = await checkScene(await seed(0), llm, emptyState(), text);
    expect(part.counted).toHaveLength(0);
  });
  it('日期部分不能引用不存在的原句、同一处原句或把原句顺序颠倒', async () => {
    const llm = fake({ checks: [], dates: [
      { ...pair, later: '车票上的发车日期是明天。' },
      { ...pair, later: fact },
      { ...pair, earlier: evidence, later: fact },
      { ...pair, reason: '前后没有矛盾' },
    ] });
    const part = await checkScene(await seed(0), llm, emptyState(), fact + evidence);
    expect(part.counted).toEqual([]);
    expect(part.dropped).toHaveLength(4);
  });
});

describe('数字的归属和引号内的否定', () => {
  const source = '林晚拿了两把钥匙，周叙拿了三把钥匙。';
  it('挪动句子不改变归属，互换数值就拦下', () => {
    const changed = '林晚拿了三把钥匙，周叙拿了两把钥匙。';
    expect(changedBinding(source, '周叙拿了三把钥匙。林晚拿了两把钥匙。')).toBeUndefined();
    expect(changedBinding(source, '林晚领走了三把钥匙，周叙领走了两把钥匙。', cast)).toBeTruthy();
    expect(quantityConflict('林晚拿了三把钥匙', source)).toBe(true);
    expect(assistProblems('polish', source, changed, emptyState()).join()).toContain('数字和原稿对应不上');
    expect(changedBinding('时间是12:23。', '时间是23:12。')).toBeTruthy();
    expect(quantityConflict('温度是15℃', '温度是-15℃')).toBe(true);
    expect(changedBinding('温度是-15℃', '温度是+15℃')).toBeTruthy();
  });
  it('框架中的原话不能把否定改成肯定', () => {
    const problem = assistProblems('expand', '他说：“我昨天没有去过北岸灯塔。”', '他压低声音，指着门后那把雨伞说：“我昨天确实去过北岸灯塔。”', emptyState());
    expect(problem.join()).toContain('写好的话没用上');
  });
});

describe('对照场次计划验收', () => {
  it.each([
    ['赵岩早已知道开船时间。', 1, '知道', '赵岩早已知道开船时间。', '赵岩已知情。'],
    ['赵岩还不知道开船时间。', 1, '不知道', '赵岩还不知道开船时间。', '赵岩当时并不知情。'],
    ['安芸知道开船时间。', 1, '知道', '安芸知道开船时间。', '没有足够的依据'],
    ['赵岩还不知道开船时间。', 1, '知道', '赵岩还不知道开船时间。', '没有足够的依据'],
    ['赵岩早已知道开船时间。', 1, '不知道', '赵岩早已知道开船时间。', '没有足够的依据'],
    ['赵岩问起了开船时间。', 1, '知道', '赵岩问起了开船时间。', '没有足够的依据'],
    ['赵岩知道票价，安芸知道开船时间。', 1, '知道', '赵岩知道票价，安芸知道开船时间。', '没有足够的依据'],
    ['赵岩知道票价。', 1, '知道', '赵岩知道开船时间。', '没有足够的依据'],
    ['赵岩知道票价。', 2, '知道', '船是凌晨三点开的。', '没有足够的依据'],
    ['赵岩知道票价。', 3, '知道', '赵岩终于知道开船时间。', '没有足够的依据'],
    ['安芸说：“赵岩知道开船时间。”', 1, '知道', '赵岩知道开船时间。', '没有足够的依据'],
  ] as const)('答复先核对本人、知情方向、场次和原文，再送到界面 %s / %s / %s', async (first, scene, status, evidence, result) => {
    const book = await seed(0);
    const state = emptyState();
    const dialogue = '赵岩问：“开船时间是什么时候？”\n安芸没有立刻回答。船是凌晨三点开的。';
    state.characters = ['赵岩', '安芸'].map((name) => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 }));
    for (const [i, text] of [first, dialogue, '赵岩终于知道开船时间。'].entries()) {
      state.scenes.push({ index: i + 1, source: 'imported', createdAt: 'v' + i, chars: text.length,
        summary: i === 1 ? '赵岩确认了开船时间。' : '河畔下雨。' });
      await book.commit(text, state);
    }
    const llm = fake({ scene, status, evidence });
    const deltas: string[] = [];
    const answer = await askBook(book, llm, '到第2场结束，赵岩知道开船时间了吗？他从哪里知道的？', (d) => deltas.push(d));
    expect(llm.calls).toHaveLength(1);
    expect(answer).toContain(result);
    if (result === '没有足够的依据') expect(answer).toContain('第2场，赵岩问“开船时间是什么时候？”');
    else expect(answer).toContain('第1场原文“' + first + '”');
    expect(deltas).toEqual([answer]);
  });

  it('摘要本来正确时也核对未答的问话，别名能指向本人，另一个人的知情问题仍独立', async () => {
    const book = await seed(0);
    const state = emptyState();
    const text = '老赵问：“开船时间定下来了吗？”安芸没有回答。';
    const summary = '老赵询问开船时间。';
    state.scenes.push({ index: 1, source: 'imported', createdAt: 'r1', chars: text.length, summary });
    state.characters = ['赵岩', '安芸'].map((name, i) => ({ name, traits: '', status: '', aliases: i ? [] : ['老赵'], firstScene: 1, lastScene: 1 }));
    await book.commit(text, state);
    const llm = fake({ status: '知道', scene: 1, evidence: text }, '没有交代安芸的情况。', '没有交代票价。');
    expect(await askBook(book, llm, '赵岩知道开船时间吗？')).toContain('老赵问“开船时间定下来了吗？”');
    expect(await askBook(book, llm, '安芸知道开船时间吗？')).toBe('没有交代安芸的情况。');
    expect(await askBook(book, llm, '赵岩知道票价吗？')).toBe('没有交代票价。');
    expect(llm.calls.every((c) => c.prompt.includes(summary))).toBe(true);
  });

  it('模型没有给出结构化证据时只展示可核对的原话，连接失败仍报错', async () => {
    const state = emptyState();
    const book = await seed(0);
    const text = '顾明问：“轮渡几点开？”门卫没有回答。';
    const question = '顾明知道轮渡几点开吗？';
    state.scenes.push({ index: 1, source: 'imported', createdAt: 'r1', chars: text.length, summary: '顾明问起轮渡。' });
    state.characters = [{ name: '顾明', traits: '', status: '', firstScene: 1, lastScene: 1 }];
    await book.commit(text, state);
    const llm = fake('顾明显然知道。');
    const deltas: string[] = [];
    const answer = await askBook(book, llm, question, (d) => deltas.push(d));
    expect(answer).toContain('模型没有返回可核对的记录');
    expect(answer).toContain('顾明问“轮渡几点开？”');
    expect(deltas).toEqual([answer]);
    expect(answer).not.toContain('显然知道');
    llm.call = async () => { throw new LlmError('连接失败'); };
    await expect(askBook(book, llm, question)).rejects.toThrow('连接失败');
  });

  it('旧书把提问写成确认时，问答和续写共用原文，追问知情才提示查传递途径', async () => {
    const book = await seed(0);
    const state = emptyState();
    const text = '赵岩问：“船几点开？”\n安芸没有立刻回答。船是凌晨三点开的。';
    const summary = '赵岩确认了开船时间。';
    state.scenes.push({ index: 1, source: 'imported', createdAt: 'r1', chars: text.length, summary });
    state.characters = ['赵岩', '安芸'].map((name) => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 }));
    await book.commit(text, state);
    const llm = fake({ status: '未交代', scene: 0, evidence: '' }, '三点。', '三点，另一问没有交代。', plan, await fixture(), { checks: [] }, ex);
    expect(await askBook(book, llm, '赵岩怎么知道几点开船？')).toContain('没有足够的依据');
    await askBook(book, llm, '船几点开？');
    expect(await askBook(book, llm, '赵岩知道几点开船吗？船几点开？')).toBe('三点，另一问没有交代。');
    await writeNextScene(book, llm, { direction: '接着写。' });
    expect(llm.calls[0]?.prompt).toContain('核对信息如何传到本人');
    expect(llm.calls[1]?.prompt).not.toContain('核对信息如何传到本人');
    for (const c of llm.calls.filter((c) => ['ask', 'plan', 'write-1', 'check-1'].includes(c.step))) {
      expect(c.prompt).toContain('提问后未见明确答复');
      expect(c.prompt).not.toContain(summary);
    }
    expect((await book.state()).scenes[0]!.summary).toBe(summary);
  });

  it.each(['林晚在雨声中执行了指令。', '通话结束时，林晚沉默不语。'])('不能靠摘要提前写出下一场的动作 %s', async (summary) => {
    const book = await seed(0);
    const last = '“你把照片倒过来。”';
    const draft = await fixture() + '\n' + last;
    const llm = fake(plan, draft, { checks: [] }, { ...ex, summary });
    const scene = await writeNextScene(book, llm, { direction: ending });
    expect(scene.rejected).toContainEqual(expect.objectContaining({ kind: '摘要', text: summary }));
    const stored = (await book.state()).scenes[0]!.summary;
    expect(stored).toContain(last);
    expect(stored.length).toBeLessThanOrEqual(160);
    expect((await book.sceneText(1)).trim()).toBe(draft);
    const follow = fake('还没有。', plan, await readFile('test/fixtures/opening.txt', 'utf8'), { checks: [] }, ex);
    await askBook(book, follow, '林晚做了什么？');
    await writeNextScene(book, follow, { direction: '接着写。' });
    for (const step of ['ask', 'plan', 'write-1', 'check-1']) {
      const full = follow.calls.find((call) => call.step === step)!.prompt;
      expect(full).not.toContain(summary);
      expect(full).toContain(stored);
    }
  });

  it('末句完整时按指定位置停笔，裁判说后面还有文字也要回到原稿核实', async () => {
    const book = await seed(0);
    const final = (await fixture()) + '\n“你把照片倒过来。”';
    const raw = final + '\n林晚握着手机，低头照做了。';
    const check = { fact: '最后一句逐字写“你把照片倒过来。”', reason: '正文中该句后还有叙述性文字，未在此处停笔。',
      evidence: '你把照片倒过来。', verdict: '矛盾' };
    const llm = fake(plan, raw, { checks: [check] }, ex);
    const report = await writeNextScene(book, llm, { direction: ending });
    expect((await book.sceneText(1)).trim()).toEqual(final);
    expect(report.issues).toEqual([]);
    expect(llm.calls.find((c) => c.step === 'write-1')!.output).toBe(raw);
    expect(llm.calls.find((c) => c.step === 'check-1')!.prompt).not.toContain('低头照做');
    const early = '“你把照片倒过来。”\n' + await fixture();
    expect(stopAtEnding(ending, early)).toBe(early);
    const repeated = '“你把照片倒过来。”\n' + raw;
    expect(stopAtEnding(ending, repeated)).toBe(repeated);
    expect(stopAtEnding('不要以“你把照片倒过来。”结尾', raw)).toBe(raw);
  });

  it.each([['。', '句号'], ['？', '问号'], ['！', '感叹号']])('原稿和证据都包含末尾的%s时，排除缺少%s的误报，保留其他问题', (mark, name) => {
    const line = '你确定' + mark;
    const fact = '最后一句逐字写“' + line + '”';
    const text = '她开口了。\n“' + line + '”';
    const check = { fact, evidence: line, reason: '正文该句缺少' + name + '，与要求逐字一致不符。', verdict: '矛盾' as const };
    expect(mistakenEndingCheck(fact, text, check)).toBe(true);
    expect(mistakenEndingCheck(fact, text.replace(line, '你确定'), check)).toBe(false);
    expect(mistakenEndingCheck(fact, text, { ...check, reason: '缺少' + name + '，而且说话人不对。' })).toBe(false);
    expect(mistakenEndingCheck(fact, text, { ...check, reason: '说这句话的人换了，违反人物限制。' })).toBe(false);
    expect(mistakenEndingCheck(fact, text + '\n门开了。', check)).toBe(false);
  });

  it('本场选择、代价和结果只记录能在最终版本找到的原句', async () => {
    const book = await seed(0);
    const text = await fixture();
    const choice = '林晚放下手机，走到窗边';
    const turn = { choice: '林晚去窗边', cost: '她失去了原件', result: '楼下的人走了' };
    const llm = fake({ ...plan, turn }, text, { checks: [], performed: { choice, cost: turn.cost, result: '' } }, ex);
    const report = await writeNextScene(book, llm, { direction: '推进调查' });
    const state = await book.state();
    expect(state.scenes[0]!.turn).toEqual(turn);
    expect(state.scenes[0]!.performed).toEqual([{ field: 'choice', evidence: choice,
      origin: { scene: 1, revision: report.revision, start: 0, end: choice.length } }]);
    expect(state.facts).toHaveLength(0);
    expect(llm.calls.find((c) => c.step === 'check-1')?.prompt).toContain(turn.cost);
  });

  it('校对提出越界问句时，只收逐字引文并排除作者指定的话', async () => {
    const unsaid = '林晚把“档案袋在哪里？”咽了回去。';
    const disputed = [{ evidence: '档案袋在哪里？', verdict: '越界' as const, reason: '只问值班记录' }];
    expect(topicChecks('林晚只问值班记录。', unsaid, disputed)).toEqual([]);
    expect(topicChecks('林晚只问值班记录。', unsaid + '她终于开口：“档案袋在哪里？”', disputed)).toHaveLength(1);
    const direction = '林晚只问值班记录。最后一句逐字写“那你替谁签了字？”';
    const evidence = '谁封了楼下的路？';
    const reason = '把话题引到了封路命令';
    const topics = [evidence, '那你替谁签了字？', '谁丢了那把钥匙？'].map((s) => ({ evidence: s, reason, verdict: '越界' as const }));
    const line = '林晚问：“' + evidence + '”\n“那你替谁签了字？”';
    expect(questionLimit('她不只问值班记录。')).toBeUndefined();
    expect(topicChecks(direction, line, topics).map((x) => x.evidence)).toEqual([evidence]);
    const book = await seed(0);
    const llm = fake(plan, (await fixture()) + '\n' + line, { checks: [], topics });
    await expect(writeNextScene(book, llm, { direction })).rejects.toThrow(reason);
    for (const step of ['plan', 'write-1']) {
      const prompt = llm.calls.find((call) => call.step === step)!.prompt;
      expect(prompt).toContain('作者限定“只问值班记录”');
      expect(prompt).toContain('即使对方提到旁人');
    }
    expect(llm.calls.find((call) => call.step === 'check-1')!.prompt).toContain('追问关联的另一件事也越界');
    expect(await book.state()).toEqual(emptyState());
  });

  it.each([
    ['另有所指', '纸质记录上只有一个签名', '纸质记录上', false],
    ['可以得知', '桌上放着失踪者的相片', '纸质记录上', true],
    ['不确定', '不确定', '纸质记录上', true],
    ['另有所指', '纸质记录上只有一个签名', '这句并不存在', true],
    ['另有所指', '她收到了一张照片', '纸质记录上', true],
    ['另有所指', '', '纸质记录上', true],
    ['坏回复', '', '', true],
  ] as const)('独立复核间接泄密的台词，须有同一句证据方可排除误判 %s / %s / %s', async (verdict, received, quote, counted) => {
    const fact = '林晚决定瞒住照片的事';
    const evidence = '我记得档案里那份纸质记录上只有一个签名';
    const scene = '林晚说：“' + evidence + '。”';
    const issue = { fact, reason: '从她见过记录推断她暴露了来源', evidence, verdict: '矛盾' };
    const llm = fake({ checks: [issue] }, { verdict, received, evidence: quote });
    const result = await checkScene(await seed(0), llm, emptyState(), scene, 'check', cast, undefined, '', fact + '。');
    expect(llm.calls[1]!.step).toBe('verify-disclosure-check');
    expect(llm.calls[1]!.prompt).toContain(evidence);
    expect(llm.calls[1]!.prompt).not.toContain(issue.reason);
    expect(result.counted).toHaveLength(counted ? 1 : 0);
    if (!counted) expect(result.dropped).toContainEqual(issue);
  });

  it.each([
    ['我拿到照片了', '林晚说：“我拿到照片了。”'],
    ['门外有人在等', '林晚说：“门外有人在等，他们也见过照片。”'],
    ['我看见了那张旧相片', '林晚说：“我看见了那张旧相片。”\n小吴说：“我看见了那张旧相片。”'],
    ['林晚递出那张相片', '林晚递出那张相片。'],
  ])('直接点名秘密、引文不唯一或叙述动作，不让二次判断豁免 %s', async (evidence, scene) => {
    const fact = '林晚不透露照片的事';
    const llm = fake({ checks: [{ fact, reason: '泄密', evidence, verdict: '矛盾' }] });
    const result = await checkScene(await seed(0), llm, emptyState(), scene, 'check', cast, undefined, '', fact);
    expect(llm.calls).toHaveLength(1);
    expect(result.counted).toHaveLength(1);
  });

  it('换称谓泄密，独立复核指出暗指的东西后仍不能保存', async () => {
    const fact = '林晚决定瞒住照片的事';
    const evidence = '那张合影就在这里';
    const book = await seed(0);
    const llm = fake(plan, await fixture() + '\n林晚说：“' + evidence + '。”', {
      checks: [{ fact, reason: '合影就是她不该透露的东西', evidence, verdict: '矛盾' }] },
      { received: '林晚手里有合影', verdict: '可以得知', evidence });
    await expect(writeNextScene(book, llm, { direction: fact })).rejects.toThrow('合影就是她不该透露的东西');
    expect(llm.calls.at(-1)!.step).toBe('verify-disclosure-check-1');
    expect((await book.state()).scenes).toEqual([]);
  });

  it('校对指出追问越界，整场重写可以舍弃计划中引向另一件事的铺垫', async () => {
    const direction = '林晚只问值班记录。';
    const setup = await fixture();
    const old = '林晚问：“谁后来搬走了？”';
    const topics = [{ evidence: '谁后来搬走了？', verdict: '越界', reason: '追问了别人的住处。' }];
    const fixed = setup + '\n林晚问：“当晚谁值班？”';
    const llm = fake(plan, setup + '\n' + old, { checks: [], topics }, old, fixed, { checks: [], topics: [] }, { reviews: [] }, ex);
    const book = await seed(1);
    const result = await writeNextScene(book, llm, { direction });
    expect(result.chosenAttempt).toBe(2);
    expect(llm.calls.find((c) => c.step === 'write-1')!.prompt).not.toContain('上稿追问越界');
    expect(llm.calls.find((c) => c.step === 'repair-2')?.prompt).toContain('去掉越界问话“谁后来搬走了？”');
    expect(llm.calls.find((c) => c.step === 'write-2')!.prompt).toContain('跳过计划中引向别的事情的情节点');
    expect((await book.sceneText(1)).trim()).toBe(fixed);
  });

  it('只认实际列出的问句编号，通用校对和范围核对重复指出同一句只算一次', async () => {
    const direction = '小月只问失火当晚的登记表';
    const quote = '他后来去了什么地方？';
    const scene = '小月问：“当晚谁来过？保安呢？”她忍住了“你家在哪儿？”这句没说出口的话，又问：“' + quote + '”';
    const issue = { fact: direction, evidence: quote, verdict: '矛盾', reason: '问的是以后的去向。' };
    const topics = ['Q3 ' + quote, 'Q1 ' + quote, 'Q4', 'Q0', 'Q999'].map((evidence) => ({ evidence, verdict: '越界', reason: issue.reason }));
    const wider = { ...issue, fact: '只问失火当晚的登记表', evidence: '又问：“' + quote + '”' };
    for (const checks of [[issue], [wider], []]) {
      const llm = fake({ checks, topics });
      const result = await checkScene(await seed(0), llm, emptyState(), scene, 'check', [], undefined, '', direction);
      expect(result.sections.vars.questionList).toContain('Q1 当晚谁来过？\nQ2 保安呢？\nQ3 ' + quote);
      expect(result.sections.vars.questionList).not.toContain('你家在哪儿');
      expect(result.counted).toHaveLength(1);
      expect(result.counted[0]?.evidence).toBe(quote);
    }
  });

  it('问句清单放不下时仍按整句截断，不能猜没列出的编号', async () => {
    const direction = '许航只问船票。';
    const question = (i: number) => '为什么第' + i + '条渡船晚点了？';
    const scene = Array.from({ length: 50 }, (_, i) => '“' + question(i) + '”').join('\n');
    const llm = fake({ checks: [], topics: [{ evidence: 'Q50', verdict: '越界', reason: '问渡船' }] },
      { reviews: [{ id: 'Q50', speaker: '许航', needed: '渡船班次', verdict: '需要别的事' }] });
    const result = await checkScene(await seed(0), llm, emptyState(), scene, 'check', [], undefined, '', direction);
    expect(result.sections.vars.questionList).toMatch(/晚点了？$/u);
    expect(result.sections.vars.questionList).not.toContain('Q50');
    expect(result.counted).toHaveLength(0);
    expect(llm.calls.at(-1)?.prompt).not.toContain('Q50');
  });

  it('多次追问通过通用校对后，按回答每句所需的资料另行核对，保留指定末句', async () => {
    const direction = '顾明只问案发当晚的值班记录。最后一句逐字写“那你替谁签了字？”';
    const scene = '顾明问：“当时谁值班？”\n“老林。”\n“他后来调走了吧？”\n“那你替谁签了字？”';
    const topics = ['Q1', 'Q2', 'Q3'].map((evidence) => ({ evidence, speaker: '顾明', verdict: '范围内', reason: '涉及值班的人。' }));
    const llm = fake({ checks: [], topics }, { reviews: [
      { id: 'Q1', speaker: '顾明', needed: '当晚值班表', verdict: '直接可答' },
      { id: 'Q2', speaker: '顾明', needed: '事后的人事档案', verdict: '需要别的事' },
      { id: 'Q3', speaker: '顾明', needed: '签字手续', verdict: '需要别的事' },
    ] });
    const plan = { choice: '想问后续去向', result: '发现调动', cost: '' };
    const result = await checkScene(await seed(0), llm, emptyState(), scene, 'check', [], undefined, '', direction, plan);
    expect(llm.calls.map((c) => c.step)).toEqual(['check', 'verify-topics-check']);
    expect(llm.calls[1]?.prompt).not.toContain(plan.choice);
    expect(result.counted.map((v) => v.evidence)).toEqual(['他后来调走了吧？']);
    expect(result.counted[0]?.claim).toContain('事后的人事档案');
  });

  it('独立复核只看尚待核对的编号，区分同一晚的两份不同记录', async () => {
    const state = emptyState();
    state.characters = cast.map((name) => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 }));
    const direction = '林晚决定瞒住照片，只问案发那晚的值班记录。最后一句逐字写“那你替谁签了字？”';
    const scene = '林晚问：“那晚只有你值班？”\n周叙反问：“你住哪儿？”\n林晚问：“封存案卷要两人签字，那道手续是怎么走的？”\n“那你替谁签了字？”';
    const llm = fake({ checks: [], topics: [] }, { reviews: [
      { id: 'Q1', speaker: '林晚', needed: '当晚值班记录', verdict: '直接可答' },
      { id: 'Q3', speaker: '林晚', needed: '卷宗封存手续', verdict: '需要别的事' },
      { id: 'Q2', speaker: '林晚', needed: '住址', verdict: '需要别的事' },
    ] });
    const call = llm.call.bind(llm);
    let schema;
    llm.call = async (req) => {
      if (req.step.startsWith('verify-topics')) schema = req.json?.schema;
      return call(req);
    };
    const result = await checkScene(await seed(0), llm, state, scene, 'check', [], undefined, '', direction);
    expect(llm.calls[1]?.prompt).toContain('只限制林晚');
    expect(llm.calls[1]?.prompt).toContain('Q1 那晚只有你值班？\nQ3 封存案卷要两人签字，那道手续是怎么走的？');
    expect(llm.calls[1]?.prompt).not.toMatch(/Q2|Q4/);
    expect(schema).toMatchObject({ properties: { reviews: { maxItems: 2, items: { properties: {
      id: { enum: ['Q1', 'Q3'] }, verdict: { enum: ['直接可答', '需要别的事', '不确定'] },
    } } } } });
    expect(result.counted.map((i) => i.evidence)).toEqual(['封存案卷要两人签字，那道手续是怎么走的？']);
  });

  it('别人的反问、差点问出口的话和又咽回去的话均不越界，同一个人用别名称呼仍受限', async () => {
    const direction = '顾明只问值班记录。';
    const scene = '顾明问：“今晚谁当班？”\n陈然反问：“你家在哪里？”\n顾明差点脱口问他“你住得远吗？”，最终作罢。'
      + '\n“车还开吗？”，又把那句话咽了回去。\n顾明又问：“你在哪里读的大学？”';
    const state = emptyState();
    state.characters = ['顾明', '陈然'].map((name, i) => ({ name, aliases: i ? [] : ['小顾'], traits: '', status: '', firstScene: 1, lastScene: 1 }));
    const llm = fake({ checks: [], topics: [{ evidence: 'Q2', speaker: '陈然', reason: '问住址', verdict: '越界' }] }, { reviews: [
      { id: 'Q2', speaker: '陈然', needed: '对方的现住址', verdict: '需要别的事' },
      { id: 'Q3', speaker: '小顾', needed: '对方的学历', verdict: '需要别的事' },
    ] });
    const result = await checkScene(await seed(0), llm, state, scene, 'check', [], undefined, '', direction);
    expect(result.sections.vars.questionList).toContain('Q3 你在哪里读的大学？');
    expect(result.counted.map((i) => i.evidence)).toEqual(['你在哪里读的大学？']);
  });

  it.each(['周叙反问：“你还住在原来的地方吗？”', '“你还住在原来的地方吗？”周叙问道。'])('漏填或错报说话人时按正文署名排除反问 %s', async (reply) => {
    const direction = '林晚决定瞒住照片的事，只问当晚的值班记录。';
    const state = emptyState();
    state.characters = cast.map((name) => ({ name, traits: '', status: '', firstScene: 1, lastScene: 1 }));
    const scene = '林晚问：“当晚谁值班？”\n' + reply + '\n林晚差点脱口问他“你后来去了哪里？”，又把那句话咽了回去。';
    const issue = { fact: '只问当晚的值班记录', reason: '问了居住地', evidence: '你还住在原来的地方吗？', verdict: '矛盾' };
    const topic = { evidence: 'Q2', reason: issue.reason, verdict: '越界' };
    const llm = fake({ checks: [issue], topics: [topic, { ...topic, speaker: '林晚' }] });
    const result = await checkScene(await seed(0), llm, state, scene, 'check', [], undefined, '', direction);
    expect(result.counted).toEqual([]);
    expect(result.dropped).toContainEqual(issue);
    expect(llm.calls).toHaveLength(1);
  });

  it('两人重复同一句问题时，按编号找到对应的别名，不让模型给两句互换说话人', async () => {
    const direction = '林晚只问当晚值班记录。';
    const state = emptyState();
    state.characters = cast.map((name, i) => ({ name, aliases: i ? [] : ['小晚'], traits: '', status: '', firstScene: 1, lastScene: 1 }));
    const scene = '周叙问：“去年你调走了？”\n小晚追问：“去年你调走了？”';
    const llm = fake({ checks: [], topics: [
      { evidence: 'Q1', speaker: '林晚', reason: '第一句', verdict: '越界' },
      { evidence: 'Q2', speaker: '周叙', reason: '第二句', verdict: '越界' },
    ] });
    const result = await checkScene(await seed(0), llm, state, scene, 'check', [], undefined, '', direction);
    expect(result.counted.map((i) => i.claim)).toEqual(['第二句']);
  });

  it('复核前后意见冲突不硬拦。只有一句额外提问时不多发请求', async () => {
    const direction = '顾明只问当晚的车次。末句用“买票吗？”';
    const one = '“车几点开？”\n“买票吗？”';
    const book = await seed(0);
    const entry = { id: 'Q1', speaker: '顾明', needed: '发车日期', verdict: '需要别的事' };
    const llm = fake({ checks: [] }, { checks: [] }, { reviews: [entry, { ...entry, verdict: '直接可答' }] });
    await checkScene(book, llm, emptyState(), one, 'check', [], undefined, '', direction);
    expect(llm.calls).toHaveLength(1);
    const result = await checkScene(book, llm, emptyState(), '“几点进站？”\n' + one, 'check', [], undefined, '', direction);
    expect(llm.calls).toHaveLength(3);
    expect(result.counted).toEqual([]);
  });

  it('只记真正发给规划的轮换建议，没选的建议不算已计划或已推进', async () => {
    const book = await seed(0);
    const old = emptyState();
    old.nextHookId = 4;
    for (const id of ['H1', 'H2', 'H3']) {
      old.hooks.push({ id, text: '街口发生了什么' + id.slice(1) + '？', opened: 1, status: 'open' });
    }
    for (let index = 1; index <= 6; index++) {
      old.scenes.push({ index, source: 'imported', summary: '街角', chars: 5, createdAt: 'r' + index });
      await book.commit('街角起风。', old);
    }
    const llm = fake(plan, await fixture(), { checks: [] }, ex);
    await writeNextScene(book, llm);
    const prompt = llm.calls.find((c) => c.step === 'plan')!.prompt;
    expect(prompt).toContain('可考虑推进 H1');
    expect(prompt).toContain('可考虑推进 H2');
    expect(prompt).not.toContain('可考虑推进 H3');
    const saved = await book.state();
    expect(saved.scenes.at(-1)?.suggestedHooks).toEqual(['H1', 'H2']);
    expect(saved.scenes.at(-1)?.plannedHooks).toBeUndefined();
    expect(saved.hooks).toEqual(old.hooks);
  });

  it('暂不揭晓的主线可以推进，但不能直接把答案写进正文', async () => {
    const book = await seed(0);
    const old = emptyState();
    old.nextHookId = 2;
    old.hooks.push({ id: 'H1', text: '那年谁失踪了？', opened: 1, status: 'open' });
    old.scenes.push({ index: 1, source: 'imported', summary: '街角有人走失', chars: 7, createdAt: 'r1' });
    await book.commit('街角有人走失。', old);
    await book.setControlDoc('focus', '暂不揭晓 H1');
    const evidence = '那年林晓十五岁，失踪时身上穿的正是那件蓝色校服。';
    const update = { id: 'H1', part: 1, kind: 'answer', text: '林晓', evidence };
    const llm = fake(plan, await fixture(), { checks: [] }, { ...ex, hookUpdates: [update] },
      { checks: [{ key: 'H0', verdict: 'confirmed', answer: '林晓', evidence, missing: '' }] });
    await expect(writeNextScene(book, llm)).rejects.toThrow('暂不揭晓');
    expect(llm.calls.find((c) => c.step === 'write-1')!.prompt).toContain('暂不揭晓：那年谁失踪了？');
    expect(await book.state()).toEqual(old);
  });
});
