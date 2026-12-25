# 从 AI 工具和执行环境发现项目

2026-12-25 · 本机与外部环境 · [用户操作](discovery-guide.md) · [工具管理选型](harness-selection.md)

**选择工作目录作为候选，按来源分别征得同意。** 程序位置、历史位置和执行账号是三件事。同一个程序可以换资料目录，两份安装也可能指向同一份历史。本机只列出可见安装。外部环境单独选择主机、容器及目标账号的默认记录位置。不搜家目录、不启动登录、不请求模型。选择是否允许读取一份历史前，先看程序和数据位置，确认自己有权使用该位置中可能来自多个账号的记录。

## 能力矩阵

版本是本机隔离测试样本。上游链接随时间变化，不能据此放宽本地准入。会话条数只表示本轮可见、去重后的记录数，受上限、归档、保留期和工具过滤影响。没有工具能由这个数字证明实际工作频率或模型调用次数。

| 工具、验证样本和接口 | 目录、时间、计数与原生标识 | 过滤、分页和增量 | 本轮选择与适用范围 |
| --- | --- | --- | --- |
| Codex CLI 外部 0.180.0-alpha.5、托管 0.179.0 与 0.180.0 的 [App Server](https://developers.openai.com/codex/app-server/) | `cwd`、`updatedAt`（Unix 秒）、每个 `id` 一条。ID 可供原生协议定位线程 | `thread/list` 可按目录、来源、服务商、归档状态等过滤。按更新时间倒序，带不透明 `nextCursor`。不假定游标是持久增量水位 | 采用。外部和托管分列，用原程序在临时配置下只查选中索引。终端的交互式 resume 选择器不适合结构化枚举 |
| DeepSeek Harness 终端 0.2.1-rc.3、Desktop 自带 CLI 0.3.0-rc.4，[ACP v1](https://agentclientprotocol.com/protocol/v1/session-list) | `cwd`、`sessionId`。协议可带 ISO 时间 `updatedAt`，实测 dsh 没有返回，界面显示未知 | 必须先核实 `agentCapabilities.sessionCapabilities.list`。可选绝对 cwd，空参数首屏，后续传 `cursor`。没有稳定增量保证 | 采用。用临时 acp 配置读取所选 DSH_HOME 的本地 sessions。另保留插件主动打开时的单目录建议 |
| Claude Code 2.1.282，[官方会话浏览器示例](https://platform.claude.com/cookbook/claude-agent-sdk-05-building-a-session-browser) | 主会话顶层 `cwd`、`sessionId` 和文件修改时间。缺目录就跳过，不反解文件名 | 本机及目标环境用同一个[有界读取器](../src/discovery-headers.mjs)，先尝试不同项目，再补充同项目记录 | 内置读取无需 SDK。本机可显式选择已校验的 [TypeScript Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript#listsessions) 0.3.357 |
| Pi 0.87.0，[SessionManager](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/session-manager.ts) | `cwd`、`id`、`modified`、消息数。实际 listAll 还拼出首条与完整消息，超出本次读取范围 | SDK 可按目录或全局列举，支持进度与取消，未核实持久增量或 RPC 全局分页 | 只用官方公开的 [v3 会话首行](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/session-format.md#sessionheader)。文件修改时间只作记录更新线索。拒绝未知格式，不调用会读正文的列表 |
| ZCode 0.18.4 | [本地存储](https://github.com/zai-org/ZCode/blob/main/NOTICE.md)中的会话索引，`directory`、`time_updated`、`id` 以及识别外部位置所需的 `workspace_id` | 按更新时间倒序取最多 300 条，排除可识别的子会话、已删除、已清理和归档记录 | 采用。核对表结构后以只读方式查询。SSH 和 Docker 记录仅生成待确认的位置线索 |
| Qoder / qodercli，未安装 | [命令参考](https://docs.qoder.com/cli/cli-reference) 有 `--list-sessions` 和按 ID 恢复 | 无本机样本证明输出格式、目录、时间、分页或启动副作用 | 手动。不能由命令名推断隐私范围 |
| 通用 ACP、自定义程序、Runner | 由具体实现及执行节点决定 | ACP 能力需实际握手，普通 stdin 没有这个契约 | 手动。自定义同名覆盖不会获得内置工具的读取能力。远端路径不在本机解释 |

### Claude Code 的读取边界

[后台会话列表](https://code.claude.com/docs/en/agent-view)无法覆盖全部历史。内置读取器只在明确勾选后检查目标账号 `~/.claude/projects` 的项目子目录。本机也接受工作台进程中 [`CLAUDE_CONFIG_DIR`](https://code.claude.com/docs/en/settings) 指向的资料目录。远端路径使用目标账号的默认位置，不转发本机配置。

- 只打开项目子目录第一层、以 UUID 命名的普通 `.jsonl` 文件，拒绝软硬链接。跳过队列和快照，核对第一条用户或助手记录的顶层 `sessionId` 与文件名一致、`isSidechain` 为 `false`，只采纳顶层绝对路径 `cwd`。不遍历子代理目录，不从命令、提示词或嵌套字段提取路径。
- 隔离实测中，真实 CLI 生成了两条队列事件，随后用户记录的 `message` 排在 `cwd` 之前。读取器在执行环境内以 1 KiB 为块读取开头，按完整行解码，找到主会话目录即停止。本地工作线程和远端脚本只交出目录、文件修改时间和去重散列。片段可能含消息，正文不会回传、入库或展示。发现操作不执行 Claude Code，也不恢复会话。
- 每个项目子目录先尝试一份记录，再用剩余名额补充其他记录。文件数量或时间超限时结果可能不完整。未持久化的会话、异常格式和超出前缀的目录无法找回，可直接查找开发目录。

### ZCode 的读取边界

旧版只核实了[按 ID 或当前目录恢复](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/usage/13-automation.md)，缺少可跨目录列出项目且不恢复对话的方式。现在只查询已核实的普通 SQLite 表，项目发现无需启动 ZCode。可从 PATH 中的 `zcode` 或 `/Applications/ZCode.app` 识别安装。配置自定义同名命令仍不隐式授权读取历史。

- 本机展示 `~/.zcode/cli/db/db.sqlite`，也识别工作台进程中的 `ZCODE_SESSION_DB_PATH` 或 `ZCODE_SESSION_DB`。使用绝对路径或 `~/` 下的路径，不解析私人配置文件。两个变量冲突时须先统一。安装或位置变化后重新选择。
- 通过本机工作线程或目标端的[索引读取器](../src/discovery-index.mjs)投影元数据，不查询标题、消息、摘要或账号。无待处理 WAL 时使用不可变只读连接，并复核文件身份和变更。活动 WAL 使用只读连接和正常的 SQLite 读锁，共享内存可能更新读者标记。拒绝链接、异常配套文件、视图和未识别结构。不迁移或修复原库。
- 本机索引中的 SSH、Docker 标识要和目录一致才会列为线索。每批最多 100 个路径。不支持的外部类型、畸形地址和错配目录跳过。目标环境中的外部标识也不会触发下一次跳转。

### SSH、Docker 与 SSH + Docker

1. 在「发现项目」中单独选择环境。主动读取 SSH 别名时，合并已登记主机与 `~/.ssh/config` 中的具体 `Host`。支持 `.ssh` 内简单的 `config`、`config.*` 和 `*.conf` 引用。限制 32 份文件、256 KiB、400 个主机。跳过通配主机，不展开 `Match exec`，不读私钥或扫描网段。真正连接时采用系统 OpenSSH 和用户已有配置，要求免交互、严格核对主机密钥，禁用 SSH Agent 转发及端口转发。
2. 列出容器仅向选定节点的 Unix 套接字请求运行中容器的名称和完整 ID。排除本工作台的受管容器，最多展示 400 项。进入容器前再次检查名称、完整 ID 和运行状态，按完整 ID 调用 `docker exec -i`。不使用特权模式，不启动或创建容器。
3. [目录查找](../src/discovery-scan.sh)在所选环境运行固定的 POSIX sh 脚本。用户路径通过标准输入传递。限制 4 层、2,000 个目录、30,000 个条目、400 个候选及约 8 秒的遍历时间。只核对路径、设备号、文件号和已知工程标记。可直接检查 1 至 100 个已知目录。不会调用 Git、运行项目代码或读取远端说明文件。
4. [工具发现](../src/discovery-remote.mjs)只读取明确勾选的目标账号默认位置。使用目标端已有的 Node.js，建议 24 及以上。Codex 查 `~/.codex/state_5.sqlite` 的未归档用户线程，ZCode 查 `~/.zcode/cli/db/db.sqlite`。Claude Code 查 `~/.claude/projects`，范围见上文。Pi 查 `~/.pi/agent/sessions` 的 v3 首行，DeepSeek Harness 查 `~/.dsh/sessions` 中 v4 根会话的首个独立 [Zstandard 帧](https://www.rfc-editor.org/rfc/rfc8878.html#section-3.1.1.2)。Pi 和 dsh 的文件头上限为 4 KiB，按文件修改时间展示。每来源最多取 300 条。缺少所需运行时、索引结构或压缩布局不兼容时，仍可按目录查找。
5. 本机重新验证回包中的范围、深度、路径、工程标记和计数。每次传输限时 15 秒。清单按节点、容器和物理目录区分，预览和提交都在数据库事务外按目标复核，核对期间可以返回或退出。任一目标失联或目录身份变化时，该项目须重新检查。新增外部工作区保留目标、路径和固定的容器 ID，使用分析模式、关闭个人上下文、不自动引用文档。

### Codex 的两个边界

- 外部数据位置按 `CODEX_SQLITE_HOME`、`CODEX_HOME`、`~/.codex` 取值，托管版固定在当前超级精灵资料目录的 `ai-tools/codex/profile`。参见 [SQLite 位置](https://developers.openai.com/codex/config-reference/)和[上游状态库](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/state/src/lib.rs)。不加载用户 TOML、账号或钥匙串，配置文件另指定的 sqlite_home 可能使结果不全。界面以展示的索引路径为准。
- [App Server 源码说明](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md)区分了默认扫描修复和只查索引，也说明 currentAccountOnly 与缺失创建者的旧记录之间的限制。本轮授权单位是**整份所选本地索引**。不查询登录身份，不声称按账号隔离。不同账号共用索引且不希望混用时，跳过这个来源。只取未归档、非临时的用户线程，排除子代理。使用 `useStateDbOnly: true`，不调用 read、resume、search 或 turns 接口。页面附带的 preview、name、gitInfo、path 和附加字段均不参与候选。

用原程序 `app-server generate-ts` 核对 ThreadListParams 和 Thread。隔离测试中仅创建空线程不能得到持久历史。用官方程序创建的空索引加合成记录及占位文件验证了跨目录、分页和字段投影。程序仍会检查记录文件是否存在，禁止读取其正文后列表可用。通过临时目录中的只读链接暴露索引，避免将原始状态库复制到临时目录。文件布局是兼容点，尤其是 SQLite 的 WAL、共享内存和版本迁移。无法只读打开时提示用户，绝不尝试修复、删除或改用全文扫描。

### 其他来源的取舍

- [dsh ACP 说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md)和[实现](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/src/index.ts)显示列表取持久化根会话，按创建时间排序，返回目录与标识。本机 agentInfo.version 是 0.0.1，不能代替 CLI 版本。用全新 DSH_HOME 创建并关闭三个空会话，再从另一份临时配置只读挂入 sessions，列出三个原目录，没有提交 prompt。终端和 Desktop 内置 CLI 各自以独立临时目录重跑，只读检查均通过。当前列出本机执行适配器会选择的那一份 dsh。自定义存储、插件及其他 Desktop 配置可能不在此范围。发现支持范围与原生交互会话分别核实。
- [Claude 官方会话说明](https://code.claude.com/docs/en/agent-sdk/sessions)区分列表与读消息。用隔离的 CLAUDE_CONFIG_DIR 和三份合成记录调用官方 SDK，两页分别返回 2、1 条，除目录和时间还带 summary、firstPrompt。参照 [Python SDK 的实现](https://github.com/anthropics/claude-agent-sdk-python/blob/main/src/claude_agent_sdk/_internal/sessions.py)，工具内部可从文件首尾提取元数据。允许列表即允许该官方实现为列表取摘要，工作台只接收投影。不调用 getSessionMessages，应用不打包或自动下载 SDK。版本变化后应重测并更新校验值。
- Pi 用本机安装包创建三个会话并检查 listAll 返回字段。官方[存储说明](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sessions.md)与 v3 首行契约允许按字节读到第一个换行即停止。只认约定目录和文件名，校验普通文件、链接、大小上限和头部字段。目录编码可能有碰撞，使用头部 cwd。格式升级后先核对上游再启用。复制或同步会改变文件时间，不能把它解释为精确的交互时间。

**恢复另有授权。** 发现时原生标识仅用于本次来源内去重，不传给工作台、不写入 SQLite。资料目录、应用版本、物理工作区、节点、权限及账号的原有核对都保留。以后继续[已有受管会话](sessions.md)仍须通过原绑定。找回目录不会打开外部对话，也不会默认选择发现它的工具。

## 实现预算与版本漂移

| 环节 | 实际策略 | 失败或截断后的处理 |
| --- | --- | --- |
| 本机来源 | 只枚举工作台已检测到的程序，明确历史位置。外部 Codex 路径指向超级精灵资料时拒绝。绝对路径与工具身份要一致 | 不接受客户端提交的任意命令、程序或历史根。配置、目录或程序变化后重新检测并选择 |
| Codex | 校验 CLI 0.179.x / 0.180.x 和实际握手，托管还核对固定版本与安装身份。每页请求 25 条，按更新倒序。传空 provider 列表及用户线程来源过滤 | 要求 `state_5.sqlite`、`-wal`、`-shm` 都是独立普通文件。实测移除两个配套文件后只读模式无法启动。若原工具已能正常打开该索引，可以再试，否则手动选择 |
| dsh | 只允许表中两个 CLI 版本。以 `DSH_HOME/sessions` 或 `~/.dsh/sessions` 为准，握手后调用空条件列表，若有游标继续 | ACP 自身未提供统一页大小。权限不足、能力未声明或版本变化时保留手工路径 |
| 列表协议 | 版本探测最多 6 秒，正式查询最多 15 秒。每来源最多 12 页、采用最多 300 条，单个意外超大响应另受协议帧与行数上限限制 | 空游标、重复游标、畸形消息和服务器拒绝都会停止继续读取。已有有效页可产生部分候选，实例身份变化则丢弃该次来源 |
| Claude Code | 最多枚举 5,000 个条目，打开 300 份会话。每份最多 64 KiB 或前 32 行，先到为准。本机限时 8 秒 | 拒绝损坏记录和不匹配的标识。文件修改时间受复制和同步影响，不保证取得最近 300 份 |
| 可选 Claude SDK | 本机显式设置 `SPM_CLAUDE_SDK` 时使用。一次请求最多 301 条，取前 300 条。固定 SDK 的 `sdk.mjs` 为 1,552,796 字节，SHA-256 为 `48894c0380c5d6bbbaf937225cb38b6775535b11d44c39505183cbbc140265cd` | 只执行校验通过的 SDK 副本，15 秒上限。位置与安装方法见[开发文档](development.md#项目发现专项验证)。官方实现内部可能枚举更多文件，无法承诺只访问返回的文件 |
| Pi | `PI_CODING_AGENT_SESSION_DIR` 使用平铺目录，否则取 `PI_CODING_AGENT_DIR/sessions` 或 `~/.pi/agent/sessions`。最多检查 5,000 个条目、300 个文件，首行不超过 4 KiB，8 秒上限 | 跳过软硬链接、版本或标识不符、未知布局及损坏记录。枚举顺序不能保证取到最近的 300 条 |
| 本机登记 | 统一上限 400 个候选，每批最多 100 项。核对 README 开头 2 KiB，其他常用说明各 400 字节，package.json 仅限不超过 16 KiB 的普通文件。跳过 MEMORY.md。项目类型来自文件标记 | 简介依次看显式职责、包描述、README 简介。关键词优先取显式标签，否则从已有描述分词。AGENTS.md、CLAUDE.md 和 docs/architecture.md 只采用带项目级标签的字段。建议可修改或清空。失效只影响单项 |

**读取环境。** macOS 上运行 Codex、dsh 和 Claude SDK 时给每次查询建立独立临时 HOME 与配置目录，使用系统 `sandbox-exec` 拒绝网络、钥匙串服务及外部写入。只读范围限于程序与必要的运行时、系统资源、当前选定的索引或会话位置。工具仍可查询文件是否存在。程序以本地可信安装为前提，用户应核对来源，尤其是 PATH 中的外部脚本。不能启用该隔离时不自动改用无隔离模式。Pi 用工作线程直接投影首行，不执行 Pi 或它的插件。

**如何理解结果。** 同一来源内按原生标识的临时散列计数，同一环境中相同真实目录的不同来源合并展示。不同工具若各保存了一份相同对话，记录数仍会分别计入，不能推断唯一对话数。推荐最多三项，有更新时间的按时间衰减，有多条记录的按条数加权。无时间且只有一条记录时不作活跃推荐。搜索、过滤、忽略和关闭来源不产生写入。只有确认后，工作区名称、目标环境、真实根、简介、关键词、引用及原有权限字段才保存。来源、时间、次数、目录别名、原生标识和临时凭条都不会随项目保存。

[复现实测](verification-m2b.md) · [生命周期与审批](architecture.md#m2b-项目发现与后续授权)

## 从批量登记到执行

M3 把本批成功登记的项目 ID 交给[统一任务页](first-task.md)。发现页的活跃程度只帮助挑选目录。接下来的任务匹配只比较本批名称、职责与关键词，候选用于澄清，不读取工作台其他项目笔记或历史认可。保存后仍保留原批次限制。选择本次工具、生成可发送的本项目摘录、确认执行各有独立检查。见[两组留出题的前后对照](verification-m3.md)。
