# Pi Extensions

[English](./README.md) · **简体中文**

| 插件 | 功能 | 终端安装命令 | [Pi](https://pi.dev/) 入口 |
| --- | --- | --- | --- |
| [Command Browser](./packages/pi-command-browser/README.zh-CN.md) | 搜索命令、浏览子命令、翻译说明。 | `pi install npm:@euoao/pi-command-browser` | `/commands` |
| [Tailscale](./packages/pi-tailscale/README.zh-CN.md) | 让 Pi 请求走 Tailscale 出口，不改系统路由（Linux x86-64）。 | `pi install npm:@euoao/pi-tailscale` | `/ts` |

若 Pi 已打开，安装后执行 `/reload`。首次使用 Tailscale 时，请先在 `/ts` 面板安装网络内核，再登录。

[反馈问题](https://github.com/Euoao/pi-extensions/issues) · [参与开发](./CONTRIBUTING.md) · [MIT 许可证](./LICENSE)
