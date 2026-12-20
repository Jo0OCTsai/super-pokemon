# 开发与验证

## 各层职责

| 入口 | 责任 |
| --- | --- |
| `cordis.patch.yml`、`src/plugin.mjs` | dsh bundle、全局会话观察、斜杠命令、工作区工具 |
| `src/events.mjs` | 接收通知、飞书白名单和去重、dsh 状态、可扩展的提议入口 |
| `src/store.mjs`、`src/jobs.mjs` | SQLite WAL、状态迁移、原子认领、授权、反馈 |
| `src/spaces.mjs`、`src/memory.mjs` | 目录边界、文档摘录、Markdown、索引和资料检查 |
| `src/router.mjs`、`src/scheduler.mjs` | 工作区评分、执行器推荐、队列路径互斥 |
| `src/bubbles.mjs`、`web/bubbles.js`、`web/pet.js` | 气泡场景与语气、离线组合、可选模型生成、预览、保存和展示 |
| `src/records.mjs`、`src/monitor.mjs` | 执行时间、并发占用、排队原因、近期结果及详情查询 |
| `web/monitor.js`、`web/monitor.css` | 监控页面、分发记录、计时与异常筛选 |
| `src/plans.mjs` | 在独立临时目录规划，校验结构化回复，事务性创建提议 |
| `src/execution.mjs` | Agent 参数、目标环境、子进程生命周期和输出上限 |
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

## 气泡生成协议

`previewBubbles` 在本机生成预览。`generateBubbles` 接受 `tone`、`agent` 和用于取消的 `request`，只有所选语气参与构造固定提示。每个工作台同时只运行一次，超时取 `timeoutSeconds` 和 30 秒中的较小值。切换语气、取消、关闭面板或退出会中止进行中的生成。超时和无效输出不会回显原文或自动重试。

回复为一个扁平 JSON 对象，含 `proposal`、`attention`、`success`、`error`、`message`、`note`、`plan`、`busy`、`queued`、`idle` 十个键，各出现一次。每个值须为含汉字的 2 至 11 字短句。生成、保存和读取时均校验字段、字符、长度和敏感用词。只在 `smartBubbles` 操作中保存显示偏好，生成不经过任务调度或事件入库。可用 `node --test test/bubbles.test.mjs` 和 `node scripts/smoke-agents.mjs --bubbles` 验证。

## 调度与存储

1. 新任务为 `proposed`。用户通过工作台或本机命令批准后变为 `queued`。审批时保存目标、模式、引用、个人授权、Agent 与覆盖配置，执行前重新比对。
2. 后台以独立数据库的排他事务实现同一数据目录内的单实例。任务在 SQLite 事务内认领。本地父子路径或同一远端目标的父子路径不并行。不同 SSH 别名、挂载别名、容器与宿主映射仍可能指向同一物理目录，请避免重复登记。
3. 默认并行 2 个，含规划任务。`parallel` 可设为 1 至 8，`timeoutSeconds` 为 1 至 86400 秒，默认 1200。规划上限 180 秒。配置错误时停止新派发，已开始的任务仍可取消。
4. 正常退出后记录 `succeeded` 或 `failed`。用户取消记录 `cancelled`。后台发现上次尚在运行的任务时标记 `interrupted` 并提醒核查，不自动重放。单次 stdout 超过 2 MB 就终止，结果保留首尾约 4.8 万字符。
5. `SUPER_POKEMON_NOTE {"kind":"knowledge","body":"结论和依据"}` 仅在回答末行解析一条。`kind` 还可以是 `memory`。凭据检测和格式校验通过后成为候选，最多 1600 字。用户审核后才写入 Markdown。

### 监控数据

`job_routes` 随任务提交写入原推荐、初次选择，记录后续编辑和配置复核次数。任务表的 `space`、`agent` 始终表示当前选择。`execution_records` 用 `(kind, ref)` 区分任务与规划，在相同事务中保存入队、开始、结束时间和本次超时上限。反馈、取消请求和下游重试都会更新 `updated`，不能用它计算历史耗时。

| 本机命令 | JSON 内容 |
| --- | --- |
| `spm monitor` | `online`、`blocked`、`paused`、`limit` 和 `running`、`queued`、`recent`。排队项的 `reasons` 可同时含多条限制，`job` 或 `plan` 指向占用者 |
| `spm job N` | `route` 区分 `recommendation`、`initial`、`selected`，另有 `promptEdited` 和 `reviews`。`execution` 是该次执行记录 |
| `spm plan-show N` | `execution` 是规划本身的执行记录。返回的每个步骤仍由用户单独确认 |

时间戳使用 Unix 毫秒，`timeoutSeconds` 使用秒。配置不可读时 `monitor` 仍可查队列，返回 `blocked: true`、`limit: null`。监控快照仅读取摘要，包含标题和错误片段。单项详情含任务正文和结果，本地 CLI 的 `job` 还保留兼容字段 `plan`，可能含路径和自定义参数。对外分享前请检查内容。工作台不会把这些字段透传给桌宠。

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
- `test:dsh` 用本机终端 dsh 临时 profile 离线安装并加载插件。`test:desktop` 用 Desktop 自带的 CLI 与临时 profile，检查正式 tgz 的命令、工具、图标、会话事件与 `/spm open`。不调用真实模型。
- `test:ui` 在 macOS 依次打开四个临时实例。第一个实例使用仅含测试程序的 PATH，走正式模式的气泡生成、超时和异常回退。三个演示实例覆盖首次使用、监控与改派、气泡生成和点击跳转。实际点击 WKWebView 页面，检查最小窗口和两种桌宠尺寸，保存 `.build/screens` 截图。测试结束会关闭窗口。
- `test:agents` 使用本机 CLI、临时 HOME、假登录信息和只允许本机回环端口的固定响应服务器。检查普通任务、规划、语义路由和气泡生成四种调用。未安装的 CLI 会标注跳过。Qoder 另用 `npm run test:qoder -- /path/to/qoder` 在禁网环境核对参数，预期止于登录。
- `test:release` 检查校验和与可执行入口，从解包后的插件和应用分别离线验证智能气泡生成与保存。用空白的临时 desktop 配置验证安装与卸载命令，并解压 ZIP 验证签名、应用启动、重复唤起、单实例与退出。发布脚本只产生本地文件，不上传到 npm 或 GitHub。

选择性运行以下两项集成测试。SSH 测试单独的开发依赖不会进入生产包。Docker 测试使用本机已经存在的 `alpine:latest`，不拉取镜像，不挂载目录，完成后关闭临时容器。

```sh
npm --prefix test/ssh ci --ignore-scripts
npm run test:ssh
npm run test:docker
```

SSH 测试使用真实 OpenSSH 客户端与通过私有管道连接的临时 ssh2 服务端，密钥在临时目录生成。它没有验证你的远程主机、权限或登录。飞书按官方字段映射模拟事件、就绪、断开和重连，没有接入你的租户。登录项只在临时目录测试写入、语法和移除，不在真实用户环境注册。
