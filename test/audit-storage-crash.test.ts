/**
 * 审查后补的回归测试：重写（撤回 → 提交新稿，或者没写成放回旧稿 → 清标记）在每一个改盘步骤之前“进程没了”，下次打开书都要自洽。
 * 自动放回靠 commit、restore 的写入顺序（撤回记录 → 正文 → 状态）兜底。test/audit-storage.test.ts 里的恢复测试是手工摆出
 * 中间状态的，守不住这个顺序：把顺序调过来它们照样通过，留下的却是“状态里有这一场、正文不在”的书。
 * 单独放一个文件：这里把 node:fs/promises 里会改盘的调用都包了一层，不能影响别的测试。
 */
import { cp, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Book, type State } from '../src/book.js';
import { bookWith, captureStderr, cleanup, tempDir } from './helpers/audit-s.js';

const fi = vi.hoisted(() => ({ armed: false, countdown: Infinity, dead: false, steps: 0 }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  /**
   * “进程被杀”：数到第 k 个改盘步骤之前停住；之后这个“进程”的任何改盘调用都不生效并报错
   *（catch、finally 里的补救代码照常跑，但什么也改不了，和真的被杀掉一样盘上不再变）。读不受影响。
   */
  const gate = (): void => {
    if (fi.dead) throw new Error('进程已经没了');
    if (!fi.armed) return;
    if (fi.countdown === 0) {
      fi.dead = true;
      throw new Error('进程没了');
    }
    fi.countdown--;
    fi.steps++;
  };
  const gated = <A extends unknown[], R>(f: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    gate();
    return f(...args);
  };
  const writing = (flags: unknown) => (typeof flags === 'string' ? /[wax+]/.test(flags) : typeof flags === 'number' && (flags & 3) !== 0);
  const wrapped = {
    rename: gated(real.rename),
    rm: gated(real.rm),
    unlink: gated(real.unlink),
    copyFile: gated(real.copyFile),
    writeFile: gated(real.writeFile),
    // 已经在的文件夹不算一步（recursive 的空操作）
    mkdir: async (path: string, options?: { recursive?: boolean }) => {
      if (!(await real.access(path).then(() => true, () => false))) gate();
      else if (fi.dead) return undefined;
      return real.mkdir(path, options);
    },
    // 写临时文件：停在“打开之前”和“改名之前”两处就够了，中间写到一半的临时文件没有人读
    open: async (path: string, flags?: string | number, mode?: number) => {
      if (writing(flags)) gate();
      return real.open(path, flags, mode);
    },
  };
  return { ...real, ...wrapped, default: { ...real, ...wrapped } };
});

const N = 3;
const NEW_TEXT = '重写出来的第三场：天亮了。';
const MARK = '.nh-rewrite.json';

const arm = (k = Infinity) => Object.assign(fi, { armed: true, countdown: k, dead: false, steps: 0 });
const disarm = () => {
  const was = { steps: fi.steps, died: fi.dead };
  Object.assign(fi, { armed: false, countdown: Infinity, dead: false });
  return was;
};
afterEach(async () => {
  disarm();
  await cleanup();
});

const read = (p: string) => readFile(p, 'utf8').catch(() => null);

/** 下一次打开：换一个 Book 空拿一次写锁（恢复在这时做）。返回恢复时说的话 */
async function reopen(dir: string): Promise<string> {
  const err = captureStderr();
  try {
    await new Book(dir).withWriteLock(async () => {});
  } catch (e) {
    if (!fi.dead) throw e;
  } finally {
    err.restore();
  }
  return err.text();
}

type Flow = (book: Book) => Promise<void>;
const rewritten = async (book: Book): Promise<State> => {
  const s = await book.state();
  return { ...s, scenes: [...s.scenes, { index: N, source: 'generated', chars: NEW_TEXT.length, summary: '重写的第三场', createdAt: '2026-12-09T00:00:00Z', revision: 'rev-new' }] };
};
const flows: [string, Flow][] = [
  ['撤回 → 提交新稿 → 清标记', async (b) => {
    await b.undo({ rewriting: true });
    await b.commit(NEW_TEXT, await rewritten(b));
    await b.clearRewriteMark();
  }],
  ['撤回 → 没写成，放回旧稿 → 清标记', async (b) => {
    const u = await b.undo({ rewriting: true });
    await b.restore(u);
    await b.clearRewriteMark();
  }],
];

