import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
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

export async function writeAtomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, data, 'utf8');
  await rename(tmp, path);
}

export async function manuscriptJournal(dir: string): Promise<Journal | undefined> {
  try {
    return journalSchema.parse(JSON.parse(await readFile(journalPath(dir), 'utf8')));
  } catch (e) {
    if (missing(e)) return undefined;
    throw e;
  }
}

const setPhase = (dir: string, id: string, phase: Journal['phase']) =>
  writeAtomic(journalPath(dir), JSON.stringify({ id, phase }) + '\n');

/** 调用方持有书的写锁。备份未完成时书稿仍是原样，开始发布以后逐项恢复备份。 */
export async function recoverManuscript(dir: string): Promise<void> {
  const journal = await manuscriptJournal(dir);
  if (!journal || journal.phase === 'idle') return;
  const archive = archivePath(dir, journal.id);
  if (journal.phase === 'preparing') {
    await rm(archive, { recursive: true, force: true });
  } else {
    const manifest = manifestSchema.parse(JSON.parse(await readFile(join(archive, 'manifest.json'), 'utf8')));
    for (const entry of manifest) {
      const target = join(dir, entry.path);
      if (entry.existed) {
        // 先复制再替换。恢复过程中再次中断，备份仍然完整，下次可以重试。
        const tmp = join(archive, '.restoring.tmp');
        await copyFile(join(archive, entry.path), tmp);
        await rename(tmp, target);
      } else {
        await rm(target, { force: true });
      }
    }
  }
  await setPhase(dir, journal.id, 'idle');
}

/** changes 按正文、撤回快照、完整状态的顺序排列。发布和恢复都只碰这些文件。 */
export async function publishManuscript(dir: string, changes: Map<string, string | null>): Promise<void> {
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
        await copyFile(join(dir, path), backup);
        manifest.push({ path, existed: true });
      } catch (e) {
        if (!missing(e) || path === 'state.json') throw e;
        manifest.push({ path, existed: false });
      }
    }
    await writeFile(join(archive, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    await setPhase(dir, id, 'publishing');
    for (const [path, contents] of changes) {
      const target = join(dir, path);
      if (contents === null) {
        await rm(target, { force: true });
      } else {
        await mkdir(dirname(target), { recursive: true });
        await writeAtomic(target, contents);
      }
    }
    await setPhase(dir, id, 'idle');
  } catch (cause) {
    try {
      await recoverManuscript(dir);
    } catch (rollback) {
      throw new AggregateError([cause, rollback], `改稿中断，恢复原稿时也遇到了错误。备份目录为 ${archive}。下次打开书稿时会再次尝试恢复。`);
    }
    throw cause;
  }
}
