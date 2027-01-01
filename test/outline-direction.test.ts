import { expect, test } from 'vitest';
import { directionViolations, mistakenEndingCheck, stopAtEnding } from '../src/intent.js';
import { callBeats, outlineDirection } from '../src/outline-direction.js';

const fact = '保留男人最后那句原话，问完就停笔';
const request = '把小夫妻等着退钱那点尴尬写出来。' + fact + '，来电人是谁先不揭。';
const question = '“那你下午拆下来的那部，送去哪儿了？”';
const frame = '她只说了句“先生，您等一下”，还没说转不了，男人就问：' + question;

test('框架里的末句能收住续写，也能排除把问句前的叙述当成问句后描写的误报', () => {
  const direction = outlineDirection(request, frame + '\n', 'zh');
  const evidence = '他问了一句让林穗后脊发凉的话：' + question;
  const reason = '正文在男人提问后增加了叙述性描写（“让林穗后脊发凉”），未严格停在对话结束处。';
  const check = { fact, evidence, reason, verdict: '矛盾' as const };
  expect(direction.startsWith(request)).toBe(true);
  expect(outlineDirection('她只说“请稍等”。' + request, frame, 'zh')).toContain(question);
  expect(outlineDirection(direction, frame, 'zh')).toBe(direction);
  expect(stopAtEnding(direction, evidence + '她愣住了。')).toBe(evidence);
  expect(mistakenEndingCheck(direction, evidence, check)).toBe(true);
  expect(mistakenEndingCheck(direction, evidence + '她愣住了。', check)).toBe(false);
  expect(directionViolations(direction, evidence.replace('下午', '上午'))).toHaveLength(1);
});

test('a final quoted question can be referenced in English', () => {
  const request = 'Keep the last line verbatim and stop after the question.';
  const text = 'She waited until the line went quiet. He asked, "Where did you take it?"';
  const direction = outlineDirection(request, text, 'en');
  expect(stopAtEnding(direction, text + ' She froze.')).toBe(text);
  expect(mistakenEndingCheck(direction, text, {
    fact: request, evidence: text, reason: 'The final line differs.', verdict: '矛盾',
  })).toBe(true);
});

test('缺少任一要求、已有指定结尾或末尾没有明确问话时不推断', () => {
  for (const d of ['保留最后那句原话', '问完就停笔', '不要' + fact, fact + '。最后一句逐字写：“等等。”']) {
    expect(outlineDirection(d, frame, 'zh')).toBe(d);
  }
  for (const outline of [frame + '他挂了。', '她没问：“在哪儿？”', '她想说：“在哪儿？”', '她写下：“在哪儿？”', '她写下：\n“在哪儿？”', '他问：“在哪儿？』', '他问：“明天。”', '他问她在哪儿？']) {
    expect(outlineDirection(request, outline, 'zh')).toBe(request);
  }
  const no = 'Do not keep the last line verbatim and stop there.';
  expect(outlineDirection(no, 'He asked, "Where?"', 'en')).toBe(no);
});

test('preserve both the source of the call and a request for a numbered transfer', () => {
  const outline = '她坐在前台。外线打进来，一个男人要她转到421。';
  const beats = callBeats(outline, '', 'zh');
  expect(beats).toHaveLength(2);
  for (const beat of beats) expect(beat.present('外线响了。“麻烦转421。”')).toBe(true);
  expect(beats[0]!.present('内线铃响了。哪还能通外线？')).toBe(false);
  expect(beats[1]!.present('她按下转接键。她想起421房的电话坏了。')).toBe(false);
  expect(beats[1]!.present('“帮我转4210。”')).toBe(false);
  expect(callBeats('她把车转到421国道。', '', 'zh')).toHaveLength(0);
  expect(callBeats(outline, '取消这通来电。', 'zh')).toHaveLength(0);
  const en = callBeats('An outside call comes in. The caller asks to be put through to room 421.', '', 'en');
  expect(en).toHaveLength(2);
  for (const beat of en) expect(beat.present('The external line rang. “Room 421, please.”')).toBe(true);
  expect(en[1]!.present('She dialed. Room 421 was empty.')).toBe(false);
});

test('one use of a phrase complies with a request not to repeat it', () => {
  expect(directionViolations('别重复“坐着洗”。', '我给她搬了个小凳子坐着洗。')).toEqual([]);
  expect(directionViolations('别重复“坐着洗”。', '她要坐着洗，我就让她坐着洗。')).toHaveLength(1);
  expect(directionViolations('Avoid repeating "toll booth".', 'A toll booth by the river.')).toEqual([]);
  expect(directionViolations('Avoid repeating "toll booth".', 'A toll booth by the toll booth.')).toHaveLength(1);
});
