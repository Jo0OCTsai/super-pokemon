# 把核实过的成果交给下一个步骤

**先认定版本，再允许使用。** 在工作台打开超级任务，点开发步骤核对「累计差异」与文件清单。验收锁定这一个归档。目标步骤就绪后创建独立副本，你可以逐项核对来源、接收方、用途及内容，再决定是否允许读取、传输和作为输入。同机交接也要确认。

![交接双方、文件及权限](screens/mission-handoff.png)

## 跨项目先选段

M5 新生成的跨项目摘要和多来源汇总摘要默认等待选段。展开本机候选，核对来源和接收步骤，在空白编辑框中只保留必要事实与定位信息，再保存选段。人工决定使用原来记录的选择。已有的同项目普通任务交接仍限原项目。

![核对接收方、用途与选文](screens/m5-excerpt.png)

阅读、传输、作为输入分别授权。修改选段会清除之前的同意。内容一旦送达工具，撤回不能抹去已发生的读取或调用。比较工具可接触接收项目的副本，选择接收方时要核对该项目权限。详见[订单接口示例](../examples/m5-collaboration.md)。

## 选对输入

`dependsOn` 表示等待。`inputs` 才会发送内容。例中 `review` 直接依赖 `develop` 和 `checks`，收到已验收代码、一次受控测试的执行事实和一份明确指定的文本报告。

```json
{
  "dependsOn": ["develop", "checks"],
  "inputs": [
    { "from": "develop", "type": "patch" },
    { "from": "checks", "type": "evidence" },
    { "from": "checks", "type": "report", "report": "reports/tests.json" }
  ]
}
```

| 类型 | 允许的来源及接收方式 |
|---|---|
| `patch` | 已验收且完整的开发、集成或引用成果。使用有实际变更的 `cumulative` 视图，在相同基线的全新副本应用 |
| `summary` | 上游公开最终答复的候选摘录或人工决定。可改成你选定的摘要，最多 2,000 字，编辑会撤销旧授权 |
| `evidence` | 受控测试的运行标识、程序、版本树、退出与停止依据、输出节选和报告摘要。证据可以说明失败 |
| `report` | 测试的 `reports` 预先声明的一个附件，1 至 8,000 字节、有效 UTF-8 纯文本，排除疑似凭据、回车和控制字符等。先授权读取，核对实际文本，再决定是否传输 |
| `review` | 已校验的结构化审查结论及发现。人工判断仍有必要 |

测试只接收代码输入。其他机器步骤通过带来源标记的提示取得文本，不在工作目录创建说明文件。目标端仍接收并核实文本的实际字节。请把上游的说明、代码、工具输出都当作不可信数据。即使摘要已经脱敏，也要检查商业秘密和个人信息。下游 Harness 可能把授权输入发送给你为它配置的模型服务。

一批至多 12 项，合计最多 32 MiB，每个文本输入最多 8,000 字符且不超过 32,000 字节。交付前还会把说明、验收标准和所有输入组合成实际提示进行核对。交互会话上限 12,000 字符，单次任务 32,000 字符，包含 JSON 转义和来源说明。组合后超长会阻止本批传输，目标不应用补丁。过大的证据请拆分任务或另行人工查阅。交接不附带整个会话、隐藏推理、本机资料库、个人记忆、凭据或整个上游工作目录。多轮会话的 `turn`、`index`、`committed` 仍可用于核查，只有累计视图固定了从初始基线到此次交付的最终文件。

## CLI 核对

```sh
spm handoffs MISSION
spm handoff show HANDOFF
spm handoff approve HANDOFF --grant read,transfer,input --confirm HANDOFF_CONFIRM
spm handoff show HANDOFF
```

每次决定都用刚刚读到的 `confirm`。内容、授权或目标变更后须重读。可以分次决定。单独授权 `read` 不会把输入交给对方。以下是可选操作，使用相应类型的 ID。

```sh
spm handoff select SUMMARY_ID '只共享这一段已确认的字段定义' --confirm SUMMARY_CONFIRM
spm handoff read REPORT_ID --confirm REPORT_CONFIRM
spm handoff show REPORT_ID
spm handoff approve REPORT_ID --grant transfer,input --confirm NEW_REPORT_CONFIRM
spm handoff revoke HANDOFF --confirm CURRENT_CONFIRM
```

查看 `scope.source` 和 `scope.target` 的步骤、尝试、Agent、工作区、节点实例、仓库、环境、物理身份、基线及快照。补丁还应核对 `artifact`、`accepted`、`tree`、`manifest`、`bytes` 和 `sha256`。到 `received` 后比对 `receipt` 和 `mission report` 里对应的输入与验证记录。交接不是代码合入操作。运行开始后通过暂停、取消及原生中断处理，不能收回已发送的内容。

![单独读取并核实指定的报告](screens/mission-attachment.png)

## 同机与跨节点的核实过程

