# novel-harness

**English** · [简体中文](./README.zh-CN.md)

novel-harness helps you write a novel one scene at a time with a small local language model. Each book has its own folder for the manuscript and notes on the characters and plot.

## How a scene gets written

When you send a character back to the lighthouse to look for a key, the harness retrieves earlier passages about the lighthouse and the key. The model plans the scene with those passages and the latest pages of the manuscript. Each part of the prompt has a length limit.

The code checks for repeated passages, and the model checks the draft against facts from earlier scenes. If either finds a problem, the model gets the flagged lines and can rewrite the scene up to twice by default. Each new fact or plot thread needs a quote from the chosen draft. The harness checks the quotes and numbers before saving the notes.

## Start a book

Use Node.js 22.19 or later and run Ollama locally. Replace `YOUR_MODEL` with an installed model name from `ollama list`.

```sh
git clone https://github.com/FlyPig23/novel_harness.git
cd novel_harness
npm ci
bin/nh init ./my-book --title "The Lighthouse" --model YOUR_MODEL
bin/nh serve ./my-book
```

Open the URL printed in the terminal. The interface and prompts are in Chinese. Try `让林晚在父亲的外套口袋里找到一张照片。` (“Have Lin Wan find a photograph in her father’s coat pocket”). To start with an existing manuscript, add `--from draft.txt` to the `init` command.

To edit an earlier passage, search for a phrase in the scenes tab (各场) and open the matching paragraph. The reader can also delete one scene or cut everything from that scene to the end. The original files are kept in the book’s `trash/` folder.

From a second terminal in the repository directory, you can write the next scene or export the manuscript.

```sh
bin/nh next ./my-book -d "让林晚去码头找拍照的人"
bin/nh export ./my-book -o manuscript.txt
```
