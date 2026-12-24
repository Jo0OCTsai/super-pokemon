# Super Pokémon 跨 Agent 与远程执行路线图

2026-12-22 更新至 1.0.0 本地验收版。已实现跨环境保护、单次执行监控、[显式连接的 Remote Runner](runner.md)、[多轮原生会话](sessions.md)、[本机审批](approvals.md)、[独立执行环境](environments.md)、[成果验收](artifacts.md)和[跨步骤自主协作](missions.md)。详见[编排设计](superagent-design.md)与[实测结果](verification-1.0.0.md)。当前操作请看[使用手册](guide.md)，开始开发可用[新会话提示词](superagent-prompts.md)。

2026-12-24 的 M4 本地体验版已把首次接入、项目发现和按任务选择 Harness 连接起来。普通项目使用[独立的工具策略](m4-design.md)，多个执行者共用项目资料，远端执行、独立环境和已批准工作流保持原授权。现状见[M4 验收](verification-m4.md)和[首次上手与多项目协作路线图](onboarding-roadmap.md)。

**目标**是从一台 Mac 管理多个项目，在用户授权的机器和环境中组合不同 Agent。先保证任务确实交给了正确的目标，断线后能判断现场是否仍被占用，再逐步让 Agent 接力交付。

一个典型场景是用户在 Mac 上确认需求，Codex 在独立工作树改代码，Runner 在托管容器执行固定验证程序，Claude Code 审查同一版本。用户合盖期间，已交给远端 Runner 的任务继续运行。重新连接后，工作台补齐进度，展示变更、测试证据和待审批事项。仅有本机调度器时，Mac 离线期间的新步骤要等调度器恢复才能派发。

## 现状与证据

| 1.0.0 本地实现 | 边界与后续工作 |
| --- | --- |
| [适配器](../src/harness.mjs)与[解析器](../src/protocol.mjs)对四类 CLI 消费结构化事件，其他程序走文本模式。规划、路由和气泡仍走独立分析调用 | 交互适配器需按实际安装版本复验 |
| [会话驱动](../src/session-driver.mjs)共用队列和执行标识。Codex、DSH、Pi、Claude 支持原生续聊，工作台与 CLI 共用请求与回执 | 通用 ACP 的实现差异仍需逐个验证。工具授权仅覆盖协议真实开放的请求 |
| [目标与传输](../src/transport.mjs)支持本机、SSH 和两者上已存在的容器。放行前检查配置、物理目录、容器身份与授权 | 跨 SSH 直连的生命周期托管仍需切换到受信 Runner |
| [环境与副本](../src/environment-provider.mjs)支持本机和 Runner v3，按授权创建并核实工作树、独立文件或固定镜像的 Docker | 强隔离、任意依赖准备、域名级出站策略和 VM 另行评估 |
| [成果档案](../src/artifact-store.mjs)按基线保存多视图清单、补丁、附件与验收证据，远端读取需授权 | 跨仓库语义冲突和未登记的二进制附件仍需人工处理 |
| [工作流引擎](../src/workflow-engine.mjs)按已批准的不可变计划协调多个尝试、依赖和证据 | 单机协调，控制端离线期间不能发起新步骤 |
| [交接](../src/handoffs.mjs)将已验收补丁、选段、受控实测、指定报告和审查结论交给新副本 | v4 Runner 经控制机中转，不自动解决同文件冲突 |
| [调度器](../src/scheduler.mjs)保护父子目录、显式共享资源和未核实任务。派发、停止依据、人工核实均有记录 | 未知别名和共享挂载仍需用户登记，无法取得停止证据时需要人工核实 |
| [执行活动](../src/activity.mjs)按本机 runId 与 seq 记录，工作台和 CLI 可增量查看、翻页和定位问题 | 活动仅是观察依据，可靠测试仍需受控程序 |
| [节点服务](../src/runner-service.mjs)与[本机同步](../src/runner-sync.mjs)使用固定实例、受限策略、执行登记、节点并发、断线补发、取消回执和进程组证据 | 节点灾难恢复需人工核实，自动迁移与多控制机接力未实现 |

