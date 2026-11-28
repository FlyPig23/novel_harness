import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const files = execSync(`find ${root} -name report.json -path '*scene-*'`).toString().trim().split('\n');
let total = 0, withRetries = 0, three = 0, pattern = 0, contraOnAny = 0, contraFirst=0;
const transitions = {};
const hits = [];
let codeFailAfterContra = 0, contraThenNext = 0;
let fixedByRetry = 0, contraThenChecked = 0;
for (const f of files) {
  let r; try { r = JSON.parse(readFileSync(f, 'utf8')); } catch { continue; }
  if (!r.attempts) continue;
  total++;
  const a = r.attempts;
  if (a.length > 1) withRetries++;
  if (a.length >= 3) three++;
  const isContra = (x) => (x.problems || []).some((p) => p.startsWith('和前文矛盾'));
  const isCode = (x) => x.checked === false || ((x.problems || []).some((p) => !p.startsWith('和前文矛盾') && !p.startsWith('称呼不对')));
  if (a.some(isContra)) contraOnAny++;
  for (let i = 0; i + 1 < a.length; i++) {
    if (isContra(a[i])) {
      contraThenNext++;
      const n = a[i+1];
      const codeFail = (n.problems||[]).some((p) => !p.startsWith('和前文矛盾') && !p.startsWith('称呼不对'));
      if (codeFail) codeFailAfterContra++;
      else { contraThenChecked++; if (!isContra(n)) fixedByRetry++; }
      if (codeFail && i + 2 < a.length) { pattern++; hits.push({ f: f.replace(root+'/',''), probs: a.map((x)=>x.problems), chosen: r.chosenAttempt, issues: (r.issues||[]).map(i=>i.claim?.slice(0,60)) }); }
    }
  }
}
console.log({ total, withRetries, three, contraOnAny, contraThenNext, codeFailAfterContra, contraThenChecked, fixedByRetry, pattern });
for (const h of hits) console.log(JSON.stringify(h));
// dedupe by run-dir basename (copied books share identical runs)
const seen = new Map();
for (const f of files) { const b = f.split('/').at(-2); let r; try { r = JSON.parse(readFileSync(f,'utf8')); } catch { continue; } if (!r.attempts) continue; seen.set(b + JSON.stringify(r.attempts.map(x=>x.problems)), r); }
let u=0,u3=0,uc=0,ucf=0,up=0;
for (const r of seen.values()) { u++; const a=r.attempts; if (a.length>=3) u3++;
  for (let i=0;i+1<a.length;i++){ const c=(a[i].problems||[]).some(p=>p.startsWith('和前文矛盾')); if(!c) continue; uc++; const cf=(a[i+1].problems||[]).some(p=>!p.startsWith('和前文矛盾')&&!p.startsWith('称呼不对')); if(cf){ucf++; if(i+2<a.length) up++;} } }
console.log('unique', {u,u3,contraTransitions:uc,codeFailAfter:ucf,pattern:up});
