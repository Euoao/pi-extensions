# @euoao/pi-tailscale

[English](./README.md) · **简体中文**

让 Pi 支持的 HTTP 请求走 Tailscale 出口，不改系统路由。使用同一个 agent 目录的 Pi 进程共用一台设备（`pi-agent`）、一个登录身份和一个出口。**每个新启动的 Pi 进程默认关闭代理。**

## 本地试用

当前仅支持 Linux x86-64，已在 Pi 1.10.0、Node.js 24 上验证。源码构建需要支持自动选择工具链的 Go 或 Go 1.27.4。不需要 root、TUN 设备或系统 Tailscale 客户端。你的 Tailnet 中需要有[已获批准且允许你使用的出口节点](https://tailscale.com/docs/features/exit-nodes)。

在仓库根目录执行：

```sh
npm install -w @euoao/pi-tailscale --legacy-peer-deps --no-package-lock
npm run build -w @euoao/pi-tailscale
pi -e "$PWD/packages/pi-tailscale"
```

若要长期使用，把最后一条换成 `pi install "$PWD/packages/pi-tailscale"`，保留本地仓库，已打开的 Pi 执行 `/reload`。

1. `/ts login`：用浏览器打开显示的链接，完成登录后回到 Pi 确认。若显示 `NeedsMachineAuth`，请管理员批准 `pi-agent` 设备。
2. `/ts exit`：选择在线出口，确认切换。
3. `/ts on`：仅开启当前 Pi 进程的代理。看到 `TS: <节点名>` 后再发送请求。
4. `/ts ip`：可选，通过出口查询公网 IP。只有主动执行此命令才会为此访问 `https://api.ipify.org`。

第二个终端加载同一插件后，执行 `/ts on` 即可复用出口。设备授权未过期时不需要再次登录。

## 命令

| 命令 | 范围 | 效果 |
| --- | --- | --- |
| `/ts` | 当前进程 | 打开操作菜单。 |
| `/ts status` | 两者 | 查看当前开关、共享节点状态、Tailscale IP、出口和连接的 Pi 实例数（包括未开启代理的实例）。 |
| `/ts login` | 共享 | 登录插件的独立设备。不要把登录链接发到对话里。 |
| `/ts exit` | 共享 | 确认后切换出口，**会中断所有实例正在使用的代理连接**，包括流式回答。 |
| `/ts on` | 当前进程 | 新请求开始走代理。出口未就绪时阻止请求，不自动退回原网络。 |
| `/ts off` | 当前进程 | 恢复 Pi 原有的网络行为，包括原先的代理。即使守护进程不可用也能关闭。 |
| `/ts ip` | 当前进程 | 开启代理后查询出口公网 IP。 |
| `/ts logout` | 共享 | 确认后注销并清除出口选择。已开代理的实例继续阻止请求，直到重新配置或各自执行 `/ts off`。 |

命令适用于交互式 Pi 和支持扩展对话框的 RPC 客户端。同一进程执行 `/reload`、`/new` 会保留开关，退出 Pi 后重置。状态栏每 5 秒刷新一次。若显示 `TS: blocked`，用 `/ts status` 检查登录和出口状态，该命令也会尝试重新启动缺失的守护进程。状态栏显示的是路由状态，不代表公网一定可达。

## 哪些流量会走出口

- 插件临时接管 Pi CLI 的全局 `fetch` 和 `WebSocket`，通过私有 Unix socket 建立 HTTP CONNECT 隧道，TLS 仍由客户端和目标服务直接协商。守护进程使用 Tailscale DNS，目标连接只走用户态网络栈。出口不可用、DNS 路由缺失或隧道失败时，不回退到本机直连。
- 其他使用上述全局接口的插件也会受影响。开启后，这些请求优先走隧道，不使用 `HTTP_PROXY`、`HTTPS_PROXY`、`NO_PROXY`。本机回环、私网和 Tailscale 地址会被拒绝，不会自动绕过代理。访问本地或内网模型时请先 `/ts off`。
- **不是系统 VPN，也不是沙箱。** 不会强制接管 Shell 命令、外部 MCP 进程、自带网络栈的 SDK、预先保存的网络函数、启用前的请求和守护进程的控制流量。只使用可信的出口节点和插件。

## 状态与卸载

首个会话启动守护进程。全新安装在 `/ts login` 之前不会启动 Tailscale 网络。最后一个控制连接断开 60 秒后，守护进程退出。下次启动复用持久化身份和已选出口。不同 `--agent-dir` 相互独立。

`<agent-dir>/pi-tailscale/`（默认 `~/.pi/agent/pi-tailscale/`）须由当前用户拥有，权限为 `0700`。其中包含 `daemon.sock` 及设备密钥等敏感状态。同一系统账号下的其他进程也能访问。不要共享或提交此目录。Unix socket 路径超过 107 字节时，请改用更短的 agent 目录。

卸载本地插件时，如需撤销共享登录，先 `/ts logout`，关闭所有 Pi 实例，再从仓库根目录运行 `pi remove "$PWD/packages/pi-tailscale"`。卸载插件不会删除设备状态。重新构建 helper 后，要等旧守护进程退出，新二进制才会生效。

## 开发验证

```sh
npm test -w @euoao/pi-tailscale
(cd packages/pi-tailscale/helper && go test -race -count=1 ./...)
npm pack -w @euoao/pi-tailscale --dry-run
```

测试使用本地控制服务、DERP/STUN 和模拟 HTTPS 模型服务。在 `PATH` 中找到 `pi` 时，`TestPiExit` 会启动两个真实 Pi CLI 进程，否则跳过该用例。不需要真实账号或 API Key。`prepack` 会构建 Linux x64 helper 到 `bin/`，二进制不提交到 Git。
