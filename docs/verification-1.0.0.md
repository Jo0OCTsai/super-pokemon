# 1.0.0 本地验收记录

## 结论与验证条件

本机端到端验证覆盖从目标、计划、授权到收集成果、交接、受控测试、独立审查和用户验收。测试在隔离的 macOS Apple Silicon 环境进行，使用 Node.js 24.21.0、Git 2.55、Docker Desktop 本机引擎 29.8.0、已有 Alpine 镜像与 BusyBox 1.37.0。测试仓库、数据库、HOME、节点账户目录、SSH 密钥及 CLI 配置均为临时资源。原项目未作为破坏性测试目标。

**验证范围有明确边界。** 本机实际安装的 CLI 和协议驱动与受控回环模型联调。模型回复、任务指令和工具调用由测试服务确定，不代表真实模型的规划、编码或评审能力。SSH 使用真实 OpenSSH 客户端和管道内的私有测试端，运行独立 Runner 进程与真实 Docker。没有连接用户的远程服务器、真实模型账号或生产系统。

## 七类验收

| 场景 | 实际验证 | 复现入口 |
|---|---|---|
| 本机开发、测试和审查 | Codex 在空目录生成三步候选。审核并指定交互方式后，Codex App Server 等待原生文件审批，写入随机标记。验收累计差异，另一工作树用 `node --test` 比对事先登记的摘要。第三份工作树里 Claude Code 的 Read 取回相同标记。两条原生会话、不同物理副本和同一成果树。接受报告后原未跟踪文件仍在 | `test:mission-agents` |
| 并行候选 | 同一超级任务内 Codex、Claude Code 同时等待原生审批，修改同一提交的同名文件。四个独立工作树，两个候选的 `node --test` 退出码分别为 0 和 1。按各自代码树展示证据、实现耗时和最近一次已报用量。人工选择通过的方案，保留一份并回收另一份 | `test:mission-compare-agents`、`test:parallel-worktrees`、`test:workflows`、`test:ui-missions` |
| 跨节点交接 | 本机 Codex → 私有 OpenSSH Runner → 无网托管 Alpine 容器验证 SHA-256 → 本机 Claude Code 读同一文件与接收测试证据。核对接收回执、实际容器、报告摘要、运行记录、退出码 0 和两处未提交内容，分项回收。另用可控程序传送包含 310,000 字节随机二进制的 400,006 字节补丁，逐字节比对 | `test:mission-live-mixed`、`test:mission-mixed` |
| 失败与返工 | 真实断言先退出 1，阻止审查。按有限返工授权在原 Codex 会话再次发起文件审批，验收新成果后重新交付，另一副本退出 0。Claude Code 审查通过。保留两份差异和五次尝试。另验证重启、权限变化、重复问题停止、超时与次数上限 | `test:mission-rework-agents`、`test:workflow-recovery` |
| 断线与崩溃 | 强制结束控制端或监听进程。覆盖创建和发布回执丢失、分块中断、派发未知、收集失败、事务回滚、暂停取消及撤销后到期。限制临时库页数，接收端应用后控制端遇到真实 `SQLITE_FULL`，解除限制并重启，原回执补登一次，禁止二次应用的断言通过，`quick_check` 正常 | `test:runner`、`test:ssh-handoffs`、`test:workflow-recovery` |
| 权限与版本 | 非法图、隐藏字段、重复键、过期审批、越权目标、策略撤销、基线不符、交接及容器替换、报告伪造或预先存在、冲突、同名路径与用户脏文件。旧分工与控制库 v7、Runner v3 迁移及混用备份拒绝 | `test:missions`、`test:handoffs`、`test:managed-docker` 与全量测试 |
| 长流程 | 限流调度、等待审批、积累历史、长图、连续更新和待处理项。实际工作台验证历史分页、大差异和小窗口。耗时采样见下 | `test:mission-scale`、`test:ui-environments`、`test:ui-missions` |

### 如何解读跨节点证据

私有节点专项包含本机到 Runner、Runner 回本机、两个 Runner 经控制端中转，以及核对选段与指定报告。交接前后检查相同的文件摘要和基线。接收端保留唯一批次，控制端逐项登记回执。丢失发布回执时先查原结果。撤销或清理失败时不会重投。完整场景使用的镜像 ID 为 `sha256:294b683cb724975bec92580e1e685676bd4b50bda910ddb8c51d4cabeaec77e6`。重新运行会生成新的随机内容、批次和摘要。

实测覆盖节点级执行与协议，没有跨两台物理机器或公网实测。一次真实 CLI 混合路径的代码树为 `cd123a403dec60c8617999c38f6ebef78573bd84`，补丁摘要为 `ea9d9b9e7ff1f9bd1a3474a3f80fec40b310106fd08844ef569aabc0f0c0196a`，接收批次为 `8bef758efce385751c3f10ee3885d39eda61933df59c53c140700744d57fbccd`，验证附件摘要为 `44a5d1e4e855fc8e2f1e59780d9a0324ce53ecd4b8583ce78bba4e87c3b18180`，停止依据为 `runner_exit`。这是单次记录，临时现场已经回收。

