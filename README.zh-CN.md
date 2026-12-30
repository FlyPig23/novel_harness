# ![novel-harness](./docs/assets/cover.svg)

<p align="center">
  <a href="https://github.com/FlyPig23/novel_harness/archive/refs/heads/main.zip"><img src="./docs/assets/source.svg" alt="下载源码 ZIP"></a>
  <a href="https://nodejs.org/en/download"><img src="./docs/assets/node.svg" alt="Node.js 22.19+"></a>
  <a href="https://ollama.com/download"><img src="./docs/assets/ollama.svg" alt="下载本地模型服务 Ollama"></a>
  <a href="./eval/story-check.md"><img src="./docs/assets/recall.svg" alt="68 题检索评测方法"></a>
</p>

<p align="center">
  <a href="./README.md">English</a> · <b>简体中文</b> / <a href="https://flypig23.github.io/novel_harness/?lang=zh"><b>在线体验</b></a> · <a href="#怎么用">怎么用</a>
</p>

**novel-harness** 用本地模型写中文或英文长篇小说。你说下一场要发生什么，程序翻出相关前文，列好情节，写完再核对人物和剧情。每本书都保存在本地的独立文件夹里。

> [**在线体验**](https://flypig23.github.io/novel_harness/?lang=zh) · 林晚知道船库的口令吗？从第 3 场切到第 4 场，点引文看她听清口令的那句话。演示用的是预录样例，无需安装模型。

## 这套写作流程的优势

- **长篇记忆**　写到第 200 场，林晚又要找灯塔钥匙。程序能翻出她藏钥匙的原文，连下一段里钥匙被人拿走的转折也能找回来。
- **人物认知**　回头改第 30 场时，把“剧情”里的截止场次设成 30，就能查林晚当时知道什么、相信什么、还有什么没听说。点引文可回到原稿。
- **剧情因果**　货车为什么掉头？顺着前因能查到洪水冲垮了桥。谁寄的信，为什么寄？查明寄信人后，动机仍然待解。

## 怎么用

准备 Node.js 22.19 或更高版本，启动本机 Ollama。把 `YOUR_MODEL` 换成 `ollama list` 里已有的模型名。如果你[下载了源码 ZIP](https://github.com/FlyPig23/novel_harness/archive/refs/heads/main.zip)，在解压后的目录里打开终端，从 `npm ci` 开始。

```sh
git clone https://github.com/FlyPig23/novel_harness.git
cd novel_harness
npm ci
bin/nh init ./my-book --language zh --title "灯塔" --model YOUR_MODEL
bin/nh serve ./my-book
```

打开终端打印的网址，输入“让林晚在父亲的外套口袋里找到一张照片”，试写第一场。想查前文，可以问“林晚是在哪儿找到照片的？”

顶栏的 **English / 简体中文** 切换界面语言，进度和报错也会跟着切换。**书稿语言** 决定后续写作、记忆整理和问答用哪种语言，已有正文原样保留。新建英文小说时，把 `--language zh` 换成 `--language en`。

<details>
<summary>导入旧稿或让旧版英文书用上英文记忆</summary>

导入文本时，在上面的 `init` 命令后加 `--from 旧稿.txt`。默认读 UTF-8，GBK 文件加 `--encoding gb18030`。

旧版建的书默认沿用中文。已有英文书可以这样切到英文，让模型逐场重读原文。旧记忆和撤回快照会备份到 `trash/`。

```sh
bin/nh language ./my-book en
bin/nh rebuild-memory ./my-book
```

</details>

<details>
<summary>查剧情、改段落、导出全文</summary>

在“剧情”里搜人名，展开“追溯前因”或“查看后果”。在“悬念”里选“加入主线”或“暂不揭晓”，再保存“当前重点”。

在“各场”搜索原句，点结果修改对应段落。也可以删除一场或从这里删到书末。原稿留在 `trash/`，程序会重新核对保留下来的剧情证据。

```sh
bin/nh next ./my-book -d "让林晚去码头找拍照的人"
bin/nh export ./my-book -o 灯塔.txt
```

![点开引文后，编辑器在第 2 场标出林晚交出信封的后果。](./docs/assets/editor.png)

</details>

<details>
<summary>可选设置和模型服务</summary>

英文稿查重用 `bin/nh check draft.txt --language en`。想看同一个模型读全文续写和用 novel-harness 续写有什么差别，准备好英文开头和设定，运行 `bin/nh eval ./results --seed opening.txt --facts notes.md --language en --model YOUR_MODEL`，打开 `results/report.html` 看对比。

想用 32K 上下文，可以在启动 Ollama 前设置 `OLLAMA_CONTEXT_LENGTH=32768`。直接改过 `scenes/` 里的正文后，运行 `bin/nh rebuild-memory ./my-book` 更新记忆。

在 `book.json` 里把 `retrievalModel` 设成模型名，可以让另一个模型帮忙找旧线索。把 `extractionCache` 设为 `false` 可以关闭改稿缓存。

连接远程模型时，在 `book.json` 里设置服务地址 `baseUrl` 和密钥环境变量名 `apiKeyEnv`。只放行你信任的服务。比如，`export NH_ALLOW_REMOTE="https://api.example.com=EXAMPLE_API_KEY"` 允许程序把 `EXAMPLE_API_KEY` 里的密钥发给这个地址。

</details>
