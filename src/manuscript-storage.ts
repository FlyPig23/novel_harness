import { diagnostic } from './diagnostics.js';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, open, readFile, realpath, rename, rm, type FileHandle } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { z } from 'zod';

const journalSchema = z.object({ id: z.uuid(), phase: z.enum(['preparing', 'publishing', 'idle']) });
const manifestSchema = z.array(z.object({
  path: z.string().regex(/^(state\.json|scenes\/\d{4,}\.txt|history\/\d{4,}\.json)$/),
  existed: z.boolean(),
}));
type Journal = z.infer<typeof journalSchema>;
const journalPath = (dir: string) => join(dir, '.nh-manuscript.json');
const archivePath = (dir: string, id: string) => join(dir, 'trash', 'manuscript-' + id);
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';

/** 解析掉符号链接以后，path 是不是还在书的文件夹里；文件不存在时返回 undefined。两边都取 realpath：书本身可以是通过符号链接打开的 */
export async function resolvesInside(dir: string, path: string): Promise<boolean | undefined> {
  let real: string;
  try {
    real = await realpath(path);
  } catch (e) {
    if (missing(e)) return undefined;
    throw e;
  }
  const root = await realpath(dir);
  return real === root || real.startsWith(root.endsWith(sep) ? root : root + sep);
}

/**
 * 一份 JSON 文件读不出来的原因，写成一句短话：zod 的报错有很多行，只留第一处；
 * JSON.parse 的英文报错（Unexpected end of JSON input）作者看了也没用，换成一句人话。
 */
export function parseProblem(e: unknown, language: 'zh' | 'en' = 'zh'): string {
  if (e instanceof z.ZodError) {
    const first = e.issues[0];
    const where = first?.path.length ? `${first.path.map(String).join('.')}：` : '';
    const message = (first?.message ?? '').split('\n')[0]!.slice(0, 80);
    return language === 'zh' ? `内容不合格式（${where}${message}${e.issues.length > 1 ? `，共 ${e.issues.length} 处` : ''}）` :
      `Invalid data (${where.replace('：', ' — ')}${message}${e.issues.length > 1 ? ', ' + e.issues.length + ' issues' : ''})`;
  }
  if (e instanceof SyntaxError) return language === 'zh' ? '不是合法的 JSON，可能只写了一半' : 'Invalid JSON, possibly an incomplete write';
  return e instanceof Error ? e.message : String(e);
}

/** NH_NO_FSYNC=1 时不等内容落盘。只给测试和批量评测用：它们一次要写上千个小文件，断电丢了重跑就行。写书的时候不要设 */
const durable = () => process.env.NH_NO_FSYNC !== '1';

/** 这种文件系统不支持 sync（少数网络盘、挂载盘）：和加这一步之前一样不等落盘，不能因此连书都写不了。真的读写错误（EIO、磁盘满）照常报 */
const cannotSync = (e: unknown) => ['EINVAL', 'ENOTSUP', 'ENOSYS', 'EOPNOTSUPP'].includes((e as NodeJS.ErrnoException).code ?? '');

/** 改名也要落盘：把所在的文件夹同步一次。Windows 不让这样打开文件夹，有的文件系统也不支持；内容本身已经在盘上了，失败就算了 */
async function syncDir(dir: string): Promise<void> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(dir, 'r');
    await handle.sync();
  } catch {
    // 见上
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * 先写临时文件，等内容落到盘上，再改名换掉原来的：中途出错或者断电，原来的文件要么是旧内容，要么是完整的新内容。
 * 不等落盘就改名的话，断电以后可能留下一个名字已经是 state.json、内容却是空的文件。
 * 临时文件名的规则不要改：占住这个名字是测试里模拟“写不进去”的办法。
 */
export async function writeAtomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  // 临时文件的名字猜得到：别人给的书里可以预先在这个位置放一个指到书外的符号链接，跟着它写就改到了书外的文件。
  // 先拿掉（删的是链接本身），再用“已经存在就失败”的方式新建。位置上是文件夹时 rm 照样报错，和以前一样写不进去
  await rm(tmp, { force: true });
  const file = await open(tmp, 'wx');
  try {
    await file.writeFile(data, 'utf8');
    if (durable()) await file.sync().catch((e: unknown) => { if (!cannotSync(e)) throw e; });
  } finally {
    await file.close();
  }
  await rename(tmp, path);
  if (durable()) await syncDir(dirname(path));
}

