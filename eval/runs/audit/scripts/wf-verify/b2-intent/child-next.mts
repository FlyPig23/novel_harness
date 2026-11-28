/** Child process: same call as `nh next` (writeNextScene) but with a fake model. arg: book dir */
import { Book, fake, sceneN } from './common.mts';
const { writeNextScene } = await import('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts');
const r = await writeNextScene(new Book(process.argv[2]!), fake(sceneN(2)), { direction: 'child-direction' });
console.log(`child saved scene ${r.index}`);
