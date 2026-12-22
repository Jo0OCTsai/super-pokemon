# 交互会话 · 0.9.0

在「交互会话」中选定工作区与 Agent，发送第一条消息就会排队执行。正式环境可能修改文件并产生模型费用。若只想试用，在仓库运行 `npm run demo`。

## 试一遍登录功能

1. 在演示工作台点「交互会话 → 新建会话」，选择「溪流 API」、Codex，命名为「登录和异常处理」。也可以先建空会话。第一条消息才建立原生绑定。
2. 发送「帮我实现用户登录功能」。在它读文件时输入「补充要求，支持 GitHub OAuth」。底部显示「追加」就会发给当前轮次。也可切换到「排到下一轮」。
3. 打开折叠的工具活动。点击「模拟断线」，等待文件请求出现。此时没有批准按钮。点击「恢复连接」，核对工作区、权限和操作。在会话或[审批中心](approvals.md)中选择「仅允许本次」或「拒绝」。
4. 等这一轮结束，再问「检查一下登录失败的异常处理」。发送「问我优先事项」可体验补充信息，发送「再次请求审批」试试拒绝。输入「演示恢复异常」后点「恢复」，再发送一条新消息。
5. 在右上角「…」查看两种会话 ID、执行环境和能力，改名、关闭或归档。通过「筛选 → 已归档」找回历史。演示里的消息、批准与工具操作都在临时环境中模拟，退出演示后台即清理。

可对照[首次打开会话列表](screens/session-empty.png)和[断线时的只读状态](screens/session-offline.png)。

![演示中的追加要求和工具活动](screens/session-running.png)

### 对照真实 Codex 路径

以下截图来自 `npm run test:ui-codex`。工作台、后台、App Server 及补丁写入使用本机实际程序。模型由回环服务给出固定回复，项目和用户资料使用临时目录。第二轮重启 CLI 并恢复原生线程，回环服务校验它同时收到了第一轮的用户和助手消息。

[查看原生审批](screens/session-native-approval.png) · [批准后的文件活动](screens/session-native-file.png) · [同一线程的第二轮](screens/session-native-follow-up.png)

## 把会话绑定到独立副本

新建会话时可选择原目标、受管工作树、源码副本、兼容的托管容器或还未绑定会话的已有环境。先核对并创建环境，再发第一条消息。选择其他工作区或 Agent 时要重新确认新范围。已有环境的 Agent 与来源不能改派。

- 原生对话由目标端管理。宿主使用选定账号的原生历史，托管容器仅持久化该环境的专用 `/home/agent`。容器模板必须固定受支持的内置 Agent 和版本，Runner 还要允许 `sessions`。只有 stdin 接口的自定义命令不能升级为交互会话。
- 每轮复用同一环境、工作副本、原生 ID、基线与授权上限。若已有 Agent 进程结束，下一轮会按原生协议恢复历史。已停止的托管容器须先核对身份、重新启动并探测，不能用新容器冒充原目标。
- 从会话打开[成果](artifacts.md)，切换累计和本轮变更。排队后续轮次前仍要给上一轮完成收集。工作台关闭、空闲或关闭会话都保留现场。
- 要回收环境，先处理待答请求和队列，等到有可靠停止依据，归档会话。清理本机消息后保留不可再绑定的关联记录。原生历史、已保存补丁和工作副本分别管理。历史缺失或原环境失联时，请先核实原节点和备份，不能另建一个同名环境继续旧会话。

```sh
spm session new --space api --environment "$ENV_ID" '实现登录'
spm session show "$SESSION_ID"
spm artifacts --environment "$ENV_ID"
spm session send "$SESSION_ID" '调整登录失败的错误提示'
```

![演示中为会话选择独立环境](screens/env-session.png)

## 选择入口

| 入口 | 用途 | 上下文与控制权 |
| --- | --- | --- |
| 交互会话 | 在一个目标上多轮工作 | 本机管理绑定、消息和决定。Agent 用目标端的原生历史继续 |
| 外部 dsh | 查看插件观察到的活动状态 | 仅观察当前宿主事件。请回原 dsh 客户端回答或审批 |
| 新建任务、智能分工 | 推荐目标、预览资料、逐项确认、一次性交付 | 保留原有审批、反馈和笔记审核流程。不自动转换成会话 |
| 执行监控 | 查看占用、活动和可靠的停止依据 | 一轮对应一条执行记录。可跳转回会话，普通任务重试不会重放会话 |

