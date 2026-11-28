// End to end through addressCheck with an in-process fake provider that labels every speaker CORRECTLY.
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { addressCheck, buildFamily } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import type { Character, Relation, State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { namesIn } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';

const ch = (name: string, aliases: string[] = []): Character => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const rel = (a: string, b: string, relation: string, since = 1): Relation => ({ a, b, relation, since });
const st = (relations: Relation[], chars: Character[]): State => ({ version: 1, scenes: [], characters: chars, hooks: [], facts: [], relations, nextHookId: 1 });
const T = '【人物】\n{{characters}}\n【正文】\n{{scene}}';
function fake(responses: string[]) {
  const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}
const AUTHORED = [
  '沈立山是沈知秋的父亲，十二年前出车祸去世', '沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲', '周岚是沈立言的妻子，沈若溪的母亲，沈知秋的二婶',
  '沈立梅是沈知秋的小姑，韩舟的母亲', '韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公', '陆衡是沈知秋的前男友，现在是沈若溪的未婚夫',
];
const shen = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪', ['堂妹']), ch('沈立梅', ['小姑']), ch('韩舟'), ch('陆衡')];

async function run(title: string, state: State, authored: string[], scene: string, answer: unknown) {
  const info = buildFamily(state, authored);
  const llm = fake([JSON.stringify(answer)]);
  const r = await addressCheck(llm, T, state, info, scene, namesIn(state, scene));
  console.log(`--- ${title}\n    scene: ${scene}\n    marked: ${llm.calls[0]?.prompt.split('【正文】\n')[1] ?? '(model not called)'}\n    issues: ${JSON.stringify(r.issues.map((i) => i.claim))}`);
}

await run('1. “小姑娘” contains the alias 小姑', st([], shen), AUTHORED,
  '韩舟朝巷口看了一眼。“那个小姑娘是谁？”沈知秋没有回答。', { lines: [{ n: 1, speaker: '韩舟', refers: [] }] });
await run('2. “知秋姐的二叔” is somebody else\'s uncle', st([], shen), AUTHORED,
  '韩舟想了想，说：“知秋姐的二叔不就是我二舅吗？”沈知秋笑了。', { lines: [{ n: 1, speaker: '韩舟', refers: [{ term: '二舅', who: '沈立言' }] }] });
await run('3. cousin known only as 表弟 says the right thing', st([rel('沈立言', '沈知秋', '二叔'), rel('韩舟', '沈知秋', '表弟', 2)], [ch('沈知秋'), ch('沈立言'), ch('韩舟')]), [],
  '韩舟压低声音：“二舅昨晚又上山了。”沈知秋没说话。沈立言的房门关着。', { lines: [{ n: 1, speaker: '韩舟', refers: [{ term: '二舅', who: '沈立言' }] }] });
await run('4. mother of a 堂弟 is called 婶婶', st([rel('周岚', '沈若川', '母亲'), rel('沈知远', '沈若川', '堂哥', 2)], [ch('沈知远'), ch('沈若川'), ch('周岚')]), [],
  '沈知远进了门，沈若川还没回来。“婶婶，若川呢？”周岚指了指楼上。', { lines: [{ n: 1, speaker: '沈知远', refers: [{ term: '婶婶', who: '周岚' }] }] });
await run('5. father\'s side through 母亲 + 丈夫', st([], [ch('韩舟'), ch('沈立梅'), ch('韩建'), ch('韩建国')]), ['沈立梅是韩舟的母亲', '韩建是沈立梅的丈夫', '韩建国是韩建的哥哥'],
  '韩舟站起来。“大伯，您坐。”韩建国摆了摆手。沈立梅和韩建在厨房。', { lines: [{ n: 1, speaker: '韩舟', refers: [{ term: '大伯', who: '韩建国' }] }] });
