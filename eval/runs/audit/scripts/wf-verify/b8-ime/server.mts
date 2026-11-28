/**
 * B8 reproduction, part B: serve a temp book (fake LLM, no Ollama) so the real page can be
 * driven in a browser engine. Writes the URL to url.txt and every LLM call to calls.json.
 * Runs until killed.
 */
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book, type State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { serve } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/server.ts';

const here = '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf-verify/b8-ime';
const fx = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/test/fixtures';
const clean = await readFile(join(fx, 'clean.txt'), 'utf8');
const opening = await readFile(join(fx, 'opening.txt'), 'utf8');
const j = (x: unknown) => JSON.stringify(x);
const plan = j({ goal: '林晚回想往事', beats: ['翻看照片', '找到日记'], characters: ['林晚'], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '合上日记' });
const extract = j({ summary: '林晚找到林晓的日记。', characters: [{ name: '林晚', status: '决定不睡', traits: '' }], newHooks: [], resolvedHooks: [], facts: [] });
const noIssues = j({ checks: [] });

const dir = await mkdtemp(join(tmpdir(), 'nh-b8-'));
const book = await Book.create(dir, '雨夜来信', { sceneChars: 500 });
const state: State = {
  version: 1,
  scenes: [{ index: 1, source: 'imported', chars: 387, summary: '林晚收到失踪妹妹的照片，给周叙打电话。', createdAt: '2026-11-23T00:00:00Z' }],
  characters: [{ name: '林晚', traits: '姐姐', status: '刚收到照片', firstScene: 1, lastScene: 1 }],
  hooks: [{ id: 'H1', text: '照片是谁寄来的', status: 'open', opened: 1 }],
  facts: [], relations: [], nextHookId: 2,
};
await book.commit(opening, state);
await book.setControlDoc('intent', '悬疑，姐姐找妹妹。');

const calls: { step: string; prompt: string }[] = [];
const { server, url } = await serve(book, {
  port: 0,
  makeLlm: async () => {
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    faux.setResponses([plan, clean, noIssues, extract].map((r) => fauxAssistantMessage(r)));
    const llm = new Llm(models, faux.getModel(), true);
    const orig = llm.calls.push.bind(llm.calls);
    llm.calls.push = (...recs: any[]) => {
      for (const r of recs) calls.push({ step: r.step, prompt: String(r.prompt ?? '') });
      void writeFile(join(here, 'calls.json'), JSON.stringify({ dir, calls }, null, 2));
      return orig(...recs);
    };
    return llm;
  },
});
await writeFile(join(here, 'url.txt'), `${url}\n${dir}\n`);
console.log('serving', url, 'book', dir);
process.on('SIGTERM', () => { server.close(); process.exit(0); });
