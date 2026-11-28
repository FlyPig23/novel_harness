import { readFileSync } from 'node:fs';
import { promptCap } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/prompts/';
for (const n of ['plan','write','check','extract','ask']) console.log(n, promptCap(readFileSync(P + n + '.md', 'utf8')));
