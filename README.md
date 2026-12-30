# et-memsearch

在 DSH 0.4.0-rc.2 的「插件 → 添加插件」中粘贴 `https://github.com/DongyueHAN/et-memsearch.git` 并启用。无需 Python、向量库或额外 API 密钥。

## 使用

1. 发送 `记住：汽车需要按时更换机油`。冒号后可放多行 Markdown，最多 32000 字。
2. 在另一工作区询问 `轿车如何保养`。插件会自动提供至多两个相关摘录。标准模式可用 `memsearch_search` 检索、`memsearch_expand` 回读原文。
3. 笔记位于当前 profile 的 `et-memsearch/`，可直接增删改顶层 `.md` 文件。同一用户的普通会话共享这份资料。停用保留文件。

## 实现与限制

参考 [MemSearch ca06119](https://github.com/zilliztech/memsearch/tree/ca061192a646a5854f751295f03f6c196bc686fa)。按标题与段落分块，检索前扫描文本，只为新增或变更片段重建向量。BM25 与余弦相似度分别排名，再用 RRF（k = 60）融合。索引在内存中，重启后从 Markdown 重建，适合小型笔记库。

嵌入在本地运行，使用 [mini-semantic-search](https://www.npmjs.com/package/mini-semantic-search) 内置的 [MinishLab potion-base-8M](https://huggingface.co/minishlab/potion-base-8M)（MIT）。中文分词后用 [CC-CEDICT](https://www.mdbg.net/chinese/dictionary?page=cc-cedict) 的英文释义生成向量（[cedict-json](https://github.com/matt-tingen/cedict-json)，[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)）。多义词与未收录词的语义匹配有限，关键词排名保留原文。笔记为明文，命中摘录会进入模型上下文，请勿保存敏感数据。
