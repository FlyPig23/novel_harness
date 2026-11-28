import { Index, buildQuery, bigrams, pick, type Candidate } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';

for (const w of ['成都', '目的地', '十一月', '林一', '陈有才', '林晓', '码头', '手腕', '许医生', '一个', '和平', '都市', '首都', '有才', '不周山', '大和', '王在田', '李是非']) {
  console.log(w, JSON.stringify(bigrams(w)));
}

// 40 filler facts; two old facts mention the name/place only
const cand = (i: number, text: string): Candidate => ({ key: `F${i}`, line: `- ${text}`, text, order: i });
const items = Array.from({ length: 40 }, (_, i) => cand(i, `第${i}条普通的事情发生在码头附近`));
items[2] = cand(2, '陈有才欠了赌场三百块钱');
items[3] = cand(3, '林晓小时候在成都住过');
items[4] = cand(4, '林晓左手腕上有一道月牙形的疤');
const idx = new Index(items);
for (const q of ['陈有才欠谁钱？', '林晓去过成都吗', '成都', '陈有才', '林晓手腕上的疤']) {
  const query = buildQuery([{ text: q, weight: 1 }]);
  const r = pick(idx, { max: 100, newestShare: 0.2, query });
  const rel = r.picks.filter((p) => p.why === 'relevant').map((p) => `${p.key}${JSON.stringify(p.terms)}`);
  console.log(`Q=${q} queryTerms=${JSON.stringify([...query.keys()])} relevant=${JSON.stringify(rel)}`);
}