/** 在第 k 个改盘步骤之前停住（不给 k 就做完，只数步数） */
async function run(dir: string, flow: Flow, k = Infinity) {
  try {
    await new Book(dir).withWriteLock(async (b) => {
      arm(k);
      await flow(b);
    });
  } catch (e) {
    if (!fi.dead) throw e;
  }
  return disarm();
}

describe('重写的每一步之前进程没了：下次打开都自洽（#19、#61、#88）', () => {
  it.each(flows)('%s：停在任何一步，恢复途中再停一次，最后都是原样或者新稿提交完的样子', async (_name, flow) => {
    const fixture = (await bookWith(N)).dir;
    const orig = { state: await read(join(fixture, 'state.json')), text: await read(join(fixture, 'scenes', '0003.txt')), history: await read(join(fixture, 'history', '0003.json')) };
    const copy = async (from = fixture) => {
      const to = join(await tempDir('nh-audit-crash-'), 'book');
      await cp(from, to, { recursive: true });
      return to;
    };

    /** 这本书哪里不对；没有不对的返回空 */
    const problems = async (dir: string): Promise<string[]> => {
      const out: string[] = [];
      const book = new Book(dir);
      const state = await book.state();
      const text = await read(book.scenePath(N));
      for (const s of state.scenes) if ((await read(book.scenePath(s.index))) === null) out.push(`状态里有第 ${s.index} 场，正文文件不在`);
      const orphans = await book.orphanScenes(state);
      if (orphans.length) out.push(`scenes/ 里有没登记的文件：${orphans.join('、')}`);
      const last = state.scenes.at(-1)!.index;
      if ((await read(book.historyPath(last))) === null) out.push(`最后一场（第 ${last} 场）没有撤回记录`);
      if ((await readdir(dir)).includes(MARK)) out.push('重写标记还在');
      const before = (await read(book.statePath)) === orig.state && text === orig.text && (await read(book.historyPath(N))) === orig.history;
      const committed = state.scenes.length === N && text === NEW_TEXT + '\n';
      if (!before && !committed) out.push(`既不是原样，也不是新稿提交完的样子（状态里 ${state.scenes.length} 场）`);
      // 原稿总得还在某处：放回去了，或者留在 trash/
      const trash = await readdir(join(dir, 'trash')).catch(() => [] as string[]);
      const kept = await Promise.all(trash.filter((f) => f.endsWith('.txt')).map((f) => read(join(dir, 'trash', f))));
      if (text !== orig.text && !kept.includes(orig.text)) out.push('原来的第 3 场正文哪里都找不到了');
      return out;
    };

    const bad: string[] = [];
    /** 再开两次：第一次把没做完的恢复做完，第二次不该再有话说 */
    const settle = async (dir: string, label: string) => {
      await reopen(dir);
      const again = await reopen(dir);
      const found = await problems(dir);
      if (again) found.push(`再打开还在说：${again.trim()}`);
      if (found.length) bad.push(`${label}：${found.join('；')}`);
    };

    const total = (await run(await copy(), flow)).steps;
    expect(total).toBeGreaterThan(8);
    for (let k = 0; k < total; k++) {
      const dir = await copy();
      expect((await run(dir, flow, k)).died).toBe(true);
      // 恢复途中再停一次：恢复有几步就试几次
      const probe = await copy(dir);
      arm();
      await reopen(probe);
      const recovery = disarm().steps;
      for (let j = 0; j < recovery; j++) {
        const twice = await copy(dir);
        arm(j);
        await reopen(twice);
        disarm();
        await settle(twice, `第 ${k} 步之前停住，恢复到第 ${j} 步之前又停住`);
      }
      await settle(dir, `第 ${k} 步之前停住`);
    }
    expect(bad).toEqual([]);
    // 一条用例要把书拷上百份、打开几百次：单独跑不到 1 秒，几套测试同时跑时超过默认的 5 秒。
    // 超时以后这条用例的后半截还在后台跑，会动到下一条用例用的那组“停在第几步”的计数，连带着一起失败，所以把上限放宽
  }, 120_000);
});