1. 保存计划时冻结双方各自的仓库身份、提交或筛选后快照。即使路径和分支名称相同，也要比较实际提交和快照。不同机器可以有不同的克隆。只有各自身份不变，代码基线与快照都相同时才能交付。源码副本的排除项也会影响判断。
2. 控制端把本次交接绑定到任务、计划修订、上游和下游尝试、产物、用途和目标物理身份。副本必须空闲、全新、没有历史执行和成果。控制端在传输、持久化回执和实际派发时重查授权。没有输入的普通新步骤也要确认初始副本。
3. 接收端登记唯一批次。先 `query` 检查原回执或每项暂存偏移与前缀 SHA-256。按顺序发送至多 120 KiB 的块。每块核对索引、偏移、长度和摘要。相同块可重送，不同字节不能替换。整项大小及摘要都要吻合。Runner 间经控制端中转，控制端能看到明文。来源可能重新读取归档，接收端可从已核对偏移续传。
4. 接收端的私有 Git 对象库使用临时索引做适用性检查，重建文件清单、补丁及目标树。先核实每份补丁，再按 `inputs` 的顺序在同一新副本里集成互不重叠的文件。拒绝链接、类型变化、同一路径多次改动、文件与目录冲突、清单不符等情况。受控测试指定的报告路径不得在输入中已存在。
5. 持久化应用意图，复核原文件，写入后重新读取真实文件，确认结果再登记回执。文件系统没有跨文件原子事务。进程中途退出时，只对精确匹配的接收现场补登回执。部分写入、身份变化或无法证明完成时保留现场，阻止下游启动。
6. 如果审查同时需要测试证据或报告，计划中对应的测试要直接接收同一个代码来源。交付前再次核实测试用过的成果 ID、补丁 SHA-256 和输入树，防止其他版本的通过记录被误用。
7. 目标端回执包括批次、环境、物理身份、基线、目标树、快照、现场状态和验证用途。控制端逐项关联交接 ID 与字节摘要。Runner 还要同步节点台账，实际运行指纹绑定输入。程序启动前核实接收副本。撤销、过期、替换和未核实回执均不能用来放行新工作。

## 配置一个只允许在副本里验证的 Runner

先按 [Runner 指南](runner.md) 在自己授权的机器上初始化并核对节点。需要 **1.0.0 的交接 v4 能力**。旧节点没有此能力时会在预览拒绝计划。不会降级为通用 SSH 写文件。下面的地址、版本和目录均为例子。

1. 参考 [Runner 策略](../examples/runner-handoff.json)，保留初始化时实际生成的 `node` 和 `instance`，换成实际目录、用户可用的程序与版本。保留策略文件的私有权限。把示例 `node` 设为 `quality` 时，后续工作区参数也要使用 `quality`。
2. 在控制端的 `config.json` 合并下面的条目，保留原配置。Runner 与控制端应登记同名、同参数的固定程序。下例使用静态参数调用 Node 的测试运行器。**只有你信任测试内容时才运行**。测试文件本身是代码。Worktree 隔离文件变更，不能替代主机权限隔离。对未审查项目优先采用受限容器、无凭据和非特权账户。
3. 明确绑定 SSH 别名、实例、Agent、模式和工作区。`direct: false` 限制执行只能在副本内，直接目标的 `runner probe` 可能被拒绝，请查 `env capabilities` 与计划预览。

```json
{
  "agents": {
    "verify": { "bin": "node", "args": ["--test", "login.test.mjs"], "versionFlag": "--version" }
  },
  "verifications": [
    { "agent": "verify", "workspace": "lab-api", "node": "quality", "copy": "worktree" }
  ]
}
```

```sh
spm space add lab-api /srv/api --ssh dev-01 --runner quality \
  --runner-id "$RUNNER_ID" --agent verify --agent-version 24.21.0 --mode work --output auto
spm env capabilities --space lab-api
spm env preview --space lab-api --agent verify --copy worktree
```

从[完整计划](../examples/workflow.json)开始。把 `lab-api` 加入 `scope.spaces`，把 `quality` 加入 `scope.nodes`，将 `checks.workspace` 改为 `lab-api`。两端项目应有同一提交和快照。在 Runner 侧 `transfer` 允许按范围读取或传输，`receive` 允许接收且必须同时有 `transfer`，`verify` 仅允许登记的非交互验证程序。各项均需原计划和当前策略同时有效。`cleanup` 与 `discard` 分开核准，允许传输不会放开清理。

若改用[托管 Docker](environments.md)，还需把节点规则、两侧模板和验证绑定同时改为允许的 `docker` 副本与同一模板 ID。核实实际镜像 ID、用户、报告白名单和资源上限，验证模板不能附带模型凭据。模板和程序必须在本地配置，工作流只能引用。可在测试机用 `npm run test:mission-live-mixed` 检查私有 OpenSSH 与本机现有 Alpine 镜像的完整链路。

## 被阻止时如何操作

- **接收副本正被占用**。系统保留原批次，稍后查询，不扣减步骤的尝试次数。如果协议答复不完整或未绑定到对应请求，系统会暂停该步骤，等待你核实原交接。关闭连接无法证明远端是否已经应用。
- **冲突或基线不一致**。打开每份累计差异。可暂停、改为只接收一份代码并另附经确认的说明，交由集成步骤在新副本处理。已有手工集成成果时，在新修订中用 `artifact` 步骤引用明确验收的 ID，再让测试和审查直接依赖它。不要在原项目上强行应用。
- **断线、撤销或取消**。先恢复同一节点。系统在有权限时回收未发布的暂存块。撤销节点能力、丢失连接等会让清理也受阻。查操作记录，恢复原身份后按[故障恢复手册](upgrade-1.0.0.md)核实原批次。已应用的副本按独立环境回收流程处理。
- **返工或改版**。受影响的步骤、交接和证据保留历史并标为过期。新尝试须取得新授权。任务结束前正在使用的副本及成果受保护。任务结束后由用户按[成果说明](artifacts.md)决定保留、导出和回收。
