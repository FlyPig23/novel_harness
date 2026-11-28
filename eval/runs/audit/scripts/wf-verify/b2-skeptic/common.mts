import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
export const ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const pi = await import('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js');
export const { Book } = await import('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts');
export const { Llm } = await import('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts');
const opening = await readFile(`${ROOT}/test/fixtures/opening.txt`, 'utf8');
const j = (x: unknown) => JSON.stringify(x);

// Distinct scene bodies tagged so we can tell who wrote what.
const BODIES = [
  ['雨下到半夜才停。林晚坐在窗边，把那张照片翻过来又翻回去，背面的字迹被水洇开了一半。',
   '她想起妹妹走的那天早上，桌上留着半碗没喝完的粥，勺子斜插在碗边。楼下的狗叫了一阵，又安静下来。',
   '天快亮的时候，她拉开抽屉，找出一本旧日记，封皮上落满了灰。第一页只写着一个日期，下面画了一座小小的灯塔。'],
  ['渡轮靠岸时码头上只有一个卖烟的老头。他缩在棚子底下，收音机里放着听不清的戏文，见人来也不抬头。',
   '坡顶的旅馆关着门，玻璃上贴着褪色的告示。周叙绕到后院，看见晾衣绳上挂着一件红格子的围巾，被海风吹得直打转。',
   '他在台阶上坐了很久，直到天黑透了，屋里始终没有亮灯。临走前他把名片塞进门缝，又折回来把它抽了出去。'],
  ['档案室的灯管嗡嗡作响，管理员把钥匙串扔在桌上就走了。纸箱里的询问笔录发了黄，边角被老鼠啃出一排小牙印。',
   '第七份笔录的签名格外用力，几乎划破了纸背。陈默记得那个修钟表的男人，左手缺了半截小指，说话时总盯着窗外。',
   '外面的雨又下起来了。他把那一页抽出来夹进记事本，关灯的时候听见走廊尽头有人咳嗽了两声，随后脚步声远去。'],
];
const body = (tag: string, v = 0) => `【${tag}】` + BODIES[v % BODIES.length]!.join('\n');
export const plan = j({ goal: '林晚回想往事', beats: ['翻看照片', '找到日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' });
export const extract = j({ summary: '林晚找到日记。', characters: [{ name: '林晚', status: '决定不睡', traits: '' }], newHooks: [], resolvedHooks: [], facts: [] });
export const noIssues = j({ checks: [] });
export const sceneResponses = (tag: string, v = 0) => [plan, body(tag, v), noIssues, extract];

export function fakeLlm(responses: string[], gate?: Promise<void>): any {
  const faux = pi.fauxProvider();
  const models = pi.createModels();
  models.setProvider(faux.provider);
  // Repeat responses a few times so retries don't run dry
  const rs = [...responses, ...responses, ...responses];
  faux.setResponses(rs.map((r: string) => pi.fauxAssistantMessage(r)));
  const llm = new Llm(models, faux.getModel(), true);
  if (gate) { const c = llm.call.bind(llm); llm.call = async (o: unknown) => { await gate; return c(o); }; }
  return llm;
}

export async function newBook(): Promise<any> {
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'nh-b2verify-')), '验证', { sceneChars: 200 });
  await book.commit(opening, {
    version: 1,
    scenes: [{ index: 1, source: 'imported', chars: 387, summary: '开头。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
    hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
    facts: [], relations: [], nextHookId: 2,
  });
  await book.setControlDoc('genre', '写实的悬疑故事。');
  return book;
}
const ls = async (d: string) => (await readdir(d).catch(() => [] as string[])).sort();
export async function view(book: any): Promise<string> {
  const s = await book.state();
  return `state=[${s.scenes.map((x: any) => x.index)}] scenes/=[${await ls(join(book.dir, 'scenes'))}] history/=[${await ls(join(book.dir, 'history'))}] trash/=[${await ls(join(book.dir, 'trash'))}]`;
}
