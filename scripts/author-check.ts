/** Replay fixed author requests against the local editor, including a response
 * to an actual rejected suggestion. No user books, no model downloads.
 * Results are for human reading. An HTTP success is not a quality score. */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { Book } from '../src/book.js';
import { Llm } from '../src/llm.js';
import { serve } from '../src/server.js';
import { askBook } from '../src/session.js';
import { keepText } from '../src/pipeline.js';

const { values } = parseArgs({ options: {
  model: { type: 'string' }, port: { type: 'string', default: '11434' }, careful: { type: 'boolean' },
  round: { type: 'string', default: 'followup' }, 'without-style': { type: 'boolean' },
  'without-note': { type: 'boolean' }, 'without-phrases': { type: 'boolean' },
} });
const port = Number(values.port);
assert(Number.isInteger(port) && port > 0 && port < 65536, 'Invalid loopback port.');
const group = z.enum(['style', 'exception', 'followup', 'holdout', 'fresh']);
const round = z.union([group, z.enum(['all', 'story', 'motives', 'viewpoint', 'unseen', 'transfer', 'phrases', 'conversation', 'dialogue'])]).parse(values.round);
const text = z.string().trim().min(1);
const question = z.object({ text, expected: text });
const shortStory = z.object({ title: text, scenes: z.array(text).length(1), futureNote: text,
  questions: z.array(question).length(4) });
const viewpoint = z.object({ holder: text.max(80), note: text.max(180), draft: text, selection: text, request: text, expected: text })
  .refine(t => unique(t.draft, t.selection));
const conversation = z.object({
  style: text, draft: text, selection: text, request: text, rubric: text,
  followups: z.array(z.object({ previous: text, selection: text.optional(), request: text })
    .refine(t => !t.selection || unique(t.previous, t.selection))).length(2),
}).refine(t => unique(t.draft, t.selection));

function unique(source: string, fragment: string) {
  return source.includes(fragment) && source.indexOf(fragment) === source.lastIndexOf(fragment);
}

// The author's next request refers to a specific rejected line. Anchor it
// in that version even if the local model now gives a different first reply.
function replayTurns(c: z.infer<typeof conversation>) {
  const base = { group: 'conversation', draft: c.draft, selection: c.selection, rubric: c.rubric };
  return [{ ...base, request: c.request, feedback: undefined }, ...c.followups.map(({ previous, selection, request }, i) => {
    const start = selection ? previous.indexOf(selection) : 0;
    const range = selection ? { start, end: start + selection.length } : undefined;
    const instruction = i ? c.followups[i - 1]!.request : c.request;
    return { ...base, request, feedback: { previous, instruction, range } };
  })];
}

const author = z.object({
  conversation,
  dialogue: z.array(z.object({ draft: text, selection: text, style: text, request: text, rubric: text,
    feedback: z.object({ instruction: text, previous: text }).optional(),
  }).refine(t => unique(t.draft, t.selection))).length(8),
  author: z.enum(['jo', 'lin', 'yu']), style: text, language: z.enum(['zh', 'en']),
  edits: z.array(z.object({
    group, before: text, selection: text, after: text, request: text, rubric: text,
    feedback: z.object({ instruction: text, previous: text }).optional(),
  })).length(8),
  story: z.object({ title: text, scenes: z.array(text).length(2), futureNote: text,
    questions: z.array(question).length(3) }),
  motives: shortStory, viewpoint, unseen: shortStory.extend({ edit: viewpoint }),
  extraQuestions: z.array(question),
  transfer: z.array(viewpoint.safeExtend({
    follow: z.object({ previous: text, request: text, phrases: z.array(text).min(1) }).optional(),
  }).refine(t => !t.follow || t.follow.phrases.every(p => t.note.includes(p)))).length(2),
});
const profiles = await Promise.all(['jo', 'yu', 'lin'].map(async id =>
  author.parse(JSON.parse(await readFile(new URL('../eval/workshop/' + id + '.json', import.meta.url), 'utf8')))));
