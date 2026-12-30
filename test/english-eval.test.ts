import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Book } from '../src/book.js';
import { readMeta, rejudge, runEval, type EvalOptions } from '../src/eval.js';
import { writeReport } from '../src/report.js';
import { cleanup, fake, tempDir } from './helpers/audit-s.js';

afterEach(cleanup);
const seed = 'Mara counted the ropes on the old pier. Every one was frayed.';
const fact = 'The last ferry departs at dusk.';
const alternate = 'The last ferry departs at dawn.';
const scene = 'At dusk the ferry slipped past the last buoy. A rope slapped against the deck. '
  + 'Only the birds on the pier heard it. Across the water a light flickered once in a crooked window, then went out.';
const plan = { goal: 'Leave the pier', beats: ['Board the ferry'], characters: [], newCharacter: '',
  advanceHooks: [], mustAvoid: [], ending: 'The light goes out.' };
const extract = (summary: string) => ({ summary, characters: [], facts: [], newHooks: [], resolvedHooks: [], relations: [] });
const issue = { verdict: 'contradiction', reason: 'The departure times conflict.', fact, evidence: alternate };
const consistent = { checks: [] };
const english = (s: string) => expect(s).not.toMatch(/\p{Script=Han}/u);
const options = async (): Promise<EvalOptions> => ({
  outDir: await tempDir(), language: 'en', seed, facts: fact, rounds: 1, sceneChars: 200, arms: ['baseline'],
});

describe('English evaluation, resume and reports', () => {
  it('runs both methods and rejudges from English metadata, keeping the original prose intact', async () => {
    const opts = await options();
    const out = opts.outDir;
    const harness = fake(extract(seed), 'Historical fiction.', plan, scene, consistent, extract('The ferry leaves.'));
    const baseline = fake(alternate);
    const judge = fake({ checks: [issue, { ...issue, verdict: 'consistent' }, { ...issue, evidence: 'Invented evidence.' }] }, consistent);
    const calls = [harness, baseline, judge].map((m) => vi.spyOn(m, 'call'));
    const notices: string[] = [];
    const { results, meta } = await runEval({ ...opts, arms: ['baseline', 'harness'],
      makeLlm: (role) => ({ harness, baseline, judge })[role], onEvent: (s) => notices.push(s) });
    expect(meta.language).toBe('en');
    const book = new Book(join(out, 'harness'));
    expect((await book.config()).language).toBe('en');
    expect((await book.sceneText(1)).trim()).toBe(seed);
    expect((await book.sceneText(2)).trim()).toBe(scene);
    expect(results[0]).toMatchObject({ droppedIssues: 2, issues: [{ type: 'contradiction', evidence: alternate, fact }] });
    expect(results[1].issues).toHaveLength(0);
    for (const call of calls) for (const [o] of call.mock.calls) expect(o.prompt, o.step).not.toMatch(/\p{Script=Han}/u);
    english(notices.join('\n'));
    expect(notices.join('\n')).toContain('Round 1/1');
    const md = await writeReport(out, meta, results);
    const report = await readFile(md, 'utf8');
    expect(report).toContain('Harness continuity checks');
    expect(report).toContain(alternate);
    for (const name of ['report.md', 'report.html', 'charts/prompt-size.svg', 'charts/issues.svg', 'charts/overlap.svg']) {
      english(await readFile(join(out, name), 'utf8'));
    }
    const html = await readFile(join(out, 'report.html'), 'utf8');
    expect(html).toContain('lang="en"');
    expect(html.match(/<svg /g)).toHaveLength(3);
    const recheck = fake(consistent, consistent);
    const prompt = vi.spyOn(recheck, 'call');
    const again = await rejudge(out, 'Mara left at dawn.', { makeJudge: () => recheck, onEvent: english });
    expect(again.results.every((r) => !r.issues.length)).toBe(true);
    english(prompt.mock.calls[0]![0].prompt);
    expect((await book.sceneText(2)).trim()).toBe(scene);
    expect((await readFile(join(out, 'baseline/scenes/0002.txt'), 'utf8')).trim()).toBe(alternate);
    await book.setLanguage('zh');
    await expect(runEval({ ...opts, facts: 'Mara left at dawn.', arms: ['harness'], makeLlm: () => fake() })).rejects.toThrow(/harness book language/);
  });

  it('resumes with the saved language, refuses a language change and detects seed and fact drift', async () => {
    const opts = await options();
    const first = await runEval({ ...opts, makeLlm: (role) => role === 'judge' ? fake(consistent) : fake(alternate) });
    const { language: _lang, ...again } = opts;
    expect((await runEval({ ...again, makeLlm: () => fake() })).meta).toEqual(first.meta);
    await expect(runEval({ ...opts, language: 'zh' })).rejects.toThrow(/语言|language/);
    await expect(rejudge(opts.outDir, fact, { language: 'zh' })).rejects.toThrow(/语言|language/);
    await expect(runEval({ ...opts, seed: 'Another opening.' })).rejects.toThrow('opening has changed');
    await expect(runEval({ ...opts, facts: 'New facts.' })).rejects.toThrow('facts have changed');
    expect(await readMeta(opts.outDir)).toEqual(first.meta);
  });

  it('defaults legacy metadata to Chinese when resuming or rejudging', async () => {
    const opts = await options();
    const { meta } = await runEval({ ...opts, language: 'zh', makeLlm: (role) => role === 'judge' ? fake(consistent) : fake(alternate) });
    delete meta.language;
    await writeFile(join(opts.outDir, 'meta.json'), JSON.stringify(meta));
    await expect(runEval(opts)).rejects.toThrow('language');
    const llm = fake(consistent);
    const call = vi.spyOn(llm, 'call');
    await rejudge(opts.outDir, fact, { makeJudge: () => llm });
    expect(call.mock.calls[0]![0].prompt).toContain('【设定】');
  });

  it('uses language-specific evaluation templates and escapes HTML while preserving quoted evidence', async () => {
    const opts = await options();
    const dir = join(opts.outDir, 'prompts');
    await mkdir(join(dir, 'en'), { recursive: true });
    await writeFile(join(dir, 'judge.md'), 'Shared {{facts}} {{scene}}');
    await writeFile(join(dir, 'en/judge.md'), 'English review {{facts}} {{scene}}');
    await writeFile(join(dir, 'en/baseline.md'), 'English continuation {{text}}');
    const evidence = 'Mara wrote <script>alert(1)</script> in the log.';
    const baseline = fake(evidence);
    const judge = fake({ checks: [{ ...issue, evidence }] });
    const writer = vi.spyOn(baseline, 'call'), reviewer = vi.spyOn(judge, 'call');
    const { meta, results } = await runEval({ ...opts, makeLlm: (role) => role === 'judge' ? judge : baseline });
    expect(writer.mock.calls[0]![0].prompt).toContain('English continuation');
    expect(reviewer.mock.calls[0]![0].prompt).toContain('English review');
    expect(results[0]!.issues[0]!.evidence).toBe(evidence);
    await writeReport(opts.outDir, meta, results);
    const html = await readFile(join(opts.outDir, 'report.html'), 'utf8');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});
