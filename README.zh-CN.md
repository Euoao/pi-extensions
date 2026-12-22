# pi-extensions

[English](./README.md) · **简体中文**

## [Pi](https://pi.dev/) 插件列表

| 插件 | 入口 | 功能 |
| --- | --- | --- |
| [@euoao/pi-command-browser](./packages/pi-command-browser/README.zh-CN.md) | `/commands`、`/commands-settings` | 按插件浏览斜杠命令，展开子命令和参数补全，搜索或翻译说明。 |
| [@euoao/pi-tailscale](./packages/pi-tailscale/README.zh-CN.md) | `/ts` | 多个 Pi 进程共享 Tailscale 出口，按进程开关代理（Linux x64）。 |

## 快速开始

**pi-tailscale** 请按照[本地构建与配置说明](./packages/pi-tailscale/README.zh-CN.md#本地试用)操作。

**pi-command-browser** 可以直接从 [npm](https://www.npmjs.com/package/@euoao/pi-command-browser) 安装插件，无需克隆仓库：

```sh
pi install npm:@euoao/pi-command-browser
```

如果 Pi 已经打开，先执行 `/reload`，再输入 `/commands`。新启动的 Pi 可以直接使用 `/commands`。

| 操作 | 终端命令 |
| --- | --- |
| 临时试用，不写入 Pi 配置 | `pi -e npm:@euoao/pi-command-browser` |
| 更新 | `pi update npm:@euoao/pi-command-browser` |
| 卸载 | `pi remove npm:@euoao/pi-command-browser` |

### 从本地源码安装（开发用）

如果需要修改源码，可改用本地安装。请勿同时安装 npm 版和本地版。

```sh
git clone https://github.com/Euoao/pi-extensions.git
cd pi-extensions
pi install "$PWD/packages/pi-command-browser"
```

Pi 直接加载插件子目录，请保留仓库。以下命令在仓库根目录执行，操作后在已打开的 Pi 会话中执行 `/reload`。

| 操作 | 终端命令 |
| --- | --- |
| 更新本地仓库 | `git pull --ff-only` |
| 从 Pi 卸载本地插件 | `pi remove "$PWD/packages/pi-command-browser"` |

如果要移动仓库，请先卸载旧路径下的插件，移动后再从新路径安装。卸载本地插件不会删除源码。

## 开发

已在 Node.js 24、npm 11 和 Pi 1.10.0 上验证。Pi 直接加载 `pi-command-browser` 的 TypeScript 源码，单独测试该插件无需构建或安装依赖。

```sh
npm install -w @euoao/pi-tailscale --include=dev --legacy-peer-deps --no-package-lock  # 构建内核和运行测试时首次执行
npm test                                        # 构建独立内核并测试所有工作区
npm test -w @euoao/pi-command-browser            # 只测试一个插件
npm pack -w @euoao/pi-command-browser --dry-run  # 预览发布包包含的文件
```

新增插件时，在 `packages/<插件名>/` 下放置独立的 `package.json`、README、源码和测试。在 `pi.extensions` 中声明入口，用 `files` 指定发布文件，把 Pi 提供的模块放在 `peerDependencies` 中。可参考 [pi-command-browser 的包配置](./packages/pi-command-browser/package.json)。
