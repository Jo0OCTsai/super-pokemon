# 0.9.0 验证记录

2026 年 12 月 22 日，在 Apple Silicon 的 macOS 26.0.1 上验证。运行时为 Node.js 24.21.0、Git 2.55.0、OpenSSH 10.0p2、Docker Desktop 的 CLI 与 Linux Engine 29.8.0。所用项目、数据库、节点、SSH 密钥、用户目录和任务数据均由测试创建。未访问生产远程主机和付费模型。

## 主要验收场景

| 场景 | 验证方式 | 观察到的结果 |
| --- | --- | --- |
| 登录模块说明文件 | [Codex App Server 审批](screens/env-native-approval.png)与回环响应 | 在临时仓库的独立工作树中批准真实写入。第二轮复用原生会话，校验[变更](screens/env-native-review.png)、导出、验收和回收。保留原目录草稿 |
| 同一仓库并行写入 | `test:parallel-worktrees`，真实 Codex、Claude Code、回环模型和私有 OpenSSH Runner | 两边都停在原生审批后，先放行 Codex，另一副本尚无 `login.md`。再批准 Claude Code，两份同名文件内容不同，原目录未跟踪文件和草稿不变。第二轮分别恢复原生历史，四次执行均有进程组停止证据，两份工作树依次回收 |
| 同一基线，三个任务 | `test:environments-mixed`，本机固定 Node 程序、私有 SSH 节点模拟会话与真实断网容器 | 等待审批时其他副本可以推进，原目录不被覆盖。三份成果分别验收，资源回收后仍能授权读取原端报告 |
| 远端会话 | `test:runner-worktree-agents` 与 `test:runner-copy-agents` | Codex、Claude Code 使用工作树。Pi、DSH 使用无 `.git` 的源码副本。四个真实 CLI 由回环模型驱动，分别核对两轮原生历史、实际文件、未提交与未跟踪内容隔离、授权取回和清理 |
| 托管容器 | 预装的 Alpine，BusyBox 1.37.0 和测试进程 | 核对限制、只读和可写挂载、临时目录、停止、收集、分项回收。分别模拟丢失创建、启动、停止和移除回执。同名替代资源保持原状 |
| 容器会话与凭据 | `test:docker-sessions` 与 `test:docker-references` | 从本机镜像离线派生仅供测试的匿名镜像，模拟 App Server 帧，验证 HOME 复用、拒绝扩权和成果。另用合成值核对按名交付、无关变量隔离和输出脱敏，未请求外部服务 |
| 中断与恢复 | 临时双库、独立监督进程、连接故障与强制结束测试进程 | 已登记的请求不重复创建。原端独立收集，重新连接只核对原执行。未送达的创建须核对缺失并形成撤销记录。传输中断不发布半份导出 |
| 用户界面 | [原生截图索引](guide.md#8-执行环境截图索引) | AppKit 与 WKWebView 实际操作，覆盖环境创建、报告、二进制、异常文件名、长差异、按次传输、审批、回收、故障恢复、历史翻页与 780 × 580 窗口 |

## 可重复的检查

以下命令均从项目根目录运行。专项测试和 `npm test` 有重叠，不把它们相加。测试端与镜像的前置条件见[开发说明](development.md#090-专项验证)。

| 命令 | 结果 |
| --- | --- |
| `npm run test:syntax` | 148 个 JavaScript 文件通过 |
| `npm test` | 350 项通过，无失败或跳过 |
| `npm run test:sessions`、`npm run test:runner` | 51 项、100 项通过 |
| `npm run test:worktrees`、`npm run test:artifacts`、`npm run test:environments` | 4 项、7 项和 40 项通过 |
| `npm run test:managed-docker` | 4 项策略与故障测试以及本机、Runner、到期、回执故障等真实容器检查通过 |
| `npm run test:ssh`、`npm run test:docker`、`npm run test:docker -- --ssh`、`npm run test:ssh-environments` | 通过，分别覆盖已有目标直连和新增管理路径 |
| `npm run test:agents`、`npm run test:session-agents`、`npm run test:dsh` | 真实 CLI、固定回环请求，另有插件离线安装和加载测试 |
| `npm run test:ui`、`npm run test:ui-sessions`、`npm run test:ui-codex` | 通过，覆盖原有工作台、会话、原生交互审批 |
| `npm run test:ui-environments`、`npm run test:ui-managed-docker`、`npm run test:ui-runner-environments`、`npm run test:codex-worktree` | 通过，区分演示、临时 Git、现有镜像、私有节点和真实 Agent |
| `npm run pack:plugin`、`npm run test:release` | 临时副本离线打包。解包的插件和应用分别通过真实后台与固定 Node 编辑程序完成工作树任务，验证 `git apply --check`、验收、回收及再次读取。核对版本、校验和、签名、安装保护、应用启动与退出，未发布 |

`npm run test:environment-scale` 用临时演示库生成 10、100、500、1,000 条已回收环境，逐页校验等价性。1,000 条时完整列表约 754 KB，实时页约 18 KB。一次本机复测中，两者读取、校验和 JSON 序列化的中位时间分别约 106 毫秒和 4 毫秒。该结果是合成记录测量，不包含渲染、远程请求、Git 或 Docker 开销，也不代表 1,000 个活动任务的性能。

## 验证边界

- 真实 CLI 使用 Codex 0.179.0、Claude Code 2.1.282、Pi 0.87.0 和 DSH 0.2.1-rc.3。ZCode 仅核对单次批处理。未发现 Qoder CLI。
- 外层网络隔离下，Codex 单次命令的内层沙箱报告失败，测试覆盖命令失败关联。单次 `exec` 不能代答交互审批，独立工作树用例核实未写入。成功写入的实测来自明确批准的交互会话。
- 真实 SSH 测试使用管道中的私有 OpenSSH 测试端，Runner 服务、监听和监督进程在本机。未验证异地 Linux 节点、真实链路分区、Mac 合盖或整机断电。另有模拟传输用于消息丢失、重复、拒绝与过期。
- 容器中没有安装真实云模型 CLI。未验证外部 API 认证、按域名出站、Linux Rootless 或宿主磁盘耗尽。故障测试未重启用户的 Docker 服务。`bridge` 不能保证网络目的地限制。
- [技术选型与信任边界](environment-design.md)、[环境操作手册](environments.md)和[成果管理](artifacts.md)说明具体支持范围及人工核实条件。
