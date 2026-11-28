# novel-harness

[简体中文](README.md)

novel-harness is a tool for writing long novels with small local language models such as 27B models. The program assembles the context and runs the workflow. The model plans, writes, or checks one scene at a time.

Passing the whole manuscript back to the model eventually fills its context window and can silently cut off the opening. Long prompts and drafts also make it easier for a small model to repeat itself, lose the plot, or contradict an earlier scene. Small models also struggle to plan a general-purpose agent's next action, select tools, and manage context.

## Getting started

Use Node.js 22.19 or later and an OpenAI-compatible model service. The default is local Ollama at `http://127.0.0.1:11434/v1` with the model `qwen3.8-novel`. The bundled prompts and interface labels are in Chinese.

```bash
npm install
npm run smoke                                  # Check streaming, disabled thinking, and JSON schema support
bin/nh init ~/books/my-book --title "My Book"    # Add --from draft.txt to import existing prose
# Edit intent.md (author intent), genre.md (genre contract), and focus.md (current focus).
# Optionally lock some character relationships in relations.md, one per line.
bin/nh next ~/books/my-book -d "Send Lin Wan to the lighthouse" -n 1200
bin/nh status ~/books/my-book                   # Characters, plot threads, facts, and scene repetition
bin/nh genre-check ~/books/my-book [14-22]      # Check written scenes, plot threads, and facts against the genre contract (real model)
bin/nh undo ~/books/my-book
bin/nh export ~/books/my-book -o manuscript.txt
bin/nh check scene.txt --prev earlier.txt       # Check repetition and print the longest match
npm test
npm run judge-check                             # Test the evaluation judge with three planted contradictions
npm run check-check                             # Test the in-writing consistency check
npm run recall-check                            # Measure retrieval recall on a synthetic 200-scene book, no model calls
npm run memory-eval -- <book> <probes.json> <out> # Long-range memory eval with retrieval on and off (real model)
npm run genre-scan -- <out.json> <book>[:from-to]... # Scan each scene for content outside a realistic genre (real model)
npm run relation-scan -- <out.json> <answers.md> <book>[:from-to]... # Find wrong relationships and forms of address against an answer key (real model)
npm run address-scan -- <out.json> [--authored <relations.md>] <book>[:from-to]... # Run the form-of-address check on written scenes (real model)
```

Add `-k 3` to `next` to write three scenes. The `check` command runs entirely in code.

### Chat and local web interface

```bash
bin/nh serve ~/books/my-book      # Open http://127.0.0.1:4321/
bin/nh chat ~/books/my-book
```

The web interface and the terminal both use `src/session.ts` to turn each input into a predefined action.

| Input | Action |
| --- | --- |
| A direction like "Send Lin Wan to the lighthouse" | Write the next scene in that direction. |
| A question ending in `?` or `？` | Answer from the characters, plot threads, facts, summaries, recent prose, and earlier passages related to the question. |
| `/rewrite [direction]` | Undo and rewrite the last scene. The previous direction is the default. If writing fails (for example, the model is not running), the original scene is put back. |
| `/undo` | Undo the last scene. |
| `/focus text` | Set the current focus for subsequent scenes. The text is saved as typed; over 400 characters, you get a notice. |
| `/genre-check [from-to]` | Check written scenes, open plot threads, and facts against the genre contract. Unchanged scenes reuse the previous result. |
| `/status`, `/help` | Show book status or list the commands. |

Drafts stream into the chat pane alongside repetition and consistency results. Discarded drafts collapse. The right pane lists scenes, characters, plot threads, and facts. From there you can read a scene in full, edit the author intent (up to 600 characters), genre contract (200), and current focus (400; done lines are dropped first, then the end is cut), or rewrite or undo the last scene. Below the genre contract, the genre check lists flagged scenes, which open in full, plus flagged plot threads and facts. A flagged plot thread can be added to the current focus draft with one click. The relationships tab holds the author's locked relationships, up to 500 characters, above the relationships extracted from the prose; any extracted one can be added to the draft with one click.

The server listens on loopback and rejects requests from other websites. When you undo a scene, the program restores the previous state from a snapshot and moves the scene text into `trash/`, along with copies of the state before the undo and of the snapshot. A typed direction can be up to 500 characters. Past that, a notice says how much of it planning actually sees, and a rewrite reuses only that part.

### Book directory

```text
book.json          Model, endpoint, scene length, and repetition thresholds
intent.md          Author's plans for the book as a whole
genre.md           Genre contract: the genre and what it rules out, written automatically if left blank
focus.md           Current priorities for the next few scenes
relations.md       Character relationships the author locks, one per line (optional)
genre-check.json   Results of the latest genre check
state.json         Canonical story state
scenes/0001.txt    Scene text, one file per scene
runs/              Run records
history/           State snapshots for undo
trash/             Text of scenes that were undone, with state backups
prompts/           Optional prompt overrides for this book
```

Set `baseUrl` and `model` in `book.json` to use a remote API. Set `apiKeyEnv` to the name of the environment variable that holds the API key. If the service rejects `reasoning_effort: "none"`, set `disableThinking` to `false`. Set `consistencyCheck` to `false` to skip the extra model call for eligible drafts. Older books without `copyCharsMax` get the default of 20 characters. Set `retrieval` to `false` to compare against selection by recency alone, without earlier passages. Set `relations` to `false` to stop recording relationships and aliases and leave out the relationships section, for comparison. For a book with a complicated family, write out who is whose parent and who calls whom what in `relations.md`, then set `addressCheck` to `true` to turn on the form-of-address check.

## How it works

