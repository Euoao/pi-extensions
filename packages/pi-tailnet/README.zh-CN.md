# Pi Tailnet

[English](./README.md) · **简体中文**

让 Pi 支持的网络请求通过 Tailscale 出口节点发送，不改电脑的系统路由。你可以让一个终端里的 Pi 走出口，另一个终端里的 Pi 仍用原来的网络。

**使用条件：** Linux x86-64、[Pi](https://pi.dev/)、Node.js 22.19 或更高版本，以及一个[已获批准且允许你使用的 Tailscale 出口节点](https://tailscale.com/docs/features/exit-nodes)。无需 root 权限、TUN 设备、系统 Tailscale 客户端或 Go 环境。

## 首次连接

**1. 在终端安装插件。**

```sh
pi install npm:@euoao/pi-tailnet
```

启动 Pi，或在已打开的会话里运行 `/reload`。安装插件**不会**自动下载或启动网络内核。

**2. 在 Pi 中输入 `/ts`。** 用方向键移动，`Enter` 选择，`Esc` 返回。按下表顺序操作，也可以逐条输入右侧命令。

| 步骤 | 面板操作 | 快捷命令 |
| --- | --- | --- |
| 安装网络内核 | 选 **Install core**，确认从 GitHub 下载 | `/ts core install` |
| 授权设备 | 选 **Sign in**，在浏览器完成登录后回到 Pi 确认 | `/ts login` |
| 选择在线出口 | 选 **Exit node**，选择设备并确认 | `/ts exit` |
| 开启当前进程的代理 | 将 **Route this Pi** 设为 On | `/ts on` |

**3. 验证连接。** 等底部状态栏显示 `TS: <出口名称>`，运行 `/ts status` 查看详情。若要核对出口公网 IP，可运行 `/ts ip`，该命令会通过出口访问 `https://api.ipify.org`。状态栏表示路由已就绪，不代表互联网一定可达。

要恢复原来的网络，运行 **`/ts off`**。即使内核不可用，也能关闭代理。

## 会影响其他 Pi 会话吗？

| 范围 | 行为 |
| --- | --- |
| 当前 Pi 进程 | 代理默认**关闭**。`/reload` 和 `/new` 保留开关状态，退出 Pi 后重置。 |
| 使用同一 Pi agent 目录的进程 | 共用设备、登录、出口和网络设置。在另一个终端里运行 `/ts on` 即可复用出口。 |
| 其他应用 | 插件不改系统路由，也不改系统 Tailscale 的设置。 |

切换共享出口或修改网络设置会中断现有隧道。清除出口或注销后，已开启代理的进程会**阻止请求**，直到出口重新就绪，或你在各进程中执行 `/ts off`。

## 常用命令

输入 `/ts `（末尾有空格）可查看命令提示。支持交互式 Pi 和能显示扩展对话框的 RPC 客户端。

| 命令 | 用途 |
| --- | --- |
| `/ts status` | 查看代理开关、设备状态、Tailscale IP、出口、已批准子网数、内核版本及连接的 Pi 数量（包括未开代理的实例）。 |
| `/ts devices` | 按名称或 IP 查找在线且未过期的其他设备。`✓` 表示当前出口。 |
| `/ts exit` | 切换共享出口，或选 **None** 清除出口。 |
| `/ts settings` | 查看或修改下方的共享网络设置。 |
| `/ts logs` | 查看最近 10 次隧道连接尝试，包括目标主机、出口 ID、UTC 时间、结果和耗时。 |
| `/ts core` | 检查、安装、更新、修复或卸载网络内核。 |
| `/ts logout` | 注销共享设备并清除已保存的出口。 |

## 哪些请求会走出口？

插件接管 Pi 全局 `fetch` 和 `WebSocket` 发起的新连接，其他使用这些接口的扩展也会受影响。开启后，这些请求不再使用 `HTTP_PROXY`、`HTTPS_PROXY` 或 `NO_PROXY`。执行 `/ts off` 后恢复原有行为。TLS 仍由客户端和目标服务直接协商。

出口不可用、DNS 解析失败或隧道建立失败时，受影响的请求会失败，不会自动改走直连。隧道拒绝回环地址。访问 Tailnet 设备仍需对应路由和访问权限。请只使用可信的出口和扩展。

**这不是系统 VPN，也不是沙箱。** 它不接管 Shell 命令、外部 MCP 进程、自带网络栈的 SDK、提前保存的网络函数、开启前发出的请求或内核自身的控制流量。

### 共享网络设置

在 `/ts settings` 中修改，也可直接运行 `/ts settings shields-up on` 等命令。设置在重启后保留，注销时重置。

| 选项 | 默认 | 作用 |
| --- | --- | --- |
| `accept-dns` | 开 | 使用 Tailnet 的 DNS 策略。关闭时仅查询出口的 DNS 代理；若不可用，域名解析失败，不使用本机 DNS。 |
| `shields-up` | 开 | 阻止对插件设备的入站连接。关闭不会启动服务，也不会绕过 Tailnet 访问策略。 |
| `exit-node-allow-lan-access` | 关 | 出口就绪时，允许直连本机局域网内直接填写的私网 IP。不适用于域名、回环、本机地址或出口已覆盖的获批子网。日志标记为 `LAN direct`。 |

## 常见问题

| 现象 | 处理方式 |
| --- | --- |
| `NeedsMachineAuth` | 请管理员在 Tailscale 中批准 `pi-<hostname>`。设备名使用本机短主机名，取不到时为 `pi-agent`，重名时可能有数字后缀。 |
| `TS: blocked` | 运行 `/ts status` 尝试重新启动内核，检查登录状态并选择在线出口。需要恢复原网络时用 `/ts off`。 |
| 出口能访问内网模型，Pi 却不能 | 所选出口还需发布覆盖目标 IP 的已批准且生效的子网路由。只有默认出口或其他设备的子网路由不够。检查模型端口访问权限，URL 保留域名以便验证 TLS。 |
| 出口已就绪，请求仍失败 | 查看 `/ts logs`。`DNS:` 表示解析失败，`route:` 表示路由不可用，`TCP:` 表示建连失败。`TCP connected` 不代表 TLS 或 API 请求成功。 |
| 内核忙或版本不一致 | 等请求结束，运行 `/ts off`，关闭其他 Pi 客户端再试。若旧内核仍在运行，关闭所有客户端并等待 60 秒。 |

### 离线安装内核

从 [GitHub Releases](https://github.com/Euoao/pi-extensions/releases) 中选择标签形如 **`pi-tailnet-runtime-v…`** 的稳定版本，下载 `pi-tailnet-runtime-linux-amd64.tar.gz` 和对应的 `.sha256` 文件。在下载目录中校验：

```sh
sha256sum -c pi-tailnet-runtime-linux-amd64.tar.gz.sha256
```

无需解压。若归档在 Pi 当前工作目录中，可直接在 Pi 里执行以下命令；否则请替换为实际路径。仅在信任文件来源时确认安装。

```text
/ts core install ./pi-tailnet-runtime-linux-amd64.tar.gz
/ts core status
```

## 更新与卸载

- **更新插件：** 在终端执行 `pi update npm:@euoao/pi-tailnet`，然后在 Pi 中运行 `/reload`。若更新后内核缺失，重新执行 `/ts core install` 即可，设备状态单独保存。
- **更新内核：** 用 `/ts core check` 检查版本，`/ts core update` 手动更新。在线安装会校验 GitHub 资产的 SHA-256。更新不允许降级，新内核启动检查失败会恢复旧版。操作前请关闭代理、其他客户端和活动隧道。
- **仅卸载内核：** `/ts core remove` 保留设备密钥和出口选择。
- **卸载插件：** 如需撤销共享登录，先运行 `/ts logout`。关闭 Pi 实例后，在终端运行 `pi remove npm:@euoao/pi-tailnet`。卸载会移除插件的 `.runtime/` 目录，不会删除设备状态。

### 隐私与本地数据

请勿分享登录链接。日志只保存在内存中，注销或内核退出时清空。日志不记录请求路径、请求头、正文或登录链接，但可能含内网域名和 IP，分享前请脱敏。

新安装使用 `<agent-dir>/pi-tailnet/`（默认 `~/.pi/agent/pi-tailnet/`）。如果只有预发布版的 `pi-tailscale/` 目录，插件会继续使用它。该目录包含设备密钥和 `daemon.sock`。目录必须归当前用户所有，权限为 `0700`。同一系统账号下的其他进程也能访问，切勿分享或提交该目录。如果套接字路径超过 107 字节，请使用更短的 agent 目录。