第一轮组合回归中，混合 Docker 场景有一次等待本机审查超过脚本原有的 20 秒窗口。未确定根因。单独复测通过。调整测试以先观察审查步骤终态，等待上限覆盖单个 Git 操作的超时，并检查交付队列和重试数。连续三次复跑和后续完整组均通过。保留这一记录用于追查间歇性延迟。

并发回归中，私有 SSH 的分块中断和丢回执场景有一次在接收阶段被阻止。仅开发 Job 已执行，未启动测试或审查。单项连续三次通过，原记录不足以确定根因。另用真实 SQLite 锁稳定复现了同一条笼统报错，修正为等待原副本、保留原尝试。新增测试在释放锁后故意返回与请求不匹配的发布回执，确认系统停在待核实，人工核对后只查询原交付，最终仅发布和执行各一次。普通通道与私有 SSH 均通过。

安全重试专项分别在发送前模拟连接失败、登记后丢失派发回执。前者有明确 `not_sent` 依据并已授权，退避后用新尝试。后者追踪原运行。两种情况下节点各只启动一次。另在临时库置换测试证据关联的成果 ID，审查副本保持基线，未交付输入或启动审查。

在最终验收专项里，曾复现异常参数被解释为开启另一项自动策略，以及生成报告后删除回执仍可验收。修正后，重试与返工混入错误类型的请求没有产生授权。删除回执、替换代码树或用另一份附带有效摘要的实测输出及审查记录覆盖原记录，都无法确认旧报告。另一次只修订计划说明的测试沿用三次成功尝试，旧报告失效，用户确认新报告后仍只有三个 Job 和两份回执。

## Harness 与环境

| Harness | 本机实测 | 需要另行验证 |
|---|---|---|
| Codex 0.179.0 | 单次结构化活动、App Server 审批、写入、原生续聊、中断、Runner 与本次超级任务 | 外层网络隔离中一次 shell 读取返回 71，识别为失败。MCP 读取和批准后的文件写入另行验证成功 |
| Claude Code 2.1.282 | 结构化活动、双向协议、审批、续聊、中断、Read、并行工作树及超级任务审查 | 回环生成的审查结论不能证明真实模型发现缺陷的能力 |
| Pi 0.87.0 | 单次、RPC 会话、追加、文件操作、中断与 Runner 协议 | 演示的 Pi 测试是模拟数据。真实测试采用预授权的固定程序 |
| dsh 0.2.1-rc.3 | 结构化活动、ACP 会话、权限、文件操作、中断和独立插件命令 | 外部 dsh 只能提议和在有限授权下查状态 |
| ZCode | 批处理、规划与路由等回环回复 | 无通用原生会话承诺 |
| 固定程序或协议夹具 | Node 测试、BusyBox、受控 stdin 和 ACP，覆盖成功、失败、拒绝、超时与缺失历史 | Qoder、其他自定义 CLI 与每一个特定模型和容器组合均需单独核实 |

## 工作台截图

均由本机 AppKit 和 WKWebView 操作取得。前两行是隔离演示，演示标签保留在图中。最后一行的候选对比使用正式工作流路径、临时 Git、实测程序与可控实现夹具，另建一份 8 层、64 步的人工计划测试跨层定位。最小窗口从空白草稿创建纯人工步骤，经独立计划确认、启动和人工决定到待最终验收。数据库核对没有启动任何 Job、会话或环境。

- [新建前](screens/mission-empty.png) · [模板](screens/mission-templates.png) · [编辑步骤](screens/mission-editor.png) · [长名称](screens/mission-long.png) · [待处理中心](screens/mission-inbox.png) · [审批](screens/mission-approval.png) · [版本](screens/mission-versions.png) · [历史](screens/mission-history.png) · [并行依赖](screens/mission-parallel.png)
- [累计差异](screens/mission-diff.png) · [交接](screens/mission-handoff.png) · [断线](screens/mission-offline.png) · [失败](screens/mission-failed.png) · [最小窗口](screens/mission-small.png) · [返工](screens/mission-rework.png) · [指定附件](screens/mission-attachment.png) · [审查](screens/mission-review.png) · [报告](screens/mission-report.png) · [资源](screens/mission-resources.png) · [回收](screens/mission-cleanup.png) · [回收后核对登记](screens/mission-ledger.png)
- [多任务列表](screens/mission-list.png) · [目标提议](screens/mission-request.png) · [不同方案分别实测](screens/mission-compare.png) · [选择后的报告](screens/mission-compare-report.png) · [复杂依赖](screens/mission-graph.png) · [最小窗口第 64 步](screens/mission-graph-small.png) · [手工编排](screens/mission-manual.png) · [历史翻页](screens/mission-archive.png) · [大型文件清单](screens/mission-files.png)

