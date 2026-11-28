// How much of the project's own eval material loses tokens to FUNCTION_CHARS (read-only on eval/ and test/fixtures)
import { readFile } from 'node:fs/promises';
import { bigrams } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
const FUNCTION_CHARS = new Set('的了着是一个在不有这那她他我你们也就都和把被吗呢吧啊很还又');
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/';
for (const f of ['eval/linwan/facts.md', 'eval/shen/truth.md', 'eval/shen/relations.md']) {
  const text = await readFile(root + f, 'utf8');
  const lost = new Map<string, number>();
  for (const seg of text.split(/[\s\p{P}\p{S}]+/u)) for (let i = 0; i + 2 <= seg.length; i++) {
    const g = seg.slice(i, i + 2);
    if (FUNCTION_CHARS.has(g[0]!) || FUNCTION_CHARS.has(g[1]!)) lost.set(g, (lost.get(g) ?? 0) + 1);
  }
  const content = [...lost.keys()].filter((g) => /^(?:成都|首都|都市|和平|和尚|目的|的确|了解|明了|着火|着急|现在|存在|实在|所在|没有|所有|拥有|有人|把手|把握|被子|被告|归还|偿还|还债|第一|一号|一楼|一层|一年|一月|十一|二十|唯一|统一|一半|个人|个子|不安|不见|是非|我们|他们|她们|你们|那年|那天|这年|又一)$/.test(g) || /[一].*|.*[一]/.test(g) && /[年月日号楼层次封张把只件枚岁点半百千万十九八七六五四三二]/.test(g));
  console.log(f, 'kept bigrams:', bigrams(text).length, 'dropped distinct:', lost.size, '\n   dropped that look like content (dates, numbers, places):', content.slice(0, 40).join(' '));
}
