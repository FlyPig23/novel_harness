# ![novel-harness](./docs/assets/cover.svg)

<p align="center">
  <a href="https://github.com/FlyPig23/novel_harness/archive/refs/heads/main.zip"><img src="./docs/assets/source.svg" alt="下载源码 ZIP"></a>
  <a href="https://nodejs.org/en/download"><img src="./docs/assets/node.svg" alt="Node.js 22.19+"></a>
  <a href="https://ollama.com/download"><img src="./docs/assets/ollama.svg" alt="下载本地模型服务 Ollama"></a>
  <a href="./eval/story-check.md"><img src="./docs/assets/recall.svg" alt="68 题检索评测方法"></a>
</p>

<p align="center">
  <a href="./README.md">English</a> · <b>简体中文</b>　/　<a href="https://flypig23.github.io/novel_harness/workshop.html?lang=zh"><b>试改一句</b></a> · <a href="https://flypig23.github.io/novel_harness/?lang=zh">体验长篇记忆</a> · <a href="#怎么用">怎么用</a>
</p>

**novel-harness** 是中英文小说写作助手。贴上自己的稿子，挑一句拿不准的对白，和本地模型来回改几轮。喜欢哪一版就留下哪一版，也可以只挑一段，接着自己写。每本书都保存在本地。

> 师傅明明要把饭盒装进袋子，千问却把袋子塞进了饭盒。[试着改好这一句](https://flypig23.github.io/novel_harness/workshop.html?lang=zh)。演示用的是千问实测的两版稿子，打开就能改。

## 这套写作流程的优势

- **逐段挑改法**　圈出几个字继续改。对白里的人称乱了，可以告诉模型谁在跟谁说话。[试试让爸爸替孩子买车票](https://flypig23.github.io/novel_harness/workshop.html?lang=zh&example=dialogue)。常用的写法，记在「本书写法」里。
- **查人物知道什么**　输入“到第 30 场结束，林晚知道码头口令吗？”点「查书稿」核对原句。可以在原文旁标上“她只听清了第一个字”。回看第 29 场时，这条批注不会提前出现。
- **追剧情的前因后果**　送药车为什么掉头？沿着原文能追到洪水冲断桥柱。查清了谁寄的信，寄信的动机还可以留作悬念。

## 怎么用

装好 [Node.js 22.19 或更高版本](https://nodejs.org/en/download)，启动 [Ollama](https://ollama.com/download)，准备一个本地写作模型。下载了源码 ZIP 的话，直接打开 `docs/workshop.html` 就能试改。要启用本地模型，在解压后的目录里从 `npm ci` 开始。

```sh
git clone https://github.com/FlyPig23/novel_harness.git
cd novel_harness
npm ci
npm start -- --language zh
```

打开终端打印的网址，点 **贴上我的草稿**，选中一句，点 **讨论选段**，问“她是从哪几个字开始露馅的？”回答里有喜欢的句子，选中它，点 **和原句对照**。点 **连着上下文读** 对照两版。台词生硬就点 **+ 对白太书面**，补上自己的要求，点 **继续改这版**，满意再替换进草稿。整场定稿后点 **原样收下**。

点 **原样收下** 后，程序先把原文存进 `drafts/`，再整理剧情记忆。写到一半也可以在 **原稿备份** 里手动备份，或把旧稿作为单独的草稿打开。

下次运行 `npm start` 会打开同一本 `./my-book`。有多个模型时，用 `ollama list` 查看名称，再运行 `npm start -- --language zh --model 模型名`。想另开一本英文书，用 `npm start -- ./my-en-book --language en`。顶栏可以单独切换界面语言。

<details>
<summary>导入旧稿或让旧版英文书用上英文记忆</summary>

用 `bin/nh init ./imported --title "灯塔" --language zh --model 模型名 --from 旧稿.txt` 把旧稿导入另一本书。默认读 UTF-8，GBK 文件加 `--encoding gb18030`。用 `bin/nh serve ./imported` 打开。

旧版建的书默认沿用中文。已有英文书可以这样切到英文，让模型逐场重读原文。旧记忆和撤回快照会备份到 `trash/`。

```sh
bin/nh language ./my-book en
bin/nh rebuild-memory ./my-book
```

</details>

<details>
<summary>查剧情、改段落、导出全文</summary>

在“剧情”里搜人名，展开“追溯前因”或“查看后果”。在“悬念”里选“加入主线”或“暂不揭晓”，再保存“当前重点”。

在“各场”搜索原句，点结果修改对应段落。如果试改稿下方有“这版参考的批注”，展开它，选中要保留的字，点“把选中的字加入要求”。

也可以删除一场或从这里删到书末。原稿留在 `trash/`，程序会重新核对保留下来的剧情证据。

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

本机装了 `qwen3.5:4b`，可以试试 `npm start -- --selector qwen3.5:4b`，让它帮忙找旧线索。只对这次启动生效。想让这本书一直用它，在 `book.json` 里把 `retrievalModel` 设成模型名。把 `extractionCache` 设为 `false` 可以关闭改稿缓存。[重跑作者试写测试](./eval/author-workshop.md)。

连接远程模型时，在 `book.json` 里设置服务地址 `baseUrl` 和密钥环境变量名 `apiKeyEnv`。只放行你信任的服务。比如，`export NH_ALLOW_REMOTE="https://api.example.com=EXAMPLE_API_KEY"` 允许程序把 `EXAMPLE_API_KEY` 里的密钥发给这个地址。

</details>