另从相关入口实测了 [Codex 原生文件审批](screens/mission-native-approval.png)和[托管 Docker 的分项回收](screens/mission-docker-history.png)。前者是实际 App Server 与回环模型在临时 Git 工作树内的交互，后者在本机已安装的离线镜像中运行固定测试程序。两张图分别记录审批中和容器与副本已回收、专用 HOME 仍保留时的状态。

历史列表用 118 个归档任务和 2 个当前任务，恰好两页，每页 60 个。测试从最早任务返回原页并检查末页没有下一页。独立的 Git 成果页在最小窗口中打开 218 个文件的第二页，检查最后一项的实际差异，再回到第一页。另一次端到端交接使用 417 个文本文件和一个 3 MiB 随机二进制文件，按 200、200、18 读取文件清单，接收端对照原始摘要并实测。

## 回归记录

`npm test` 是全量 Node 测试的计数口径，专项套件与它重叠。全量 411 项通过，无失败、取消或跳过。专项与集成复跑用来验证路径，数量不累加。

| 执行入口 | 结果 |
|---|---|
| `test:syntax`、`test:missions`、`test:workflows`、`test:handoffs`、`test:workflow-recovery` | 通过 |
| `test:sessions`、`test:runner`、`test:environments`、`test:worktrees`、`test:artifacts` | 通过 |
| `test:agents`、`test:session-agents`、`test:parallel-worktrees`、`test:dsh` | 通过，协议与上述限制分开看 |
| `test:runner-copy-agents`、`test:runner-worktree-agents` | 通过。Pi、dsh 使用独立源码副本，Codex、Claude Code 使用 Git 工作树。均经私有 OpenSSH 完成两轮交互、归档、授权导出与回收 |
| `test:ssh`、`test:ssh-environments`、`test:docker`、`test:managed-docker`、`test:environments-mixed` | 通过 |
| `test:docker-references`、`test:docker-sessions` | 本机与 Runner 均通过。前者用合成凭据核对隔离、回显脱敏和持久记录，容器使用 bridge 且脚本未请求外部服务。后者从已有 Alpine 派生临时无标签镜像，真实容器运行固定协议夹具，拒绝文件扩权、确认一次检查、重启续聊并保留两轮差异。临时镜像已清理，原镜像 ID 不变 |
| `test:superagent` | 通过，包含 14 项切换到私有 OpenSSH 的交接专项及五段集成流程 |
| `test:ui-codex`、`test:codex-worktree` | 通过。单次执行不能响应交互审批时核实未写入。原生交互经审批后写入，复用上下文并核对成果 |
| `test:ui`、`test:ui-sessions`、`test:ui-environments`、`test:ui-runner-environments`、`test:ui-managed-docker`、`test:ui-missions` | 通过，部分会话操作由多个入口覆盖 |

托管 Docker 工作台复测时，容器已移除，回收对话框关闭，但环境详情尚在重新加载，旧脚本提前点击了下一项。现在逐项等待容器移除状态、回收控件及可重新打开的成果，再继续回收副本与专用 HOME。离线容器实际执行至分项回收连续三次通过。归档中的报告在回收后仍可读取。

`test:mission-scale` 一次本机样本包含 1,032 个目标、每份长图 64 步、32 个等待目标、101,384 条事件。数据库约 17.6 MB。1,500 次空闲调度没有写入。空闲调度 P95 为 0.006 ms，任务详情 P95 为 1.989 ms，后台快照 P95 为 6.116 ms。这是合成历史上的进程内样本，不能推断长时间运行后的内存或 GUI 帧率。

另运行 `test:mission-soak` 十分钟。在同样规模下，两个 SQLite 连接分别读状态和详情，完成 2,902 次调度检查、39 次定期核对与 581 次联合读取。32 个待办保持不变，数据库零写入。调度检查 P95 为 0.313 ms，后台快照加另一连接读详情的合计 P95 为 30.276 ms。每分钟强制 GC 后采样，首尾样本的已用堆之差约 +252 KiB，RSS 约 −13 MiB。该检查仅覆盖这一段审批等待，不能据此保证全天无增长。

## 构建、安装与发布边界

`npm run build`、`npm run pack:plugin`、`npm run test:desktop` 和 `npm run test:release` 在隔离配置下实际通过。检查应用、ZIP、插件 tgz、校验和、图标、版本、离线安装和卸载，分别用两个解包来源完成三步 CLI 示例及回收。ZIP 显式标记中文文件名的 UTF-8 编码，校验无 AppleDouble 附带文件，解压后执行两个中文启动脚本。验证精简 PATH、独立演示、双窗口、重复启动唯一 daemon、发出退出请求及不修改登录项。终端与桌面插件均在临时配置运行。

当前交付适合本机 Apple Silicon 验收和受控试用。只做 ad hoc 签名。没有 Developer ID 签名、公证、第二台干净 Mac 或跨物理机测试，也没有真实付费模型与生产账号验证。暂不建议直接公开分发。正式分发前还应在拟支持的系统和节点上核实安装、权限、网络中断、升级恢复与真实验证器的隔离边界。

[复现方式与依赖](development.md) · [升级注意事项](upgrade-1.0.0.md) · [试用流程](missions.md)
