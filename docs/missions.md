# 超级任务使用手册

**适合需要交接的工作。** 当你想让 Codex 修改代码、由另一台机器执行测试，再让 Claude Code 核对这一版结果时，创建一个超级任务。只有一次提问可用工作台「新建任务」。需要持续对话可用「交互会话」。旧版「智能分工」保留原有逐项确认方式。

也能从[工作概览](progress-guide.md)勾选待办，或用「组织任务」准备接口核对、按项目整理或后续开发。确认范围、工具、测试程序后可以逐步编辑。只预览不建副本。已有只读比较结论时，点「安排后续开发」并重新指定要改的项目。前次回答只在本机供核对。参阅[三项目示例](../examples/m5-collaboration.md)。

- [先用隔离演示走一遍](#先用隔离演示走一遍)
- [在实际项目中开始](#在实际项目中开始)
- [用 CLI 完成三步示例](#用-cli-完成三步示例)
- [方案对比与多项目协作](#方案对比与多项目协作)
- [暂停、返工和验收](#暂停返工和验收)

## 先用隔离演示走一遍

打开发布包里的「启动演示.command」，或在源码目录用 Node.js 24 执行 `npm run demo`。演示使用临时数据库、模拟 Agent、模拟副本与模拟远端。没有真实模型费用，不会接入你的 Docker 或 SSH。下图来自实际 macOS 工作台，案例数据为隔离演示。

1. 打开「超级任务 → 新建超级任务」。保留默认目标“为待办事项应用增加批量归档，保留尚未完成的任务”。选溪流 API、Codex、Claude、Pi、dsh，允许演示机器。保留 Git Worktree 和带 `node24` 的托管 Docker。
2. 点「智能生成」。草稿中 Claude 梳理规则、dsh 核对边界，两路汇合到 Codex。Pi 的演示验证和 Claude 的审查都引用开发成果。点「编辑建议」可调整 Agent、节点、步骤、依赖、交接输入。演示规划器围绕这一个案例编排，任意自然语言目标请使用已配置模型的正式工作台。
3. 点「核实并保存版本」。查看工作区、基线、每个步骤允许的改动、模板、输入、预算和并发。点「审核计划」，核对勾选的执行项后批准，再单独点「启动」。步骤可在任务详情或「审批中心」处理。

![并行分析与任务进度](screens/mission-parallel.png)

4. 在开发步骤分别打开两条摘要。可缩短选段，更新后旧授权失效。核实读取、传输、下游使用三项决定。打开 Codex 成果查看差异，第一版只判断 `selected.has(todo.id)`，遗漏 `todo.done`。在演示里验收这份版本，继续观察验证器如何抓住问题。
5. 打开「验证三种选择状态」的累计补丁。来源和接收副本不同，验收版本、清单、大小、基线和摘要可逐一核对。确认后点「模拟断线」。系统保留这次执行，点「恢复连接」后仍跟随它。若想缩短等待，可点「加速演示」。开始开发前还可选择「改为一次通过」。

![指定补丁与接收副本的分项授权](screens/mission-handoff.png)

6. 测试发现未完成的待办 #2 被错误归档。点「查看并确认返工」，可补充“同时检查选中状态和完成状态”。新副本需要重新确认输入。检查补上 `&& todo.done` 的新版本，重新验收、交付和测试。
7. 把复测过的补丁和实测证据交给只读审查。可选练习是在保存计划前，给审查步骤的 `checks` 依赖额外选取 `reports/tests.json`。这时需先授权读取到本机，看到正文后再决定是否传输和使用。附件自报的计数只供参考。

![最小窗口中的失败原因和返工建议](screens/mission-small.png)

8. 打开「交付报告」。应看到一次返工、三项演示用例通过和审查结论。展开 Markdown 核对第一次失败仍存在。点击最终验收后，去「环境与成果」分别处理保留、归档或回收。右键桌宠退出演示及后台后，临时库随之清理。

![交付报告里保留版本和返工记录](screens/mission-report.png)

## 在实际项目中开始

第一次先用专门准备的示例仓库，确认 [1.0.0 升级和恢复](upgrade-1.0.0.md)。实际智能规划和 Agent 工作会使用你已配置的账号与工具，可能产生成本。测试运行项目代码，可信度取决于你核实的验证器、环境及测试内容。

| 选择 | 适合情况 | 还会停在哪里 |
|---|---|---|
| 逐步确认 | 新工具、敏感项目 | 每个机器步骤就绪时等执行确认，另等必要的交接、审批和验收 |
| 计划授权，默认 | 范围清楚、步骤可以预先核对 | 只推进明确勾选的步骤。遗漏执行授权、跨副本输入、原生工具请求、人工选择与验收都会停止相关分支 |
| 受限自主 | 已验证过的流程 | 可另开安全重试和有限返工。遇到新权限、归因不明、重复问题、身份变化、预算不足仍需人工处理 |

任务可以同时覆盖几个已登记项目。节点来自工作区绑定。在节点上执行协作步骤需使用带交接能力的 Runner。原有直连 SSH 和现有容器目标继续支持普通任务。副本可以是 Git Worktree、独立源码副本或预先配置的托管 Docker。工作树从提交创建，脏文件不会悄悄并入。源码副本依照选定快照和排除规则复制文件，保存前请核实所含内容。

规划可以选择「智能生成」「手动编排」或「套用模板」。智能生成会把目标、验收、范围、预算、工作区名片与验证程序绑定名交给你指定的本机规划器。它不会获得原生会话历史或自动注入的笔记。保存计划会访问所选目标进行预检。通过审核后仍需单独启动。

智能规划的工作区名片包括项目名称、简介、关键词、执行节点别名、工作模式和可用 Agent。固定验证程序还要符合工作区、节点和副本授权。规划器收到的是这些授权信息，不会收到工作区绝对路径、程序参数或 SSH 登录配置。用户在任务正文或名片中填写的内容仍可能传给规划器，发送前请自行核实。

**确认权限要看对象。** 计划授权限定哪份版本，步骤执行限定用谁、在哪个副本做什么，交接只覆盖指定输入。原生工具请求、成果验收和目标最终验收各自独立。接受一份代码也不会授权合并、提交、推送或发布。

在步骤详情和「审核计划」里核对运行方式。单次执行无法在工作台中途回答工具请求，遇到需要审批的操作可能直接失败。需要审批或希望在返工时继续原会话，请在保存前编辑步骤，勾选「使用原生交互会话」，或在示例里的 `develop` 和 `review` 步骤分别加上 `"interactive": true`。只选支持该协议和模式的 Agent。测试步骤只能调用已绑定的固定验证程序。

## 用 CLI 完成三步示例

这里以已登记或准备登记的、**专门用于实验**的 Git 项目为例。提交中有一行 `login.js`，内容为 `export const enabled = false`。不使用生产代码。示例不提供凭据。检查 Codex 和 Claude Code 在本机可用，实际运行它们可能产生模型费用。想离线复现可以在源码目录用 `node --test test/mission-examples.test.mjs`，它在临时 HOME、数据库和仓库中用固定进程夹具替代两个模型，测试程序和 Git 都是真实的。

本节的 `spm` 可替换为 `node bin/super-pokemon.mjs`。发布包可使用 `node "./super-pokemon.app/Contents/Resources/bin/super-pokemon.mjs"`。CLI 和后台共用同一用户、`SUPER_POKEMON_HOME`、Agent 配置目录与可执行文件。所有大写占位符请用上一步 JSON 中的实际值替换。执行命令时逐次核对内容和指纹，不要串联成自动批准脚本。

**准备。** 在控制端数据目录的 `config.json` 合入 [mission-config.json](../examples/mission-config.json) 中的 `agents.verify` 和 `verifications` 条目，保留已有设置。这里只允许 `node --test login.test.mjs` 在 `api` 本机工作树执行。用自己的示例路径替换下方路径。已有 `api` 时先查 `spm space list`，避免登记重复项目。保持后台运行，也可另开终端用 `spm start --headless`。

```sh
spm --version
spm doctor
spm space add api /absolute/path/to/isolated-example --agent codex --mode work
spm open
spm workflow validate examples/workflow.json
spm mission new examples/workflow.json --key login-example-1
spm missions
spm mission show MISSION
```

**保存与审批。** `validate` 只查结构。`new` 相同创建键配相同内容返回原记录。新建后 `generation` 为 0，修改过时用最新值。保存会核实基线、工作区、程序与副本。批准用 `mission show` 顶层 `confirm`，与步骤和交接的确认值不同。

```sh
spm workflow save MISSION --generation 0
spm workflow show MISSION --revision 1
spm mission show MISSION
spm mission approve MISSION --confirm PLAN_CONFIRM --execute develop,checks,review
spm mission start MISSION
spm mission show MISSION
```

若省略 `--execute`，就绪的步骤停在 `waiting_approval`。按 `steps[]` 中对应步骤的 `confirm` 执行 `spm mission execute MISSION develop --confirm STEP_CONFIRM`。逐步确认模式要求逐步操作。新权限请求要到审批中心单独处理。

**检查与交接。** 等 `develop` 到 `awaiting_artifact`。用 `steps[].current.artifact` 找本次成果。核对累计差异和清单。验收只确认这个版本可用。等 `checks` 到 `waiting_handoff` 后核对具体的交接记录。`HANDOFF_CONFIRM` 是 `handoff show` 的 `confirm`。

```sh
spm artifact show ARTIFACT
spm artifact diff ARTIFACT
spm artifact accept ARTIFACT
spm handoffs MISSION
spm handoff show HANDOFF
spm handoff approve HANDOFF --grant read,transfer,input --confirm HANDOFF_CONFIRM
spm mission show MISSION
```

测试成功后，审查会产生新的补丁交接和证据交接。分别重复 `handoff show` 和 `handoff approve`。可分次授权，部分授权后应重新读取最新指纹。测试的 `evidence.tree` 应与开发成果 `code.tree` 和审查接收回执 `tree` 相同。遇到失败先看真实退出码和停止依据，参见[核对与恢复](upgrade-1.0.0.md)。

**最终验收。** 等目标到 `awaiting_acceptance`。Markdown 方便阅读。JSON 的 `digest` 用于最终确认，正文保存在本机。Markdown 可能含项目名、文件名、测试输出和审查摘录，对外分享前请自行核对。

```sh
spm mission report MISSION --markdown
spm mission report MISSION
spm mission accept MISSION --confirm REPORT_DIGEST
spm mission show MISSION
spm env retain ENVIRONMENT
```

报告中的环境状态保留生成时快照。工作台重开「交付报告」后，展开「当前环境登记」查看本机最近登记的保留、回收以及仍需处理的副本。CLI 的 `resources` 字段提供相同信息。打开报告不会主动联系节点。回收操作不会改变已验收报告的 `digest`。

保留需要人工集成的副本。若准备回收，去「环境与成果」检查仍待验收的归档。测试和审查副本也包含已交付的补丁，可能还有报告，请独立判断是否验收。回收前先解除保留，使用 `spm env cleanup ENVIRONMENT --dry-run` 获取当次确认值，再用 `spm env cleanup ENVIRONMENT --confirm CLEANUP_STAMP`。容器、副本、私有历史需要按[清理规则](environments.md)逐项操作。最终验收、归档或关闭窗口都不会自动合并代码。

## 方案对比与多项目协作

打开「套用模板」。功能开发、问题复现、方案对比都要求控制端已配置对应验证器。独立审查要选择已验收成果。跨项目分析在各自的副本内读取内容，只把用户选定的摘要交给汇总步骤。

![在真实工作树上比较结果，两个开发端是离线进程夹具](screens/mission-compare.png)

方案对比图中的 claude、codex 是测试配置的同名自定义程序。这组截图用了四个实际 Git 工作树、真实 `node --test` 和临时数据库。两份程序修改同名文件。一份退出 1、一份退出 0。比较时请核对需求、差异、测试覆盖、可维护性和失败证据，再选方案或“均不采用”。点击选项只记录决定。未选的成果和环境仍然保留。

方案的实现耗时以领取和释放执行名额的时间为界。每次尝试的 `usage` 只展示协议中最近一次可用的 Token 记录，包括事件序号和实际提供的计数。不同程序的上报区间可能不同，不跨轮次相加，也不据此计算费用。此处截图中的实现夹具没有上报用量。

## 查看长流程和历史

在流程图中点选步骤。详情的「前置」和「后续」能直接跳到相应步骤。图中超过八步时可在详情顶部按编号或名称直接选择，窄窗口仍保留步骤与详情两栏。右上角「版本和记录」可以翻阅计划变更、历史尝试、事件、授权、交接及各项操作结果。

[查看改动和沿用情况](screens/mission-versions.png) · [按类翻阅记录](screens/mission-history.png) · [最小窗口跳到第 64 步](screens/mission-graph-small.png)

```sh
spm mission show MISSION --revision 1
spm mission log MISSION --view versions
spm mission log MISSION --view attempts --limit 32
spm mission log MISSION --view attempts --limit 32 --before NEXT
spm mission attempt ATTEMPT_ID
spm mission log MISSION --view handoffs
spm mission log MISSION --view grants
spm mission log MISSION --view operations
spm mission log MISSION --view events
```

列表按新到旧返回。下一页的 `NEXT` 用上一页的 `next` 替换。其值为 `null` 时已到底。一次可查 1–100 条，默认 32 条。交接列表不包含正文。旧版本和旧尝试只供核对，不能拿来批准当前执行。

## 暂停、返工和验收

| 你遇到的情况 | 处理方法 |
|---|---|
| 想暂缓后续派发 | `spm mission pause MISSION`。已发出的执行继续收集证据，计时继续。恢复用 `resume` |
| 要改变目标、范围或步骤 | 暂停，等待活动尝试停止。保存新版本，核对沿用与重跑清单并重新批准。`revoke` 撤销后续执行权，已传出的字节无法收回 |
| 已知失败，需要再试 | 核对原尝试和预算，`spm mission retry MISSION STEP --confirm STEP_CONFIRM` 新建尝试。新副本要重新核对输入 |
| 失败能归因到指定开发版本 | 在失败的测试或审查步骤点「查看并确认返工」。CLI 可用 `spm mission rework MISSION checks --confirm STEP_CONFIRM --instruction "补充边界用例"` |
| 原交接状态未知 | 保留现场，用 `spm mission reconcile MISSION STEP --confirm STEP_CONFIRM` 核实原操作。执行停止未知时请按[恢复手册](upgrade-1.0.0.md)处理原任务 |
| 等待人工分支 | `spm mission decide MISSION STEP --choice "选项" --confirm STEP_CONFIRM`。只能选择计划里的选项 |
| 不再继续 | `spm mission cancel MISSION` 请求停止。等待停止证据，保留环境与已有成果。验收或取消后可 `archive`，用 `spm missions --archive` 查询 |

## 外部入口

已登记工作区的 dsh 主会话可用 `/spm mission 目标` 或 `/spm plan 目标` 放入提议。工作台审批中心先让你核对原文、工作区与范围，再决定是否创建或规划。只有原工作区、单项目且本机明确勾选时，`/spm progress 提议编号` 可查询阶段与完成步数。`spm mission unshare MISSION` 停止共享。目标或授权范围改变时会关闭共享。

飞书允许列表里的目标消息和事件导入只能创建本机待核实提议。外部用户无法通过消息批准计划、触发真实执行、传输成果或接收私有会话。没有自动对外回复或发布。

