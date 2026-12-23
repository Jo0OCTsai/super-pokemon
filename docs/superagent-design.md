# 1.0.0 编排设计与技术调研

这版要回答一个容易被“任务成功”掩盖的问题。开发者改过一份文件，测试者究竟跑了哪一份，谁准许传输，断线时谁还能证实它已经交付？

决定采用一个本机协调者。SQLite 持有意图、决定、进度和可核实的结果，既有 daemon 驱动，Runner 负责节点现场。计划 Agent 只提出候选图。调度器按批准版本推进，遇到需要判断的地方停下来。保持 Node.js 24、ES Modules 和无额外编排服务的安装方式。

## 从上游实现学到了什么

| 参考 | 读到的机制 | 本项目的决定 |
|---|---|---|
| DeepSeek Superagent [领域模型](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/001-domain.md)、[执行层](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/003-execution.md)、[Assignment 实现](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/src/core/assignments.ts) | Trigger 触发评估，委托与 Ticket 保留工作目的，Assignment 与 Executor Session 分开。工作槽、后台完成唤醒及需要用户关注的报告各有职责。 | 外部消息只生成待确认提议。一个目标可有多个计划版本。每个步骤对应多次可追溯尝试。占用交给既有执行队列，审核等待释放计算名额。事件唤醒后用确定性条件判断是否就绪。 |
| DeepSeek [架构](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/007-architecture.md)和 [Effects 源码](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/src/app/effects.ts) | 在事务里登记按键去重的操作，提交后处理。延后与失败分开计数，重试有退避。 | 建立 `effect_queue`。副本创建、交接、入队和撤回暂存各有稳定键。任务发送、会话指令、审批、成果收集及清理继续使用原有登记。断线先查现场。 |
| OpenAI Symphony [规范第 8 节与附录 A](https://github.com/openai/symphony/blob/main/SPEC.md)及 [Orchestrator 源码](https://github.com/openai/symphony/blob/main/elixir/lib/symphony_elixir/orchestrator.ex) | 中央调度先协调活动工作，再按 claim、全局和主机容量分派。工作区管理与 Agent Runner 分工，规范讨论 SSH worker 和重试。 | 本地单写调度，执行入口重验。用原 scheduler 的进程与资源限制、Runner 原子准入和独立副本约束。同一目标可跨节点，节点缺席不放弃原占用。重启恢复以 SQLite 和节点回执为准。 |
| LangGraph [持久化](https://docs.langchain.com/oss/javascript/langgraph/persistence)与[中断](https://docs.langchain.com/oss/javascript/langgraph/interrupts) | 图状态有检查点，人工恢复时需要考虑节点重新进入的副作用。 | 每次决定记录版本、步骤代次与授权范围。恢复原尝试前查意图和结果，禁止重复创建。 |
| Temporal [重试策略](https://docs.temporal.io/encyclopedia/retry-policies)与[超时](https://docs.temporal.io/develop/typescript/workflows/timeouts) | 失败类别、限制、退避和时间范围需要显式建模。 | 区分排队、已发送、未知、可安全重试和返工。总预算涵盖人工等待。停止证明优先于时间推断。 |
| OpenAI Agents SDK [交接过滤](https://openai.github.io/openai-agents-js/guides/handoffs/)与[人工审批](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/) | 交接可携带历史，输入过滤和人工决定要有明确边界。 | 采用输入白名单。摘要、测试事实、审查、附件、补丁独立授权。原生请求仍由实际工具调用发起，不能通过批准计划绕过。 |
| Microsoft [Agent Framework 工作流](https://learn.microsoft.com/en-us/agent-framework/concepts/workflows/)与[检查点](https://learn.microsoft.com/en-us/agent-framework/workflows/checkpoints)、CrewAI [Flows](https://docs.crewai.com/en/concepts/flows) | 多路分发、汇聚、状态保存与分支恢复可以分开实现。 | 每个直接依赖显式列出，分支只认人工选项。返工创建新尝试并使受影响的消费者失效，图中禁止环。 |
| [Cospan 仓库](https://github.com/keli-wen/cospan)、OpenHands [Workspace](https://docs.openhands.dev/sdk/arch/workspace) | 跨编码工具的异步委派、执行位置抽象可独立于模型对话。 | 复用本机、托管 Docker、SSH Runner 的 Harness 适配，外部入口只在许可范围内显示状态。每次实际工作绑定物理副本。 |
| [Git apply 手册](https://git-scm.com/docs/git-apply) | 可以仅对指定索引检查和应用二进制补丁。 | 先用接收方私有对象库和临时索引计算结果，再检查路径、清单和结果树。原项目不参与应用。 |

这些参考用于设计评估。依赖仍由 [package.json](../package.json) 和锁定的本机工具决定。没有拉起 Temporal、队列服务、云工作区或额外模型进程来维持工作流。


## 数据与执行的归属

| 记录 | 主键或关联 | 事实与更新边界 |
|---|---|---|
| `mission_proposals`、`mission_plans` | 外部事件 ID 或旧 planner ID | 收件箱确认与规划上下文分开。生成的候选图没有执行权。 |
| `missions` | 目标 UUID，另有唯一创建键与创建内容摘要 | 标题、原始目标、验收条件、许可范围、模式、预算、当前版本、状态代次、时限、报告、报告摘要与验收时间。旧目标保留在版本内。 |
| `workflow_revisions` | 目标和版本号 | 规范化计划、目标、实际副本预览、程序与权限指纹。摘要绑定目标和版本。触发器禁止原地更新。 |
| `workflow_steps`、`workflow_dependencies` | 目标、版本、步骤 ID 和依赖 ID | 游标保存当前尝试、授权暂停点、分支决定、沿用来源、修正指令与代次。条件从对应版本读取。 |
| `step_attempts` | 尝试 UUID，另有单步序号唯一约束 | 关联唯一 Job、Run、可选 Session 与 Turn、环境、输入摘要和 Artifact。重试和返工保留原行，失效时间单独记录。 |
| `authorization_records`、`mission_events` | 决定序号与事件序号 | 计划、单步、自动策略、人工选项、读、传、用、返工、验收分开记。原生工具审批和成果验收留在原表。桌宠仅收固定场景。 |
| `effect_queue` | 尝试加操作类型 | 等待时间、领取、次数、失败原因、终态。后台唯一锁持有者负责取出，数据库事务不能跨越网络请求。 |
| `handoffs`、`handoff_receipts` | 交接 UUID | 上下游尝试、节点、实例、环境与实际副本、基线、选段或附件、字节数、摘要、授权与接收结果。接收节点另存环境操作记录。 |
| `verification_records`、`review_records`、`rework_records` | 验证或评审尝试 UUID | 分开存储执行事实、模型判断和用户或策略作出的修正决定。原始文件仍按环境归档策略保管。 |

完整表定义在 [mission-schema.mjs](../src/mission-schema.mjs)。原有 Job、原生请求、环境操作与节点双库仍分别拥有执行证据，不通过反解析展示文字构造成功状态。普通分工没有 `mission_plans` 关系，继续人工确认。

## 为什么恢复不会直接重做

1. 调度事务写入尝试，预分配副本 UUID，登记 `prepare`。崩溃后按原创建键找副本。已登记的远端先同步，未知的本机现场走原有恢复。
2. 发布输入前逐项核对上下游和许可。接收者先登记批次。掉线后用同一批次查已收字节和摘要。已经有回执时重验实际文件。写到一半时只能核实或保留现场。
3. 本机事务把 `enqueue` 与 Job 或 Session/Turn 的关联一并提交。执行前仍经过原 job_dispatch、目标指纹、授权、资源和连接检查。Runner 仅承认与原执行身份一致的登记。
4. 原生请求与清理沿用持久命令和环境操作记录。收集后，记录程序观察值、归档 ID 和停止依据。交付报告引用这些记录并冻结摘要。最后再单独验收。
5. 重新连接、后台恢复、通知重发都可能发生多次。系统依靠稳定键、条件更新、节点核对和可见的待核实状态收敛。没有跨机器的绝对 exactly-once 保证。

## 有意保留的约束

- 本机数据库对本机用户可读。摘要用于发现错配，不能抵抗已控制账号或两端数据库的攻击者。SSH 主机密钥、独立 POSIX 账号与节点策略仍是信任前提。
- 副本提供输入可复现性。工作树共享 Git 对象，源码副本和本机进程无法单独提供安全沙箱。对不可信项目优先使用受限、无凭据、断网的容器或隔离账号。
- 原生对话有自身上下文。仅当原生进程允许恢复、工作副本仍对应原验收版本且轮次连续时，才允许本机交互返工继续原会话。否则新建尝试并单独授权输入。
- 费用和 Token 统计在各 Harness 上语义不同。保留实际报告的最近用量，不合算为可靠总量。没有可强制执行的计费器时，硬上限阻止启动。
- 本地值守负责协调。关闭工作台窗口仍能运行。退出后台期间不能产生新的本机调度，已经提交到节点的工作可能继续。

相关操作见[超级任务](missions.md)、[工作流规范](workflows.md)、[交接协议](handoffs.md)、[升级与恢复](upgrade-1.0.0.md)和[验证记录](verification-1.0.0.md)。

