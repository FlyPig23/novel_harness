import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { createModels, fauxAssistantMessage, fauxProvider } = await import(P + '/node_modules/@earendil-works/pi-ai/dist/index.js');
const { Book } = await import(P + '/src/book.ts');
const { Llm } = await import(P + '/src/llm.ts');
const { parseInput, runAction } = await import(P + '/src/session.ts');

const opening = await readFile(P + '/test/fixtures/opening.txt', 'utf8');
const clean = await readFile(P + '/test/fixtures/clean.txt', 'utf8');
const J = (x: unknown) => JSON.stringify(x);
function fake(responses: string[]) {
  const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
  faux.setResponses(responses.map((r) => fauxAssistantMessage(r)));
  return new Llm(models, faux.getModel(), true);
}
const plan = J({ goal: '林晚回想往事', beats: ['翻看照片', '找到日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' });
const extract = J({ summary: '林晚找到日记。', characters: [{ name: '林晚', status: '醒着', traits: '' }], newHooks: [], resolvedHooks: [], facts: [] });
const oneScene = [plan, clean, J({ checks: [] }), extract];

async function mkBook(tag: string) {
  const book = await Book.create(await mkdtemp(join(tmpdir(), 'skeptic-' + tag + '-')), '测试书', { sceneChars: 500 });
  await book.commit(opening, { version: 1, scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到照片。', createdAt: '2026-11-23T00:00:00Z' }],
    characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }], hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }], facts: [], relations: [], nextHookId: 2 });
  await book.setControlDoc('genre', '写实悬疑，不出现超自然现象。');
  return book;
}

// My own 490-char focus: numbered sentences, distinct marker at the very end
const sentences: string[] = [];
for (let i = 1; sentences.join('').length < 470; i++) sentences.push(`第${i}条：周叙要在码头查清那批货的来历，别让旁人替他说破。`);
let focusText = sentences.join('');
focusText = focusText.slice(0, 480);
focusText += '最后：让林晚去灯塔。';
console.log('typed length =', focusText.length, '| tail =', JSON.stringify(focusText.slice(-12)));

// --- Path A: chat /focus (same as terminal and web chat box: parseInput -> runAction)
const bookA = await mkBook('chat');
const action = parseInput('/focus ' + focusText);
console.log('parsed action type =', action.type, '| text len =', (action as any).text?.length);
const events: any[] = [];
await runAction(bookA, async () => { throw new Error('no llm needed'); }, action as any, (e) => events.push(e));
const rawA = await readFile(join(bookA.dir, 'focus.md'), 'utf8');
const docA = await bookA.controlDoc('focus');
console.log('A events =', JSON.stringify(events));
console.log('A focus.md raw length =', rawA.length, '| controlDoc length =', docA.length);
console.log('A controlDoc tail =', JSON.stringify(docA.slice(-14)));
console.log('A ends with …… =', docA.endsWith('……'), '| contains final marker 让林晚去灯塔 =', docA.includes('最后：让林晚去灯塔'));
const keptPrefix = docA.replace(/……$/, '');
console.log('A kept prefix is prefix of typed =', focusText.startsWith(keptPrefix), '| lost chars =', focusText.length - keptPrefix.length);

// Next plan prompt for path A
const llmA = fake(oneScene);
await runAction(bookA, async () => llmA, { type: 'next', direction: '' } as any, () => {});
const planA = llmA.calls.find((c: any) => c.step === 'plan')!.prompt;
const mA = planA.match(/【当前重点】\n?([\s\S]*?)\n\s*【/);
const secA = mA ? mA[1].trim() : '(section not found)';
console.log('A plan 当前重点 length =', secA.length, '| tail =', JSON.stringify(secA.slice(-14)), '| ends …… =', secA.endsWith('……'), '| count of …… =', (secA.match(/……/g) || []).length);

// --- Path B: web doc editor (/api/doc -> setControlDoc with full text, no clip)
const bookB = await mkBook('doc');
await bookB.setControlDoc('focus', focusText);
const docB = await bookB.controlDoc('focus');
console.log('B (web doc editor path) controlDoc length =', docB.length, '| full text kept =', docB === focusText);
const llmB = fake(oneScene);
await runAction(bookB, async () => llmB, { type: 'next', direction: '' } as any, () => {});
const planB = llmB.calls.find((c: any) => c.step === 'plan')!.prompt;
const mB = planB.match(/【当前重点】\n?([\s\S]*?)\n\s*【/);
const secB = mB ? mB[1].trim() : '(section not found)';
console.log('B plan 当前重点 length =', secB.length, '| tail =', JSON.stringify(secB.slice(-14)), '| ends …… =', secB.endsWith('……'));
console.log('A vs B plan focus identical =', secA === secB);
