import { readFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const files = execSync(`find eval/runs -name report.json -path '*scene-*'`, { cwd: root, encoding: 'utf8' }).split('\n').filter((f) => f && !f.includes('xiaoyi'));
let total = 0, multi = 0, hit = 0, contradictionThenOther = 0;
const isContra = (p: string) => p.startsWith('和前文矛盾');
for (const f of files) {
  const r = JSON.parse(await readFile(`${root}/${f}`, 'utf8'));
  const att = r.attempts as { problems: string[]; checkedBeforeSave?: boolean }[];
  total++;
  if (att.length >= 3) multi++;
  for (let i = 0; i + 2 < att.length; i++) {
    const a = att[i]!.problems, b = att[i + 1]!.problems, c = att[i + 2]!.problems;
    if (a.some(isContra) && b.length && !b.some((p) => isContra(p) || p.startsWith('称呼'))) {
      hit++;
      console.log(f, '| chosen', r.chosenAttempt, '|', JSON.stringify(att.map((x) => x.problems)));
    }
  }
}
console.log({ total, threeDraftScenes: multi, pattern: hit });
