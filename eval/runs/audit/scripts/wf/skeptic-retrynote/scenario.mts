import { clip } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
import { LIMITS } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
const GUIDE_LEAD = '称呼各叫各的，不要跟着别人改：';
type Issue = { type: string; claim: string; evidence: string };
function note(issues: Issue[], guide: string) {
  const listed = (xs: Issue[]) => xs.map((i) => `正文“${clip(i.evidence, 30)}”——${clip(i.claim, 40)}`).join('；');
  const address = issues.filter((i) => i.type === '称呼');
  const others = issues.filter((i) => i.type !== '称呼');
  return '\n【上一版的问题】'
    + (address.length ? `称呼不对，每个人说到自己的亲人要用自己的叫法（叙述和外人可以用主角的叫法）：${listed(address)}。` : '')
    + (guide ? `${GUIDE_LEAD}${guide}。` : '')
    + (others.length ? `和前文有矛盾，这次重写时要避开，直接改情节和描写，不要在正文里解释，也不要提“资料”“前文”；计划里的情节点如果和前文或题材约定冲突，以前文和题材约定为准。矛盾的地方：${listed(others)}。` : '')
    + '\n';
}
const guide = '说到周叙，林晚叫“爸”';
for (const nA of [1, 2, 3, 4, 5, 6, 7]) {
  const addr = Array.from({ length: nA }, (_, k) => ({ type: '称呼', claim: '林晚管父亲周叙叫“二叔”，该叫“爸”', evidence: `第${k}句，“二叔，你别管了”，林晚把门带上` }));
  const others = [
    { type: '矛盾', claim: '前文说母亲十二年前离开，这里写成十年前', evidence: '母亲十年前就走了' },
    { type: '矛盾', claim: '前文日期是十月十七日', evidence: '那天是十月十九日' },
  ];
  const raw = note([...addr, ...others], guide);
  const c = clip(raw, LIMITS.retryNote);
  console.log(nA, 'raw', raw.length, 'clipped', c.length, 'has 矛盾的地方', c.includes('矛盾的地方'), 'has 十年前', c.includes('十年前'), 'has 十月十九日', c.includes('十月十九日'), 'has lead', c.includes('和前文有矛盾'));
}