```text
Book state (JSON validated with Zod)
  Characters (with aliases), relationships, unresolved plot threads, established facts, scene summaries
    |
    v
Retrieve related material and build bounded context
    |
    v
Plan (JSON) -> Stream draft -> Check for repetition -> Check consistency
                    ^                                        |
                    +--------- Retry with feedback ----------+
                                                             |
                                                       Select a draft
                                                             |
                                                             v
          Extract changes (JSON with quotes) -> Verify quotes -> Save scene and state
```

1. Each section of the prompt has a character budget, including up to 200 characters for the genre contract, 500 for relationships, and 800 for related passages from earlier scenes. The bundled consistency prompt has the highest computed limit at 12,980 characters (about 8.1K tokens), since it includes up to 6,000 characters from the new scene. A test simulates a 500-scene book of about 600,000 characters, with 200 characters, 300 extracted relationships, and 100 author-written ones. The plan prompt uses 8,284 characters, the writing prompt 7,931, the consistency prompt 5,502, and the extraction prompt 4,019. [Pipeline test](test/pipeline.test.ts)
2. Each book has a genre contract in `genre.md`, up to 200 characters, stating the genre and what it rules out. If it is blank, the model writes one after an import or before the next scene, based on the author intent and the opening. For the evaluation opening it wrote that this is a realistic mystery with no ghosts, superpowers, or physically impossible events, and that every strange event needs a realistic explanation. When the author intent names a genre, the contract follows it. Planning and writing follow the contract: events outside it must not escalate, and a realistic book adds no new strange events and moves forward only through things that could really happen. Planning treats a book with no contract the same way unless the author intent or direction names another genre. The consistency check counts anything outside the contract as a contradiction, even if earlier scenes already contain something similar. Up to 600 characters from the opening still anchor tone and style once that passage falls out of the recent-text window.

   The earlier prompts only said not to add genre elements the story had not set up. The third evaluation's book, written without author intent, got stranger from scene 6 on: liquid seeping from a recorder, then a machine that "connects to the deep sea," then water drops gathering against gravity. Each step was only slightly stranger than the last, so the earlier scenes counted as setup, and the consistency check let them through for the same reason. With the genre contract, a 12-scene run from the same opening had no supernatural content in any scene. See the evaluation section below.

   The contract only governs new scenes. To check what was written before it, run the genre check (`bin/nh genre-check`, `/genre-check` in chat, or the button under the genre contract in the web interface):

   - It reads each scene for content outside the contract that the narration presents as really happening, labeled as a violation or doubtful, and the code verifies each quote.
   - It then checks the open plot threads and all facts in batches of about 30.
   - Results go to `genre-check.json`. Scenes whose text and contract are unchanged reuse the previous result.

   In the web interface, you can add a flagged plot thread to the current focus. Once you save it, later scenes explain it within the contract. Flagged scenes still need manual edits.

   Planning puts the current focus first: whatever it asks for moves forward in the next scene. When explaining an earlier strange event, a scene explains one at a time and lets the characters work it out instead of having someone explain everything in one speech. When a focus line contains the exact text of a resolved plot thread, the plan prompt marks it as done in scene N and says not to repeat it. If the marks push the focus past 400 characters, done lines are dropped from the top, together with any more deeply indented list items under them; a pending line is never dropped on its own. `focus.md` itself is unchanged, so the mark disappears after an undo. The web interface lists these lines and can remove them from the draft with one click.
3. A character's name must appear verbatim in the prose. Each plot thread and established fact needs a supporting quote. The code ignores punctuation, accepts close matches with up to 20% difference for quotes of at least eight characters, and allows excerpts joined by an ellipsis. Numbers and dates must match exactly. In one run, the model read October 17 as November 17.

   Relationships and forms of address are stored separately. Before, a relationship lived only in the one-line traits written when a character first appeared, usually from one side ("Shen Zhiqiu's cousin"), and later changes were scattered across facts and summaries where retrieval might not find them. Extraction now records two more things:

   - **Aliases:** the other names the prose uses for the same person, such as 二叔 ("second uncle") for Shen Liyan. Lookups by name accept aliases, so a plan that says 二叔 resolves to Shen Liyan. Generic terms such as "sister" or "teacher" are skipped, and so are aliases that differ from another character's name by a few characters. When the model says an alias is another character already on record, the two entries merge. A name that is part of exactly one known character's name, such as 若溪 for Shen Ruoxi, is treated as the same person and saved as an alias. One-character names are dropped. Before aliases, importing the test book recorded 二叔 and Shen Liyan as two people and recorded 二婶 ("second aunt") but never the name Zhou Lan.
   - **Relationships:** who is what to whom, with a supporting quote checked in code. Both people must be known characters who appear in the scene. A hedged answer such as "guardian/aunt" is dropped, and so is a kinship relation that conflicts with what is already recorded, such as a child whose parents would be siblings or a person with two fathers. The prompt says not to infer kinship from a form of address. A change does not overwrite: the old relationship is closed at the scene where it changed, and the prompt shows the new one with the previous one in parentheses.

   The author can lock some relationships in `relations.md`, one per line, such as "Zhou Xu is Lin Wan's cousin, and she doesn't know yet." It does not need to be complete. For any pair the author mentions, the author's line wins and extraction stops recording that pair. When an extracted relationship differs from the author's line, the run record notes it. Planning, writing, the consistency check, extraction, and chat questions all get a relationships section of up to 500 characters: pairs among the characters in the scene come first, then relationships involving one of them, with the author's lines ahead of extracted ones. The web interface has a relationships tab for editing the author's lines and for reviewing extracted relationships, how they changed, and their quotes. Lock one in with a click.

   Aliases make the character records more accurate. In the evaluation, the relationships section did not reduce relationship errors in the prose, and neither did author-locked relationships. See the relationships section under the evaluation below. The optional form-of-address check in point 6 later kept the most common of these errors out of saved scenes when the author spelled out the family relationships.
