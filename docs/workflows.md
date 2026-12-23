# 可审核工作流与状态机

[三步工作流](../examples/workflow.json)可直接用 `spm workflow validate examples/workflow.json` 检查。[纯目标](../examples/mission.json)用于生成候选。文件的规范是随版本发布的 [workflows.mjs](../src/workflows.mjs)。结构检查不调用模型，不连接远端，也不授予执行权。注册与校验实际运行条件见[目标核查](../src/workflow-targets.mjs)。

## 从草稿到计划

有三种建图方式。

- **智能建议**。`spm mission new "核对接口行为" --space api --agent codex,claude,verify --criteria "实际回归通过"`，再用 `spm mission plan ID --agent codex`。需要运行后台和适用的本机规划器。回复须是单一 JSON 对象。查 `mission show` 的 `proposal` 与 `planning`。生成失败保留目标和既有版本，可改用手动编排。
- **模板**。在工作台勾选项目、参与者、程序与副本。终端可用下面的命令生成新文件，读完后再用 `spm mission new` 导入。配置示例见[控制端](../examples/mission-config.json)。
- **手动**。在步骤编辑器增删、排序、选择多个前置、输入类型、条件、Agent、方法与预算，或直接维护 JSON 文件。保存前再次核实修改后的依赖。排序决定同轮遍历顺序，依赖决定是否允许推进。

```sh
spm workflow templates
spm workflow template feature examples/mission.json > feature-draft.json
spm workflow validate feature-draft.json
spm mission new feature-draft.json
spm mission show MISSION
spm workflow save MISSION --generation 0
```

请选择未使用过的输出文件名。模板生成只返回 JSON。`workflow save MISSION [FILE] --generation N` 不带文件时采用当前建议，带文件时使用你提交的完整目标与计划。生成的内容仍要核对授权范围。`workflow show MISSION --revision N` 查看当时的规范与实际基线。工作台「版本和记录」可打开历史。

| 模板名 | 默认图 | 关键限制 |
|---|---|---|
| `feature` | 设计 → 开发 → 受控测试 → 独立审查 | 设计摘要要确认，测试和审查分别接收同一成果 |
| `bug` | 分析 → 原版复现 → 修复 → 复测 → 审查 | 需已知可复现用例。原版预期退出 1，复测预期 0。只根据退出 1 不能证明复现的是指定缺陷 |
| `compare` | 同一提交的两至三个开发分支，各自验证 → 用户决定 | 失败证据也参加对比。可以均不采用，不合并，不给后续步骤放行 |
| `review` | 引用已验收成果 → 并行审查 → 人工核实 | 使用 `--artifact ARTIFACT`，来源也须在范围内。同文件、同位置的意见并列显示 |
| `research` | 每个项目分别只读分析 → 汇总选段 | 需至少两个工作区。只传你逐条确认的摘要，汇总步骤可访问其自身获准的工作区 |

## 文件字段与边界

文件为 UTF-8 单一 JSON 对象，最多 256 KiB，最大嵌套深度 16。禁止未知字段、空值、重复 JSON 键（含转义后重复）、不合规文本或疑似凭据。规范化的工作流最多 240 KiB。ID 使用小写英文字母开头，至多 40 个小写字母、数字、`_`、`-`，不接受 `personal` 或原型属性名。节点名按 Runner 的名称规则核对。

| 字段 | 要求 |
|---|---|
| `goal`、`title`、`context` | 目标必填，最多 4000 字。标题可省略，最多 120 字。背景最多 3000 字 |
| `acceptance` | 1–12 条不重复标准，每条最多 360 字。步骤也有自己的标准。文字由用户核对，不作为可执行表达式 |
| `scope.spaces`、`agents`、`nodes`、`copies`、`templates` | 1–12 个工作区、1–24 个 Agent 或固定验证程序、1–12 个节点。节点默认 `local`。副本从 `worktree`、`copy`、`docker` 中选，默认工作树。Docker 需声明模板 ID |
| `mode` | `step`、`plan`（默认）、`auto`。自动重试和自动返工还要在批准时分别选择 |
| `limits` | 可省略，见下表。控制端与节点的更低上限仍然生效 |
| `workflow` | `title`、`summary`、`steps`。一个目标可以先不带工作流创建。导入完整执行计划和 `workflow validate` 需要此对象 |

