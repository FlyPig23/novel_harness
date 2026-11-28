/** 02-two-writers.mts 的子进程：相当于终端里的 nh next，只是换成假模型。参数：书的文件夹 */
import { ROOT, Book, fake, sceneN } from './lib.mts';
const { writeNextScene } = await import(`${ROOT}/src/pipeline.ts`);
const r = await writeNextScene(new Book(process.argv[2]!), fake(sceneN(2)), { direction: '查档案' });
console.log(`✓ 第 ${r.index} 场已保存：${r.chars} 字`);
