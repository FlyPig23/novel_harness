import { readFileSync } from 'node:fs';
import { chunkParagraphs } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
import { clip } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
const ch = chunkParagraphs(readFileSync('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs/leak-check/book/scenes/0029.txt','utf8').trim())[0]!;
console.log(ch.length, JSON.stringify(ch)); console.log('SHOWN', JSON.stringify(clip(ch,200)));
