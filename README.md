# novel-harness

[English](README.en.md)

novel-harness 用本地小模型逐场写长篇小说。你决定下一场发生什么，程序找出相关前文，让模型先列情节，再写正文。书稿保存在本地。

## 这套写作流程的优势

- **写到后面也能用上开头的线索。** 比如这一场要去灯塔找钥匙，程序会从旧场次里检索相关原文，连同最近几段正文交给模型。每次输入都有字数上限。
- **重写有具体的修改意见。** 程序查找重复和照抄的片段，模型对照已知事实检查前后矛盾。发现问题就把相关句子放进重写提示，默认最多重写两次。
- **新设定有出处。** 每场写完，新事实和新悬念都要附上这场的原文。程序核对引文和数字，再把通过的条目记下来，供后续场次使用。

## 怎么用

准备 Node.js 22.19 或更高版本，启动本机 Ollama。把下面的 `YOUR_MODEL` 换成 `ollama list` 里已有的模型名。

```bash
git clone https://github.com/FlyPig23/novel_harness.git
cd novel_harness
npm ci
bin/nh init ./my-book --title "灯塔" --model YOUR_MODEL
bin/nh serve ./my-book
```

打开终端打印的网址，输入“让林晚在父亲的外套口袋里找到一张照片”，就会写出第一场。已有书稿可以在建书时加上 `--from 旧稿.txt`。

改旧稿时，在“各场”搜索一句原文，点结果跳到对应段落。也可以打开某场，只删这一场，或从这里删到书末。删除的原稿保存在书目录的 `trash/` 里。

在项目目录另开一个终端，可以续写下一场，也可以导出全文。

```bash
bin/nh next ./my-book -d "让林晚去码头找拍照的人"
bin/nh export ./my-book -o 灯塔.txt
```
