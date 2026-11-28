// retrieve.ts: (a) matched text cut out of the passage line, (b) words containing a "function character" are unsearchable
import { Index, bigrams, buildQuery, chunkParagraphs, pick, type Candidate } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { clip } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';

console.log('=== (a) chunk longer than 200 chars: the prompt line is clip(chunk, 200), the score uses the whole chunk ===');
{
  const filler = (n: number, c: string) => `${c.repeat(n - 1)}。`;
  const scenes = [
    // a 195-char paragraph, then a short closing paragraph (<50 chars) that gets appended to it
    `林晚站在码头上看船。${filler(185, '浪')}\n她把那枚铜纽扣缝进了妹妹的红色雨靴。`,
    // one 320-char paragraph with the detail at the end
    `周叙沿着海堤往回走。${filler(290, '风')}他把备用钥匙压在了第三级台阶下面。`,
  ];
  const items: Candidate[] = [];
  scenes.forEach((s, i) => chunkParagraphs(s).forEach((chunk, k) => {
    // same construction as Memory.load (retrieve.ts:289)
    items.push({ key: `P${i + 1}-${k + 1}`, line: `第 ${i + 1} 场：${clip(chunk, 200)}`, text: chunk, order: (i + 1) * 10_000 + k });
  }));
  for (let i = 3; i < 30; i++) items.push({ key: `P${i}-1`, line: `第 ${i} 场：${filler(150, '雨')}`, text: `老金在仓库里点货。${filler(140, '雨')}`, order: i * 10_000 });
  console.log('chunk lengths:', items.slice(0, 2).map((c) => c.text.length));
  for (const q of ['林晚找到了那枚铜纽扣', '周叙去找备用钥匙']) {
    const r = pick(new Index(items), { max: 800, query: buildQuery([{ text: q, weight: 1 }]), fill: false, minRelative: 0.35, display: 'oldest' });
    console.log(`query “${q}” → picks ${JSON.stringify(r.picks.map((p) => [p.key, p.terms]))}`);
    for (const l of r.lines) console.log(`   line (${l.length} chars) contains the matched detail: ${/铜纽扣|备用钥匙/.test(l)} …${l.slice(-24)}`);
  }
}

console.log('\n=== (b) FUNCTION_CHARS drop content words ===');
{
  for (const w of ['成都', '首都', '和平饭店', '目的地', '十一月', '第一医院', '被告', '了解', '林一', '陈有才', '周和平', '一号仓库']) console.log(w, '→', JSON.stringify(bigrams(w)));
  const cand = (i: number, text: string): Candidate => ({ key: `F${i}`, line: `- ${text}`, text, order: i });
  const places = ['灯塔', '码头', '仓库', '医院', '车站', '学校'];
  const items = Array.from({ length: 60 }, (_, i) => cand(i, `周叙在${places[i % places.length]}等了林晚一个下午`));
  items[3] = cand(3, '周叙十一月去了成都');
  const index = new Index(items);
  const r = pick(index, { max: 600, newestShare: 0.35, query: buildQuery([{ text: '林晚问周叙当年为什么去成都', weight: 3 }]) });
  console.log('query bigrams:', JSON.stringify([...buildQuery([{ text: '林晚问周叙当年为什么去成都', weight: 3 }]).keys()]));
  console.log('F3 (周叙十一月去了成都) picked:', r.picks.some((p) => p.key === 'F3'), '| relevant picks:', JSON.stringify(r.picks.filter((p) => p.why === 'relevant').map((p) => [p.key, p.terms])));
  const r2 = pick(index, { max: 600, newestShare: 0.35, query: buildQuery([{ text: '林晚问周叙当年为什么去昆明', weight: 3 }]) });
  items[3] = cand(3, '周叙十月去了昆明');
  const r3 = pick(new Index(items), { max: 600, newestShare: 0.35, query: buildQuery([{ text: '林晚问周叙当年为什么去昆明', weight: 3 }]) });
  console.log('control with 昆明 instead of 成都: picked:', r3.picks.some((p) => p.key === 'F3'), JSON.stringify(r3.picks.find((p) => p.key === 'F3')));
  void r2;
}
