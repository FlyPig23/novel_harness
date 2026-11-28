// promptCap vs real prompt sizes on a very large book, including JSON-retry prompts.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { promptCap } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/context.ts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { ROOT, fakeLlm, fixture, tmpBook } from './lib.mts';

const opening = await fixture('opening.txt');
const clean = await fixture('clean.txt');
for (const n of ['plan', 'write', 'check', 'extract', 'ask', 'genre', 'speakers', 'genre-check', 'genre-threads']) {
  console.log('promptCap', n, promptCap(await readFile(join(ROOT, 'prompts', `${n}.md`), 'utf8')));
}
const book = await Book.create(await tmpBook(), '大书');
const big: State = { version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 };
for (let i = 1; i <= 300; i++) {
  big.scenes.push({ index: i, source: 'generated', chars: 1200, summary: `第${i}场发生了很多事情，`.repeat(4), createdAt: 'x' });
  await writeFile(book.scenePath(i), opening.repeat(3), 'utf8');
}
for (let i = 0; i < 200; i++) big.characters.push({ name: `人物${i}`, traits: '性格复杂，身份成谜', status: '处境危险', firstScene: 1, lastScene: i });
for (let i = 1; i < 300; i++) big.hooks.push({ id: `H${i}`, text: `第${i}个没解开的谜团`, status: 'open', opened: i });
for (let i = 0; i < 1000; i++) big.facts.push({ text: `第${i}条已经确立的事实`, scene: 1 });
for (let i = 0; i < 300; i++) big.relations.push({ a: `人物${i % 200}`, b: `人物${(i + 1) % 200}`, relation: '远房亲戚', since: 1 + i });
big.nextHookId = 300;
await writeFile(book.statePath, JSON.stringify(big));
await book.setControlDoc('intent', '意图。'.repeat(300));
await book.setControlDoc('genre', '题材。'.repeat(100));
await book.setControlDoc('focus', '重点。'.repeat(200));
const plan = JSON.stringify({ goal: '目'.repeat(200), beats: Array(6).fill('拍'.repeat(100)), characters: ['人物1'], newCharacter: '新'.repeat(30), advanceHooks: [], mustAvoid: Array(7).fill('避'.repeat(80)), ending: '尾'.repeat(100) });
const llm = fakeLlm({ plan: ['不是 JSON', plan], write: [clean], check: ['{"checks"', JSON.stringify({ checks: [] })], extract: [JSON.stringify({ summary: '', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] })] });
await writeNextScene(book, llm, { sceneChars: 500, direction: '向'.repeat(300) });
for (const c of llm.calls) {
  const name = c.step.replace(/-retry\d+$/, '').replace(/-\d+$/, '');
  const cap = promptCap(await readFile(join(ROOT, 'prompts', `${name}.md`), 'utf8'));
  console.log(c.step.padEnd(14), 'chars', c.prompt.length, 'cap', cap, c.prompt.length > cap ? `EXCEEDS by ${c.prompt.length - cap}` : 'ok');
}
