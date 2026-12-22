# @euoao/pi-command-browser

[English](./README.md) · **简体中文**

想知道一条斜杠命令来自哪个插件，或者某个插件还提供了哪些命令？在 Pi 里输入 `/commands`，就能在浮窗里查看和搜索当前会话的扩展命令。关闭浮窗后回到输入框，命令列表不会留在对话里。

命令列表来自 `pi.getCommands()`，只包含扩展注册的命令，不包括 `/model` 等 Pi 原生 TUI 命令、提示词模板和技能。浮窗操作提示为英文，可选的翻译功能只翻译命令说明。

## 安装

安装 Pi 后，在终端中执行：

```sh
pi install npm:@euoao/pi-command-browser
```

如果 Pi 已经打开，先执行 `/reload`，再输入 `/commands`。

| 操作 | 终端命令 |
| --- | --- |
| 临时试用，不写入 Pi 配置 | `pi -e npm:@euoao/pi-command-browser` |
| 更新 | `pi update npm:@euoao/pi-command-browser` |
| 卸载 | `pi remove npm:@euoao/pi-command-browser` |

## 查找命令

| 在 Pi 中输入 | 效果 |
| --- | --- |
| `/commands` | 打开总览，按插件分组显示命令。 |
| `/commands <关键词>` | 按插件名筛选，不区分大小写。 |
| `/commands-settings` | 查看翻译状态、配置或关闭翻译、清空翻译缓存。 |

**记得命令，忘了它属于哪个插件？** 打开 `/commands`，按 `/`，输入命令名或说明中的关键词，按 `Enter` 保留搜索结果。选中插件后再按一次 `Enter`，即可查看这个插件的**全部命令**，包括没有命中搜索的命令。按 `q` 返回时，会恢复原来的搜索词和滚动位置。

### 查看子命令

例如，进入 `pi-context-view` 的插件详情，选中 `/context`，按 `→` 展开 `usage`、`injections`、`config` 和对应说明。按 `↓` 选中 `usage`，再按 `Enter`，浮窗会关闭并把 `/context usage` 填入输入框，**不会直接执行**。

只有按 `→` 或 `l` 时才会查询 Pi 输入 `/<命令> ` 后的补全结果。一次展开一条命令，可以搜索已展开的候选项。候选项也可能是路径等普通参数；没有提供空前缀补全的命令，即使有子命令也无法列出。

### 快捷键

| 按键 | 插件总览 | 插件详情 |
| --- | --- | --- |
| `j` / `k` 或 `↓` / `↑` | 选择下一个 / 上一个插件 | 选择命令或候选项 |
| `←` / `h` | — | 收起补全或取消查询 |
| `→` / `l` | — | 展开补全 |
| `Enter` | 打开选中插件的详情 | 将选中的完整命令填入输入框 |
| `PgUp` / `PgDn` | 翻页查看结果 | 翻页查看命令 |
| `/` | 搜索列表中的插件和命令 | 仅搜索当前插件 |
| `q` | 关闭浮窗 | 返回总览 |
| `t` | 切换原文与译文 | 仅切换当前插件的说明 |
| `r` | 强制重新翻译 | 仅重译当前插件 |

搜索范围包括插件名、命令名、原始说明和浮窗中已加载的译文。输入搜索词时，字母快捷键会作为普通文字输入。按 `Enter` 保留筛选并恢复导航。`Esc` 优先清除搜索，没有搜索时才会返回或关闭。全屏模式还支持点击插件标题、使用鼠标滚轮滚动。

## 可选翻译

翻译**默认关闭**。浏览和搜索命令不需要调用模型。

1. 执行 `/commands-settings`，选择 **Configure translation**，再选择已接入 Pi 的模型。这个选择不会切换当前对话模型。
2. 输入目标语言，例如 `简体中文`、`English` 或 `ja`。
3. 打开 `/commands`，按 `t` 查看译文，再按一次切回原文。按 `r` 或点击 **[r Retranslate]** 可跳过缓存。

**只想翻译一个插件时，请先进入它的详情。** 浮窗内搜索只改变显示结果，不会缩小翻译范围。在总览中，翻译范围由打开浮窗时的 `/commands [插件名]` 决定。

插件只向所选模型发送说明文字，不附带对话记录、搜索词或插件路径。展开补全本身不会触发翻译。在详情里开启翻译或按 `r` 重译时，也会发送当前展开的候选说明（可能包含动态数据），这些译文只保留在内存中。模型服务可能收费。请求失败时，已缓存的译文会保留。

| `~/.pi/agent/pi-command-browser/` 下的路径 | 内容 |
| --- | --- |
| `settings.json` | 翻译开关、服务商、模型和目标语言 |
| `translations/` | 按插件、服务商、模型和语言分别保存的原文及译文 |

使用自定义 Pi agent 目录时，数据保存在 `<agent-dir>/pi-command-browser/` 下。

重启 Pi 后仍可复用缓存。按 `t` 时只请求新增或发生变化的说明。每次命中缓存都会刷新该文件的使用时间。

打开 `/commands` 浮窗时，每 24 小时最多检查一次缓存。只有**超过 30 天未使用，且所属插件不在当前会话的完整扩展命令列表中**的缓存才会自动删除。按插件名筛选不影响判断。已加载插件的所有模型和语言缓存都会保留。

在 `/commands-settings` 中选择 **Turn off translation** 可关闭翻译，保留缓存。选择 **Clear translation cache** 并确认后，会清空所有插件、模型和语言的译文，保留设置。下次翻译可能产生模型费用。按 `Esc` 取消。

### 排查翻译失败

面板底部会显示失败原因。插件不写诊断日志，也不展示服务商原始报错或模型原始响应。

| 面板提示 | 怎么排查 |
| --- | --- |
| `Model not found` | 执行 `/commands-settings`，重新选择可用模型。 |
| `Model request failed` | 在 Pi 里试用同一个模型，检查凭证、服务地址、网络和额度。 |
| `Translation timed out` 或 `Model output truncated` | 进入插件详情，每次只翻译一个插件。 |
| `Invalid model JSON` 或 `Invalid translation entries` | 先对单个插件重试；仍失败则换模型。 |
| `Cache read failed` 或 `Cache write failed` | 检查 `translations/` 的权限和磁盘空间。仅写入失败时，译文仍可查看，但重启后可能需要重译。 |

## 本地开发

```sh
git clone https://github.com/Euoao/pi-extensions.git
cd pi-extensions/packages/pi-command-browser
npm test           # 使用 Node.js 24 运行测试
pi -e .            # 临时加载本地源码
```

测试使用临时目录和模拟翻译模型，不需要 API Key。未安装 Pi 的两个 peer 依赖时，会跳过浮窗集成测试。