export async function manuscriptJournal(dir: string): Promise<Journal | undefined> {
  let raw: string;
  try {
    raw = await readFile(journalPath(dir), 'utf8');
  } catch (e) {
    if (missing(e)) return undefined;
    throw e;
  }
  try {
    return journalSchema.parse(JSON.parse(raw));
  } catch (e) {
    // 不能当成“没有进行中的改稿”：上一次改稿可能正做到一半，接着读写会把半新半旧的书稿当真
    throw new Error(diagnostic(`改稿日志 .nh-manuscript.json 读不出来（${parseProblem(e, 'zh')}）：${journalPath(dir)}\n`
      + '它记着上一次改稿做到了哪一步，可能是写到一半时断电。程序不知道那次改稿有没有做完，所以这次没有改动任何文件，也没有把它当成已经做完。'
      + '改稿之前的原稿备份在 trash/manuscript-*/ 里；对照着确认 state.json 和 scenes/ 是你要的样子以后，删掉这个文件就能接着用。',
      `Cannot read the edit journal ${journalPath(dir)} (${parseProblem(e, 'en')}). No files were changed. Check state.json and scenes/ against the backups under trash/manuscript-*/ before removing .nh-manuscript.json.`), { cause: e });
  }
}

const setPhase = (dir: string, id: string, phase: Journal['phase']) =>
  writeAtomic(journalPath(dir), JSON.stringify({ id, phase }) + '\n');

/**
 * 恢复原稿要用的备份（清单，或者清单里列的某一份文件）不在了：trash/ 不自动清理，作者可以自己删，删在改稿中断之后就是这个情形。
 * 这时再试多少次都一样，备份目录里也没有可以对照的东西，所以直接说怎么解开。
 */
function backupGone(e: unknown, archive: string): Error {
  return new Error(diagnostic(`上一次改稿中断了，但恢复原稿要用的备份不在了（trash/ 可能清理过），没法自动恢复：${(e as NodeJS.ErrnoException).path ?? archive}\n`
    + '这次没有改动任何文件，日志也没有改；书稿可能停在改到一半的样子（有的场次可能已经是新稿，而 state.json 还是旧的）。'
    + '核对 state.json 和 scenes/ 是你要的样子以后，删掉 .nh-manuscript.json 就能接着用。',
    `An edit was interrupted and its backup is missing at ${(e as NodeJS.ErrnoException).path ?? archive}. Automatic recovery stopped. Check state.json and scenes/ for a partial edit before removing .nh-manuscript.json.`), { cause: e });
}

