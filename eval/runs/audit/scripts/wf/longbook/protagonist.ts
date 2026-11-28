/**
 * Plan step: characters are pinned only if named in direction / focus / the last 600 chars of recent text.
 * The rest come from newestShare (order = lastScene*10000 + firstScene), so among everyone who appeared in the
 * latest scene the protagonist (firstScene 1) sorts LAST. When the recent tail calls her "她" and the latest scene
 * had a crowd, does the protagonist's card reach the plan prompt? Compare a 12-scene book and a 300-scene book.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { buildLongBook, StepLlm } from './mkbook.ts';

const clean = await readFile('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures/clean.txt', 'utf8');
for (const N of [12, 40, 100, 300]) {
  const { book, state } = await buildLongBook(N, { seed: 11 });
  // the latest scene: a meeting with 8 other characters; the protagonist is in it but the last ~700 chars say "她"
  const others = state.characters.filter((c) => c.name !== '林晚').slice(-8);
  const opening = `林晚推开会议室的门，${others.map((c) => c.name).join('、')}都已经到了。`;
  const filler = others.map((c) => `${c.name}说起自己最近在码头看到的事，语气很平静，说完就低头喝茶，没有再看任何人。`).join('\n');
  const tail = Array.from({ length: 8 }, (_, k) => `她听着窗外的雨声，第${'一二三四五六七八'[k]}次把杯子放回桌上，想起那张照片背面的字，手指在桌面上轻轻敲了几下，没有出声。`).join('\n');
  const last = `${opening}\n${filler}\n${tail}`;
  await writeFile(book.scenePath(N), last + '\n', 'utf8');
  for (const c of [state.characters[0]!, ...others]) c.lastScene = N;
  // realistic card length (eval books: 60-80 chars per card)
  for (const c of others) { c.traits = `${c.traits}，在镇上住了二十多年，和林家是老相识`; c.status = '在会议室里说完自己最近的见闻，答应明天再去码头看看'; }
  state.scenes.at(-1)!.chars = last.replace(/\s/g, '').length;
  state.scenes.at(-1)!.summary = '众人在会议室里各自说起最近的见闻。';
  await book.commit(last, state);
  const plan = JSON.stringify({ goal: '继续', beats: ['继续'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她关了灯' });
  const extract = JSON.stringify({ summary: '继续。', characters: [], newHooks: [], resolvedHooks: [], facts: [] });
  const llm = new StepLlm((step) => step === 'plan' ? plan : step.startsWith('write') ? clean : step.startsWith('check') ? JSON.stringify({ checks: [] }) : extract);
  await writeNextScene(book, llm as any, { sceneChars: 500 });
  const p = llm.calls.find((c) => c.step === 'plan')!.prompt;
  const sec = p.split('【人物】')[1]!.split('【人物关系】')[0]!;
  const cards = sec.trim().split('\n').length;
  const { readdir } = await import('node:fs/promises');
  const runs = (await readdir(book.dir + '/runs')).filter((x) => x.includes('scene'));
  const ctx = JSON.parse(await readFile(`${book.dir}/runs/${runs.at(-1)}/context.json`, 'utf8'));
  const ch = ctx.plan.find((x: any) => x.name === 'characters');
  console.log('   plan characters picks: ' + ch.picks.map((x: any) => `${x.key}:${x.why[0]}`).join(',') + ` | avg card ${Math.round(ch.usedChars / ch.picks.length)} chars`);
  console.log(`N=${N} (${state.characters.length} characters): plan 【人物】 has ${cards} cards, protagonist card present: ${sec.includes('- 林晚')}; 林晚 named in 【最近的原文】 tail: ${p.split('【最近的原文】')[1]!.slice(-600).includes('林晚')}`);
}
