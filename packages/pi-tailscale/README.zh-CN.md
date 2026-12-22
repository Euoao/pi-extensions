# @euoao/pi-tailscale

[English](./README.md) · **简体中文**

让 Pi 支持的 HTTP 请求走 Tailscale 出口，不改系统路由。使用同一个 agent 目录的 Pi 进程共用一台设备、一个登录身份和一个出口。插件用运行 Pi 的机器的短主机名注册为 `pi-<hostname>`（例如 `pi-laptop`），取不到可用名称时回退为 `pi-agent`。重名时 Tailscale 可能添加数字后缀。**每个新启动的 Pi 进程默认关闭代理。**

## 安装内核

安装 Pi 插件**不会**安装或启动联网内核。在 Pi 中打开 `/ts` 选择**安装内核**，或直接运行 `/ts core install`。菜单也可检查、更新、重装和卸载内核；不会在 Pi 启动时自动更新。

**不发布也能验证。** 推送插件或内核 CI 相关改动到 `feat/pi-tailscale` 或 `main`，在 [Actions](https://github.com/Euoao/pi-extensions/actions) 打开对应提交的 **Tailscale runtime**。`verify` 成功且 `release` 跳过是预期结果。工作流进入默认分支后，也可用 **Run workflow** 手动验证。两种方式都不会发布 Release 或 npm 包。

从该次运行的 **Artifacts** 下载 `pi-tailscale-runtime-linux-amd64`（保留 7 天），解压 ZIP，在含 `.tar.gz` 和 `.sha256` 的目录执行：

```sh
archive=pi-tailscale-runtime-linux-amd64.tar.gz
sha256sum -c "$archive.sha256" && printf '/ts core install %s %s\n' "$PWD/$archive" "$(cut -d' ' -f1 "$archive.sha256")"
```

核对 SHA-256 与该次运行摘要一致后，把打印出的整行命令粘贴到 Pi，确认后运行 `/ts core status`。不要再解压 `.tar.gz`。验证包不会被 `/ts core check` 发现。

也可以在仓库根目录自行构建：

```sh
npm install -w @euoao/pi-tailscale --include=dev --legacy-peer-deps --no-package-lock
npm run build -w @euoao/pi-tailscale
archive="$PWD/packages/pi-tailscale/dist/pi-tailscale-runtime-linux-amd64.tar.gz"
printf '/ts core install %s %s\n' "$archive" "$(sha256sum "$archive" | cut -d' ' -f1)"
```

本地归档在运行前会要求确认。正式发布的归档会按 GitHub Release 提供的 SHA-256 校验。`/ts core update` 不允许降级。更新或卸载正在运行的内核前，必须关闭代理、其他 Pi 客户端及活动隧道。新内核会先做启动检查；失败时恢复旧版本。

## 本地试用

当前仅支持 Linux x86-64，已在 Pi 1.10.0、Node.js 24 上验证。源码构建需要支持自动选择工具链的 Go 或 Go 1.27.4。不需要 root、TUN 设备或系统 Tailscale 客户端。你的 Tailnet 中需要有[已获批准且允许你使用的出口节点](https://tailscale.com/docs/features/exit-nodes)。

在仓库根目录执行：

```sh
pi -e "$PWD/packages/pi-tailscale"
```

长期使用可改用 `pi install "$PWD/packages/pi-tailscale"` 并保留本地仓库，已打开的 Pi 执行 `/reload`。先按上文安装内核，再依次执行：

1. `/ts login`：用浏览器打开显示的链接，完成登录后回到 Pi 确认。若显示 `NeedsMachineAuth`，请管理员批准对应的 `pi-<hostname>` 设备。
2. `/ts exit`：选择在线出口，确认切换。
3. `/ts on`：仅开启当前 Pi 进程的代理。看到 `TS: <节点名>` 后再发送请求。
4. `/ts ip`：可选，通过出口查询公网 IP。只有主动执行此命令才会为此访问 `https://api.ipify.org`。

第二个终端加载同一插件后，执行 `/ts on` 即可复用出口。设备授权未过期时不需要再次登录。

## 命令

| 命令 | 范围 | 效果 |
| --- | --- | --- |
| `/ts` | 面板 | 显示设备名、Tailnet、IP、代理状态、出口和共享设置。方向键移动，Enter 选择，Esc 返回。输入 `/ts `（末尾加空格）查看带说明的补全。 |
| `/ts devices` | 共享 | 查看在线且未过期的其他设备，输入名称或 IP 筛选。`✓` 标记当前出口。 |
| `/ts settings` | 共享 | 查看并切换网络偏好，也可用 `/ts settings <选项> on\|off`。 |
| `/ts status` | 两者 | 查看当前开关、共享节点状态、Tailscale IP、出口和连接的 Pi 实例数（包括未开启代理的实例）。 |
| `/ts core` | 共享 | 查看、安装、更新、重装或卸载 Linux x64 内核。内核更新需手动执行。 |
| `/ts logs` | 共享 | 查看最近 10 次隧道连接尝试（UTC 时间、出口 ID、目标域名、结果及耗时）。仅存于守护进程内存，注销或进程退出即清空。不记录请求路径、请求头、正文或登录链接。 |
| `/ts login` | 共享 | 登录插件的独立设备。不要把登录链接发到对话里。 |
| `/ts exit` | 共享 | 确认后切换出口或设为 None。清除出口会关闭现有隧道，并阻止新的隧道请求，直到重新选择出口或当前 Pi 执行 `/ts off`。 |
| `/ts on` | 当前进程 | 新请求开始走代理。出口未就绪时阻止请求，不自动退回原网络。 |
| `/ts off` | 当前进程 | 恢复 Pi 原有的网络行为，包括原先的代理。即使守护进程不可用也能关闭。 |
| `/ts ip` | 当前进程 | 开启代理后查询出口公网 IP。 |
| `/ts logout` | 共享 | 确认后注销并清除出口选择。已开代理的实例继续阻止请求，直到重新配置或各自执行 `/ts off`。 |

命令适用于交互式 Pi 和支持扩展对话框的 RPC 客户端。同一进程执行 `/reload`、`/new` 会保留代理开关，退出 Pi 后重置。状态栏每 5 秒刷新一次。若显示 `TS: blocked`，用 `/ts status` 检查登录和出口状态，该命令也会尝试重新启动缺失的守护进程。状态栏显示的是路由状态，不代表公网一定可达。

## 共享网络设置

`Route this Pi` 只影响当前进程。以下三项只改插件的独立节点，不改系统 Tailscale。确认后会中断共享隧道，设置随设备保存，注销后重置。旧内核不支持这些选项时，请先用 `/ts core` 安装新版内核。

| 选项 | 默认 | 作用 |
| --- | --- | --- |
| `accept-dns` | 开 | 接受 Tailnet 的 DNS 策略。关闭时仅查询当前出口的 DNS 代理；出口不支持时域名请求失败，不用本机 DNS。 |
| `shields-up` | 开 | 阻止对插件节点的入站连接。关闭后仍受 Tailnet 访问策略限制，不会自动开放服务。 |
| `exit-node-allow-lan-access` | 关 | 开启后，允许通过本机网络直连同网段的私网 IP 字面量。仅在出口就绪时生效；不适用于域名、回环、本机地址或已由当前出口覆盖的子网。`/ts logs` 标为 `LAN direct`。 |

## 只有出口 B 能访问模型时

在 A 上运行 Pi，选择 B 作为出口。B 还需发布覆盖目标 IP 的已批准子网路由。例如 `10.242.0.0/16` 已覆盖 `10.242.0.9`，无需再加 `/32`。确认 Tailnet 允许 A 上的插件节点访问目标端口；模型 URL 保留域名以便 TLS 验证。

在 A 上用 `/ts status` 查看内核版本和当前出口的子网数量。执行 `pi update` 后，如内核不存在，可在 `/ts core` 中重新安装，设备状态不会改变。发送一次模型请求后查看 `/ts logs`：`DNS:` 表示解析失败，`route:` 表示路由不可用，`TCP:` 表示建连失败。`TCP connected` 仅表示隧道已连通，不代表 TLS 或 API 请求成功。日志可能含内部域名和 IP，分享前请脱敏。

## 哪些流量会走出口

- 插件临时接管 Pi CLI 的全局 `fetch` 和 `WebSocket`，通过私有 Unix socket 建立 HTTP CONNECT 隧道，TLS 仍由客户端和目标服务直接协商。除明确启用的本地 LAN 例外外，连接仅走 Tailscale 用户态网络栈。私网 IP 必须被当前出口已批准且生效的非默认子网路由覆盖，其他节点的路由不算。解析失败或隧道失败不会退回 A 直连。
- 其他使用上述全局接口的插件也会受影响。开启后，新请求走 Tailscale，不使用 `HTTP_PROXY`、`HTTPS_PROXY`、`NO_PROXY`。启用后，插件的独立节点接受 Tailnet 子网路由，更具体的路由优先于默认出口。隧道中始终拒绝回环地址；只有 Tailscale 存在对应路由且 Tailnet ACL 允许时，才可连接 Tailnet 设备。
- **不是系统 VPN，也不是沙箱。** 不会强制接管 Shell 命令、外部 MCP 进程、自带网络栈的 SDK、预先保存的网络函数、启用前的请求和守护进程的控制流量。只使用可信的出口节点和插件。

## 状态与卸载

可选的内核及固定版本 `undici` 放在插件目录下的 `.runtime/`；Tailscale 设备密钥仍放在 `<agent-dir>/pi-tailscale/`。卸载内核会保留设备密钥。执行 `pi remove` 卸载 npm/Git 托管的 Pi 插件时，Pi 也会删除插件目录下的 `.runtime/`；之后可在 `/ts core` 中重新安装。Pi 执行 `pi remove <path>` 不会删除本地源码目录，该目录下的 `.runtime/` 也会保留，需手动清理。只有想撤销共享设备登录时，才先运行 `/ts logout`。另有 Pi 客户端或隧道正在使用时，内核更新和卸载会被拒绝。首次从旧版 helper 迁移时，须关闭所有 Pi 客户端并等待 60 秒再安装；旧版 helper 没有安全停止接口。

`<agent-dir>/pi-tailscale/`（默认 `~/.pi/agent/pi-tailscale/`）须由当前用户拥有，权限为 `0700`。其中包含 `daemon.sock` 及设备密钥等敏感状态。同一系统账号下的其他进程也能访问。不要共享或提交此目录。Unix socket 路径超过 107 字节时，请改用更短的 agent 目录。

卸载本地插件时，如需撤销共享登录，先 `/ts logout`，关闭所有 Pi 实例，再从仓库根目录运行 `pi remove "$PWD/packages/pi-tailscale"`。卸载插件不会删除设备状态。重新构建 helper 后，要等旧守护进程退出，新二进制才会生效。

## 开发验证

```sh
npm test -w @euoao/pi-tailscale
(cd packages/pi-tailscale/helper && go test -race -count=1 ./...)
npm pack -w @euoao/pi-tailscale --dry-run
```

测试会构建独立内核，通过真实 Pi RPC 验证安装、更新、忙碌时拒绝切换、回滚和卸载。`TestPiExit` 使用本地控制服务、DERP/STUN 和模拟 HTTPS 模型。本地未安装 Pi 时跳过依赖 CLI 的用例；CI 必须安装并通过这些用例。

仅推送与 `runtime-version` 一致的 `pi-tailscale-runtime-v<版本>` 标签才会在验证通过后发布正式内核。即使未标为 GitHub Latest，正式内核也会参与在线更新。`pi-tailscale@<版本>` 则触发 npm 发布；验证时不要推送这两类标签。
