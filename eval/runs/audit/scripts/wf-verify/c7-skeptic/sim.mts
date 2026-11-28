const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { chunkParagraphs } = await import(`${P}/src/retrieve.ts`);
const { clip } = await import(`${P}/src/text.ts`);
let s = 11; const r = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
for (const [lo, hi] of [[15, 120], [30, 180], [40, 260]]) {
  let scenes = 0, over = 0, chunks = 0, hidden = 0;
  for (let n = 0; n < 2000; n++) {
    const paras: string[] = []; let tot = 0;
    while (tot < 1200) { const L = Math.floor(lo + r() * (hi - lo)); paras.push('字'.repeat(L - 1) + '。'); tot += L; }
    const ch = chunkParagraphs(paras.join('\n'));
    scenes++; chunks += ch.length;
    const o = ch.filter((c) => c.length > 200); over += o.length;
    hidden += o.reduce((a, c) => a + (c.length - clip(c, 200).replace(/……$/, '').length), 0);
  }
  console.log(`para len ${lo}-${hi}: chunks>200 = ${(100 * over / chunks).toFixed(1)}% of chunks, ${(over / scenes).toFixed(2)} per scene, avg hidden chars ${(hidden / Math.max(over, 1)).toFixed(0)}`);
}
