/**
 * 题材约定超过 200 字时（网页允许保存，只提示“写作时只用前 200 字左右”），题材检查把截断后的文字记成 genre，
 * 状态、网页、检查结果本身都拿它和没截断的 genre.md 比，于是永远提示“查完以后题材约定改过”。
 * 运行：cd <项目根目录> && npx tsx <本文件>
 */
import { ROOT, fake, seededBook } from './lib.mts';
const { runAction, statusText } = await import(`${ROOT}/src/session.ts`);
const { serve } = await import(`${ROOT}/src/server.ts`);

const book = await seededBook();
const long = '写实的悬疑故事，基调冷峻压抑。' + '不出现鬼魂、超能力和违背物理常识的现象，怪事最后都要有现实的解释。'.repeat(7);
await book.setControlDoc('genre', long);
console.log(`genre.md 里的题材约定：${(await book.controlDoc('genre')).length} 字`);

const none = JSON.stringify({ items: [] });
const infos: string[] = [];
// 刚刚查完，题材约定一个字没动
await runAction(book, async () => fake([none, none]), { type: 'genreCheck' }, (e: any) => { if (e.type === 'info') infos.push(e.text); });
console.log('\n/genre-check 的结果：\n' + infos.join('\n'));
console.log('\n/status 里的一行：\n' + (await statusText(book)).split('\n').find((l: string) => l.startsWith('题材检查')));

const { server, url } = await serve(book, { port: 0, makeLlm: async () => fake([]) });
const info = await (await fetch(`${url}api/book`)).json();
console.log(`\n/api/book：genreCheck.genre ${info.genreCheck.genre.length} 字，genre ${info.genre.length} 字，网页 index.html:358 的判断 r.genre !== book.genre → ${info.genreCheck.genre !== info.genre}`);
server.close();

// 对照：不超过 200 字时没有这句提示
const book2 = await seededBook();
const infos2: string[] = [];
await runAction(book2, async () => fake([none, none]), { type: 'genreCheck' }, (e: any) => { if (e.type === 'info') infos2.push(e.text); });
console.log('\n对照（题材约定 ' + (await book2.controlDoc('genre')).length + ' 字）：\n' + infos2.join('\n'));
