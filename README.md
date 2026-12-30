# ![novel-harness](./docs/assets/cover.svg)

<p align="center">
  <a href="https://github.com/FlyPig23/novel_harness/archive/refs/heads/main.zip"><img src="./docs/assets/source.svg" alt="Download source ZIP"></a>
  <a href="https://nodejs.org/en/download"><img src="./docs/assets/node.svg" alt="Node.js 22.19+"></a>
  <a href="https://ollama.com/download"><img src="./docs/assets/ollama.svg" alt="Ollama for local models"></a>
  <a href="./eval/story-check.md"><img src="./docs/assets/recall.svg" alt="How to run the 68 recall cases"></a>
</p>

<p align="center">
  <b>English</b> · <a href="./README.zh-CN.md">简体中文</a> / <a href="https://flypig23.github.io/novel_harness/?lang=en"><b>Live demo</b></a> · <a href="#start-a-book">Setup</a>
</p>

**novel-harness** helps you write a novel in English or Chinese with a local model. Tell it what should happen next. It looks up earlier scenes, plans the action, drafts the scene and checks it against the manuscript. Each book lives in its own folder.

> [**Try the interactive demo**](https://flypig23.github.io/novel_harness/?lang=en) · Does Lin Wan know the boathouse passphrase? Switch from scene 3 to scene 4 and click the quote to see when she learned it. The demo uses recorded examples.

## How it works

- **Long-term memory.** When Lin Wan looks for the lighthouse key in scene 200, the model can read the passage where she hid it and the next paragraph, where someone took it.
- **Character knowledge.** What did she know in scene 30? Set the cutoff in **Plot** to see what she knew, believed or had yet to learn. Click a quote to open the original passage.
- **Cause and effect.** Trace a missed delivery back to the flood that washed out the bridge. Who sent the letter, and why? Identifying the sender leaves the motive open.

## Start a book

Start Ollama and use Node.js 22.19 or later. Replace `YOUR_MODEL` with a name from `ollama list`. If you [downloaded the ZIP](https://github.com/FlyPig23/novel_harness/archive/refs/heads/main.zip), open the extracted folder in a terminal and start with `npm ci`.

```sh
git clone https://github.com/FlyPig23/novel_harness.git
cd novel_harness
npm ci
bin/nh init ./my-book --language en --title "The Lighthouse" --model YOUR_MODEL
bin/nh serve ./my-book
```

Open the URL printed in the terminal. Try `Lin Wan finds a photograph in her father's coat pocket.` Then ask `Where did Lin Wan find the photograph?`

The **English / 简体中文** button switches the editor, including progress updates and error messages. **Book language** sets the language for new scenes, story records and answers. Existing prose stays as written. Use `--language zh` for a Chinese book.

<details>
<summary>Open an existing English manuscript</summary>

For a text file, add `--from draft.txt` to the English `init` command above. For an English book created with an earlier version, run these commands to switch languages and rebuild the story records from the original scenes.

```sh
bin/nh language ./my-book en
bin/nh rebuild-memory ./my-book
```

The previous records and undo history go to `trash/`. Books without a language setting still default to Chinese.

</details>

<details>
<summary>Trace a plot thread, edit a paragraph or export the book</summary>

Open **Plot**, set **Through scene** and search for a character. Use **Trace causes** or **Trace effects** to follow a chain of events. In **Threads**, choose **Advance** or **Hold** and save **Current focus**.

Search **Scenes** for a line to edit that paragraph. You can also delete one scene or cut everything from there to the end. Originals stay in `trash/`. The harness rechecks the evidence for the remaining scenes.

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

In `book.json`, set `retrievalModel` to let a second model pick relevant facts. Set `extractionCache` to `false` to skip the editing cache.

For a remote model, set `baseUrl` and `apiKeyEnv` in `book.json`. Allow only servers you trust. For example, `export NH_ALLOW_REMOTE="https://api.example.com=EXAMPLE_API_KEY"` lets the harness send the key from `EXAMPLE_API_KEY` to that server.

</details>
