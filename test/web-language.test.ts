import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const page = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');
const language = page.match(/<script id="language">([\s\S]*?)<\/script>/)![1]!;

// Exercise the same browser functions as the editor, with no storage or network outside the test.
function editor() {
  const names = ['plotRows', 'plotPaths', 'matchesPlot', 'eventLabel', 'focusHook'];
  const source = names.map((name) => page.match(new RegExp('^function ' + name + '\\([^\\n]*\\) \\{[\\s\\S]*?^\\}', 'm'))![0]);
  const stored = new Map<string, string>();
  const book = { title: '保存', language: 'en', bookId: 'a', totalWords: 12, totalChars: 49, state: { scenes: [] }, focus: '' };
  const docDrafts = { focus: '' };
  const control = { value: '', disabled: true };
  const shell = { dataset: { en: 'Save' }, textContent: '保存' };
  const draft = { value: '写下一场' };
  const get = (id: string) => ({ bookLanguage: control, draft, welcome: null }[id] ?? (id !== 'welcome' ? {} : null));
  const document = { documentElement: { lang: 'zh-CN' }, querySelectorAll: (s: string) => s === '[data-en]' ? [shell] : [] };
  const post = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
  const refresh = vi.fn();
  const nop = () => {};
  const ctx = {
    book, docDrafts, document, post, refresh, $: get, localStorage: { setItem: stored.set.bind(stored), getItem: stored.get.bind(stored) },
    setDocDraft: (_: string, text: string) => { docDrafts.focus = text; }, openDocs: nop, num: String,
    busy: false, otherBook: null, searchedTerm: '', fullQuery: { setAttribute: nop }, fullSearch: { querySelector: () => ({}) },
    updateRecovery: nop, updateSubmitted: nop, countDraft: nop, lengthNote: nop, showBusy: nop, redrawSide: nop,
    readerView: null, updateSceneActions: nop, setBusy: nop, addCard: () => ({ append: nop }), el: () => ({ setAttribute: nop }),
  };
  const functions = runInNewContext([language, ...source, '({ initialLanguage, setInterface, rememberLanguage, changeLanguage, manuscriptSize, ui, wireText, infoMessage, plotRows, plotPaths, eventLabel, focusHook })'].join('\n'), ctx);
  return { ...ctx, functions, control, shell, draft, stored };
}

