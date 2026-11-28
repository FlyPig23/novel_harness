// Separate OS process standing in for `nh next` (same writeNextScene call; fake model instead of Ollama).
import { Book, fakeLlm, sceneResponses } from './common.mts';
const { writeNextScene } = await import('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts');
const r = await writeNextScene(new Book(process.argv[2]!), fakeLlm(sceneResponses('终端')), { direction: '终端方向' });
console.log(`child pid ${process.pid} saved scene ${r.index}`);