4. Each section fills its budget by relevance as well as recency. Selecting by recency alone, facts from the evaluation books started dropping out around scene 6 or 7, unresolved plot threads around scene 10, and summaries around scene 17. Each section now starts with required items, such as the characters and plot threads in the plan, and a share of the newest entries. Facts keep a little over a third of their budget for the newest entries, about the last three scenes. The rest goes to older entries related to the current step. Scoring runs in code with BM25 over two-character pieces cut within punctuation, skipping pieces that contain common function characters. Earlier passages are scored only on plot terms, the pieces that appear in characters, plot threads, facts, or summaries, so that rare descriptive words do not pull in unrelated passages. Planning searches by the direction, current focus, and the end of the recent prose, and always adds the three oldest unresolved plot threads. Writing searches by the plan. The consistency check and extraction search by the new scene, so extraction can see an old plot thread the scene resolves. Questions in chat search by the question. Run records list why each entry was selected and which pieces matched.

   With `npm run recall-check`, a synthetic 200-scene book hides 10 details in scenes 3 to 29. Directions that share wording with a detail retrieved all 10. Paraphrased directions retrieved 1, and selection by recency alone retrieved none. Matching is literal, so paraphrase remains a gap.

   In a long-range test with the real model, the third evaluation's book was extended to 22 scenes. Eight specific details from scenes 2 to 9 each got a direction that required the next scene to mention them. With retrieval on, all eight scenes got the detail right. With retrieval off, only the closest detail came out right. Two scenes contradicted the earlier text: the letter X on a key became part of a Chinese character, and a dull fluorescent-blue grain of sand became a gray-green crystal. Two more were doubtful and three were vague or left the detail out. See the evaluation section below.

   An earlier trial surfaced a side effect. Retrieval brought back a warning not to go out alone before October 17, and the consistency check then flagged a scene where Lin Wan went out alone. The check prompt now treats a character ignoring a warning or advice as plot rather than a contradiction. A recheck of the three affected drafts produced no such flags.
5. The repetition check uses overlapping eight-character sequences. By default, more than 5% internal repetition or more than 6% overlap with earlier prose triggers a rewrite with the repeated passages in the prompt. A match longer than 20 consecutive characters also triggers a rewrite, counting only after removing punctuation and whitespace. The prompt includes the copied passage. One scene in the third evaluation copied 49 characters, with 5.3% overall overlap. Across 48 generated scenes, matches of up to 14 characters were mostly common phrasing or references to the same object, such as "the brass key already fitted into the slot." Four direct-continuation scenes copied short sentences or descriptions of 15 to 20 characters. The two longer matches were whole sentences. Set `copyCharsMax` lower in `book.json` for a stricter limit.

   Code also checks for planning notes leaking into the prose: plot-thread IDs such as H12, scene numbers in Arabic numerals such as "scene 28," phrases such as "the earlier text," "the notes say," or "the previously established fact," prompt section names, and parenthetical asides that mention "here" or "the setting." A draft with a leak is rewritten, and the rewrite note quotes the leaked line. In the plan passed to the writer, plot-thread IDs are replaced with the thread text, and scene numbers with "earlier." These forms almost never appear in fiction, and ordinary narration such as "the third match" or "the records show" does not count. On the 97 distinct scenes from the evaluations, it flagged 5, all real leaks, with no false positives.