describe('interface and manuscript languages', () => {
  it('switches UI text and keeps drafts and the book language intact, even with storage disabled', () => {
    const { functions: f, stored, shell, document, localStorage, draft, book, post } = editor();
    f.rememberLanguage('en');
    expect(shell.textContent).toBe('Save');
    expect(document.documentElement.lang).toBe('en');
    expect(stored.get('nh-ui-language')).toBe('en');
    f.setInterface('zh');
    expect(shell.textContent).toBe('保存');
    f.initialLanguage();
    expect(f.ui('中文', 'English')).toBe('English');
    localStorage.setItem = () => { throw new Error('denied'); };
    f.rememberLanguage('zh');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(book.language).toBe('en');
    expect(book.title).toBe('保存');
    expect(draft.value).toBe('写下一场');
    expect(post).not.toHaveBeenCalled();
  });

  it('sends the previous language and switches the book only after the server accepts it', async () => {
    const { functions: f, book, control, post, refresh } = editor();
    f.setInterface('zh');
    expect(f.manuscriptSize(book)).toBe('12 词');
    f.setInterface('en');
    expect(f.manuscriptSize(book)).toBe('12 words');
    expect(f.manuscriptSize({ ...book, totalWords: undefined })).toBe('49 chars');
    expect(control.value).toBe('en');
    post.mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'changed elsewhere' }) });
    await f.changeLanguage('zh');
    expect(control.value).toBe('en');
    expect(refresh).toHaveBeenCalledOnce();
    await f.changeLanguage('zh');
    expect(post).toHaveBeenCalledWith('/api/language', { base: 'en', language: 'zh' });
    expect(book.language).toBe('zh');
    expect(f.manuscriptSize(book)).toBe('49 chars');
    expect(f.ui('中文', 'English')).toBe('English');
    await f.changeLanguage('zh');
    await f.changeLanguage('invalid');
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('preserves user text inside translated UI messages and explains the available commands', () => {
    const { functions: f } = editor();
    f.setInterface('en');
    expect(f.wireText('提问：写下一场')).toBe('Question · 写下一场');
    expect(f.wireText('目标：删除第 8 场')).toBe('Goal · 删除第 8 场');
    expect(f.infoMessage({ type: 'help' }, '帮助')).toContain('/ask question');
    expect(f.wireText('检查和前文有没有矛盾')).toBe('Checking continuity');
    expect(f.wireText('从前文找回：人物认知 3 条、原文 1 条')).toBe('Retrieved · Knowledge 3, Passage 1');
  });

  it('replays evidence at the selected cutoff, including character knowledge and branching causal trails', () => {
    const { functions: f } = editor();
    f.setInterface('en');
    const a = { start: 0, end: 8, revision: 'a', scene: 1 };
    const b = { ...a, revision: 'b', scene: 2 };
    const c = { ...a, revision: 'c', scene: 3 };
    const scene = (index: number, cause: string, effect: string, causeAt: typeof a, effectAt: typeof a) =>
      ({ index, changes: [{ cause, effect, causeAt, effectAt }] });
    const info = { state: {
      scenes: [{ index: 1 }, scene(2, 'Storm', 'Road closed', a, b), scene(3, 'Road closed', 'Truck turned back', b, c)],
      facts: [{ scene: 1, holder: 'Mara', kind: 'unaware', text: 'Mara did not know.', evidence: 'Mara did not know.',
        origin: a, until: { ...c, evidence: 'Mara learned the truth.' } }],
      hooks: [{ id: 'H1', opened: 1, text: 'Who?', events: [
        { kind: 'answer', origin: b, part: 1, evidence: 'Ben' },
        { kind: 'retract', origin: c, part: 1, evidence: 'Fabricated' },
      ] }],
    } };
    const before = f.plotRows(info, 2);
    expect(JSON.stringify(before)).toContain('Mara · Unaware');
    expect(JSON.stringify(before)).not.toMatch(/Fabricated|Superseded|Truck turned back|learned/);
    const rows = f.plotRows(info);
    expect(JSON.stringify(rows)).toMatch(/Answer withdrawn/);
    expect(JSON.stringify(rows)).toContain('Mara · Unaware · Superseded in scene 3');
    const last = rows.find((r: { id: string }) => r.id === 'C3-0');
    const trace = f.plotPaths(rows, true);
    const previous = trace(last, false);
    expect(previous[0].links[0].evidence).toBe('Storm');
    expect(trace(previous[0], true)[0]).toBe(last);
  });

  it('keeps tentative answers open and hides later evidence for a relationship in both languages', () => {
    const { functions: f } = editor();
    const info = { state: {
      scenes: [{ index: 1 }, { index: 2 }, { index: 3 }], facts: [],
      relations: [{ a: 'Kit', b: 'Sol', relation: 'aunt', since: 1, evidence: 'Kit is Sol’s aunt.',
        otherProofs: [{ evidence: 'Later confirmation.', origin: { scene: 3 } }] }],
      hooks: [{ id: 'H1', opened: 1, text: 'Who?', events: [
        { kind: 'answer', origin: { scene: 2 }, part: 1, evidence: 'Kit?', tentative: true },
      ] }],
    } };
    for (const [language, label] of [['zh', '提出 · 仍待答'], ['en', 'Raised · Open']]) {
      f.setInterface(language);
      const before = JSON.stringify(f.plotRows(info, 2));
      expect(before).toContain(label);
      expect(before).not.toContain('Later confirmation.');
      expect(JSON.stringify(f.plotRows(info))).toContain('Later confirmation.');
    }
  });

  it('uses the manuscript language for thread controls and replaces the prior instruction after a switch', () => {
    const { functions: f, book, docDrafts } = editor();
    const hook = { id: 'H1', text: 'Who took it?' };
    f.focusHook(hook, true);
    expect(docDrafts.focus).toBe('Hold H1 Who took it?');
    f.focusHook(hook, false);
    expect(docDrafts.focus).toBe('Advance H1 Who took it?');
    f.setInterface('en');
    book.language = 'zh';
    f.focusHook(hook, true);
    expect(docDrafts.focus).toBe('暂不揭晓 H1 Who took it?');
  });
});
