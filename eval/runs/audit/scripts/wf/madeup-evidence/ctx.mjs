import fs from 'node:fs'; import path from 'node:path';
const root='/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
const [,, dirsArg, reArg, maxArg] = process.argv;
const dirs = dirsArg.split(',');
const re = new RegExp(reArg);
const max = Number(maxArg||60);
function walk(d){ let out=[]; for(const e of fs.readdirSync(d,{withFileTypes:true})){ const p=path.join(d,e.name); if(e.isDirectory()) out=out.concat(walk(p)); else if(p.includes('/scenes/')&&p.endsWith('.txt')) out.push(p);} return out; }
for(const dd of dirs){ for(const f of walk(path.join(root,dd)).sort()){ const t=fs.readFileSync(f,'utf8'); const sents=t.split(/(?<=[。！？\n])/); for(const s of sents){ if(re.test(s)){ const ss=s.trim(); console.log(f.replace(root+'/','')+': '+(ss.length>max?ss.slice(0,max)+'…':ss)); } } } }
