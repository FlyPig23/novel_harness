import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/';
const { Book } = await import(P + 'book.ts');
const { runAction, parseInput } = await import(P + 'session.ts');
const { clip } = await import(P + 'text.ts');
const { LIMITS } = await import(P + 'context.ts');
const { focusForPrompt } = await import(P + 'pipeline.ts');

const unit = '林晚这几场要慢慢查清灯塔里的旧事，不要一口气揭开。'; // 25 chars
let long = ''; while (long.length < 480) long += unit; long += '让林晚去灯塔。';
console.log('typed len', long.length);

for (const path of ['chat', 'web']) {
  const dir = await mkdtemp(join(tmpdir(), 'nhf-'));
  const book = await Book.create(dir, 't');
  const msgs: string[] = [];
  if (path === 'chat') {
    const a = parseInput('/focus ' + long);
    await runAction(book, async () => { throw new Error('no llm'); }, a as any, (e: any) => { if (e.type === 'info') msgs.push(e.text); });
  } else {
    await book.setControlDoc('focus', long);
  }
  const disk = await book.controlDoc('focus');
  const st = await book.state();
  const inPrompt = clip(focusForPrompt(disk, st).text, LIMITS.focus);
  console.log(path, '| disk len', disk.length, '| disk tail', JSON.stringify(disk.slice(-12)), '| prompt len', inPrompt.length, '| prompt tail', JSON.stringify(inPrompt.slice(-12)), '| prompt same as other path?', '| msgs', JSON.stringify(msgs));
  (globalThis as any)[path] = inPrompt;
}
console.log('prompt text identical across paths:', (globalThis as any).chat === (globalThis as any).web);
