import { numbersGrounded } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
const CN = '零〇一二三四五六七八九十百千万两';
function fixed(claim: string, source: string): boolean {
  const nums = claim.match(/[0-9０-９]+|[零〇一二三四五六七八九十百千万两]{2,}/g) ?? [];
  return nums.every((x) => {
    const cls = /[0-9０-９]/.test(x) ? '0-9０-９' : CN;
    return new RegExp(`(?<![${cls}])${x}(?![${cls}])`).test(source);
  });
}
const cases: [string, string][] = [
  ['林晓失踪那年二十岁', '林晓失踪那年二十五岁'],
  ['他欠了三百万', '他欠了一千三百万'],
  ['那是17年的事', '那是2017年的事'],
  ['约定在十月十七日见面', '约定在十一月十七日见面'],
  ['她三月回来', '她五月回来'],
  // existing test expectations
  ['约定在十一月十七日见面', '照片背面有一行铅笔字：“她还在等你。十月十七日，老地方。”今天是十月十五日。'],
  ['约定在十月十七日见面', '照片背面有一行铅笔字：“她还在等你。十月十七日，老地方。”今天是十月十五日。'],
  ['她一直在等', '照片背面有一行铅笔字：“她还在等你。十月十七日，老地方。”今天是十月十五日。'],
  ['林晓失踪那年二十五岁', '林晓失踪那年二十五岁'],
];
for (const [c, s] of cases) console.log(c.padEnd(16), '| current', numbersGrounded(c, s), '| fixed', fixed(c, s));
