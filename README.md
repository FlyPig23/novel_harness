# ![novel-harness](./docs/assets/cover.svg)

<p align="center">
  <a href="https://github.com/FlyPig23/novel_harness/archive/refs/heads/main.zip"><img src="./docs/assets/source.svg" alt="Download source ZIP"></a>
  <a href="https://nodejs.org/en/download"><img src="./docs/assets/node.svg" alt="Node.js 22.19+"></a>
  <a href="https://ollama.com/download"><img src="./docs/assets/ollama.svg" alt="Ollama for local models"></a>
  <a href="./eval/story-check.md"><img src="./docs/assets/recall.svg" alt="How to run the 68 recall cases"></a>
</p>

<p align="center">
  <b>English</b> · <a href="./README.zh-CN.md">简体中文</a>　/　<a href="https://flypig23.github.io/novel_harness/workshop.html?lang=en"><b>Try a line edit</b></a> · <a href="https://flypig23.github.io/novel_harness/?lang=en">Explore story memory</a> · <a href="#quick-start">Quick start</a>
</p>

**novel-harness** is a local writing desk for fiction in English and Chinese. Bring a draft, select a line and ask your model for a second take. You can keep a single change, edit the suggestion or try again. Each book lives in its own folder.

> Len tells the nurse he drinks alone every night. A revision changes that to “most nights.” [Read both takes and fix the line](https://flypig23.github.io/novel_harness/workshop.html?lang=en) in your browser. The demo uses recorded Qwen responses.

## How it works

- **Revise in context.** Compare a scene paragraph by paragraph. Tell the model who’s speaking and who’s listening. [See how a gardener finds an excuse to ask for company](https://flypig23.github.io/novel_harness/workshop.html?lang=en&example=dialogue).
- **Check who knows what.** Type “By the end of scene 30, did Mara know the passphrase?” and click **Ask the book**. Open the passage and add a note like “She heard only the first word.” It stays out of questions about scene 29.
- **Follow a plot thread.** Trace a missed delivery back to a washed-out bridge. Identifying who sent a letter still leaves the motive open.

## Quick start

Use [Node.js 22.19+](https://nodejs.org/en/download) and a running [Ollama](https://ollama.com/download) with a local writing model. If you downloaded the ZIP, open `docs/workshop.html` to try an edit offline. For the live editor, start at `npm ci` in the extracted folder.

```sh
git clone https://github.com/FlyPig23/novel_harness.git
cd novel_harness
npm ci
npm start
```

Open the URL in your terminal. Choose **Paste my draft**, select a line and click **Discuss selection**. Ask “Where does she give herself away?” If the reply has a line you like, highlight it and choose **Compare with draft**. Open **Read in context** to compare both versions. If a line sounds stiff, choose **+ Stiff dialogue**, edit the request and click **Refine this version**. Choose **Apply to draft** when it reads well. Once you’re happy with the scene, click **Keep as written**.

When you choose **Keep as written**, the editor saves a copy in `drafts/` before indexing the scene. **Saved originals** lets you save a work in progress or reopen a copy as a separate draft.

`npm start` reopens `./my-book`. To choose a model from `ollama list`, run `npm start -- --model MODEL_NAME`. Start a separate Chinese book with `npm start -- ./my-cn-book --language zh`. The interface switch leaves the manuscript language alone.

<details>
<summary>Open an existing English manuscript</summary>

Import a UTF-8 manuscript into a separate book with `bin/nh init ./imported --title "The Lighthouse" --language en --model YOUR_MODEL --from draft.txt`. Run `bin/nh serve ./imported` to open it.

For an older book written in English, switch languages and rebuild the story records from the original scenes.

```sh
bin/nh language ./my-book en
bin/nh rebuild-memory ./my-book
```

The previous records and undo history go to `trash/`. Books without a language setting still default to Chinese.

</details>

<details>
<summary>Trace a plot thread, edit a paragraph or export the book</summary>

Open **Plot**, set **Through scene** and search for a character. Use **Trace causes** or **Trace effects** to follow a chain of events. In **Threads**, choose **Advance** or **Hold** and save **Current focus**.

Search **Scenes** for a line to edit that paragraph. When **Notes used for this edit** appears, open it and highlight a phrase your character can say. Click **Add selected words to request** and refine the line.

You can also delete one scene or cut everything from there to the end. Originals stay in `trash/`. The harness rechecks the evidence for the remaining scenes.

```sh
bin/nh next ./my-book -d "Send Lin Wan to the pier to find the photographer."
bin/nh export ./my-book -o manuscript.txt
```

![The reader highlights where Lin Wan handed over the envelope.](./docs/assets/editor.png)

</details>

<details>
<summary>Optional settings and model servers</summary>

To check an English draft for repetition, run `bin/nh check draft.txt --language en`. To compare the harness with a model writing from the full manuscript, run `bin/nh eval ./results --seed opening.txt --facts notes.md --language en --model YOUR_MODEL`. Open `results/report.html` to see the comparison.

For a 32K context window, set `OLLAMA_CONTEXT_LENGTH=32768` before starting Ollama. If you edit files in `scenes/` directly, run `bin/nh rebuild-memory ./my-book` to refresh the records.

To try a second model for finding earlier passages, run `npm start -- --selector qwen3.5:4b` with that model installed. This setting lasts until you stop the editor. In `book.json`, set `retrievalModel` to keep it for this book or `extractionCache` to `false` to skip the editing cache. [Run the author tests](./eval/author-workshop.md).

For a remote model, set `baseUrl` and `apiKeyEnv` in `book.json`. Allow only servers you trust. For example, `export NH_ALLOW_REMOTE="https://api.example.com=EXAMPLE_API_KEY"` lets the harness send the key from `EXAMPLE_API_KEY` to that server.

</details>
