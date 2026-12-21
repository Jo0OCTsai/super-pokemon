# Super Pokémon 跨 Agent 与远程执行路线图

调研基线为 2026-12-21 的 0.4.0 工作树，含当时尚未提交的改动。下列 0.5.0 至 1.0.0 是建议里程碑，尚未发布。当前操作请看[使用手册](guide.md)，开始开发可用[新会话提示词](superagent-prompts.md)。

**目标**是从一台 Mac 管理多个项目，在用户授权的机器和环境中组合不同 Agent。先保证任务确实交给了正确的目标，断线后能判断现场是否仍被占用，再逐步让 Agent 接力交付。

一个典型场景是用户在 Mac 上确认需求，远程 Linux 上的 Codex 在隔离目录改代码，Pi 在另一容器验证指定版本，Claude 审查变更。用户合盖期间，已交给远端 Runner 的任务继续运行。重新连接后，工作台补齐进度，展示变更、测试证据和待审批事项。仅有本机调度器时，Mac 离线期间的新步骤要等调度器恢复才能派发。

## 现状与证据

| 0.4.0 已具备 | 尚缺的能力 |
| --- | --- |
| [执行器](../src/execution.mjs)支持 Codex、Claude、Pi、DSH、ZCode、Qoder 及自定义 CLI。通用路径一次写完 stdin、收集 stdout，按退出码和 stderr 诊断 | 持续双向通信、工具事件、会话续接。现有 2 MB 累计上限不能直接用于长事件流 |
| [工作区](../src/spaces.mjs)支持本机目录、OpenSSH 远程目录、本机 Docker 已运行容器 | SSH 与 Docker 组合、节点身份、独立环境创建、执行端能力探测 |
| [任务](../src/jobs.mjs)有人工确认、计划快照、事务领取、失败重试与重启中断保护。[调度器](../src/scheduler.mjs)按 kind、target 和重叠路径互斥 | 共享挂载与主机别名识别，失联后保留占用和核实现场 |
| [监控](../src/monitor.mjs)展示负载、排队原因和执行历史。[分工](../src/plans.mjs)保存前置关系，用户逐步确认并手动摘录 | 可恢复的事件流、受控依赖调度、可验证的成果交接 |

**已复现的调度问题**。在临时 SQLite 中为同一目录创建 A、B 两个已批准任务。领取 A 后 B 被挡住。对 A 调用取消，再模拟本地客户端终止并结算，A 变成 cancelled，B 立即可领取。SSH 和 Docker 两类配置都出现了这个行为。它证明调度器没有等待目标侧停止证据，远端进程是否实际存活仍须集成验证。

调研时运行了 jobs、monitor、plans 三组共 21 项测试，全部通过。核对了本机 CLI 帮助和 DSH ACP 包说明。未连接用户的远程主机、启动真实容器或验证真实模型授权。以上是当时的观察，后续以新测试为准。

## 调研结论

