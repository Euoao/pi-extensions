# Pi Extensions

[English](./README.md) · **简体中文**

两个独立的 [Pi](https://pi.dev/) 插件，按需安装即可。在终端执行对应的 `pi install` 命令，然后启动 Pi。若 Pi 已经打开，运行 `/reload`。

## Command Browser · 命令浏览器

**记得命令的用途，却忘了名字？** 按插件浏览命令，搜索说明，展开子命令，把选中的命令填入输入框，不会直接执行。也可以用自己选择的模型翻译说明。

```sh
pi install npm:@euoao/pi-command-browser
```

在 Pi 中输入 `/commands`，按 `/` 搜索，按 `Enter` 保留筛选。选中命令后按 `Space` 查看补全。需要翻译时，用 `/commands-settings` 配置。

[使用指南](./packages/pi-command-browser/README.zh-CN.md) · [npm](https://www.npmjs.com/package/@euoao/pi-command-browser)

## Tailscale · 网络出口

**让 Pi 使用 Tailscale 出口节点，不改系统路由。** 多个 Pi 进程可以共用登录和出口，分别决定是否开启代理。需要 Linux x86-64 和一个已获批准的出口节点。

```sh
pi install npm:@euoao/pi-tailscale
```

在 Pi 中输入 `/ts`，依次安装独立的网络内核、登录、选择出口节点，再开启 **Route this Pi**。每个新进程默认关闭代理。

[安装与排障指南](./packages/pi-tailscale/README.zh-CN.md) · [npm](https://www.npmjs.com/package/@euoao/pi-tailscale)

## 更新与卸载

| 插件 | 更新 | 卸载 |
| --- | --- | --- |
| Command Browser | `pi update npm:@euoao/pi-command-browser` | `pi remove npm:@euoao/pi-command-browser` |
| Tailscale | `pi update npm:@euoao/pi-tailscale` | `pi remove npm:@euoao/pi-tailscale` |

Tailscale 网络内核通过 `/ts core` 单独更新。如需撤销共享登录，请在卸载插件**之前**运行 `/ts logout`。

[反馈问题](https://github.com/Euoao/pi-extensions/issues) · [开发与发布](./CONTRIBUTING.md) · [MIT 许可证](./LICENSE)