| 预算 | 默认 | 允许范围与行为 |
|---|---:|---|
| `steps` | 16 | 1–64，包含人工节点 |
| `parallel` | 2 | 1–8。实际并发同时受全局配置、节点许可、目录和容器互斥限制 |
| `attempts` | 3 | 1–10，按版本和步骤计，含第一次。依赖等待不消耗尝试 |
| `reworks` | 1 | 0–4，按目标累计，改版不会清零 |
| `seconds` | 7200 | 1–2592000 秒，从首次启动至截止，含暂停和审批。修订不会重置起算时间 |
| `timeout` | 1200 或更短的总时限 | 1–86400 秒且不超过总时限。步骤可进一步缩短，执行时还取全局上限 |
| `tokens`、`costCents` | 未设 | 正整数，各至多 10 亿。目前缺少可靠强制计量，设置任一硬上限都会阻止启动，不能静默超支 |

### 步骤

所有步骤都需要唯一 `id`、`title`、`kind`、`prompt`、`acceptance` 和 `dependsOn`。起点写 `[]`，多个前置可写 `["design","edges"]`。图允许反序列出。拒绝自依赖、循环、重复或不存在的前置、越界输入，以及无法与源步骤匹配的输出类型。

- `analysis`、`summary`、`review` 使用分析模式。审查必须接收一份已验收补丁。只读步骤的归档发生非预期变化会阻止采用结论。自定义只读适配器需用户在本机确认 `workflowReadOnly: true`，实际隔离仍需程序或系统保障。
- `implementation`、`integration` 在工作副本中产出代码，必须有完整累计补丁并由人验收。只有集成步骤可收多份补丁。输入按清单顺序检查。
- `test` 只能使用预先绑定的固定验证程序。可无输入测试基线，或接收一份补丁。`expect` 默认 0。用户可显式指定 1 表示问题复现。`matched` 记录是否符合预期，`passed` 只在预期与实际均为 0 且证据齐全时为真。
- `artifact` 用 `artifact` 字段引用明确的已验收成果 ID。无需新进程，来源仍受许可约束。规划模型不能主动指定这一类输入。
- `approval` 用 `choices` 给出 1–12 个选项，默认「确认」。通过 `spm mission decide ID STEP --choice 选项 --confirm STEP_CONFIRM` 作出人工决定。分支字段例如 `"when":{"step":"pick","choice":"方案甲"}`，要求 `pick` 也是直接依赖。不能用模型文本作为脚本或条件。


机器步骤还需要 `agent`、`workspace`。可选 `copy`（默认范围中第一个）、`template`（仅托管 Docker）、`base`（HEAD 或完整 Git 提交 ID）、`timeout`、`interactive`、`reports`、`inputs`。自定义程序固定在可信配置里，文件不能携带可执行表达式、工具开关、命令、任意目标路径、密钥或变量。`prompt` 是给 Agent 的不可信文本，仍需人工核对。验证程序只接收固定验证标识，不执行步骤文字。

**输入**每步最多 12 项。每项从一个直接依赖取得一种明确输出。同一来源与类型不能重复。`report` 另填上游测试步骤 `reports` 中的一个相对路径。一个来源可同时交接 `evidence` 与 `report`。示例见[交接说明](handoffs.md)。

```json
{
  "dependsOn": ["develop", "checks"],
  "inputs": [
    {"from": "develop", "type": "patch"},
    {"from": "checks", "type": "evidence"},
    {"from": "checks", "type": "report", "report": "reports/tests.json"}
  ]
}
```

上例是审查步骤字段摘录。`checks` 还需在本次受控程序中生成指定附件。审查收到的实测证据和报告必须来自验证这份代码的测试步骤。系统先核对计划中的来源，再核实实际成果 ID、补丁摘要和树。要比较多个版本，请使用汇总步骤或方案对比模板。单独的 `dependsOn` 只表达等待关系，不自动复制文件、原始对话或输出。

**特殊策略**由用户选取。`rework` 指向传入代码的开发或集成步骤。`observe: true` 只允许在受限的对比或并列审查结构中记录不通过结果，且下游必须是单个无后继的人工决定。测试观察要求对应的方案选择。对比选择字段 `compare` 列出 2–8 个同一提交上的独立开发步骤 ID，每份都要有自己的观察测试，`choices` 必须按顺序列出这些 ID 和「均不采用」。建议直接使用模板。

模型草稿使用更小的子集。不能指定已有成果、附件路径、显式基线、原生交互、非零退出预期、对比观察或策略授权。模型可建议需要返工时返回哪个开发步骤，决定仍由授权规则作出。规划模型只看到已过滤的工作区名片、绑定名称与任务规范。

## 执行状态与版本规则

