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

Write a novel in Chinese, one scene at a time. **novel-harness** finds relevant passages, plans the next scene and drafts it with a small local model. Each book has its own folder for the manuscript and story notes.

> [**Try the interactive demo**](https://flypig23.github.io/novel_harness/?lang=en) · Does Lin Wan know the boathouse passphrase? Go from scene 3 to scene 4 and click the citation to see when she learned it. The demo uses recorded examples and needs no model.

## How it works

- When Lin Wan looks for the lighthouse key in scene 200, the model can read the passage where she hid it and the next paragraph, where someone took it.
- Who mailed the letter, and why? Finding the sender leaves the motive open. If the evidence turns out to be fake, the question reopens. What Lin Wan believes stays separate from what happened.
- Specify a closing line and the editor checks it word for word. It flags repetition and continuity errors and tries to fix just the paragraph at fault.

## Start a book

Use Node.js 22.19 or later and run Ollama locally. Replace `YOUR_MODEL` with an installed model name from `ollama list`.

If you [downloaded the ZIP](https://github.com/FlyPig23/novel_harness/archive/refs/heads/main.zip), unzip it and open `docs/index.html` for the offline demo. To write a book, open the extracted folder in a terminal and start with `npm ci`.

```sh
git clone https://github.com/FlyPig23/novel_harness.git
cd novel_harness
npm ci
bin/nh init ./my-book --title "The Lighthouse" --model YOUR_MODEL
bin/nh serve ./my-book
```

Open the URL printed in the terminal in a browser tab. The interface and prompts are in Chinese. Try `让林晚在父亲的外套口袋里找到一张照片。` (“Have Lin Wan find a photograph in her father’s coat pocket”).

<details>
<summary>Trace a plot thread back to the manuscript</summary>

Revising scene 30? Open 剧情 (plot history), set the cutoff to 30 and search a character’s name to see what they knew then. Use 追溯前因 to trace a cause or 查看后果 to see what followed. Click a quote to read the passage. In 悬念 (plot threads), choose a thread to follow or an answer to hold back, then save 当前重点 (current focus). In the reader, expand 本场计划与剧情变化 to compare the plan with the draft. Click 采纳这场 to mark a scene you like.

![The reader highlights the line in scene 2 where Lin Wan no longer has the envelope.](./docs/assets/editor.png)

</details>

<details>
<summary>Import, revise or export a manuscript</summary>

To import a manuscript, add `--from draft.txt` to `init`. The default is UTF-8. For GBK, add `--encoding gb18030`. Resume an interrupted import with `bin/nh import ./my-book draft.txt`.

Search for a line in 各场 (scenes) and click the result to edit that paragraph. You can delete one scene or cut everything from there to the end. Originals stay in `trash/` until you clear it. When you edit earlier scenes, the harness reuses cached replies to identical extraction requests and checks the evidence again.

From a second terminal in the repository directory, you can write the next scene or export the manuscript.

```sh
bin/nh next ./my-book -d "让林晚去码头找拍照的人"
bin/nh export ./my-book -o manuscript.txt
```

</details>

<details>
<summary>Optional settings and model servers</summary>

Give the model a 32K context window so there’s room for earlier scenes and the new draft. Set `OLLAMA_CONTEXT_LENGTH=32768` before starting Ollama or add `PARAMETER num_ctx 32768` to the model’s Modelfile.

If you created the book with an earlier version or edited files in `scenes/` directly, run `bin/nh rebuild-memory ./my-book`. The model rereads each scene. Your prose stays intact, and the old notes and undo history go to `trash/`.

Set `retrievalModel` in the book’s `book.json` to have a model on the same server pick relevant facts. Leave it blank for the default search. Set `extractionCache` to `false` to turn off the editing cache.

The default server is Ollama on your machine. In `book.json`, `baseUrl` sets the server address and `apiKeyEnv` names the environment variable that holds your API key. For addresses outside `127.0.0.1`, `localhost` and `[::1]`, list the servers you trust in `NH_ALLOW_REMOTE`.

```sh
# Ollama on another machine in your network
export NH_ALLOW_REMOTE="http://192.168.1.20:11434"
# a hosted service, with the key read from EXAMPLE_API_KEY
export NH_ALLOW_REMOTE="https://api.example.com=EXAMPLE_API_KEY"
```

Separate several entries with commas.

The harness waits up to 20 minutes for the model to start answering and up to 5 minutes between two pieces of output. For a slower setup, raise `firstTokenTimeoutSec` and `idleTimeoutSec` (in seconds) in `book.json`. With an `https://` server, Node’s own 300-second limit still applies.

Files in a book folder that are symbolic links to somewhere outside it are not read.

</details>
