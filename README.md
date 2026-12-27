# novel-harness

**English** · [简体中文](./README.zh-CN.md)

novel-harness helps you write a novel one scene at a time with a small local language model. Each book has its own folder for the manuscript and notes on the characters and plot.

## How a scene gets written

When you send a character back to the lighthouse to look for a key, the harness retrieves earlier passages about the lighthouse and the key. The model plans the scene with those passages and the latest pages of the manuscript. Each part of the prompt has a length limit.

The code checks for repeated passages, and the model checks the draft against facts from earlier scenes. If either finds a problem, the model gets the flagged lines and can rewrite the scene up to twice by default. Each new fact or plot thread needs a quote from the chosen draft. The harness checks the quotes and numbers before saving the notes.

## Start a book

Use Node.js 22.19 or later and run Ollama locally. Replace `YOUR_MODEL` with an installed model name from `ollama list`.

A prompt usually stays under about 9,000 tokens, and the reply needs room on top of that, so give the model a context window of at least 16K tokens; 32K is safer. Expanding an outline of five or six thousand characters can push the prompt to roughly 12,000 tokens, which together with the reply no longer fits in 16K, so use 32K for that. Start Ollama with `OLLAMA_CONTEXT_LENGTH=32768`, or put `PARAMETER num_ctx 32768` in the model’s Modelfile. A server with a smaller window may cut the prompt short without reporting an error.

```sh
git clone https://github.com/FlyPig23/novel_harness.git
cd novel_harness
npm ci
bin/nh init ./my-book --title "The Lighthouse" --model YOUR_MODEL
bin/nh serve ./my-book
```

Open the URL printed in the terminal in a browser tab. The interface and prompts are in Chinese. Try `让林晚在父亲的外套口袋里找到一张照片。` (“Have Lin Wan find a photograph in her father’s coat pocket”).

To start with an existing manuscript, add `--from draft.txt` to the `init` command. The file should be UTF-8. For another encoding add `--encoding`, for example `--encoding gb18030` for a GBK file saved on Chinese Windows. If the import stops partway, fix the cause and run `bin/nh import ./my-book draft.txt`; it continues where it stopped.

To edit an earlier passage, search for a phrase in the scenes tab (各场) and open the matching paragraph. The reader can also delete one scene or cut everything from that scene to the end. The original files are kept in the book’s `trash/` folder. Nothing in `trash/` is removed automatically; clear it yourself once you no longer need the old versions.

From a second terminal in the repository directory, you can write the next scene or export the manuscript.

```sh
bin/nh next ./my-book -d "让林晚去码头找拍照的人"
bin/nh export ./my-book -o manuscript.txt
```

## Other model servers and slow models

A book’s `book.json` says where the model is (`baseUrl`, Ollama on this machine by default) and which environment variable holds an API key (`apiKeyEnv`). A book folder you got from someone else could point these at their server, so an address other than `127.0.0.1`, `localhost` or `[::1]` only works after you allow it in the environment:

```sh
# Ollama on another machine in your network
export NH_ALLOW_REMOTE="http://192.168.1.20:11434"
# a hosted service, with the key read from EXAMPLE_API_KEY
export NH_ALLOW_REMOTE="https://api.example.com=EXAMPLE_API_KEY"
```

Separate several entries with commas.

The harness waits up to 20 minutes for the model to start answering and up to 5 minutes between two pieces of output. For a slower setup, raise `firstTokenTimeoutSec` and `idleTimeoutSec` (in seconds) in `book.json`. With an `https://` server, Node’s own 300-second limit still applies.

Files in a book folder that are symbolic links to somewhere outside it are not read.