早期版本中，取消 SSH 或 Docker 客户端可能过早释放目录。0.5.0 起，没有停止证据时继续保护资源。0.6.0 的回归刻意让模拟 Agent 给出完整答案并伪造成功事件，让客户端返回零却不发目标退出回报。相关任务仍等待，独立任务仍可领取，结果和记忆不采纳。真实隔离容器中也观察到了取消客户端后进程仍存活。

测试使用临时数据库、回环响应的本机 CLI、私有 OpenSSH 管道和本机已有 Alpine 镜像，容器中的 JSONL 来自受控夹具。未连接用户远程机器或付费模型。具体版本、试验限制和复现方法见[能力矩阵](development.md#harness-能力矩阵)。

0.9.0 增加了临时 Git 仓库、私有 OpenSSH、真实 Docker Desktop、受控回环模型与原生 WKWebView 的交叉验证。已覆盖同名文件并行修改、工作树与容器中断、节点原地收集、分块读取、会话复用和回收前复核。详见[技术选择](environment-design.md)与[测试分层](development.md#090-专项验证)。本版没有自动把 A 的修改变为 B 的输入，用户必须另行确认交付版本。

## 调研结论

| 参考 | 借鉴与取舍 |
| --- | --- |
| [DeepSeek Superagent 执行模型](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/003-execution.md)与[架构](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/007-architecture.md) | 借鉴 Ticket 对应持久会话与目录、结构化报告、持久副作用队列和人工消息优先机制。保留独立 daemon 与本机审批，避免绑定单一宿主或默认赋予操作者全部权限 |
| [OpenAI Symphony 规范附录 A](https://github.com/openai/symphony/blob/main/SPEC.md#appendix-a-ssh-worker-extension-optional) | 中央编排、SSH stdio、主机并发限额、资源不足时等待。先固定用户批准的执行节点，后续再探索授权范围内的主机池 |
| [Docker exec](https://docs.docker.com/reference/cli/docker/container/exec/) 与 [Docker Sandboxes](https://docs.docker.com/sandboxes/) | 进入已有容器、创建临时容器、使用独立 microVM 需要分别声明。共享文件的写入范围仍须单独控制 |
| [ACP 初始化与能力协商](https://agentclientprotocol.com/protocol/v1/initialization) | 主力 Harness 选成熟的原生接口，ACP 扩展覆盖面，保留批处理 CLI。MCP 可继续提供工具，暂不引入跨组织协作协议 |

### Harness 接入顺序

| Harness | 单次执行 | 1.0.0 交互路径 |
| --- | --- | --- |
| Codex | [exec --json](https://developers.openai.com/codex/noninteractive/) 解析 JSONL | [app-server](https://developers.openai.com/codex/app-server/) 管理 thread、turn、审批 |
| Claude Code | [stream-json](https://code.claude.com/docs/en/headless) 获取消息、工具和结果 | 已实测 2.1.282 双向输入与 stdio 权限回调，新输入排下一轮 |
| Pi | [JSON 模式](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/json.md)处理消息、工具、重试与最终结算 | [RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md) 提供命令与事件 |
| DSH | [headless --json](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.md)处理步骤、工具、结束原因与答案 | ACP 会话、取消和权限请求，按握手选择恢复方式 |
| Gemini 与其他 ACP 实现 | 由用户核实并配置自定义程序 | 本机可显式声明 ACP v1，按能力协商。未实测 Gemini |
| ZCode、Qoder、自定义程序 | 保留现有批处理契约 | 逐项验证后开放增强功能 |

本机 @deepseek-ai/dsh-acp 0.2.1-rc.3 随包说明支持 session/resume，不支持 session/load 和历史更新重放。断连会触发清理。能恢复会话、能重放事件、能让运行中的进程离线继续是三项独立能力。协议握手成功也不能证明供应商凭据可用。

## 目标架构

工作台、CLI、dsh 插件和飞书继续复用本机 daemon 与 SQLite。授权、调度、记忆和验收归本机，目标端负责管理获准执行的进程。每次分发分别记录以下选择。

| 维度 | 示例 | 责任 |
| --- | --- | --- |
| Harness | Codex、Claude、DSH | 命令与协议、事件解码、交互能力 |
| Node | 本机、开发机 dev-01 | 稳定身份、可用性、额度、信任范围 |
| Transport | 本机进程、SSH 直连、经 SSH 的 Runner 私有桥 | 连接与身份校验、输入输出、断连报告 |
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
| **0.5.0 已实现** | 拆分执行目标，支持 SSH 进入已有 Docker 容器，保护失联后的目录占用 | 旧工作区可用，四种组合可验证。断线重启后同一资源仍受保护，用户可核实并解除 |
| **0.6.0 已实现** | Codex、Claude、Pi、DSH 的单次执行事件，增量工作台与 CLI | 分片、乱序或异常输出有测试。工具活动可见，最终结果单独提取，普通 CLI 仍可用，敏感信息不进入桌宠 |
| **0.7.0 已实现** | 持久 Runner、目标端探测、单节点并发限额、断线续传与取消确认 | 断开再连接仅补缺失事件。重复派发同一执行标识不会重复启动，取消可核实，离线不擅自改派 |
| **0.8.0 已实现** | Codex app-server、DSH ACP、Pi RPC、Claude 双向交互与持久会话 | 能向支持的会话追加指令和处理审批。重连核实会话、目标与权限，过期审批失效，不支持的操作明确禁用 |
| **0.9.0 已实现** | 托管临时容器、独立工作副本、权限策略、产物保留与清理 | 并行工作互不覆盖。异常退出后可回收资源，未验收成果仍可找回。更强 VM 隔离按需另行验证 |
| **1.0.0 已实现并本地验证** | 授权范围内的依赖调度、多 Agent 接力、失败恢复、人工验收 | 实现一次跨机器开发、测试、审查流程。上游失败阻塞依赖，重试不重复外部操作，交付可追溯到实际版本 |

### 0.5.0 以来的回归约束

1. **兼容映射**。原 local 映射为本机宿主，ssh 为远端宿主，docker 为本机已有容器。新增远端已有容器。保留原工作区 ID、笔记、授权、历史与 CLI 用法。原 target 同时承担两种含义，新组合应分别存储 SSH 目标和容器标识。旧快照不能安全解释时退回待确认。
2. **资源互斥**。保留同目标父子路径互斥。为已知共享挂载、SSH 别名提供显式共享资源标识。例子是本机 /code/api 与容器 /workspace 映射同一资源，两个入口不能并发写入。映射不完整时可保守锁定整个已登记资源。向用户说明未登记的别名无法保证自动识别。
3. **执行与连接分开记录**。取消请求只代表意图。已经可能启动的远端或容器任务，在断连、超时、取消或后台重启后缺乏停止证据时进入待核实，持久保留资源占用。确认尚未派发的失败不产生遗留锁。正常完成、目标确认已停止或用户核实现场后解除，记录依据。失联不自动重放，解除操作不宣称已回滚文件。
4. **调度与界面一致**。让领取、监控、重试、工作区编辑和恢复使用同一占用规则。待核实只保护相关资源，避免永久耗尽本机工作进程名额。工作台和 CLI 展示目标、阻塞者、风险提示和显式核实入口。仅本机授权用户可解除，禁止外部事件自动解锁。
5. **迁移与验证**。SQLite v8 仍以 single_writer 和 copy_writer 分别保护 running 与 unverified 的直接任务与独立副本。迁移须与旧 daemon 互斥，防止旧调度器绕过新锁。测试迁移、重复启动、并发领取、目标变化及取消与完成竞态。另见[开发验证说明](development.md)。

### 0.7.0 Remote Runner 的衔接

以下五项已纳入回归。操作见[部署和恢复](runner.md)，两端事务见[架构设计](architecture.md#remote-runner-的两端事务)，实测范围见[开发验证](development.md#remote-runner-验证)。服务监督单次执行，不能恢复 Agent 的原生交互会话。

1. **选择连接和目标**。保留现有直连模式。用户显式选择 Runner 后，先通过私有 SSH 通道核对节点、实例、协议版本、CLI 能力与工作目录。能力不符或节点不可用时暂停该项，不换节点、不降低权限、不重新派发。
2. **一次派发**。用本机 `runId` 与不可变的授权、目标和输入指纹共同识别请求。Runner 持久登记后才可启动。相同请求重发只返回已有状态，键相同而内容不符时拒绝。明确区分未收到、已登记、已启动、已停止和状态未知，考虑登记后启动前及启动后回执前崩溃。
3. **续传观察**。本机 `seq` 是经过合并和限量保留的展示序号。另设 Runner 端序号与持久确认游标。按节点身份、`runId`、远端序号去重，落盘后推进连续确认位置。恢复时先查询已有执行，再补齐缺口。超过保留窗口应标注缺口，禁止补造或重跑。
4. **停止证据**。传输断开、Agent 宣布完成、取消请求和目标进程组停止是独立事实。Runner 需独立记录退出状态、回收结果与取消回执。无法核对节点身份、重启后的现场或停止结果时保留共享占用。支持用户查看证据后明确核实。
5. **验证**。用私有测试端覆盖回执丢失、断线、重连、重复帧、乱序、游标过期、Runner 与本机先后重启。逐项验证只启动一次、无重复通知和记忆、资源保护有效、独立工作可推进。本版还对控制消息未送达、已送达但丢失回执和审批过期进行故障注入。

### 0.8.0 交互回归约束

1. 将原生会话和单次执行、节点启动批次分开建模。恢复前核对实例、会话、权限、工作区及目标能力，保留现有直连和单次执行路径。
2. 为每次交互审批保存请求范围、失效条件和用户决策。断连后先查是否已送达，过期或目标变化时拒绝。工具活动不能自动批准请求。
3. 跨页展示原生会话消息时保留独立序号及白名单。会话结束、连接结束与目标进程组停止继续分别判断。无可靠证据时不解除占用。

### 0.9.0 环境回归约束

- 先把明确选择的隔离环境登记为带生命周期的资源，记录创建者、基线、挂载、实际目录、容器完整 ID 和使用它的轮次。保留原有直连、已有容器和 Runner 的显式选择。
- 将回收资格与可靠停止依据、审批撤回、待交付成果和人工验收关联。遇到断线、待核实、未归档补丁时保留资源，支持列出现场和手动处置。
- 独立 Git 工作树需要核对真实 Git 目录、共享引用、基线和未提交内容。先验证同仓两份副本互不覆盖，再考虑并发。不要让隔离环境的创建隐含授权网络、密钥或跨机器传输。

### 1.0.0 的协议与成果交接

1. 按[工作流](workflows.md)版本冻结目标快照，计划获准后才创建新副本。旧分工仍由用户逐项确认。授权必须能绑定到本次尝试和变更内容。
2. 同机和 Runner 使用统一的[交接](handoffs.md)范围。累计补丁、可编辑选段、受控验证证据、指定附件和审查意见分别授权。记录来源与接收身份、字节、基线、实际树及回执。未核实的发布不能让执行开始。
3. 开发与测试各自保留不可变成果。上游返工后，受影响尝试过期。新版本重新交接、实测和审查。用户最终验收后另行管理资源，产品不自动提交或发布。

### 后续评估

优先在获得独立授权的真实机器上做长时间中断、跨版本升级及用户试用。对不同 Harness 的实际模型规划质量、可核对用量和误判率分别测量。继续评估更强的宿主隔离、容量管理、Developer ID 签名及公证。未验证能力不视作已交付承诺。
