# 开发与验证

## 各层职责

| 入口 | 责任 |
| --- | --- |
| `cordis.patch.yml`、`src/plugin.mjs` | dsh bundle、全局会话观察、斜杠命令、工作区工具 |
| `src/events.mjs` | 接收通知、飞书白名单和去重、dsh 状态、可扩展的提议入口 |
| `src/store.mjs`、`src/jobs.mjs` | SQLite WAL、状态迁移、原子认领、授权、反馈 |
| `src/spaces.mjs`、`src/memory.mjs` | 目录边界、文档摘录、Markdown、索引和资料检查 |
| `src/router.mjs`、`src/scheduler.mjs` | 工作区评分、执行器推荐、路径与共享资源互斥、待核实占用 |
| `src/targets.mjs`、`web/targets.js` | 目标校验、旧字段兼容、独立配置节点和运行环境、核实现场 |
| `src/semantic.mjs`、`web/routing.js` | 授权范围、候选预览、语义推荐、取消及提交前复核 |
| `src/bubbles.mjs`、`web/bubbles.js`、`web/pet.js` | 气泡场景与语气、离线组合、可选模型生成、预览、保存和展示 |
| `src/records.mjs`、`src/monitor.mjs` | 执行时间、并发占用、排队原因、近期结果及详情查询 |
| `web/monitor.js`、`web/monitor.css` | 监控页面、分发记录、计时与异常筛选 |
| `src/plans.mjs` | 在独立临时目录规划，校验结构化回复，事务性创建提议 |
| `src/execution.mjs`、`src/transport.mjs` | Agent 参数、目标检查、SSH 与 Docker 组合、输入许可、退出证据、超时和输出上限 |
| `src/daemon.mjs`、`src/login.mjs`、`src/service.mjs` | 单实例锁、重启恢复、热加载、登录值守 |
| `native/SuperPokemon.swift`、`src/desktop.mjs`、`web/` | 原生浮窗、菜单栏、JSON 管道、工作台、桌宠和像素场景 |
| `src/app.mjs`、`bin/super-pokemon.mjs` | 工作台本地操作和面向用户的 CLI |

dsh 接入参考 [DeepSeek Harness 扩展手册](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cookbook/extension-cookbook.zh.md)。使用 `session/event` 订阅已提交的会话事件，按会话 ID 与递增序号更新，忽略子会话及 `SUPER_POKEMON_WORKER=1` 的自身任务。只记录阶段、会话 ID、关联工作区和通知，不复制完整对话。显式 `send` 和 `remember` 仍会保存用户提交的内容。

桌面客户端仅通过父子进程管道接收数据，不需要开本地 HTTP 端口或监听全局键盘。界面使用本地 WebKit 内容，执行提示和外部正文以纯文本呈现。

## 增加事件来源

先使用本机命令接入，无需修改 dsh。`key` 应是稳定的业务消息标识，`source + key` 相同的事件只会生效一次。没有 `task` 时只显示通知。允许的任务字段是 `prompt`、`space` 和 `agent`。工作区和 Agent 可省略。没有给新事件源暴露审批、执行命令、程序路径或动态参数。

```sh
node bin/super-pokemon.mjs ingest checks < examples/event.json
printf '%s\n' '{"key":"release-8","title":"构建已完成","body":"请查看测试报告"}' | node bin/super-pokemon.mjs ingest build
```

长连接源可采用 `listenFeishu` 的生命周期。先鉴权、过滤、限制消息体积，再调用 `receive(store, source, envelope)`。返回停止函数，负责关闭连接、定时器和重连。禁止让不受信任的网络请求直接运行 CLI。内置的飞书解析器同时支持 `lark-cli` 的逐行投影和 SDK 的 `header/event` 信封。`spm ingest feishu` 依然执行飞书开关与白名单检查。

## 增加 Agent

