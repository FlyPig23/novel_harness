import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, it } from 'vitest';
import { askBook } from '../src/session.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';
import { movedBook, movedQuery, twins } from './helpers/twins.js';

afterEach(cleanup);

it('两本书同一场给出相反答案，引用正确但回答完全一样也应提示复查', async () => {
  const dir = await tempDir('nh-replay-twins-');
  const out = join(dir, 'results');
  for (const t of twins) for (const suffix of ['0', '1', 'missing']) {
    const id = t.id + '-' + suffix;
    const output = suffix === 'missing' ? '资料里没有。' : '第' + t.scene + '场' + (suffix === '1' ? '！' : '。');
    await writeFile(join(dir, id + '.json'), JSON.stringify({ id, outputs: [output], steps: [{ step: 'ask' }] }));
  }
  const run = promisify(execFile)(process.execPath, [
    '--import', 'tsx', 'scripts/story-check.ts', '--group', 'ask', '--replay', dir, '--out', out,
  ]);
  await expect(run).rejects.toMatchObject({ code: 1 });
  for (const t of twins) {
    const row = JSON.parse(await readFile(join(out, t.id + '-1.json'), 'utf8'));
    expect(row).toMatchObject({ ok: false, checks: { cited: true, source: true, isolated: true, changed: false } });
  }
}, 30000);

const replay = (dir: string, ...flags: string[]) => promisify(execFile)(process.execPath, [
  '--import', 'tsx', 'scripts/story-check.ts', '--group', 'updates', '--replay', dir, ...flags,
]);

it('重放地址变迁用例只用旧输出，步骤错位或已有记录时明确报错', async () => {
  const dir = await tempDir('nh-replay-');
  const out = join(dir, 'results');
  const save = async (id: string, text: string, step = 'ask') =>
    writeFile(join(dir, id + '.json'), JSON.stringify({ id, outputs: [text], steps: [{ step }] }));
  const moved = '第163场，林晚搬到了黄鹂巷八号。';
  await save('moved', moved);
  await save('original', '第8场，林晚原先住在青榕路六号。');
  await save('missing-reason', '资料里没有。');
  const result = await replay(dir, '--out', out);
  expect(result.stdout).toContain('updates 3/3');
  expect(result.stderr).toContain('只能核对调用顺序');
  const file = join(out, 'moved.json');
  const record = await readFile(file, 'utf8');
  expect(JSON.parse(record)).toMatchObject({ ok: true, replay: true, output: moved });
  expect(JSON.parse(record).steps[0]).not.toHaveProperty('promptHash');
  await expect(replay(dir, '--out', out)).rejects.toThrow('已有记录 moved');
  expect(await readFile(file, 'utf8')).toBe(record);
  await save('moved', moved, 'extract');
  await expect(replay(dir)).rejects.toThrow('调用顺序与记录不符');
}, 30000);

it('缺少复核回复时停止重放，不以模型留作待答记入结果', async () => {
  const dir = await tempDir('nh-replay-incomplete-');
  const out = join(dir, 'results');
  const ex = { characters: [], summary: '找到了录像。', newHooks: [], facts: [],
    hookUpdates: [{ id: 'H1', part: 1, kind: 'answer', text: '老金', evidence: '老金的脸清晰可辨' }] };
  await writeFile(join(dir, 'identity.json'), JSON.stringify({ id: 'identity', outputs: [JSON.stringify(ex)], steps: [{ step: 'extract' }] }));
  await expect(promisify(execFile)(process.execPath, [
    '--import', 'tsx', 'scripts/story-check.ts', '--group', 'plot', '--replay', dir, '--out', out,
  ])).rejects.toThrow('identity 的调用记录缺少 verify-story');
  await expect(readFile(join(out, 'identity.json'))).rejects.toMatchObject({ code: 'ENOENT' });
}, 30000);

it('重放即使步骤不变，也逐次核对模型看到的完整提示词', async () => {
  const dir = await tempDir('nh-replay-prompt-');
  const book = await movedBook(join(dir, 'book'));
  const replies = [
    ['moved', movedQuery, '第163场，林晚搬到了黄鹂巷八号。'],
    ['original', '林晚最初的住址是哪里？', '第8场，林晚原先住在青榕路六号。'],
    ['missing-reason', '林晚当初为什么从青榕路六号搬走？', '资料里没有。'],
  ] as const;
  for (const [id, question, answer] of replies) {
    const llm = fake(answer);
    await askBook(book, llm, question);
    const promptHash = createHash('sha256').update(llm.calls[0]!.prompt).digest('hex');
    await writeFile(join(dir, id + '.json'), JSON.stringify({ id, outputs: [answer], steps: [{ step: 'ask', promptHash }] }));
  }
  const out = join(dir, 'results');
  const result = await replay(dir, '--out', out);
  expect(result.stdout).toContain('updates 3/3');
  expect(result.stderr).not.toContain('只能核对调用顺序');
  const path = join(out, 'original.json');
  const saved = JSON.parse(await readFile(path, 'utf8'));
  expect(saved.steps[0].promptHash).toMatch(/^[a-f0-9]{64}$/);
  saved.steps[0].promptHash = '0'.repeat(64);
  await writeFile(path, JSON.stringify(saved));
  await expect(replay(out)).rejects.toThrow('original 的 ask 提示词与记录不符');
}, 30000);
