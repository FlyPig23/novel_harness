# novel-harness

**简体中文** · [切换到英文版（English）](./README.md)

novel-harness 用本地小模型逐场写长篇小说。你决定下一场发生什么，程序找出相关前文，让模型先列情节，再写正文。书稿保存在本地。

## 这套写作流程的优势

- **写到后面也能用上开头的线索。** 比如这一场要去灯塔找钥匙，程序会从旧场次里检索相关原文，连同最近几段正文交给模型。每次输入都有字数上限。
- **重写有具体的修改意见。** 程序查找重复和照抄的片段，模型对照已知事实检查前后矛盾。发现问题就把相关句子放进重写提示，默认最多重写两次。
- **新设定有出处。** 每场写完，新事实和新悬念都要附上这场的原文。程序核对引文和数字，再把通过的条目记下来，供后续场次使用。

## 怎么用

准备 Node.js 22.19 或更高版本，启动本机 Ollama。把下面的 `YOUR_MODEL` 换成 `ollama list` 里已有的模型名。

一次输入一般不超过约 9000 token，另外还要留出回答的长度，所以模型的上下文长度至少要 16K，建议 32K；照五六千字的框架扩写时，输入能到约 12000 token，连同回答会超过 16K，这种用法要开到 32K。Ollama 的设法：启动服务前设置 `OLLAMA_CONTEXT_LENGTH=32768`，或者在模型的 Modelfile 里写 `PARAMETER num_ctx 32768`。上下文不够时，模型服务可能截掉一部分提示词，而且不报错。

```bash
git clone https://github.com/FlyPig23/novel_harness.git
cd novel_harness
npm ci
bin/nh init ./my-book --title "灯塔" --model YOUR_MODEL
bin/nh serve ./my-book
```

在浏览器的标签页里打开终端打印的网址，输入“让林晚在父亲的外套口袋里找到一张照片”，就会写出第一场。

已有书稿可以在建书时加上 `--from 旧稿.txt`。旧稿要是 UTF-8 编码；别的编码加上 `--encoding` 说明，比如中文 Windows 记事本存的 GBK 文件用 `--encoding gb18030`。导入中途出错的话，修好以后运行 `bin/nh import ./my-book 旧稿.txt`，会从断的地方接着导。

改旧稿时，在“各场”搜索一句原文，点结果跳到对应段落。也可以打开某场，只删这一场，或从这里删到书末。删除的原稿保存在书目录的 `trash/` 里。`trash/` 不会自动清理，确认用不着旧稿以后可以自己删。

在项目目录另开一个终端，可以续写下一场，也可以导出全文。

```bash
bin/nh next ./my-book -d "让林晚去码头找拍照的人"
bin/nh export ./my-book -o 灯塔.txt
```

## 换模型服务，或者模型比较慢

书目录里的 `book.json` 记着模型服务的地址（`baseUrl`，默认是本机的 Ollama）和存放密钥的环境变量名（`apiKeyEnv`）。别人给的书可以把这两项指向他自己的服务器，所以地址不是 `127.0.0.1`、`localhost`、`[::1]` 时，要先在环境变量里允许：

```bash
# 局域网里另一台机器上的 Ollama
export NH_ALLOW_REMOTE="http://192.168.1.20:11434"
# 要带密钥的服务，密钥从 EXAMPLE_API_KEY 里读
export NH_ALLOW_REMOTE="https://api.example.com=EXAMPLE_API_KEY"
```

有几项就用逗号隔开。

程序等模型开始回答最多 20 分钟，开始回答以后两段输出之间最多等 5 分钟。模型更慢的话，把 `book.json` 里的 `firstTokenTimeoutSec` 和 `idleTimeoutSec`（单位是秒）调大。`https://` 的服务仍受 Node 自己的 300 秒限制。

书目录里指向目录以外的符号链接不会被读取。