/** 调用方持有书的写锁。备份未完成时书稿仍是原样，开始发布以后逐项恢复备份。 */
export async function recoverManuscript(dir: string): Promise<void> {
  const journal = await manuscriptJournal(dir);
  if (!journal || journal.phase === 'idle') return;
  const archive = archivePath(dir, journal.id);
  if (journal.phase === 'preparing') {
    await rm(archive, { recursive: true, force: true });
  } else {
    const manifestFile = join(archive, 'manifest.json');
    let manifest: z.infer<typeof manifestSchema>;
    try {
      manifest = manifestSchema.parse(JSON.parse(await readFile(manifestFile, 'utf8')));
      // 备份缺了哪一份，也要在动手之前发现：恢复到一半才报 ENOENT，书稿是什么样子就更说不清了
      for (const entry of manifest) if (entry.existed) await (await open(join(archive, entry.path), 'r')).close();
    } catch (e) {
      if (missing(e)) throw backupGone(e, archive);
      throw new Error(diagnostic(`上一次改稿中断了，恢复原稿要用的清单 manifest.json 读不出来（${parseProblem(e, 'zh')}）：${manifestFile}\n`
        + `这次没有改动任何文件，日志也没有改，下次还会再试；书稿可能停在改到一半的样子。改稿之前的文件都还在 ${archive} 里，可以对照着手动放回去。`,
        `Recovery could not read ${manifestFile} (${parseProblem(e, 'en')}). Files and journal are unchanged. The originals are in ${archive}. Recovery will retry when you reopen the book.`), { cause: e });
    }
    // 备份是程序自己拷出来的普通文件。别人给的书里，备份的位置上可以是指到书外的符号链接（或者整个备份目录是链接）：
    // 照着拷回去，书外的文件就成了 scenes/ 里的普通文件，之后谁读都拦不住。动手之前先全部看一遍，有一项不对就什么都不动
    for (const entry of manifest) {
      if (entry.existed && (await resolvesInside(dir, join(archive, entry.path))) === false) {
        throw new Error(diagnostic(`上一次改稿中断了，但备份里的 ${entry.path} 指向书的文件夹以外，没有照它恢复：${join(archive, entry.path)}\n`
          + '这次没有改动任何文件，日志也没有改；书稿可能停在改到一半的样子。程序自己留的备份不会是这样的。'
          + '这本书如果是别人给的，核对 state.json 和 scenes/ 是你要的样子以后，删掉 .nh-manuscript.json 就能接着用。',
          `Cannot restore ${join(archive, entry.path)} because it links outside the book. Check state.json and scenes/ before removing .nh-manuscript.json. No files were changed.`));
      }
    }
    for (const entry of manifest) {
      const target = join(dir, entry.path);
      if (entry.existed) {
        // 先复制再替换。恢复过程中再次中断，备份仍然完整，下次可以重试。
        // 中转文件的名字是固定的：上次恢复到一半留下的先拿掉。它也可以是别人预先放好的、指到书外的符号链接，
        // copyFile 会跟着链接把内容写到书外面，所以删掉以后用“已经存在就失败”的方式拷
        const tmp = join(archive, '.restoring.tmp');
        await rm(tmp, { force: true });
        await copyFile(join(archive, entry.path), tmp, constants.COPYFILE_EXCL);
        await rename(tmp, target);
      } else {
        await rm(target, { force: true });
      }
    }
  }
  await setPhase(dir, journal.id, 'idle');
}

/** changes 按正文、撤回快照、完整状态的顺序排列。发布和恢复都只碰这些文件。 */
export async function publishManuscript(dir: string, changes: ReadonlyMap<string, string | null | (() => Promise<string>)>): Promise<void> {
  const id = randomUUID();
  const archive = archivePath(dir, id);
  await setPhase(dir, id, 'preparing');
  try {
    await mkdir(archive, { recursive: true });
    const manifest: z.infer<typeof manifestSchema> = [];
    for (const path of changes.keys()) {
      const backup = join(archive, path);
      await mkdir(dirname(backup), { recursive: true });
      try {
        // copyFile 跟着符号链接走：要改、要删的那一份如果指到书外，书外的内容就被拷进了 trash/。这时书稿还没动，直接不做
        if ((await resolvesInside(dir, join(dir, path))) === false) {
          throw new Error(diagnostic(`${path} 指向书的文件夹以外，没有备份它，这次改稿没有进行。把这个符号链接换成书里的普通文件（或者删掉它）以后再试`,
            `${path} points outside the book. The edit stopped before backup. Replace the link with a file inside the book and retry.`));
        }
        await copyFile(join(dir, path), backup);
        manifest.push({ path, existed: true });
      } catch (e) {
        if (!missing(e) || path === 'state.json') throw e;
        manifest.push({ path, existed: false });
      }
    }
    // 清单也要完整落盘以后才算数：下一步就把日志标成“发布中”，那以后恢复原稿全靠它
    await writeAtomic(join(archive, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    await setPhase(dir, id, 'publishing');
    for (const [path, contents] of changes) {
      const target = join(dir, path);
      if (contents === null) {
        await rm(target, { force: true });
      } else {
        await mkdir(dirname(target), { recursive: true });
        await writeAtomic(target, typeof contents === 'function' ? await contents() : contents);
      }
    }
    await setPhase(dir, id, 'idle');
  } catch (cause) {
    try {
      await recoverManuscript(dir);
    } catch (rollback) {
      throw new AggregateError([cause, rollback], diagnostic(`改稿中断，恢复原稿时也遇到了错误。备份目录为 ${archive}。下次打开书稿时会再次尝试恢复。`,
        `Both the edit and rollback failed. Backups are in ${archive}. Recovery will retry when you reopen the book.`));
    }
    throw cause;
  }
}
