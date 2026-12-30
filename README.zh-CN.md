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

**novel-harness** 用本地小模型逐场写长篇小说。你决定下一场发生什么，程序找出相关前文，让模型先列情节，再写正文。书稿保存在本地。

> [**在线体验**](https://flypig23.github.io/novel_harness/?lang=zh) · 林晚知道船库的口令吗？从第 3 场切到第 4 场，点引文看她听清口令的那句话。演示用的是预录样例，无需安装模型。

## 这套写作流程的优势

- 写到第 200 场，林晚又要去灯塔找钥匙。程序会回查藏钥匙的原文，连下一段里“钥匙又被人拿走了”这样的转折也能带回来。
- 谁投了信，为什么投？查明投信人后，动机仍待解。后文推翻证据，原来的问题会重新打开。林晚信了谎话，程序会把她相信的事和实际发生的事分开记。
- 你可以指定最后一句。程序会逐字核对，检查重复和前后矛盾。问题集中在一段时，先试着只改这一段。

## 怎么用

准备 Node.js 22.19 或更高版本，启动本机 Ollama。把下面的 `YOUR_MODEL` 换成 `ollama list` 里已有的模型名。

[下载源码 ZIP](https://github.com/FlyPig23/novel_harness/archive/refs/heads/main.zip) 后，解压并打开 `docs/index.html` 可以离线试读。要写自己的书，在解压后的目录从 `npm ci` 开始。

```bash
git clone https://github.com/FlyPig23/novel_harness.git
cd novel_harness
npm ci
bin/nh init ./my-book --title "灯塔" --model YOUR_MODEL
bin/nh serve ./my-book
```

在浏览器里打开终端打印的网址，输入“让林晚在父亲的外套口袋里找到一张照片”，试写第一场。

<details>
<summary>回看剧情和伏笔</summary>

回头改第 30 场时，打开“剧情”，把截止场次填成 30，搜人名看他当时知道什么。展开“追溯前因”或“查看后果”，点引文回到原稿。在“悬念”里点“加入主线”或“暂不揭晓”，保存“当前重点”。读稿时展开“本场计划与剧情变化”，核对选择和后果。满意时点“采纳这场”。

![点开引文后，编辑器在第 2 场标出林晚交出信封的后果。](./docs/assets/editor.png)

</details>

<details>
<summary>导入、改稿和导出</summary>

导入旧稿时，给 `init` 加上 `--from 旧稿.txt`。默认读 UTF-8，GBK 文件加 `--encoding gb18030`。中途停了，用 `bin/nh import ./my-book 旧稿.txt` 接着导。

在“各场”搜索原句，点结果修改对应段落。也可以删除一场或从这里删到书末。原稿留在书目录的 `trash/`，需手动清理。改前文时，提取请求完全相同的场次会复用缓存，程序会重新核对证据。

在项目目录另开一个终端，可以续写下一场，也可以导出全文。

```bash
bin/nh next ./my-book -d "让林晚去码头找拍照的人"
bin/nh export ./my-book -o 灯塔.txt
```

</details>

<details>
<summary>可选设置和模型服务</summary>

建议把上下文开到 32K，给旧稿和新写的正文都留出空间。启动 Ollama 前设置 `OLLAMA_CONTEXT_LENGTH=32768`，或在模型的 Modelfile 里写 `PARAMETER num_ctx 32768`。

旧版本建的书，或直接改过 `scenes/` 里的正文，运行 `bin/nh rebuild-memory ./my-book` 让模型逐场重读。正文原样保留，旧记忆和撤回快照会备份到 `trash/`。

要让同一服务上的另一个模型帮忙找旧线索，在书目录的 `book.json` 里把 `retrievalModel` 设成模型名。留空就用默认检索。`extractionCache` 设为 `false` 可以关闭改稿缓存。

默认连接本机 Ollama。`book.json` 里的 `baseUrl` 是服务地址，`apiKeyEnv` 是存放密钥的环境变量名。连接 `127.0.0.1`、`localhost`、`[::1]` 以外的地址，需要用 `NH_ALLOW_REMOTE` 指定你信任的服务器。

```bash
# 局域网里另一台机器上的 Ollama
export NH_ALLOW_REMOTE="http://192.168.1.20:11434"
# 要带密钥的服务，密钥从 EXAMPLE_API_KEY 里读
export NH_ALLOW_REMOTE="https://api.example.com=EXAMPLE_API_KEY"
```

有几项就用逗号隔开。

程序等模型开始回答最多 20 分钟，开始回答以后两段输出之间最多等 5 分钟。模型更慢的话，把 `book.json` 里的 `firstTokenTimeoutSec` 和 `idleTimeoutSec`（单位是秒）调大。`https://` 的服务仍受 Node 自己的 300 秒限制。

书目录里指向目录以外的符号链接不会被读取。

</details>
