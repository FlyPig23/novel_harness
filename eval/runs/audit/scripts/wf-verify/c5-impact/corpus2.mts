import { readFileSync } from 'node:fs';
const files = readFileSync('/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf-verify/c5-impact/scenefiles.txt', 'utf8').trim().split('\n');
const base = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/';
const KIN = /(?:的|家的?)([大二三四五六七八九十小老幺]?(?:叔叔|伯伯|婶婶|姑姑|舅舅|舅妈|姑父|姨父|叔|伯|婶|姑|舅|姨)|堂[哥姐弟妹]|表[哥姐弟妹])/g;
let quotes = 0, total = 0, pron = 0; const other: string[] = []; const seenQ = new Set<string>();
for (const f of files) {
  const t = readFileSync(base + f.replace(/^\.\//, ''), 'utf8');
  for (const m of t.matchAll(/“([^“”]{1,600})”/g)) {
    quotes++;
    const q = m[1]!;
    for (const h of q.matchAll(KIN)) {
      if (/^(?:娘|子|们|母|父)/.test(q.slice(h.index! + h[0].length))) continue;
      total++;
      const pre = q.slice(Math.max(0, h.index! - 5), h.index!);
      if (/(?:你|您|他|她|我|咱)们?(?:家)?$/.test(pre)) { pron++; continue; }
      const k = `${pre}${h[0]}`;
      const key = `${f.split('/scenes/')[0]}|${q}`;
      if (seenQ.has(key)) continue; seenQ.add(key);
      other.push(`${f.split('/scenes/')[0]}: …${k}…`);
    }
  }
}
console.log({ files: files.length, quotes, total, pronounPossessor: pron, other: other.length });
for (const s of other) console.log(s);