const model = values.model?.trim();
if (!model) {
  console.log('Validated 24 edits, 36 manuscript questions, 12 character-note edits, 3 follow-ups using selected words, 9 conversation turns and 24 dialogue and narration edits. No model called.');
  console.log('To replay three follow-ups, run npm run author-check -- --model NAME');
} else {
  const dir = await mkdtemp(join(tmpdir(), 'nh-authors-'));
  try {
    for (const person of profiles) {
      const { language } = person;
      const transfer = round === 'transfer' || round === 'phrases';
      if (round === 'phrases' && !person.transfer.some(t => t.follow)) continue;
      const story = round === 'motives' ? person.motives : round === 'unseen' || transfer ? person.unseen : person.story;
      const book = await Book.create(join(dir, person.author), story.title,
        { language, model, baseUrl: `http://127.0.0.1:${port}/v1` });
      const llm = Llm.fromConfig(await book.config());
      const manuscript = transfer || ['story', 'motives', 'unseen', 'viewpoint'].includes(round);
      const edits: typeof person.transfer = round === 'viewpoint' ? [person.viewpoint] : round === 'unseen' ? [person.unseen.edit]
        : transfer ? person.transfer.filter(t => round === 'transfer' || t.follow) : [];
      if (manuscript) {
        for (const [i, scene] of story.scenes.entries()) {
          await keepText(book, llm, scene);
          assert.equal((await book.sceneText(i + 1)).trim(), scene);
        }
        await book.setControlDoc('focus', story.futureNote);
        const initial = await book.state();
        const questions = round === 'viewpoint' || round === 'phrases' ? [] : transfer ? person.extraQuestions : story.questions;
        for (const [i, question] of questions.entries()) {
          const t = performance.now();
          const n = llm.calls.length;
          const answer = await askBook(book, llm, question.text);
          console.log(JSON.stringify({ author: person.author, model, round, i, ...question, answer,
            ms: Math.round(performance.now() - t), calls: llm.calls.length - n }));
        }
        assert.deepEqual(await book.state(), initial);
        if (!edits.length) continue;
      } else if (!values['without-style']) {
        await book.setControlDoc('style', round === 'conversation' ? person.conversation.style : person.style);
      }
      const { server, url } = await serve(book, { port: 0, makeLlm: async () => llm });
      try {
        const tasks = round === 'dialogue' ? person.dialogue.map(d => ({ ...d, group: 'dialogue' }))
          : round === 'conversation' ? replayTurns(person.conversation) : edits.length ? edits.map((edit) => {
          const follow = round === 'phrases' ? edit.follow : undefined;
          const phrases = !values['without-phrases'] && follow ? follow.phrases : [];
          const instructions = phrases.map(p => language === 'en'
            ? 'Use “' + p + '” verbatim in the dialogue.' : '把“' + p + '”这几个字用进对白。');
          return { group: round, draft: edit.draft, selection: edit.selection,
            request: follow ? [...instructions, follow.request].join(' ') : edit.request,
            rubric: edit.expected, feedback: follow ? { instruction: edit.request, previous: follow.previous } : undefined };
        }) : person.edits;
        for (const [i, task] of tasks.entries()) {
          if (round !== 'all' && round !== task.group) continue;
          if (round === 'dialogue' && !values['without-style']) await book.setControlDoc('style', person.dialogue[i]!.style);
          const characterEdit = edits[i];
          if (characterEdit && !values['without-note']) {
            const { holder, note } = characterEdit;
            const meta = (await book.state()).scenes.at(-1)!;
            const raw = await book.sceneText(meta.index);
            const slot = meta.knowledgeChecks?.findIndex(c => c.holder === holder) ?? -1;
            const item = meta.knowledgeChecks?.[slot];
            const evidence = item?.evidence ?? raw.trim().slice(0, 280);
            const res = await fetch(url + 'api/viewpoint', {
              method: 'POST', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ index: meta.index, revision: meta.revision, holder, note, evidence, previous: item?.note ?? null,
                start: item?.origin.start ?? raw.indexOf(evidence), ...(item ? { slot } : {}) }),
            });
            assert(res.ok, 'Cannot anchor note: ' + await res.text());
          }
          const initial = await book.state();
          const draft = 'draft' in task ? task.draft : [task.before, task.selection, task.after].join('\n');
          const from = 'draft' in task ? draft.indexOf(task.selection) : task.before.length + 1, to = from + task.selection.length;
          const t = performance.now();
          const n = llm.calls.length;
          const res = await fetch(url + 'api/draft/preview', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ draft, from, to, note: task.request, careful: !!values.careful, feedback: task.feedback }),
          });
          const result = await res.json();
          const ms = Math.round(performance.now() - t);
          assert(llm.calls.slice(n).every(c => !c.prompt.includes(task.rubric)), 'Scoring rubric leaked into prompt.');
          const prior = task.feedback;
          console.log(JSON.stringify({ author: person.author, model, i, round: task.group, ms,
            careful: !!values.careful, style: !manuscript && !values['without-style'], calls: llm.calls.length - n,
            ...(characterEdit ? { authorNote: !values['without-note'],
              noteInPrompt: llm.calls.slice(n).some(c => c.prompt.includes(characterEdit.note)) } : {}),
            ...(prior ? { feedback: prior } : {}), request: task.request, original: task.selection, status: res.status, result, rubric: task.rubric }));
          if (res.ok) {
            assert.deepEqual([result.start, result.end], [from, to]);
            assert(typeof result.replacement === 'string' && result.replacement.trim());
            if (prior && 'range' in prior && prior.range) {
              assert(result.replacement.startsWith(prior.previous.slice(0, prior.range.start)));
              assert(result.replacement.endsWith(prior.previous.slice(prior.range.end)));
            }
          } else process.exitCode = 1; // Keep failed samples in the output.
          assert.deepEqual(await book.state(), initial);
        }
      } finally { server.close(); }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}