可在数据目录的 `config.json` 中增加新的 ID，见 [示例配置](../examples/config.json)。示例里的 `my-agent-cli` 是占位程序，需要换成真实命令。`bin` 为程序名或绝对路径。`args` 是固定字符串数组，不提供 shell 模板。任务和上下文写入 stdin，读取 stdout 文本，非零退出码或空正文均记为失败。`passEnv` 只列额外放行的本地环境变量名，实际凭据仍交给运行时管理。远端不传送这批本机变量。

同名自定义项会覆盖内置适配器，变更后的排队任务退回重审。自定义程序自行实现读写约束，不能用于内置规划、语义路由和智能气泡生成。需要特定工作模式、输出解码或特殊协议时，扩展 `adapter`、`launchSpec` 及对应的测试。

| Agent | 分析模式 | 允许工作区改动 | 核对入口 |
| --- | --- | --- | --- |
| Codex | `--sandbox read-only` | `workspace-write` | [非交互模式](https://developers.openai.com/codex/noninteractive/) |
| Claude Code | `--permission-mode plan` | `acceptEdits` | [程序化调用](https://code.claude.com/docs/en/headless) |
| pi | `read,grep,find,ls` | 追加 `edit,write` | [CLI 参数](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/cli.md) |
| dsh | `--profile headless` 及 `DSH_PERMISSION_MODE=read-only` | `workspace-write` | 安装版本的 `dsh --help` 与工具权限配置 |
| ZCode | `--mode plan` | `guarded` | [命令行快速开始](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/usage/01-quickstart.md) |
| Qoder | 只指定 `Read Grep Glob` | 追加 `Edit Write`，`accept_edits` | [脚本调用](https://docs.qoder.com/cli/run-in-scripts) 和 [工具选择](https://docs.qoder.com/cli/tools) |

各 CLI 的能力并不等价。请用目标机的帮助、授权策略与隔离机制复核。ZCode 需要把任务和上下文放入目标机的程序参数，其他本机用户或诊断工具可能看到。SSH 和 Docker 的传输层仍通过 stdin 携带任务，ZCode 在目标端由固定脚本转换。Agent 可能加载自己的插件、全局规则或连接外部服务。分析模式是参数及指令层的约束，涉及不可信输入时应使用独立账号或隔离执行环境。

## 语义路由协议

`assessRules` 同步计算本地推荐。桌面端用 `suggest` 的 `withScope` 选项获取本次允许比较的名片及指纹。只有用户点击「语义推荐」才调用 `semanticSuggest`。后台先核对指纹，再用 `advisorySpec` 在独立临时目录启动内置 Agent。请求受 `timeoutSeconds` 限制，最多 30 秒。外部事件和普通任务预览都不调用模型。

提示最后一行是 JSON 对象，含 `task` 和 `workspaces`。每张名片只有 `id`、`label`、`summary`、`keywords`。回复示例如下。

```json
{"space":"notes","confidence":0.91,"reason":"新手指引属于产品手册的维护范围"}
```

三个字段须各出现一次。`space` 只能是本次候选 ID 或 `null`，`confidence` 在 0 至 1 之间，`reason` 为不超过 160 字的单行文本。无法选择、低于 0.75、格式错误、超时或程序异常时，交由用户手选。路由程序无权指定执行 Agent。用 `node --test test/semantic.test.mjs` 可在本机复现输入、回退、撤销及并发变更场景。

## 气泡生成协议

`previewBubbles` 在本机生成预览。`generateBubbles` 接受 `tone`、`agent` 和用于取消的 `request`，只有所选语气参与构造固定提示。每个工作台同时只运行一次，超时取 `timeoutSeconds` 和 30 秒中的较小值。切换语气、取消、关闭面板或退出会中止进行中的生成。超时和无效输出不会回显原文或自动重试。

回复为一个扁平 JSON 对象，含 `proposal`、`attention`、`success`、`error`、`message`、`note`、`plan`、`busy`、`queued`、`idle` 十个键，各出现一次。每个值须为含汉字的 2 至 11 字短句。生成、保存和读取时均校验字段、字符、长度和敏感用词。只在 `smartBubbles` 操作中保存显示偏好，生成不经过任务调度或事件入库。可用 `node --test test/bubbles.test.mjs` 和 `node scripts/smoke-agents.mjs --bubbles` 验证。

## 一次性跨环境执行

`destination` 校验新旧两种输入，`location` 生成兼容视图。不要用 `target` 拼接主机与容器，也不要单独用 `kind` 判断是否要经 SSH。`ssh` 指定连接节点，`container` 选择 Docker，`root` 在最终环境解析。`resource` 只影响调度。CLI 的 `space add … --ssh dev-01 --docker api-dev` 和工作台使用相同的保存逻辑。

- `launchSpec` 把命令和输入分开。SSH 对每个固定参数做 POSIX 引用，通过 [OpenSSH 连接选项](https://man.openbsd.org/ssh_config)禁用转发、交互和连接复用，严格校验主机。只给本机客户端必要环境，不把模型变量或自定义 `passEnv` 带给传输进程。自定义程序和 SSH 配置由本机用户信任，不要把凭据写进静态参数。
- `prepareDocker` 按[执行节点的 Docker 配置](https://docs.docker.com/reference/cli/docker/)解析端点，只允许绝对路径的本地 Unix 套接字，后续清空 `DOCKER_CONTEXT` 并固定 `--host`。检查运行状态和完整 ID，仅向该 ID 执行 [docker exec -i](https://docs.docker.com/reference/cli/docker/container/exec/)。目标内用 `sh` 检查物理目录与启动程序，避免 `--workdir` 意外创建目录。检查步骤不接收任务输入。
- 目标就绪后才调用 `beginDispatch`。预检、授权事务和发送共用截止时间。许可、正文和随机结束标记在事务提交后写入 stdin。目标在内存中读到完整结束标记才启动 Agent。标准输入模式用 shell 内置 `printf` 送入管道，ZCode 在目标端转换成参数。
- 包装命令从 stderr 回报本次调用的退出状态。只接受放行后唯一且位于末尾的完整回报，退出码范围为 0 到 255，同时要求客户端正常退出。非零退出或空结果属于可确认的失败。不能从任意 stdout、错误文本、取消信号或 SSH 客户端退出码推断目标已停止。只向用户返回受控诊断，避免在日志和通知里复述目标 stderr 或远端返回的正文。
- 测试注入的一次性 runner 在调用时即视为可能收到输入。真实传输路径需覆盖输入前和输入后两种失败，分别断言 `not_sent` 和 `unverified`。新增执行器不得将原始错误自行标记为 `target_exit`。

## 调度与存储

1. 新任务为 `proposed`。本机批准后变为 `queued`。`planOf` 记录工作区、实际 Agent、适配器覆盖、节点、连接、容器与固定 ID、目录、共享资源、权限、引用策略、个人授权、摘要、库和输入指纹。指纹绑定正文与实际摘录。领取、准备命令和交付前复核，交付时还要比对准备命令时保留的完整快照。不匹配则退回待确认，清除失效授权，避免工作区看板导出未获确认的正文。
2. 同一数据目录的后台由 `daemon.lock` 串行化。在 `BEGIN IMMEDIATE` 内用 `resourceIndex` 同时检查运行中和待核实任务。相同环境的父子路径互斥。挂载和 SSH 别名用同一个 `resource` 显式关联。控制机无法可靠发现未登记的别名。调度器、编辑、重试与等待原因都要遵守占用。
3. 默认并行 2 个，含规划任务。`parallel` 可设为 1 至 8，`timeoutSeconds` 为 1 至 86400 秒，默认 1200。规划上限 180 秒。配置错误时停止新派发，已开始的任务仍可取消。
4. `cancel` 记录意图。`settle` 仅处理仍在运行的任务。确认未发出或有可靠终态时可释放。SSH 和容器缺少退出证据、本机进程组未确认停止、派发后后台崩溃均进入 `unverified`。`recover` 保留该状态，禁止重放。只有本机 `verify` 显式确认目标已停止才可手动解除。待核实不计入并发，不可重试。单次 stdout 超过 2 MB 就停止接收，结果保留首尾约 4.8 万字符。
5. `SUPER_POKEMON_NOTE {"kind":"knowledge","body":"结论和依据"}` 仅在回答末行解析一条。`kind` 还可以是 `memory`。凭据检测和格式校验通过后成为候选，最多 1600 字。用户审核后才写入 Markdown。

### v2 到 v3

`store.mjs` 使用 SQLite WAL 和 `synchronous=FULL`。迁移在写事务内重新读取 `user_version`，与后台争用同一个锁。旧版后台在线时中止升级。按原 `kind` 将 `target` 拆到 `ssh` 或 `container`，保留工作区 ID 和外键。重建 `single_writer` 使其覆盖 `running` 和 `unverified`，创建 `job_dispatch`，提交前执行 `foreign_key_check`。异常回滚，退出迁移时恢复外键约束。旧版查询不得将新占用当成空闲，禁止手动降低结构版本。

迁移前检查活动任务的工作区、目标类型、权限和引用格式。缺少派发记录的旧版运行中任务视为未知，后台恢复时进入待核实。旧快照必须精确匹配原授权字段且未增加跨环境组合、固定 ID 或资源映射。旧授权没有摘录指纹，沿用当时的资料范围，但预检期间实际摘录发生变化仍要重新确认。旧历史不补造执行时间或目标端终态。

并发首次打开时原子创建默认配置，切换 WAL 遇到短暂写锁可重试。旧连接即使在迁移前已打开，缺少解除依据的恢复更新也会被 `require_dispatch_release` 拒绝。任务和规划的结果落库遇到 `SQLITE_BUSY` 时只重试数据库事务，不再次调用执行器。

### 监控数据

`job_routes` 随任务提交写入原推荐、初次选择，记录后续编辑和配置复核次数。任务表的 `space`、`agent` 始终表示当前选择。`execution_records` 用 `(kind, ref)` 区分任务与规划，在相同事务中保存入队、开始、结束时间和本次超时上限。反馈、取消请求和下游重试都会更新 `updated`，不能用它计算历史耗时。

| 本机命令 | JSON 内容 |
| --- | --- |
| `spm monitor` | `online`、`blocked`、`paused`、`limit` 和 `running`、`queued`、`unverified`、`recent`。排队项的 `reasons` 可同时含多条限制，`job` 或 `plan` 指向占用者。待核实项含目标、风险和核实命令 |
| `spm job N` | `route` 区分 `recommendation`、`initial`、`selected`，另有 `promptEdited` 和 `reviews`。确认时补做的语义判断保存在 `followup`。`execution` 保存计时，`destination` 为目标，`dispatch` 记录派发、连接、终态与解除 |
| `spm plan-show N` | `execution` 是规划本身的执行记录。返回的每个步骤仍由用户单独确认 |

`dispatch` 的 `dispatched` 记录放行输入前的提交，`cancelRequested` 记录取消意图，`connection` 与 `disconnected` 记录本机观察到的连接状态及时间。`outcome` 可为 `unknown`，`containerId` 记录实际容器。`released`、`basis`、`reason` 区分未发送、目标退出、本机退出、用户核实。核实后执行耗时截至本机断开或发现中断，核实时间另记。

时间戳使用 Unix 毫秒，`timeoutSeconds` 使用秒。配置不可读时 `monitor` 仍可查队列，返回 `blocked: true`、`limit: null`。仍可在本机查看详情、取消或核实。单项详情含任务正文和结果，本地 CLI 的 `job` 还保留兼容字段 `plan`，可能含路径和自定义参数。对外分享前请检查内容。工作台不会把这些字段透传给桌宠。

## 复现测试

```sh
npm run test:syntax
npm test
npm run test:dsh
npm run test:ui
npm run test:agents
npm run pack:plugin
npm run test:desktop
npm run test:release
```

- `npm test` 使用临时目录和 Node 自带测试器，覆盖消息格式、重连和重放、反馈、索引与迁移、任务状态、路由追踪、并发与排队原因、旧库兼容、子进程、规划和独立后台的完整循环。
- `node --test test/{dispatch,jobs,store,targets,transport}.test.mjs` 集中复现 0.5.0。可控执行器覆盖取消、超时、截断输入、断线、重启和迟到结果。真实临时 SQLite 覆盖 v2 迁移、回滚、并发打开与领取。临时 SSH 和 Docker 程序覆盖四种组合。独立后台测试在本机或模拟容器收到输入后强制退出并重启，验证共享目录继续等待、无关任务可运行。
- `test:dsh` 用本机终端 dsh 临时 profile 离线安装并加载插件。`test:desktop` 用 Desktop 自带的 CLI 与临时 profile，检查正式 tgz 的命令、工具、图标、会话事件与 `/spm open`。不调用真实模型。
- `test:ui` 在 macOS 依次打开四个临时实例。第一个实例使用仅含测试程序的 PATH，走正式模式的气泡生成、超时和异常回退。三个演示实例覆盖首次使用、SSH + Docker 配置、预览、跨挂载等待、核实后恢复、监控与改派、语义授权与推荐、待确认任务、气泡生成和点击跳转。实际点击 WKWebView 页面，检查最小窗口和两种桌宠尺寸，保存 `.build/screens` 截图。测试结束会关闭窗口。
- `test:agents` 使用本机 CLI、临时 HOME、假登录信息和只允许本机回环端口的固定响应服务器。检查普通任务、规划、语义路由和气泡生成四种调用。未安装的 CLI 会标注跳过。Qoder 另用 `npm run test:qoder -- /path/to/qoder` 在禁网环境核对参数，预期止于登录。
- `test:release` 检查校验和与可执行入口，从解包后的插件和应用分别离线验证智能气泡生成与保存、语义推荐、防重复提交，以及 SSH + Docker 任务的容器身份记录、中断恢复和手动核实。用空白的临时 desktop 配置验证安装与卸载命令，并解压 ZIP 验证签名、应用启动、重复唤起、单实例与退出。发布脚本只产生本地文件，不上传到 npm 或 GitHub。

以下集成测试可按需运行。SSH 测试单独的开发依赖不会进入生产包。Docker 测试使用本机已经存在的 `alpine:latest`，不拉取镜像，不挂载目录，完成后关闭临时容器。

```sh
npm --prefix test/ssh ci --ignore-scripts
npm run test:ssh
npm run test:docker
npm run test:docker -- --ssh
```

SSH 测试使用真实 OpenSSH 客户端与通过私有管道连接的临时 ssh2 服务端，密钥在临时目录生成。目标端模拟 Docker，检查目标替换、目录错误、远程引擎和丢失主机密钥。

Docker 测试固定本机 Unix 端点和已有镜像 ID，显式设置 `--pull=never`、只读、禁网与非特权用户。加上 `--ssh` 时，私有 SSH 服务端会调用真实的 Docker CLI，在同一个隔离容器中验证身份、目录和多行输入。测试还会在容器里运行 `sleep`，用 `docker top` 观察取消客户端后的进程状态，确认相关任务仍在等待、无关任务可以领取。仅在停止该测试容器并验证后才核实解除。无需真实远程主机、模型账号或真实工作区。

飞书按官方字段映射模拟事件、就绪、断开和重连，没有接入你的租户。登录项只在临时目录测试写入、语法和移除，不在真实用户环境注册。