工作台支持多行输入，Enter 发送，Shift + Enter 换行。中文输入法选字时不会发送。代码块和消息可单独复制，链接、远程媒体和 HTML 不执行。向上阅读时保留位置，点「有新内容」回到底部。可以在[下一轮标题](screens/session-queued.png)中取消尚未开始的消息。本次工作台进程会记住各会话草稿和阅读位置。关窗后后台继续值守，彻底退出后恢复已落库的消息和请求，不保存未发送的草稿。

## Harness 能力

下表是本版采用的接口。版本来自 2026-12-22 的隔离实测。版本范围仅为准入门槛，实际还要核对二进制、权限、握手、协议返回和当前状态。首次绑定后固定原版本及环境。列表指原生查询能力，工作台自己的最近会话列表对所有受管会话可用。

| 实测 CLI | 原生上下文与历史 | 运行中输入 | 审批与补充信息 | 停止与用量 |
| --- | --- | --- | --- | --- |
| Codex 0.179.0 | App Server 新建、只读核对与恢复线程。不开启实验性握手，不载入整份历史 | `turn/steer`，绑定当前 turn。也能本机排队 | 命令和文件审批。默认模式没有通用提问，收到实验性的 `requestUserInput` 后才显示提问能力 | `turn/interrupt`。按上报显示 token |
| DSH 0.2.1-rc.3 | `dsh --profile acp`，本机握手 v1，支持 new/list/resume/close，无 load 和历史重放 | 同时一个 prompt。追加会排队 | `session/request_permission`。扩大到完全访问的请求只能拒绝。没有通用用户提问接口 | `session/cancel`。有 `usage_update` 才显示上下文占用 |
| 其他本机 ACP v1 | 显式配置与精确版本。要求声明 resume 或 load。声明 list 时核对目录。load 重放不重复写入 | 排到下一轮 | 仅协议提供的权限选项。不提供客户端文件、终端、MCP 启动或交互登录 | 协议取消，按收到的数据展示活动和用量 |
| Pi 0.87.0 | `--mode rpc`，`get_state` 核对会话文件与完整 UUID，使用 `--session` 恢复已有历史 | `steer`、`follow_up` 或本机排队 | 无统一工具审批。扩展输入、选择和编辑仅当作提问，confirm 取消。默认关闭扩展发现，收到提问才显示该能力 | `abort`，等 `agent_settled`。按实际消息上报用量 |
| Claude Code 2.1.282 | 双向 stream-json，首轮显式 UUID，之后 `--resume` | 本机按下一轮排队 | stdio `can_use_tool`，受限读写和单选或自由回答。拒绝多选、子 Agent 和扩大工具集 | `interrupt` 控制请求。只认顶层成功 result，按上报显示用量 |
| ZCode、Qoder、普通自定义 CLI | 继续单次执行。未验证可靠的双向接口 | 无 | 无 | 原有取消与执行状态保护 |

内置准入门槛为 Codex 0.x 且 minor 至少 179、Pi 0.x 且 minor 至少 87、DSH 0.2.x 且 patch 至少 1（包括本机 rc.3）。Claude 控制帧未单独版本化，暂时精确限定 2.1.282。通过门槛仍可能因某个字段、模型或配置不匹配而停止。`spm doctor` 的普通执行能力与某次会话协商的能力分别展示。`spm session show` 中的 `canSend`、`canSteer`、`canFollow`、`canInterrupt` 才反映此刻能执行的动作。

### 目标组合