| 目标状态 | 谁能推进 |
|---|---|
| `draft`、`planning` | 编辑或请求建议，规划成功只写草稿。取消或迟到的建议不能触发执行 |
| `awaiting_review` | 核对版本、实际预览与指纹，确认计划并可分别确认一组步骤 |
| `approved` | 本机用户启动。仅批准不会启动 |
| `running` | 后台协调依赖、输入与执行，等待人工的分支不会挡住其他就绪分支 |
| `paused` | 主动暂停、时间预算耗尽或记录异常。不会继续新派发，已提交工作仍需跟踪 |
| `cancelling`、`cancelled` | 请求停止后保留现场，证据足够才结束。保留已有成果 |
| `awaiting_acceptance`、`completed` | 核对交付报告后确认实际摘要、步骤、当前尝试与验收状态 |
| `archived` | 归档已验收或已取消的目标，保留历史和环境登记 |

步骤从 `waiting_dependencies` 开始。依赖按图检查，命中其他分支时记 `skipped`。显式输入来自跳过分支、条件来源跳过或全部前置均跳过时，本步也跳过。可用分支的无输入汇聚仍然可以完成。失败、阻塞和状态未知不会解除前置依赖。

机器步骤获授权后按 `preparing → waiting_handoff → delivering → queued → running → verifying` 推进。没有交接时也会验证新副本。等待执行授权为 `waiting_approval`。人工决定和代码验收分别是 `awaiting_decision`、`awaiting_artifact`。通过记 `succeeded`，已知失败记 `failed`，权限、环境等阻塞记 `blocked`，状态未知记 `unverified`。目标未必整体失败，直接查看相应步骤的失败原因与历史。操作队列另有 `pending / waiting / running / done / failed / cancelled / unknown` 及原因和下次到期时间。

修订前暂停，等待已运行或需核实的操作结束。新计划生成新版本并令原版本后续授权失效。目标、背景、标准、步骤或实际目标指纹改变时，变更步骤及其传递下游重新评估。已经完成、证据完整、与变化无关的步骤可沿用。改动排序不会单独触发重跑。旧尝试保留，已过期记录不能满足新验收。返工按新尝试处理，不引入反向边。

「版本和记录」展示每版计划的新增、删除、顺序或内容变化和受影响的下游。历史查询可用 `spm mission show MISSION --revision N`，其中 `viewedRevision` 指当前查看的版本，`revision` 是目标最新版本。历史快照的计划及步骤 `confirm` 留空。`spm mission log MISSION --view events` 按游标翻页，同样支持 `versions`、`attempts`、`grants`、`handoffs` 和 `operations`。参见[终端用法](missions.md#查看长流程和历史)。

## 重试、诊断和返工

- 首次启动后，等待人工确认、暂停及撤销后续授权仍消耗总时长。领取时将单步时限、全局时限和剩余预算取最小值，按 Runner 协议以整数秒登记。控制端到期请求停止仍在运行的任务。网络断开、进程清理和取回回执可能超出这一时刻，不能承诺远端在墙钟截止时间已停止。实际停止前不释放原占用。
- 领取环境和交接操作时，暂时错误最多自动补偿 4 次，间隔按 1、2、4、8 秒增长，限制在创建后的 120 秒内，重试前仍检查任务时限和授权。资源等待不计为失败。连接不确定时先按原键核实。遇到部分写入或身份不一致保留现场。
- 受限自主模式中必须明确勾选 `--auto-retry`。只有可靠记录为未送达、有暂时错误依据且未超限的任务可自动新建尝试。已发送任务、超时或未知执行不靠猜测重发。
- 自动返工另需 `--auto-rework`。受控测试有可靠的退出码 1、预期 0、没有缺报告或明显环境异常、输出含断言失败特征，或审查有具体阻塞项且没有未决疑问，才可能自动提出并执行修正。断言文本是归因提示，无法证明根因。重复问题、其他分支冲突、缺少有效新变更或预算不足需要人工检查。
- 修正输入只包含固定诊断和用户明确写入的补充要求。需要仍可用的原会话时先核对原副本、历史和最新轮次。新副本必须单独确认原补丁。修正后的成果、交接、实测与审查都需重新核实。不要把“复现”“未通过但已收集”当作测试通过。
- `mission show` 返回最近 128 个尝试和 64 个事件。`mission attempt UUID` 按精确 ID 查看记录，`mission report` 可核实历史与本轮的区别。实际运行历史还可从任务详情和对应的原生会话查看。`missions --before CURSOR --limit 60` 用列表中的 `cursor` 翻页。

[工作台和 CLI 例子](missions.md) · [交接与冲突](handoffs.md) · [升级和故障恢复](upgrade-1.0.0.md)

