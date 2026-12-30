import { readFile, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Book } from '../src/book.js';
import { fakeModelServer, runCli } from './helpers/audit-p.js';
import { cleanup, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);

async function englishCli(args: string[], input?: string) {
  const result = await runCli(args, { input });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).not.toMatch(/\p{Script=Han}/u);
  return result;
}

describe('English terminal', () => {
  it('shows chat guidance in the writing language and changes it after a language switch', async () => {
    const dir = await tempDir();
    expect((await englishCli(['--help', '--language', 'en'])).stderr).toContain('rebuild-memory');
    await englishCli(['init', dir, '--title', 'Crossing', '--language', 'en']);
    const chat = await englishCli(['chat', dir], '/help\n/status\n/find scene 1\n/focus The delta\n/no-such-command\n');
    expect(chat.stderr).toContain('You> ');
    expect(chat.stderr).toContain('/rewrite [direction]');
    expect(chat.stderr).toContain('No matching records.');
    expect(chat.stderr).toContain('Unknown command');
    expect((await englishCli(['rebuild-memory', dir])).stderr).toContain('No scenes');
    const book = new Book(dir);
    await book.updateState((state) => ({ ...state, hooks: [{ id: 'H3', text: 'What happened?', opened: 1, status: 'open' }] }));
    const records = await englishCli(['chat', dir], '/remove H3\n/putback\n/putback H3\n/find H1\n');
    expect(records.stderr).toContain('Removed — H3, scene 1');
    expect(records.stderr).toContain('Restored — H1, scene 1');
    await runCli(['language', dir, 'zh']);
    const zh = await runCli(['chat', dir], { input: '/help\n' });
    expect(zh.stderr).toContain('你> ');
    expect(zh.stderr).toContain('写下一场');
  }, 30_000);

  it('uses English for generation, keep, rebuild and export without touching manuscript text', async () => {
    const scene = 'Mara set the broken compass on the windowsill. Above the mirror, a narrow slit of light cut through the shutters. '
      + 'She leaned on the handle and felt a draft against her face.';
    const model = await fakeModelServer(({ step }) => {
      if (step === 'plan') return JSON.stringify({ goal: 'Open the shutters', beats: ['Find the handle'],
        characters: [], newCharacter: 'Mara', advanceHooks: [], mustAvoid: [], ending: 'A draft' });
      if (step.startsWith('check')) return '{"checks":[]}';
      if (step === 'extract') return JSON.stringify({ summary: 'A draft.', characters: [], newHooks: [], facts: [] });
      return scene;
    });
    try {
      const book = await Book.create(await tempDir(), 'Crossing', { language: 'en', baseUrl: model.url, model: 'fake' });
      await book.setControlDoc('genre', 'Historical fiction.');
      const next = await englishCli(['next', book.dir, '-d', 'Open the shutters.', '-n', '200']);
      expect(next.stdout.trim()).toBe(scene);
      expect(next.stderr).toContain('Planning scene 1');
      expect(next.stderr).toContain('Saved scene 1');
      const draft = join(book.dir, 'my scene.txt');
      const output = join(book.dir, 'manuscript.txt');
      const text = 'A note read “当前重点已更新，之后每一场都会参考。”';
      await writeFile(draft, text);
      const kept = await englishCli(['keep', book.dir, draft]);
      expect(kept.stderr).toContain('Saved scene 2 verbatim');
      const rebuild = await englishCli(['rebuild-memory', book.dir]);
      expect(rebuild.stderr).toContain('Rereading scene 2 of 2');
      expect(rebuild.stderr).toContain('Rebuilt memory');
      const exported = await englishCli(['export', book.dir, '-o', output]);
      expect(exported.stderr).toContain('Exported');
      const full = await readFile(output, 'utf8');
      expect(full).toContain(text);
      expect(full).toBe((await englishCli(['export', book.dir])).stdout);
    } finally { await model.close(); }
  }, 30_000);

  it('announces the local editor in English', async () => {
    const book = await Book.create(await tempDir(), 'Crossing', { language: 'en' });
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address() as AddressInfo;
        server.close(() => resolve(address.port));
      });
    });
    const result = await runCli(['serve', book.dir, '--port', String(port)], { until: 'Ctrl-C' });
    expect(result.stderr).toContain('Local editor at http://127.0.0.1:' + port);
  }, 35_000);
});