| 执行环境 | 单次任务 | 交互会话 | 断线语义 |
| --- | --- | --- | --- |
| 本机 Host | 支持 | 四个内置协议和已配置的本机 ACP | 关窗口继续。退出后台中断当前本机进程。若未观察到退出需核实 |
| SSH Host 直连 | 支持 | 未开放 | 连接消失时不推定进程终止 |
| 本机 Docker 直连 | 支持已有容器 | 未开放 | Docker 客户端退出不证明容器内进程退出 |
| SSH + Docker 直连 | 支持已有容器 | 未开放 | 保留原执行标识、容器及目录占用，必要时人工核实 |
| 本机或 Runner 独立工作树 / 源码副本 | 支持 | 对应宿主协议，Runner 另需 v3 与会话授权 | 先核实原工作副本和原生 ID，再继续下一轮 |
| 托管 Docker | 支持 | 兼容版本的内置适配器，Runner 需 v3 与会话授权 | 核实原完整 ID、镜像、启动回执与专用历史。外部替换或异常重启需核实 |
| 显式 Runner 宿主 | 支持 | 交互协议 v2 且目标规则明确允许的四个内置协议 | 原监督进程存活时可离线继续。重连先查原执行，再同步活动和请求 |
| 显式 Runner 已有容器 | 支持 | 同上，额外固定用户、引擎、容器 ID、启动时间和挂载。文件扩权只可拒绝 | 重启或替换不能当作原目标。无法确认停止时保留占用 |

