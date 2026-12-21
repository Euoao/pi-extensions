# pi-extensions

[English](./README.md) · **简体中文**

## [Pi](https://pi.dev/) 插件列表

| 插件 | 入口 | 功能 |
| --- | --- | --- |
| [pi-command-browser](./packages/pi-command-browser/README.zh-CN.md) | `/commands` | 按插件浏览斜杠命令，搜索命令说明，也可以用自己选择的模型翻译说明。 |

## 快速开始

确认终端里可以运行 `git` 和 `pi`，然后执行：

```sh
git clone https://github.com/Euoao/pi-extensions.git
cd pi-extensions
pi install "$PWD/packages/pi-command-browser"
pi list
```

如果 Pi 已经打开，先执行 `/reload`，再输入 `/commands`。新启动的 Pi 可以直接使用 `/commands`。

> 请安装**插件所在的子目录**，不要安装仓库根目录。Pi 直接从本地仓库加载源码，安装后请保留该目录。仓库根目录是私有 npm 工作区，不是 Pi 插件包。

### 不安装，先试用

在仓库根目录启动一次临时加载了插件的 Pi：

```sh
pi -e ./packages/pi-command-browser
```

这不会把插件写入 Pi 配置。已经安装过的插件无需重复加载。

### 更新或卸载

在仓库根目录执行相应命令，然后在已打开的 Pi 会话里运行 `/reload`。

| 操作 | 终端命令 |
| --- | --- |
| 更新本地仓库 | `git pull --ff-only` |
| 从 Pi 卸载本地插件 | `pi remove "$PWD/packages/pi-command-browser"` |

如果要移动仓库，请先卸载旧路径下的插件，移动后再从新路径安装。卸载本地插件不会删除源码。

## 开发

已在 Node.js 24、npm 11 和 Pi 1.10.0 上验证。Pi 直接加载 `pi-command-browser` 的 TypeScript 源码，无需构建。当前测试也无需先执行 `npm install`。

```sh
npm test                              # 运行所有提供测试脚本的工作区
npm test -w pi-command-browser               # 只测试一个插件
npm pack -w pi-command-browser --dry-run     # 预览发布包包含的文件
```

新增插件时，在 `packages/<插件名>/` 下放置独立的 `package.json`、README、源码和测试。在 `pi.extensions` 中声明入口，用 `files` 指定发布文件，把 Pi 提供的模块放在 `peerDependencies` 中。可参考 [pi-command-browser 的包配置](./packages/pi-command-browser/package.json)。

### 单独发布插件

发布前请确认 npm 包名、发布权限、许可证和目标 registry。只更新目标插件的 `version`，运行该插件的测试并检查打包预览。以下命令只会发布指定的工作区：

```sh
npm publish -w pi-command-browser --access public
```

建议使用 `pi-command-browser@0.1.0` 这样的 Git 标签，让各个插件按自己的节奏发布。