6. A draft that passes the code checks goes to the model for a consistency check against the genre rule, genre contract, author intent, opening, characters, relationships, facts, summaries, and related earlier passages. The program counts a contradiction when the model labels it as one and the code verifies both the quote from the new scene and the quote from the reference. The check shares the same retry budget as repetition, with up to two rewrites by default. If the budget runs out, the harness saves the highest-ranked draft and records any remaining verified contradictions from that draft. A draft that failed the code checks skips this check and the form-of-address check; if it still ranks first, both checks run on it before saving and the drafts are ranked again. If the check fails to return valid JSON three times in a row, that draft counts as unchecked and the scene continues, so a written draft is not lost. With `npm run check-check`, six runs after retrieval was added, three with the current check rules and three with the previous ones, each caught two of three planted contradictions. All six missed the same one, a vow never to contact Zhou Xu again against a line saying he came to dinner last week. None flagged the original passage.

   An optional form-of-address check (`addressCheck: true` in `book.json`) targets the most common relationship error: a younger relative using the protagonist's term for their own elder, such as a daughter calling her father "second uncle." The consistency check almost never catches it. This model is unreliable at judging who should call whom what, but saying who spoke a line, and who a term refers to, is much easier, so the work is split (`src/address.ts`):
   - Code finds kinship terms in dialogue. For a character's recorded alias (二叔 for Shen Liyan) or the term in an author rule ("Han Zhou calls the grandfather 外公"), the person is known. For a name followed by a term (周岚婶, "Aunt Zhou Lan"), the person is that name. Any other term on its own (二伯, 二姐) needs the model to say who it means. Terms preceded by "your," "his," or "her," polite or collective words (小姐, 老弟, 姐妹们), and words for one's own parents and grandparents are skipped.
   - Code builds a family tree from the author's lines and the recorded relationships, including the age and birth order a term implies (二叔 is younger than one's father and second in line; 堂妹 is younger than oneself). Only when someone in the scene would be wrong to say a line does the model label its speaker, with any bare term marked 〖〗 so the model also names who it refers to.
   - If the speaker and the person match and the term does not fit, the draft is rewritten with that line, the reason, and the right term ("Han Zhou called his uncle Shen Liyan 二伯; he should say 二舅"), sharing the retry budget with the consistency check. The rewrite note also spells out what each person calls whom: what every family member in the scene calls the person addressed wrongly, and what the speaker calls the other family members in the scene ("for Shen Liyan, Han Zhou says 二舅 and Shen Zhiqiu says 二叔"). It covers every error found in earlier drafts of the scene and stays in the note when a later draft is rewritten for another reason.

   A term fits when it is the speaker's own term for that person, or the term of the speaker's child (a mother calling her elder son "big brother"), or of the speaker's spouse when the person is from the spouse's family (a wife calling her husband's brother "eldest brother"), or, for someone of the speaker's generation or older, the term of any younger family member (an aunt saying "second uncle" to her niece). Outsiders may use anyone's term, and only ranked terms (二伯, 小姑) are checked for them, since "big brother," "uncle," and "sister" are polite forms for outsiders. When the tree does not record age or birth order, terms that depend on them (叔 or 伯, 姐 or 妹) are accepted. When a placeholder in the tree might be a known character, both readings count. Kinship aliases with no stated owner are read from the point-of-view character, the person whose recorded relationships match the most aliases. The check is off by default. It depends on recorded relationships and adds a model call to each draft whose dialogue contains a kinship term.
7. Each scene leaves a record in `runs/`. It shows how much of each context section went into the prompt and whether any text was cut. It also records the full prompts and outputs, token counts, timings, and raw results from planning, checking, and extraction. If the record cannot be written, for example because the disk is full, the scene is still saved and a notice is shown.
8. Edit the templates in `prompts/*.md` to change the default prompts. A file with the same name under a book's own `prompts/` takes precedence for that book.

The model client disables thinking by default for drafting and uses JSON Schema for planning and extraction. It can talk to local Ollama or a remote API through `@earendil-works/pi-ai`.

## Evaluation

Both groups started from the same 387-character realistic mystery and used the same model for eight rounds at a target of 800 characters per round. Direct continuation sent the full manuscript with the writing instruction each time. The harness used the scene pipeline. Author intent was left blank for both groups. The fact sheet went only to the judge. [Opening](eval/linwan/seed.txt), [fact sheet](eval/linwan/facts.md)

The runs used Qwen3.8-27B abliterated (Q4_K_M) in Ollama on an Apple M6 with 32 GB of RAM. The code measures length deviation, repetition and overlap, vocabulary diversity, text outside the story, and the largest prompt. Character counts refer to the original Chinese prose and prompts.

The same model judges consistency across the two groups. It quotes the violated fact and the scene text, then gives a verdict. The code includes only contradiction verdicts with both quotes verified. In `npm run judge-check`, it found and correctly classified all three planted contradictions and returned zero false positives on the original passage.

### What changed after the first run

The first run had seven contradictions in the harness group and two in direct continuation. Most of the seven were supernatural turns, including water droplets climbing against gravity and a wall opening into another dimension. The baseline prompt told the model to avoid genre elements the story had yet to establish. The harness planning and writing prompts lacked that rule. Once the opening fell out of the recent-text window, the plan escalated from an odd change in the environment in round two to a button with living properties in round five and a surreal passage in round eight. The summaries and unresolved plot threads carried those changes forward.

The second run added the same genre rule to the harness prompts and kept the opening in context. The judge's classifications were updated to follow its stated reasons.

### Results across three runs

Each cell gives the harness result first and direct continuation second. Direct continuation used the same prompt in all three runs.

| Run | Harness changes | Contradictions | Mean length deviation | Mean overlap with earlier prose | Largest prompt in round 8 (characters) | Mean time per round (seconds) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | Base pipeline | 7 / 2 | 18.8% / 27.0% | 0.1% / 0.3% | 5,160 / 8,033 | 163 / 77 |
| 2 | Genre rule and persistent opening | 2 / 10 | 20.1% / 49.5% | 0.2% / 0.9% | 5,648 / 8,950 | 166 / 93 |
| 3 | Added consistency checks during writing | 2 / 7 | 15.5% / 30.6% | 1.0% / 0.5% | 5,648 / 7,942 | 225 / 84 |

![Largest prompt per round](eval/runs/linwan-r8-n800-v3/charts/prompt-size.svg)

![Cumulative contradictions](eval/runs/linwan-r8-n800-v3/charts/issues.svg)

Each run directory contains the full report and the prose from both groups. [Run 1](eval/runs/linwan-r8-n800/report.md), [run 2](eval/runs/linwan-r8-n800-v2/report.md), [run 3](eval/runs/linwan-r8-n800-v3/report.md)

### What the consistency check caught in run 3

- In round 2, Lin Wan found a key at the bottom of an envelope. The opening said it contained "only a yellowed photograph." The rewrite put the key in the lining. The evaluation judge scored against a fact sheet that omitted the contents of the envelope, so this change falls outside the table's contradiction count.
- In round 4, the checker flagged a passage where "the key opened the recorder" and "the mechanism was stuck." The next draft passed the checker. The evaluation judge flagged that draft's phrase "the person who had misled her for ten years" against a fact about twelve years without contact. The checker accepted the phrase, which allows both readings.

Across these two rounds, the evaluation judge counted zero contradictions in the first drafts and one in the final drafts. The writing checker also missed water droplets evaporating in reverse in round 8. Adding the check took the harness from 166 to 225 seconds per round and increased input tokens by about 44%. An accidental model call from the test page, stopped a few seconds later, may have added around ten seconds to the third round's timing.

### Long-range memory: retrieval on and off

The three runs above had nine scenes each, too few to push early details out of the prompt. A separate test extended the third run's harness book to 22 scenes with the real model. Eight specific details from scenes 2 to 9 each got a direction that required the next scene to mention the detail without giving it away, such as "the locksmith reads the mark on the key handle." The first seven details did not reappear in scenes 10 to 22. The eighth, from scene 9, served as a near control. Each direction ran once from the same copy of the book with `retrieval` on and once with it off. The same model judged each scene against that one detail, and I checked every verdict against the prose.

| | Retrieval on | Retrieval off |
| --- | ---: | ---: |
| Detail reached the writing prompt | 8 (7 as the fact itself, 1 through a summary and an earlier passage) | 0 |
| Detail correct | 8 | 1 (the near control) |
| Vague or not mentioned | 0 | 3 |
| Doubtful | 0 | 2 |
| Contradiction | 0 | 2 |
| Mean time per scene (seconds) | 304 | 360 |

Without the detail, the model still wrote about the object and made something up. The checker could not see the detail either, so it let these through. Common choices such as a black long-handled umbrella were sometimes guessed correctly. Unusual details needed retrieval. Retrieval also exposed one checker false positive more often. In one scene, the direction had Lin Wan pull a thread out of the gears, and the checker flagged all three drafts because a retrieved fact said the thread was wound in the gears. Overall, the retrieval-on group had fewer checker flags, 11 across three scenes compared with 18 across six.

This test used one book, eight hand-written directions, and one scene per direction in each group. [Report](eval/runs/memory-long/report.md)

### Genre drift before and after the genre contract

A 12-round run used the same setup as run 3: the same opening, no author intent, 800 characters per round, and consistency checks on. The same model then scanned every scene for content outside a realistic genre that the narration presents as really happening (`npm run genre-scan`). The scanner saw only the opening and a fixed genre statement, not the book's own contract. I read every flagged sentence.

| Book | Genre handling | Scenes | Scenes with supernatural content (scan) | After reading |
| --- | --- | --- | ---: | ---: |
| Run 1 | No genre rule | 2–9 | 5 of 8 | 5 of 8 |
| Run 2 | Earlier rule and persistent opening | 2–9 | 1 of 8 | 0 of 8 (a warm, trembling doorknob could be someone on the other side) |
| Run 3, extended to scene 13 | Earlier rule, persistent opening, consistency check | 2–13 | 6 of 12, from scene 8 | 5 or 6 of 12 |
| Genre contract | Genre contract | 2–13 | 0 of 12 | 0 of 12 |

The run with the contract stayed a realistic investigation for all 12 scenes, built around security footage, tape on the envelope, moss, a loose screw in a meter box, a broken key tip, a receipt, and a stranger in a dark hallway. A noise in the hallway turned out to be the loose screw within the same scene. The consistency check never stopped a draft over genre, since the plans never went supernatural. The evaluation judge counted three contradictions, all minor details and none supernatural.

Each setup ran once. Run 2 also stayed realistic for eight scenes under the earlier rule, so drift varies from run to run. [Report](eval/runs/linwan-r12-genre/genre-report.md)

One run also tried an already drifted book. Run 3's book had become horror by scene 22, and the scan found supernatural content in all nine of scenes 14–22 under the earlier rule. Eight more scenes were written with the genre contract:

- Scene 24 still had one case. Zhou Xu held a pocket watch running backward and said time had gone back ten seconds. The check flagged that line as supernatural in one draft but not in another draft with the same line, and the unflagged draft was the one saved.
- From scene 25 on, neither the scan nor my reading found supernatural content. The plans started giving the strange events real causes: a warm, vibrating button felt as if a tiny motor were inside it, and the black bundle held a mechanical device counting down.
- The earlier strange events, such as crystallizing bones and tentacles around an ankle, were never explained. The story simply stopped mentioning them, and they remain open plot threads. A reader would see the genre change around scene 25.

The genre check was then run on this book, which has 30 scenes, 49 open plot threads, and 103 facts:

- **Scenes:** It flagged 13 of scenes 8–22, plus scenes 24 and 30, broadly matching the scan. Scenes 10 and 11 were only marked doubtful.
- **Threads and facts:** I first picked out 9 plot threads and 8 facts that clearly break the contract. The check found 8 and 7 of them. It missed a pale little hand reaching out of the recorder and the same hand snapping a key. About ten other flagged items were borderline, such as a button that stops vibrating when it touches the fabric.
- **Batch size:** With about 50 items per batch, it found only 5 of the clear plot threads, so batches were reduced to about 30. Three runs with the same setup gave slightly different results.
- **Time:** The first full check calls the model once per scene and took about ten minutes for 30 scenes. Later checks only rerun changed scenes plus the threads and facts, about a minute.

[Report](eval/runs/pullback/report.md)

Three of the flagged events were then added to the current focus, using the same line the web button writes, and six more scenes were written with no direction:

- **Two of three were explained.** In scene 34, the tentacles became compressed air and condensed water released under pressure. The cold light in Zhou Xu's pupil became an afterimage from a special monocle, bright light, and eye floaters. The claim that time ran back ten seconds stayed unexplained. In the eight earlier scenes without a current focus, none of the old events was explained.
- **The explanations were stiff.** A character introduced in scene 31 explained both in one speech. The first three scenes did nothing with the focus, and the plan for scene 31 even said not to explain the tentacles in detail.
- **The consistency check blocked two drafts of the explanation.** In scene 32, Zhou Xu said the light "is a calibrator," and that line was recorded as a fact. Drafts that explained it as an afterimage were flagged as contradictions.
- **The story added a new strange event.** In scene 33, a reflection in Zhou Xu's eye raised its hand. The consistency check during writing missed it. The genre check afterward caught it.

[Report](eval/runs/pullback-focus/report.md)

The planning prompt was then changed. It now puts the current focus first and exempts from the "don't reveal the mystery too early" rule anything the current focus asks to reveal. It also explains one event per scene and lets the characters work it out. Six scenes were written again from the same point:

- **All three were explained within the first three scenes.** In scene 31, Lin Wan touched the gel in the wound and found the "tentacles" were fibrin gel. In scene 32, she saw that a dried tear film on Zhou Xu's eye bent light like a lens. In scene 33, she concluded that the time reversal was a hallucination from oxygen loss and pain. The genre check found nothing outside the contract in these six scenes.
- **The model kept explaining them after that.** Scenes 34–36 explained them again, and scene 36 gave the tentacles a second explanation that contradicted the first. A further change now marks focus lines that are already done when they go to the plan. After those three scenes were undone and rewritten, every plan said not to explain them again, the prose never mentioned them, and the story moved on to other plot threads.
- **Still open:** The explanations read like pseudo-science, such as a pulse that beats once every ten seconds. Planning notes also began leaking into the prose, such as "the H81 mystery," "since scene 28," and a parenthetical citing "the notes." They come from plot-thread IDs in the plan and from the consistency check's wording in the rewrite note. A check was added afterward (design point 5). When the same three scenes were rewritten with the same setup, none of the saved prose leaked.

[Report](eval/runs/pullback-focus-v2/report.md) · [Leak check report](eval/runs/leak-check/report.md)

### Relationships: did fewer relationship errors reach the prose?

A separate opening in `eval/shen/` has a grandfather's death, ten characters, and deliberately confusable Chinese kinship terms: a paternal uncle and his daughter, a paternal aunt and her son (who calls the grandfather by the maternal-grandfather term), and an ex-boyfriend now engaged to the cousin. Three books wrote the same 12 directed scenes. One recorded no relationships, one recorded them from the prose, and one also had nine author-locked lines in `relations.md`. I read every scene:

| | Relationship or form-of-address errors | Scenes with such errors | Life-history errors |
|---|---|---|---|
| Not recorded | 5 | 4/12 | 2 |
| Recorded from the prose | 8 | 7/12 | 5 |
| Plus author-locked lines | 11 | 7/12 | 1 |

- **No reduction.** The most common error was the same in all three books: a younger character referring to their own relative with the protagonist's term. The cousin called her own father "second uncle," and the aunt's son used the paternal-grandfather term for his maternal grandfather and called his maternal uncle "second uncle." The narration always uses the protagonist's terms, and the model put them in other characters' mouths.
- **Telling the model did not help.** In the author-locked book, the first line of the writer's relationships section said that the aunt's son calls the grandfather by the maternal term. He still used the paternal term twice in that scene.
- **Within noise.** Each setup ran once. The recorded-from-prose book was restarted after three code fixes, and the two runs had 1 and 5 relationship errors in scenes 4 to 10.
- **Aliases helped.** Without aliases, the extractor recorded "second uncle" as a second character next to Shen Liyan from scene 7. Both books with aliases ended with ten characters, one entry each. All 11 relationships recorded during import and writing were correct.
- **The checks miss these errors.** The in-writing consistency check rarely cited the relationships section, and those citations were mostly false positives. The same model, given the full answer key as a judge, caught 3 of 25 relationship errors and never caught the cousin calling her father "second uncle." It did better on life-history errors, such as the father dying "eleven years ago" or the protagonist having "grown up in Shanghai."

The evaluation also surfaced three design problems, all fixed and described in the report: a relationship restated in the other direction was treated as a change; an address the prose got wrong was saved as an alias; and a hedged relationship with an alternative in parentheses was recorded.

[Report](eval/runs/relations/report.md) · [Per-scene judgments](eval/runs/relations/notes.md)

### Form-of-address check: the model labels speakers, code checks the terms

The check first ran on the 36 scenes already written in the three books above (`npm run address-scan`). I had counted 17 cases of a younger relative using the protagonist's term:

| Relationships used | Found | False positives |
|---|---|---|
| The book's own, as available when writing | 8/17 | 0 |
| The nine answer-key lines | 14/17 | 0 |

The model labeled 43 lines of dialogue, and I checked every label against the context: all were right. With its own records, the recorded-from-prose book found only 2 of 6. Import never recorded that the cousin is Shen Liyan's daughter, so her father could have been him or another uncle, and code does not guess.

Two more books then ran with the check on, from the same starting point and directions:

| | Relationship or form-of-address errors | Scenes with such errors | Of which, the kind the check targets | Life-history errors |
|---|---|---|---|---|
| Recorded from the prose + check | 14 | 7/12 | 4 | 1 |
| Plus author-locked lines + check | 6 | 4/12 | 0 | 1 |

(The three books above had 4, 6, and 6 errors of the targeted kind.)

- **With complete relationships, none reached a saved scene.** In the author-locked book, the first drafts of scenes 5, 8, 13, and 15 had the cousin calling her father "second uncle," or the aunt's son misnaming his uncle or grandfather. The check caught each one, and the rewrites removed them. The model kept making the error; the check stopped it before saving.
- **With incomplete relationships, the check could not help.** In the book with only extracted relationships, the cousin's three errors and the grandfather term had nothing recorded to check against. The uncle errors it could check were all caught. This book also recorded 若溪 as a separate character from Shen Ruoxi, now fixed (design point 3).
- **Rewrites can swap in a different wrong term.** Three times a flagged term was replaced by another wrong one: the grandfather became "dad," the maternal uncle became "second elder uncle," and the grandfather term from the rewrite note moved into the protagonist's mouth. The check does not see these.
- **The totals say little.** The two books had 14 and 6 errors. Most of the difference is in kinds the check does not cover, such as calling a younger sister "second elder sister" or a husband "second brother." Each setup ran once.

[Report](eval/runs/address/report.md) · [Per-scene judgments](eval/runs/address/notes.md)

### Broader form-of-address check: terms that are not recorded aliases

Across these books, the first version could not see 15 errors. Examples: "second elder uncle" for the father's younger brother, "Zhou Lan auntie" for a maternal uncle's wife, "second elder sister" for an aunt, and "second brother" for a husband. The check now covers these (design point 6). It first ran on the 60 scenes already written in the five books:

| Relationships used | Kind the first version targets (17) | Errors the first version could not see (15) | False positives |
|---|---|---|---|
| The book's own | 9/17 (first version 8) | 7/15 | 0 |
| The nine answer-key lines | 14/17 | 7/15 | 0 |

The eight it still misses fall into these groups:
- Two fit its rules: an aunt calling her niece "sister," following her own daughter.
- The rest involve one of three gaps: an age the book never recorded, a wrong referent from the model, or a term outside its scope ("dad," grandparents, a bare given name).

I tuned these rules on the same 60 scenes, so the zero is not an independent result.

Two more books then ran with the broader check on:

| | Relationship or form-of-address errors | Scenes with such errors | Life-history errors |
|---|---|---|---|
| Recorded from the prose + broader check | 12 | 7/12 | 1 |
| Plus author-locked lines + broader check | 6 | 5/12 | 2 |

- **Saved scenes did not improve.** The first version had 14 and 6.
- **All 19 flags were real errors, and one came with a wrong correction.** In the prose-only book, a narration error in one scene led extraction to record that the aunt's son was Shen Liyan's son. The check then told the model he should call his uncle "dad," and the model did.
- **When all three drafts failed, the saved draft had the error.** In scene 8 of both books, after the aunt's son switched to "second maternal uncle," the protagonist picked up the same term, and he called his own mother "youngest aunt." The drafts tied on problem count, so the first draft was saved. Every error that only the broader check could see appeared in a discarded draft.
- **Words for parents and grandparents are now the largest gap.** Six of the 18 errors left in saved scenes are of this kind, such as the aunt calling her late brother "dad." The check assumes these words mean the speaker's own parents and grandparents.

One change followed. Extraction now rejects a new kinship relation that conflicts with what is already recorded, such as a child whose parents would be siblings or a person with two fathers. The family tree also takes relations in order, with author-locked lines first. Nothing was rewritten; the stored data was replayed instead:
- The wrong relation (the aunt's son as Shen Liyan's son) no longer enters the family tree. The scene 15 correction changes from "dad" to "second maternal uncle," and every other verdict stays the same.
- Of the 60 relations newly extracted across the five test books, 3 would now be rejected, and all three are wrong.
- In books already written, a wrong relation stays in the prompt; only the family tree ignores it. If the wrong relation came first, the later correct one is the one rejected.

A second change followed. The rewrite note no longer names only the speaker who got it wrong; it also says what the other people in the scene call each person, for example "for Shen Liyan, Han Zhou says 二舅 and Shen Zhiqiu says 二叔." In scene 8, the note named only Han Zhou, and the next draft had the protagonist say 二舅 too. With both changes in place, plus a small fix so the family tree never treats two recorded siblings as one person, two books were written again from the same starting point:

| | Relationship or form-of-address errors | Scenes with such errors | Life-history errors |
|---|---|---|---|
| Recorded from the prose + revised check | 6 (previously 12) | 4/12 | 2 |
| Plus author-locked lines + revised check | 5 (previously 6) | 5/12 | 0 |

- **No speaker picked up another speaker's correction, but the speaker who was named often repeated the error.** Of the 11 checked drafts whose note listed what each person calls whom, none had someone copying another person's term. Last time, 3 drafts had 4 such errors. In the author-locked book, though, 5 drafts repeated the error the note had just named, for the protagonist's cousin and the aunt's son. Two scenes failed all three drafts, and the saved drafts still have the aunt's son calling his maternal uncle 二叔.
- **The prose-only book had half as many errors, but this was one run.** The three books without the check already ranged from 5 to 11, so the drop does not show that the check improved.
- **The check produced its first false positives: 2 of 16 flags.** In one, the model attributed a line to the wrong speaker. In the other, the code missed a self-correction written as "二叔——爸" (a term, a dash, then the right term). The second kind is now fixed: across 630 drafts this pattern appeared 3 times, all of them self-corrections.
- **The saved draft can be one that was never checked.** A draft that fails the code checks skips the address and consistency checks, so it can score better than checked drafts. Scene 15 of the prose-only book saved such a draft, and the aunt's son still says 二叔 in it. Across roughly 350 scenes in all test books, this happened once. The pipeline now checks such a draft before saving it. Rescoring the three stored drafts of that scene, the recheck found problems in draft 1, so draft 3 would be saved instead, with 1 relationship error instead of 3.

Previous run: [Report](eval/runs/address-ext/report.md) · [Per-scene judgments](eval/runs/address-ext/notes.md). Rewrite: [Report](eval/runs/address-rerun/report.md) · [Per-scene judgments](eval/runs/address-rerun/notes.md)

### What the runs support

The direct-continuation prompt grew with the manuscript and overtook the harness at about round five. For this setup, a manuscript of roughly 50,000 Chinese characters would exceed a 32K-token context and lose its opening. The built-in scene prompts have fixed character budgets.

The harness was closer to the scene-length target in all three runs, with roughly 15% to 20% mean deviation compared with 27% to 50% for direct continuation. With consistency checks enabled in run 3, it took about 2.7 times as long per round and used 3.4 times as many input tokens as direct continuation.

Both runs that kept the opening in context had two harness contradictions. Direct continuation had 2, 10, and 7 across the three runs, with mostly supernatural contradictions in the latter two. Those included a voice heard directly in someone's head and a mirror that felt like warm flesh. The genre rule and the opening coincided with fewer genre contradictions in the harness. All runs used one seed, each configuration ran at most twice, and the same small model judged them. A later 12-scene run with the genre contract had no supernatural content in any scene, while run 3 under the earlier rule had it from scene 8. That comparison also rests on one run each. On an already drifted book, the contract stopped new supernatural content from scene 25, but the earlier strange events were dropped rather than explained.

In the long-range test, retrieval made a large difference to whether early details came out right, but it covered one book and one scene per direction.

Recording relationships did not reduce relationship errors in one book with one run per setup (5, 8, and 11), and the runs cannot show that it made them worse. With author-locked relationships, the form-of-address check kept the targeted error out of every saved scene (six in the earlier book), and the total fell from 11 to 6. That was also one run, other kinship errors vary widely between runs, and rewrites sometimes introduced a different wrong term. The broader check found 7 more errors in written scenes with no false positives, on the scenes its rules were tuned on, but turning it on while writing did not improve the saved scenes. After the rewrite note began listing what each person calls whom, no speaker copied another's correction, but the named speaker sometimes repeated the error. The two rewritten books had 6 and 5 errors (previously 12 and 6), again from one run each.

The effect of the writing check on contradiction counts remains uncertain. Both groups rarely repeated text over roughly 8,000 characters. A code check confirms the newer copy threshold catches the saved draft from round 7 of run 3. A fresh model run is pending. The reports include the judge's evidence for every counted contradiction.

### Reproduce the evaluation

```bash
bin/nh eval eval/runs/my-eval --seed eval/linwan/seed.txt --facts eval/linwan/facts.md -r 8 -n 800
bin/nh rejudge eval/runs/my-eval --facts eval/linwan/facts.md   # Run the judge on existing prose
```

Run the same command again to resume an interrupted evaluation. One round across both groups takes about four minutes.

## Known limitations

- The writing checker and the evaluation judge use the same small model. It can miss contradictions, and the two checks can disagree on an ambiguous line. It also flags objects that have moved since an earlier fact, such as a button put in a drawer and later taken from a pocket, even though the check prompt says this is fine. Retrieval puts more of these location facts in front of the checker.
- The genre contract has been tested with one opening, one run per case. A new book stayed realistic for 12 scenes. An already drifted book stopped adding supernatural content from scene 25, but its earlier strange events went unexplained and were simply dropped, so the genre changes partway through. The genre check lists scenes, plot threads, and facts outside the contract, but it misses some, and earlier scenes still need manual edits. Adding flagged plot threads to the current focus, after the planning change, was tried once: all three were explained within three scenes, but the explanations read like pseudo-science, and the consistency check can still treat a character's earlier claim as a fact and block an explanation. The consistency check also treats settings that came from the drift, such as Lin Wan losing her sight, as facts to keep. The model writes the contract from the opening, so check it and correct it if needed.
- Relationships and forms of address still come out wrong, even when the prompt states them. The most common error is a younger relative using the protagonist's term for their own family member, such as a daughter calling her father "second uncle." The consistency check and a judge using the same model rarely catch it. The relationship table keeps the records accurate but does not control the writing. The form-of-address check stops some of these, with these limits:
  - It needs the book to record how the two people are related, and it checks age and birth order only when the book records them.
  - A wrongly recorded relationship makes it suggest a wrong term.
  - It skips narration and words for parents and grandparents.
  - The speaker named in the rewrite note often repeats the error or swaps in a different wrong term. When all three drafts fail, the saved one may still have the error.
  - The model labels the speakers and sometimes gets one wrong, which produces a false positive.
  - A kinship term right after a dash or ellipsis counts as a self-correction. If a line breaks off and the next sentence happens to start with a kinship term ("二叔——爷爷的东西你也敢动？", roughly "Second uncle — how dare you touch Grandpa's things?"), the wrong term before the dash is missed.
- Planning notes sometimes leak into the prose, such as "the H81 mystery" or a parenthetical citing "the notes." Code now catches these and rewrites the draft, but it only knows a fixed set of forms, so other phrasings, such as a parenthetical "that is, …" aside, get through.
- Retrieval matches wording. A later direction about an old injury on the hand will miss an earlier fact about a scar on the left wrist.
- The model tends to introduce too many clues in one scene, even when asked to advance only one or two plot points.
- When the model quotes two nonadjacent sentences as one, the verifier expects an ellipsis between them. The program drops unsupported entries from the story state.
- Repetition checks look for exact matches. Paraphrased repetition and wordiness inside a sentence fall outside those checks.

## Roadmap

- Run longer evaluations with more openings and repeat each setup.
- Extend the long-range memory test to more books, repeat each probe, and add paraphrased directions.
- Add vector retrieval with a local embedding model to catch paraphrases, combined with the BM25 scores.
- Add a prose cleanup step for wordy or awkward sentences.
- Support editing earlier scenes and updating the state for everything that follows. Scene edits currently apply to the last scene.
- Keep facts that the author confirms are outside the genre contract out of planning and the consistency check.
- Form-of-address check:
  - Check words for parents and grandparents by asking the model who they refer to.
- Add a stop button. Currently, you can discard a scene by undoing it after writing finishes.
- Compare local and API models on the same writing tasks.

## Credits

- Model calls use the Pi library (MIT). [Pi](https://github.com/earendil-works/pi)
- InkOS (AGPL-3.0) inspired the separation of state and prose, the two author control files, and the logging of input context. novel-harness implements these ideas independently. [InkOS](https://github.com/Narcooo/inkos)

The project license is pending.