| 参考 | 借鉴与取舍 |
| --- | --- |
| [DeepSeek Superagent 执行模型](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/003-execution.md)与[架构](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/007-architecture.md) | 借鉴 Ticket 对应持久会话与目录、结构化报告、持久副作用队列和人工消息优先机制。保留独立 daemon 与本机审批，避免绑定单一宿主或默认赋予操作者全部权限 |
| [OpenAI Symphony 规范附录 A](https://github.com/openai/symphony/blob/main/SPEC.md#appendix-a-ssh-worker-extension-optional) | 中央编排、SSH stdio、主机并发限额、资源不足时等待。先固定用户批准的执行节点，后续再探索授权范围内的主机池 |
| [Docker exec](https://docs.docker.com/reference/cli/docker/container/exec/) 与 [Docker Sandboxes](https://docs.docker.com/sandboxes/) | 进入已有容器、创建临时容器、使用独立 microVM 需要分别声明。共享文件的写入范围仍须单独控制 |
| [ACP 初始化与能力协商](https://agentclientprotocol.com/protocol/v1/initialization) | 主力 Harness 选成熟的原生接口，ACP 扩展覆盖面，保留批处理 CLI。MCP 可继续提供工具，暂不引入跨组织协作协议 |

### Harness 接入顺序

| Harness | 第一阶段 | 需要双向交互时 |
| --- | --- | --- |
| Codex | [exec --json](https://developers.openai.com/codex/noninteractive/) 解析 JSONL | [app-server](https://developers.openai.com/codex/app-server/) 管理 thread、turn、审批 |
| Claude Code | [stream-json](https://code.claude.com/docs/en/headless) 获取消息、工具和结果 | 按安装版本验证双向输入与 SDK 权限回调 |
| Pi | 本机帮助已确认有 --mode json | [RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md) 提供命令与事件 |
| DSH | 保留 headless，验证 acp profile | ACP 会话、取消和权限请求，必要时接原生 SDK |
| Gemini 与其他 ACP 实现 | 在目标端协商协议版本及能力 | 按协商结果开放交互 |
| ZCode、Qoder、自定义程序 | 保留现有批处理契约 | 逐项验证后开放增强功能 |

本机 @deepseek-ai/dsh-acp 0.2.1-rc.3 随包说明支持 session/resume，不支持 session/load 和历史更新重放。断连会触发清理。能恢复会话、能重放事件、能让运行中的进程离线继续是三项独立能力。协议握手成功也不能证明供应商凭据可用。

## 目标架构

工作台、CLI、dsh 插件和飞书继续复用本机 daemon 与 SQLite。授权、调度、记忆和验收归本机，目标端负责管理获准执行的进程。每次分发分别记录以下选择。

| 维度 | 示例 | 责任 |
| --- | --- | --- |
| Harness | Codex、Claude、DSH | 命令与协议、事件解码、交互能力 |
| Node | 本机、开发机 dev-01 | 稳定身份、可用性、额度、信任范围 |
| Transport | 本机进程、SSH、后续 Runner 通道 | 连接与身份校验、输入输出、断连报告 |
| Runtime | 宿主进程、已有容器、临时容器、VM | 隔离策略、目标用户、生命周期 |
| Workspace | 目录、worktree、源码副本 | 目标内路径、物理资源映射、授权资料与交付范围 |

例如选择 dev-01、SSH、已有容器 api-dev、容器内 /workspace、Codex。控制端通过 SSH 在 dev-01 上调用 Docker，Docker 只访问该节点允许的本地引擎，Agent 在容器内启动。路径和 CLI 可用性均在目标环境解释。模型可以推荐组合，授权快照由本机生成并在领取和发送资料前复核。

### 连接与隔离

- **直连**适合低部署成本的个人开发机。保留严格主机密钥验证、批处理模式和禁用转发。建议使用独立低权限账号，专用密钥可通过 [OpenSSH restrict 和强制命令](https://man.openbsd.org/sshd.8) 限定到受控入口。SSH 保护连接，命令权限仍由执行端约束。
- **持久 Runner** 首选 SSH 访问远端常驻服务的私有 Unix Socket，不开放额外公网端口。服务独立于 SSH 会话，持有执行标识、进程、事件缓存和终态。后续可评估出站双向 TLS、私网 SSH 或 [AWS SSM](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager.html)。[SSM 的 SSH 隧道](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-getting-started-enable-ssh-connections.html)无法提供会话内容日志，应用仍需自行审计。
- **容器**由受信任的执行端管理。检查实际容器身份、用户和挂载，避免同名替换。临时环境优先非 root、按需使用 [Rootless Docker](https://docs.docker.com/engine/security/rootless/)，限制能力、权限提升、资源和网络。禁止向 Agent 挂载 Docker Socket、整个 HOME 或 SSH 私钥。[Docker 守护进程权限](https://docs.docker.com/engine/security/)和[可写挂载](https://docs.docker.com/engine/storage/bind-mounts/)都可能影响宿主。
- **资料与凭据**留在各自获准的范围。只发送用户确认的任务和资料，模型凭据由目标端管理。事件按字段白名单、脱敏、大小与保留期限处理，避免存储原始推理、命令参数、完整环境和工具正文。跨机器交接按目标再次校验授权。

## 建议版本路线与验收

| 版本 | 主要交付 | 完成判据 |
| --- | --- | --- |
| **0.5.0** | 拆分执行目标，支持 SSH 进入已有 Docker 容器，保护失联后的目录占用 | 旧工作区可用，四种组合可验证。断线重启后同一资源仍受保护，用户可核实并解除 |
| **0.6.0** | Codex、Claude、Pi 结构化事件，工作台增量展示 | 分片、乱序或异常输出有测试。工具活动可见，最终结果单独提取，普通 CLI 仍可用，敏感信息不进入桌宠 |
| **0.7.0** | 持久 Runner、目标端探测、单节点并发限额、断线续传与取消确认 | 断开再连接仅补缺失事件。重复派发同一执行标识不会重复启动，取消可核实，离线不擅自改派 |
| **0.8.0** | Codex app-server、DSH ACP、Pi RPC、Claude 双向交互与持久会话 | 能向支持的会话追加指令和处理审批。重连核实会话、目标与权限，过期审批失效，不支持的操作明确禁用 |
| **0.9.0** | 托管临时容器、独立工作副本、权限策略、产物保留与清理 | 并行工作互不覆盖。异常退出后可回收资源，未验收成果仍可找回。更强 VM 隔离按需另行验证 |
| **1.0.0** | 授权范围内的依赖调度、多 Agent 接力、失败恢复、人工验收 | 实现一次跨机器开发、测试、审查流程。上游失败阻塞依赖，重试不重复外部操作，交付可追溯到实际版本 |

### 0.5.0 开发边界

1. **兼容映射**。原 local 映射为本机宿主，ssh 为远端宿主，docker 为本机已有容器。新增远端已有容器。保留原工作区 ID、笔记、授权、历史与 CLI 用法。原 target 同时承担两种含义，新组合应分别存储 SSH 目标和容器标识。旧快照不能安全解释时退回待确认。
2. **资源互斥**。保留同目标父子路径互斥。为已知共享挂载、SSH 别名提供显式共享资源标识。例子是本机 /code/api 与容器 /workspace 映射同一资源，两个入口不能并发写入。映射不完整时可保守锁定整个已登记资源。向用户说明未登记的别名无法保证自动识别。
3. **执行与连接分开记录**。取消请求只代表意图。已经可能启动的远端或容器任务，在断连、超时、取消或后台重启后缺乏停止证据时进入待核实，持久保留资源占用。确认尚未派发的失败不产生遗留锁。正常完成、目标确认已停止或用户核实现场后解除，记录依据。失联不自动重放，解除操作不宣称已回滚文件。
4. **调度与界面一致**。让领取、监控、重试、工作区编辑和恢复使用同一占用规则。待核实只保护相关资源，避免永久耗尽本机工作进程名额。工作台和 CLI 展示目标、阻塞者、风险提示和显式核实入口。仅本机授权用户可解除，禁止外部事件自动解锁。
5. **迁移与验证**。检查 SQLite v2 的 single_writer 部分索引、仅查询 running 的路径和旧客户端兼容性。必要时升级库版本，防止旧调度器绕过新锁。测试迁移、重复启动、并发领取、目标变化及取消与完成竞态。另见[开发验证说明](development.md)。

本阶段沿用一次性 CLI 与已有容器。远程常驻服务、自动建容器和会话协议留给各自里程碑。

### 后续协议与成果交接

- 按实际目标探测 streaming、toolEvents、interactive、approvals、sessionResume、cancellation 等能力。分别建模逻辑任务、执行尝试和 Harness 会话。每次尝试分配唯一 runId，事件按 runId 与递增 seq 去重，断线后查询目标端状态并从已确认序号补发。
- 事件区分启动、消息摘要、工具开始与结束、审批请求、阻塞、完成及错误。网络超时只更新连接状态。Runner 先持久化执行标识再启动，遇到不确定结果先核实。副作用按业务键去重，只有可安全重试的操作才退避重试。
- 分工交接记录基线 commit、产出 commit 或 patch、文件清单、测试命令与结果、风险和待确认项。下游先确认拿到对应版本，避免在另一份旧代码上测试。跨目标只传获授权的产物，不复制私有会话或整个知识库。合并、推送和发布单独遵循用户授权。
