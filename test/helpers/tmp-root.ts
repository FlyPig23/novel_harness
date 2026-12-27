/**
 * 整套测试共用的临时文件夹（vitest 的 globalSetup，见 vitest.config.ts）。
 *
 * 测试里的书都建在系统临时文件夹下（mkdtemp(join(tmpdir(), 'nh-…'))），一次跑下来有两千多个，不少测试文件不收拾。
 * 跑上几百遍，系统临时文件夹里就是十几万个 nh-* 文件夹。这里在开跑前建一个只属于这一次的文件夹，
 * 把 TMPDIR 指过去（测试进程和它们起的 nh 子进程都跟着用），跑完整个删掉：哪个测试忘了收拾都不要紧。
 * 中途被杀掉的那一次会留下这一个文件夹，名字是 nh-test-run-…，可以直接删。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Windows 上 os.tmpdir() 看的是 TEMP、TMP
const NAMES = ['TMPDIR', 'TEMP', 'TMP'] as const;

export default async function setup(): Promise<() => Promise<void>> {
  const root = await mkdtemp(join(tmpdir(), 'nh-test-run-'));
  const before = NAMES.map((name) => process.env[name]);
  for (const name of NAMES) process.env[name] = root;
  return async () => {
    NAMES.forEach((name, i) => {
      if (before[i] === undefined) delete process.env[name];
      else process.env[name] = before[i];
    });
    // 删不掉（比如里面还有进程开着的文件）不算测试失败
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
  };
}
