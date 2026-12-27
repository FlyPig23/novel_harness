import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, it } from 'vitest';
import { cleanup, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);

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
