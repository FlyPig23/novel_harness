import { readFileSync } from 'node:fs';
const files = readFileSync('/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf-verify/c5-impact/scenefiles.txt', 'utf8').trim().split('\n');
const base = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/';
const KIN = '(?:[大二三四五六七八九十小老幺]?(?:叔叔|伯伯|婶婶|姑姑|舅舅|姨妈|阿姨|哥哥|姐姐|弟弟|妹妹|舅妈|姑父|姨父|叔|伯|婶|姑|舅|姨|哥|姐|弟|妹)|堂[哥姐弟妹]|表[哥姐弟妹]|外公|外婆|爷爷|奶奶)';
const re = new RegExp(`([^你您他她我们]{1})((?:[\\u4e00-\\u9fa5]{1,3}?))(?:的|家的?)(${KIN})`, 'g');
let quotesTotal = 0, hits = 0; const byDir = new Map<string, number>(); const samples: string[] = [];
for (const f of files) {
  const t = readFileSync(base + f.replace(/^\.\//, ''), 'utf8');
  for (const m of t.matchAll(/“([^“”]{1,600})”/g)) {
    quotesTotal++;
    const q = m[1]!;
    for (const h of q.matchAll(new RegExp(`(?<![你您他她我])(?:[\\u4e00-\\u9fa5]{2,4})(?:的|家的?)${KIN}`, 'g'))) {
      const pre = q.slice(Math.max(0, h.index! - 4), h.index! + h[0].length);
      // skip pronoun possessors and 我
      if (/(?:你|您|他|她|我|咱)们?(?:的|家的?)/.test(h[0])) continue;
      hits++;
      const d = f.split('/scenes/')[0]!;
      byDir.set(d, (byDir.get(d) ?? 0) + 1);
      if (samples.length < 60) samples.push(`${d}: …${pre}…`);
    }
  }
}
console.log({ files: files.length, quotesTotal, hits });
for (const s of samples) console.log(s);
