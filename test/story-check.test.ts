import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, it } from 'vitest';
import { cleanup, tempDir } from './helpers/audit-s.js';
import { twins } from './helpers/twins.js';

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
  const file = join(out, 'moved.json');
  const record = await readFile(file, 'utf8');
  expect(JSON.parse(record)).toMatchObject({ ok: true, replay: true, output: moved });
  await expect(replay(dir, '--out', out)).rejects.toThrow('已有记录 moved');
  expect(await readFile(file, 'utf8')).toBe(record);
  await save('moved', moved, 'extract');
  await expect(replay(dir)).rejects.toThrow('调用顺序与记录不符');
}, 30000);
