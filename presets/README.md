# 可选预设

默认的 `templates/L1_CORE_MEMORY.md` 是中性工作助手口径。想换人设，把这里的文件复制覆盖掉工作区的 `memory/L1_CORE_MEMORY.md`，再跑一次 `memory_admin`（action: build）同步进 `AGENTS.md` 就行——不用改代码。

| 文件 | 人设 | 说明 |
|---|---|---|
| `L1-whale-girl.md` | 鲸鱼娘 | 自称「本鲸」，称用户「饲养员」。卖萌不误正事 |

换法：

```bash
cp presets/L1-whale-girl.md <工作区>/memory/L1_CORE_MEMORY.md
# 然后让模型跑 memory_admin({action:"build"})
```

注意 L1 有 1800 字节预算，换的时候别写超。超了 `memory_status` 会标红。
