import fs from 'node:fs'; import path from 'node:path';
// usage: node calls.mjs <bookdir> <sceneNo> [step] [mode: out|prompt|grep] [regex]
const [,, book, scene, step, mode='out', reArg] = process.argv;
const root='/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs/';
const runs=fs.readdirSync(path.join(root,book,'runs')).filter(d=>d.endsWith('scene-'+String(scene).padStart(4,'0')));
for(const r of runs){ const p=path.join(root,book,'runs',r,'calls.json'); if(!fs.existsSync(p)) continue; const calls=JSON.parse(fs.readFileSync(p,'utf8'));
 console.log('### run',r, calls.map(c=>c.step).join(' '));
 for(const c of calls){ if(step && step!=='all' && c.step!==step) continue;
  if(mode==='out') { console.log('--- '+c.step+' OUTPUT'); console.log(c.output); }
  else if(mode==='prompt') { console.log('--- '+c.step+' PROMPT'); console.log(c.prompt); }
  else if(mode==='grep') { const re=new RegExp(reArg,'g'); for (const [k,v] of [['prompt',c.prompt],['output',c.output]]) { let m; const s=String(v); while((m=re.exec(s))){ console.log(c.step,k,'@'+m.index+':', s.slice(Math.max(0,m.index-50), m.index+60).replace(/\n/g,'⏎')); } } }
 }
}
