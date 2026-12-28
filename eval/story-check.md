# 长篇记忆与剧情回归

在仓库根目录执行。Node.js 版本和安装步骤见 [README](../README.zh-CN.md)。评测在临时书上运行，样例来自 [测试数据](../test/fixtures) 和 [仓库留存的书稿](runs)。保存结果时请用新文件名或新目录。

## 先检查本地逻辑

```bash
npm run typecheck
npm test
npm run recall-check -- --full --out scratch/recall/default.json
```

`--full` 用 68 道题分别检查问答、规划和写作。每题固定规划，截取写正文前的提示词。只有指定原文和正确场次一起出现在原文区才算命中。结果中的 `source` 和 `fact` 分别记录原文和事实卡。程序同时检查原文区 800 字和事实区 600 字的上限。这个测试衡量模型能看见什么，回答是否正确还要看实测。

想看篇幅增加后还找不找得到开头的细节，可以用 `npm run recall-check -- --full --scenes 3000`。其中 48 题使用加长的合成书，细节仍在原来的位置。另 20 题用旧稿，篇幅保持原样。默认合成书有 200 场。

要对照可选的小模型检索，在同一个模型服务上运行下面的命令。把 `SELECTOR_MODEL` 换成已有的模型名。

```bash
npm run recall-check -- --full --selector SELECTOR_MODEL --url http://127.0.0.1:11434/v1 --out scratch/recall/selector.json
```

每道题只调用一次相同的补选请求。小模型从候选编号里选至多三条。耗时统计只包括补选请求，实际写作还要考虑两个模型切换的时间。

还可以单独检查 26 道换说法的题。把 200 场试验书的 600 条干扰事实换成仓库旧稿里各不相同的事实，保持原文不变。用同一个种子比较两种检索，分别看候选池、事实卡和原文命中。干扰事实刻意与正文脱钩，这组只用来检查检索。

```bash
npm run recall-check -- --mixed 1 --out scratch/recall/mixed-1.json
npm run recall-check -- --mixed 1 --selector SELECTOR_MODEL --out scratch/recall/mixed-1-selector.json
```

## 用本机模型读稿和续写

把 `YOUR_MODEL` 换成写作模型名。默认地址为 `http://127.0.0.1:11434/v1`，可以用 `--url` 指定别的地址。只想看一组时，把 `all` 换成下面的组名。

```bash
npm run story-check -- --group all --model YOUR_MODEL --out scratch/story-v1
```

| 组名 | 核对内容 |
| --- | --- |
| world | 从空白书稿连续提取四场。核对梦里的住址、真实搬家、知情变化和新旧证据。 |
| plot | 十个投信情境。核对身份和动机，检查旧答案被推翻后还有哪些事实和悬念生效。 |
| genres | 六种题材，各有证据不足和完整回答两例。救援和窑厂两题还检查第一问的线索。 |
| archive | 取旧稿中六次结案的原文，隐藏历史判定，和逐篇阅读后的标注比对。 |
| causes | 检查明确后果、实际代价、意图和巧合。 |
| chain | 连续读四场。查验断桥、运药车返回、卫生院断药的因果和原文位置，另有一场无关事件。 |
| updates | 用三条固定候选建立 200 场中的两次搬家，再问现址、旧址和未交代的原因。 |
| ask | 三对 200 场书稿，只改一句，另外问三道缺少依据的问题。检查输入是否只含对应版本、引用场次是否正确、两版回答有无变化及缺失提示。结论仍需逐条阅读。 |
| writing | 用同一开篇独立续写三次。查指定末句、数字、作者方向的传递和任务关键词。读正文时再看谁把号码告诉了谁、记在哪里、日期能否对上、有没有泄密、电话是否接通、人物为什么这样做。 |

每题一个 JSON 文件。`outputs` 保存原始回复，`steps` 列出调用顺序与耗时。有提取的题可以对照 `rejected` 和 `next` 查看哪些结论被拒收、哪些写入了状态。只要有一例需复查，命令就返回非零状态。

## 复查已保存的结果

```bash
npm run story-check -- --group plot --replay scratch/story-v1 --out scratch/story-replay
```

重放只读取已保存的模型回复，并核对调用顺序。适合检查本地判断规则变动。修改提示词、样例、模型或调用流程后，用新目录重新运行模型。不同组的指标各自统计。评估成稿效率时，还要看作者采纳、后续五场保留和改稿记录。