不会自动把直连接入 Runner，也不会在握手失败后换 Agent、换机器或改用单次执行。远端 Agent 需要在目标环境完成安装、模型配置和登录。[配置与升级 Runner](runner.md#升级与启用交互会话)。

## 用 CLI 继续同一对话

下文用 `spm` 代表 `node bin/super-pokemon.mjs`，需要 Node.js 24+。先登记 `api` 工作区，在一个终端运行 `spm start --headless`，或保持桌面后台运行。其余操作在另一终端执行，成功输出 JSON。请将变量替换成查询结果里的 ID。

```sh
spm session new --space api --agent codex --title '登录检查' --key login-1
spm sessions --space api --agent codex
SID='上一步返回的本地 id'
printf '%s\n' '检查登录失败的处理，先解释调用路径。' | spm session send "$SID" --stdin --key login-1-turn-1
spm session show "$SID"
spm sessions --status waiting_approval
spm approvals
```

```sh
# 在原轮次仍可追加时使用，过晚会明确失败
spm session send "$SID" --send-mode steer --key login-oauth '补充 GitHub OAuth 的异常路径'
# 明确排到新一轮
spm session send "$SID" --send-mode next --key login-tests '再检查测试覆盖'
spm session show "$SID" --before 8 --limit 4
spm session rename "$SID" '认证入口检查'
spm session interrupt "$SID"
```

`spm session show` 默认读取最近 12 轮，`--limit` 可以指定 1 至 50 轮。首页另外包含所有活跃和排队项。若 `hasEarlier` 为真，请用返回的 `beforePosition` 作为 `--before` 的参数继续查找。大量取消操作可能让活跃项出现在多个查询页中，按轮次 `id` 去重即可。

默认 `auto` 在当前可 steer 时追加，否则排到下一轮。Pi 的 `follow_up` 交给原生 Agent，仍计入当前工作台轮次。`next` 由本机排队，另有 Job 和 Run。`--key` 在创建时标识一次新建请求，在发送时按会话去重。重复调用要保持内容与发送方式相同。客户端得到送达不明的结果时先查原命令，不能换个键重发。

```sh
# 等现有轮次结束后操作
spm session close "$SID"
spm session resume "$SID"
spm session send "$SID" '用上次结论检查缺失测试'
# 再次等待完成，然后归档
spm session archive "$SID"
spm sessions --status archived
```

永久清理必须先归档，再执行 `spm session clear "$SID" --local-only`。删除后工作台不再拥有继续这条会话的绑定。清理前先阅读下文的保留范围。

## 状态和恢复

- **新建与空闲**。`idle` 可以是未发送的本地空会话，也可以是已有原生 ID 的会话。空闲不保留进程、名额或工作区锁。新轮次执行前重新检查工作区、Agent 和授权。
- **执行中**。`queued` 按原队列串行领取。`creating` 或 `recovering` 期间核对目标和协议。`running` 显示活动。`waiting_approval`、`waiting_input` 继续占用执行名额和相同或重叠目录，沿用本轮超时。
- **停止**。`interrupting` 等待进程组证据。停止针对当前一轮，未开始的轮次仍可能被领取。要停下整批工作，先暂停分发并取消排队项。停止不回滚已做的修改。
- **连接中断**。`disconnected` 可能仍在工作。原 Runner 可重连时只同步同一执行。无法核实进程状态时，通过「执行监控」核对工作区、目标与停止证据。先检查进程和成果，再决定是否[解除占用](runner.md#取消和人工核实)。
- **需要检查**。`failed` 需先处理错误，再显式恢复。有原生绑定时，恢复重新打开本地会话，下一次新消息才发起原生核对。已尝试执行却没有可靠原生 ID 时请新建会话。不会拿其他线程、默认目录或重新拼接的历史顶替。
- **整理历史**。`closed` 保留消息但暂停发送，`archived` 默认从最近列表移出，两者可重新打开。会话仍有活动、排队或待核实轮次时不能关闭、归档或清理。

![演示中的恢复异常与检查入口](screens/session-failed.png)

### 显式配置其他 ACP 客户端

仅限可信的本机程序。下例中 `example-agent`、参数和精确版本均为占位示例，需根据实际程序替换。合并到已有 `config.json` 的 `agents`，保留其他设置。`args` 仍是单次任务参数，`acp` 分别声明分析和工作模式。只填能可靠限制的模式，不能用名称或输出文本启用权限接口。

```json
{
  "agents": {
    "example": {
      "bin": "/opt/tools/example-agent",
      "args": ["--batch", "--read-only"],
      "acp": {
        "version": "1.2.3",
        "plan": ["--acp", "--read-only"],
        "work": ["--acp", "--workspace-write"]
      }
    }
  }
}
```

先确认 `--version`、完整参数、实际文件边界、凭据存放位置和 ACP 握手。只向可信程序提供必要的 `passEnv` 名称，禁止把密钥放入参数。ACP 本身不强制沙箱。对于 [Gemini CLI 参考](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/cli-reference.md)中的实验性 ACP 入口，需按目标版本重新验证。此次未安装 Gemini，通用客户端仅用协议夹具和真实 DSH 验证。

## 保留和隐私

- 本机私有 SQLite 保存会话标题、目标、原生绑定、用户可见消息和经过筛选的审批摘要。按敏感资料保护数据库、WAL、备份及 CLI 输出。自动脱敏有边界，请勿粘贴凭据或私钥。使用管道输入可减少终端历史和进程参数中的正文。
- 每条用户消息最多 12,000 字符。可见回答超出 48,000 字符时保留首尾。只预览有界的可见文本，最终交付由真实结束事件和进程退出共同确认。完整工具输入输出、原始协议流和隐藏推理不会作为工作台历史保存。上下文由目标上的原生 Agent 管理。
- 会话不自动附带工作区摘录，不生成笔记候选或路由反馈，不将对话同步到 Obsidian。若要长期保留经验，请自行整理为笔记候选并审核。Agent 本身可依照原生权限读写文件或保存自己的历史。
- 可见历史默认保留至本机用户清理。清理会级联删除本机绑定、轮次、消息、审批与送达记录。任务占位摘要、执行依据、过滤后的活动和通知独立保留，受原有保留规则约束。此操作不擦除备份、原生历史或 Runner 数据。[节点保留规则](runner.md#数据限制和维护)独立生效。

## 故障排查

| 现象 | 核对方法 |
| --- | --- |
| 本机配置损坏 | 用 `spm sessions`、`spm session show ID` 或 `spm approvals` 核实现场。仍可 `spm session interrupt ID` 停止本轮，修好 `config.json` 前不能继续发送或批准 |
| 工作区只能执行一次 | 核对执行输出为自动、连接是本机宿主或显式 Runner、程序在目标 PATH、Agent 未被文本配置覆盖 |
| 建好后第一条消息失败 | 核对 CLI 版本、协议返回、默认模型、provider、登录和本轮超时。新建本地记录不会提前调用模型 |
| 找不到原生历史 | 确认是同一用户、HOME、历史目录、物理工作区及程序版本。不要搬运记录或重发有副作用的消息 |
| 显示「送达待核实」 | 查看 `spm session show` 的 commands 和审批回执，先恢复原连接。仍不明确时检查原生记录与实际文件 |
| Token 或工具明细缺失 | 只展示协议实际提供的字段。上下文占用与累计费用不同，截断或省略不代表用量为零 |

更多细节见[协议选择与验证](development.md#交互协议和真实-cli-验证)、[审批安全](approvals.md)和[架构设计](architecture.md)。
