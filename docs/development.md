# 开发与验证

## GitHub Actions 与 macOS 发布

在 [macOS CI and Release](https://github.com/Jo0OCTsai/super-pokemon/actions/workflows/macos.yml) 查看构建。工作流使用 Node.js 24，在 Apple Silicon 上运行 `npm run test:syntax` 和 `npm test`。两台 macOS 构建机分别用 `npm run pack:plugin` 编译对应架构的 Swift 应用、封装运行时和插件，再用 `npm run test:release` 验证解压后的应用和命令行。主项目没有需要安装的 npm 依赖。

| 操作 | 结果 |
| --- | --- |
| 向 `main` 提交 Pull Request | 运行检查和两种架构的打包验收 |
| 推送到 `main`，或手动点 **Run workflow** 并留空 `draft_tag` | 可在运行页面的 **Artifacts** 下载通过验收的 ZIP，保留 7 天 |
| 选择 `main` 手动运行，填写未占用的 `draft_tag`，如 `v1.0.0-m5` | 所有检查通过后生成 [Release 草稿](https://github.com/Jo0OCTsai/super-pokemon/releases)，核对附件后可在 GitHub 发布 |
| 推送形如 `v1.0.0` 或 `v1.0.0-rc.1` 的 Git 标签 | 所有检查通过后自动公开发布，带后缀的版本标记为预发布 |

先核对 `package.json` 的 `version` 和 `src/session-spec.mjs` 的 `sessionClientVersion` 一致。标签中 `v` 后的三段数字必须与包版本相同。后缀仅用于区分 GitHub 预发布版本，应用内部保留三段数字。草稿和直接推送标签是两种发布入口，同一版本只选一种。工作流使用仓库内置的 `GITHUB_TOKEN`，仅发布任务申请 `contents: write`，不需要配置个人令牌。

例如，从已测试的提交直接发布一个新的候选版，先确认这个标签尚未使用。下列推送会触发公开发布。

```sh
tag="v$(node -p "require('./package.json').version")-rc.1"
git tag -a "$tag" -m "Super Pokémon $tag"
git push origin "refs/tags/$tag"
```

Release 附件包括两个 ZIP 和一份 `SHA256SUMS`。Apple Silicon 选 `arm64`，Intel 选 `x64`。每个 ZIP 都包含独立应用、对应架构的 dsh 插件、演示脚本、手册和示例。确认下载页面属于 `Jo0OCTsai/super-pokemon`，将所选 ZIP 和同一次发布的 `SHA256SUMS` 放在同一目录，执行以下命令，确认对应文件显示 `OK`。

```sh
shasum -a 256 -c --ignore-missing SHA256SUMS
```

直接下载 Actions 产物时，用 `shasum -a 256 文件名.zip` 与该次运行中上传步骤的 SHA-256 比对。GitHub 构建沿用临时签名，尚未接入 Developer ID 和 Apple 公证。校验和用于确认文件完整性，macOS 仍可能阻止打开。正式分发前参见[签名和后续公证](#签名和后续公证)。

## 独立应用构建

M5 保留 1.0.0 的包版本、会话握手与 v8 兼容格式，复用现有设置、路由与计划。用 `SPMMilestone=M5` 标记应用。原生编译缓存和打包暂存放在 `.build/m5/`，本地输出默认写到 `dist/1.0.0-m5/`，保留原版、M1、M2A、M2A-R2、M2B、M3 和 M4 套件。构建机需要 Node.js 24+、npm、macOS、Swift 和 Apple Command Line Tools。最终用户打开应用和练习无需这些开发工具。

```sh
mkdir -p .build
work="$(mktemp -d "$PWD/.build/verify-m5-XXXXXX")"
export SPM_BUILD_DIR="$work/native" SPM_UI_SCREEN_DIR="$work/screens"
export SPM_DIST_DIR="$work/kit"
mkdir -p "$work/home"
export HOME="$work/home" CFFIXED_USER_HOME="$work/home"
unset CODEX_HOME CODEX_SQLITE_HOME CODEX_API_KEY OPENAI_API_KEY OPENAI_BASE_URL SUPER_POKEMON_HOME
unset DSH_HOME CLAUDE_CONFIG_DIR PI_CODING_AGENT_DIR PI_CODING_AGENT_SESSION_DIR
npm run build
npm run test:syntax
npm run test:onboarding
npm run test:tools
npm run test:discovery
npm run test:m3
npm run test:m4
npm run test:m5
npm run test:m5-scale -- --wide
npm run test:m5-scale -- --reader
npm run test:m5-scale -- --window
npm run test:m5-agents
npm run test:missions
npm run test:workflows
npm run test:workflow-recovery
npm run test:handoffs
npm run test:artifacts
npm run test:sessions
npm run test:runner
npm test
npm run test:ui
npm run test:ui-onboarding
npm run test:ui-tools
npm run test:ui-discovery
npm run test:ui-codex
npm run test:ui-sessions
npm run test:ui-environments
npm run test:ui-missions
npm run pack:plugin
npm run test:ui-m5 -- "$SPM_DIST_DIR/super-pokemon.app"
npm run test:ui-m4 -- "$SPM_DIST_DIR/super-pokemon.app"
npm run test:ui-m3 -- "$SPM_DIST_DIR/super-pokemon.app"
npm run test:ui-m3-new -- "$SPM_DIST_DIR/super-pokemon.app"
npm run test:upgrade-onboarding
npm run test:release
```

升级测试可执行 `npm run test:upgrade-onboarding -- dist/1.0.0/super-pokemon.app "$SPM_DIST_DIR/super-pokemon.app"`。不带参数时依次用 dist 中 1.0.0、M1、M2A、M2A-R2、M2B、M3 和 M4 的旧包准备临时资料，经新版启动，发现、重试和清除后比较原有数据。在安装对应工具的机器上另跑 `npm run test:dsh` 和 `npm run test:desktop`。前台窗口测试串行运行。不要直接把个人数据目录作为夹具。

### M5 进展与协作的隔离测试

先从空白环境启动，保留本机 Node、Git、所测 CLI 和系统工具所需的 PATH。上面的综合清单也含需要额外工具或账号的历史脚本。仅验证 M5 不需要这些联网步骤。禁用自动登录和代理配置，临时 HOME、临时目录及测试用工作区均独立。不要借用个人登录或生产节点。

- `test:m5` 运行 `test/*m5.test.mjs`。覆盖空库、日历和夏令时、明确重试与多轮归并、停止与回执、工作流修订、授权变化、项目隔离、只读连接、提醒和报告。SQL 样本只检验判定。另以真实 Node 进程、Git 副本和实测记录验证成功与失败。
- `test:ui-m5` 需要 macOS 图形会话。先用两套独立库操作空状态和长列表，再由原调度器驱动一次完整协作。`-- /路径/super-pokemon.app` 使用包内窗口、前端和控制逻辑。脚本只拷贝到临时测试目录。`-- --collaboration` 可单跑第三段。第四段从内置临时库完成三项目模拟流程，单跑使用 `-- --practice`。截图在 `SPM_UI_SCREEN_DIR`。测试保存面板使用临时目录的固定文件名，不读写个人剪贴板。
- `test:m5-agents` 需要兼容的 Codex CLI 和 dsh。使用独立配置、随机本机端口、固定 Responses / Chat Completions 回环和单文件 MCP 测试读取器。检查三套随机标记、实际修改、同版测试及审查、交接回执和原目录，详见[可复现实例](../examples/m5-collaboration.md)。无需账号或外网。
- `test:m5-scale` 在临时库写入 400 个项目、10 万条普通任务、3,000 个目标和 1,200 个原生会话摘要。分别加 `-- --wide`、`-- --reader` 和 `-- --window`，在不同进程对比全范围分页、后台只读线程、主线程定时器间隔和实窗响应。macOS 可用 `/usr/bin/time -l node --expose-gc scripts/measure-progress.mjs --reader` 记录峰值。报告中区分数据库与 DOM 时间，详见[测量条件和结果](verification-m5.md)。
- `test:upgrade-onboarding` 逐一从七套旧资料启动。`test:release` 核验应用、插件和 ZIP 的文件、手册内链、运行时与真实 Git 交付示例，通过解包后的 CLI 验证成果、测试与审查显示。它还用包内 Node 在 ZIP 样例的临时副本上复现两个调用端的失败，仅改参数名后重跑原测试，核对本地解析和特殊字符。独立签名、公证与外部发布另行处理。

### 按任务选择工具

- `npm run test:m4` 用隔离的程序、数据库和回环协议验证[场景 A–K](verification-m4.md)。另有真实临时工作树、受控退出、按文件交接与故意破坏记录的测试。运行 `test:ui-environments` 可在 780 × 580 窗口核对归档交接与长名单。`test/transport.test.mjs` 跨真实子进程检查相同与改变的 `passEnv`，不把代理凭据传给客户端脚本。
- `npm run test:ui-m4` 从源码运行，也接受 `-- /路径/super-pokemon.app`。需要 macOS、兼容的 Codex CLI 和 dsh。脚本使用隔离配置和仅回环服务，启动工作台、输入中文、在额度错误后并发刷新推荐、检查长名单和 780 × 580 窗口。服务端核对真实文件、逐个请求、知识、交接和原生会话。前台用例串行运行。
- `npm run test:tools-codex -- /本机缓存目录` 从本地 `0.179.0.tgz` 和 `0.180.0.tgz` 验证签名、升级回退、并存状态及隔离调用。另可运行 `npm run test:ui-managed-tool -- /本机缓存目录/0.180.0.tgz "$SPM_DIST_DIR/super-pokemon.app"`。使用官方的 Apple Silicon 包。不要为测试提供个人账号或真实密钥。
- 新增适配器先在 `harness.mjs` 和 `session-spec.mjs` 定义真实启动参数与协议。在 `tool-registry.mjs` 和 `tools.mjs` 提供可验证的安装与版本路径。把官方来源、适配器、实测事件和已开放能力分别写进[矩阵](harness-capabilities.md)。必要能力为未知时不得自动选择。端到端试过之前不要把版本检查称为调用验证。
- `.harness-key` 是本机资料库在需要比对环境覆盖时生成的 32 字节随机文件，权限 0600。备份时随该私有目录保存，不随应用打包。缺失、替换、权限异常、账号、服务或版本发生变化时重新检查，不能跳过批准指纹。

下面以项目 ID `mobile` 为例。前两条只查看本机结果。兼容入口 `suggest` 中的 `agent` 仍是原项目路由的线索，不能据此跳过 M4 安装和权限检查。`recommend` 在分析权限下给出建议，`preview` 核对 CLI 实际将采用的项目权限。`preview-job` 用于已有待确认任务和交接草稿。

```sh
node bin/super-pokemon.mjs recommend mobile "排查移动端图片加载失败"
node bin/super-pokemon.mjs preview mobile "排查移动端图片加载失败" --instance dsh:external
node bin/super-pokemon.mjs preview-job 42
```

确认目标后才能用 `ask --space mobile --instance dsh:external "排查移动端图片加载失败" --run --stamp <同一预览指纹>` 或 `approve 42 --stamp <草稿预览指纹>`。如果核对草稿时指定了新实例，批准时需使用同一 `--instance`。新会话支持 `session new --space mobile --instance dsh:external`。命令调用可能产生费用。不要用这些示例向真实账号试发任务。

### 首次任务专项验证

完整验证需要一台可显示原生窗口的 Apple Silicon Mac、已有兼容的官方 Codex 程序和七个历史安装包。干净环境可以只跑离线测试和 `SPM_ONLY_MANUAL=1 npm run test:ui-discovery`。请用清空环境后仅保留必要工具路径的临时 HOME，避免继承私人配置、服务地址或令牌。窗口测试由开发脚本启动，在副本中注入驱动，不修改签名资源。

- `npm run test:m3` 覆盖首次预览与恢复、范围、授权期间内容变化、重复确认、文件和笔记生命周期及推荐对照。`scripts/recommend-cases.mjs` 保存新增问题，规则冻结后独立编写。保留 `dist/1.0.0-m2b/super-pokemon.app` 可在同轮只读加载旧版路由，缺少时只对当前实现做断言。
- 随包的 `examples/移动端` 可以复制到临时目录，用 `swift run CheckCache` 检查相同、不同和空 ID。无需 XCTest 或外部依赖。不要直接在套件里生成构建文件。
- `npm run test:ui-m3` 使用源码，也可指定应用。先从上述样例复制源码和检查程序，向副本追加随机标记并在独立目录编译运行，用 `node --test` 单独核验无 README 的项目。在临时库生成三条合成历史，通过真实程序发现，走澄清、草稿和重启。只允许访问回环，使用虚构登录、固定回答和只能读取指定样本的本地工具。在无 README 项目让 Codex 尝试运行 `node --test`。校验工具调用的真实回执与页面状态，单列 macOS 拒绝嵌套沙箱的情况。宿主独立测试结果不能填充工具记录。脚本核对两次送给服务的输入、文件标记、知识与 HTTP 额度故障。修改原始依据后再次启动，检查停止召回、重新核对、编辑、归档、删除和无额外派发。
- `npm run test:ui-m3-new -- "$SPM_DIST_DIR/super-pokemon.app"` 使用已打包应用。先在独立空库从无项目草稿开始，重开后添加文档目录、套用建议并往返工具页。再换一套全新资料，首轮隐藏系统开发工具，完成练习。第二次使用原资料库和临时安装的官方程序完成两项任务。托管包的下载、安装和取消登录另见下文。自动化不使用用户账号，不承担真人计时或模型质量验收。
- `scripts/ui-first-task.js` 负责真实窗口点击、中文输入、大小切换和截图。`scripts/smoke-first-task.mjs` 在宿主校验服务请求和数据库。打开回归截图检查文字、滚动及关闭弹窗后的恢复。截图仅使用临时样本，见[实测记录](verification-m3.md)。
- 改动 `web/task.js` 和 `src/task-flow.mjs` 时保留原 `projectPreview`、`projectDraft`、CLI 预览摘要和队列校验。改动 `src/project-match.mjs` 时对照批次与日常两种范围，先冻结规则再测一组新题。增加可查看文件类型时先补 `test/evidence.test.mjs` 的越界、文件替换、凭据及过期用例。`web/result.js` 不解释回答为真实事件。

### 项目发现专项验证

- `npm run test:ui-discovery-remote` 在隔离的原生窗口中，使用临时 SSH 和 Docker 客户端验证别名、容器、Claude Code 与 ZCode 的记录合并、ZCode 外部线索、四环境同名目录、批量登记、任务草稿和中途返回。包含在完整的 `test:ui-discovery` 中。每次截取引导界面时同时验证 DOM 和原生窗口点击命中。
- `npm run test:discovery-live` 需要 `test/ssh` 的测试依赖、本机 Docker Unix 套接字与已有的 `alpine:latest` 镜像。OpenSSH 对端只走标准输入输出，使用临时密钥与专用配置。Docker 启动一次无网络、只读根文件系统、无主机挂载的临时容器，用来验证本机和 SSH 两条路径，不拉取镜像。无 Node.js 时核对缺少运行时的提示及保留的目录候选。可用 `npm run test:discovery-live -- node:24-alpine` 指定已有的带 Node.js 的镜像，增测两条路径中的 Claude Code 会话发现。结束后只移除该容器。
- `npm run test:discovery-zcode` 用已安装的 ZCode、隔离的临时 HOME 和本机回环测试服务生成索引，再从只读连接验证目录。`npm run test:discovery-agents` 另用合成 ZCode 索引和真实工具生成的样本，比对读取前后文件与隐私边界。
- `npm run test:discovery-claude` 只在一次测试调用中去掉 `--no-session-persistence`。真实 Claude Code 使用临时 HOME、`CLAUDE_CONFIG_DIR` 和本机回环测试服务生成记录，内置读取器必须找回原始工作目录。常规任务和发现功能不会为此开启会话保存。`test/discovery-remote.test.mjs` 还核对目标脚本的原始输出，确保先投影再传输。

- `npm run test:discovery` 包含目录边界、真实临时 Git 工作树、失效预览、重复提交、协议拒绝、去重和本地任务推荐。新问题在 `test/discovery-recommend.test.mjs`，项目资料在 `scripts/discovery-samples.mjs`。不要把题目写回资料。全量 `npm test` 包含这些用例。
- `npm run test:discovery-agents` 需要 macOS 和已验证的外部 Codex。脚本只写自己创建的临时 HOME。由官方程序在禁网环境初始化空索引，用合成记录验证分页、不同安装的数据边界和读前读后的内容及修改时间。使用可见的受支持 dsh、Desktop、Pi、ZCode 和 Claude Code。用 `npm run test:discovery-agents -- /缓存目录` 增测下文两个官方托管包。仅该测试进程替换下载流，不下载模型。
- `npm run test:ui-discovery` 先在没有工具和外网的沙箱验证手动流程，再用独立临时 HOME、真实 Codex 列表与合成记录走工作台。真实列表进程自行启用每个来源的只读沙箱。手动部分设置 `SPM_ONLY_MANUAL=1`，仅工具部分设置 `SPM_ONLY_HISTORY=1`。可带参数 `-- "$SPM_DIST_DIR/super-pokemon.app"`，使用实际包内运行时、后端和原生窗口。测试脚本和截图不注入生产应用。计时从首次点击到首次任务预览，包含脚本等待和中途截图，不计真人阅读、选择与思考。
- Claude Code 默认使用内置读取器。只有在**启动工作台的进程**中显式提供 `SPM_CLAUDE_SDK` 的绝对路径才使用官方 SDK，避免邻近 npm 包改变读取范围。仅接受 `@anthropic-ai/claude-agent-sdk@0.3.357` 中已固定大小和 SHA-256 的 `sdk.mjs`。指定文件校验失败时停止该来源，取消变量并重启即可恢复内置方式。发现流程不会安装 SDK。切换 SDK 或 CLI 版本须先核实[能力和读取范围](project-discovery.md)，用隔离样本重跑再更新允许列表。
- 新增来源时，从后端安装实例确定历史范围，不接收界面给出的程序、参数或任意历史路径。只返回受限的目录、时间和去重键。保留序号取消、撤回和单项事务。不要把目录发现加入后台快照、执行审批或会话恢复。

### 接入工具与更新发行清单

- 窗口回归在无外网、无系统工具的独立 HOME 里模拟授权，能检查账号与调用分离、保留原草稿和显式分发。另用 M1 的应用路径运行一次升级测试，覆盖无 Agent 的原版草稿。
- 外部工具和账号协议的测试使用独立目录。生产登录、系统钥匙串写入、真实授权页和模型账单由用户[单独验收](verification-m2a.md#尚需真实用户验收)。禁止将授权地址、密钥或授权码写入日志和截图。
- 在 [Codex 平台包元数据](harness-selection.md#托管发行链) 中核对两个固定版本的 `dist.tarball` 与 `dist.integrity`。以 `0.179.0.tgz` 和 `0.180.0.tgz` 命名放在同一缓存目录，执行 `npm run test:tools-codex -- /缓存目录`。只在该测试进程内用缓存作为下载流，继续执行完整安装校验。限制网络为本机回环，使用全新外部 profile、临时虚构凭据和固定回答，不需要个人账号。
- 原生窗口实测用 `npm run test:ui-managed-tool -- /缓存目录/0.180.0.tgz`。末尾另加 `"$SPM_DIST_DIR/super-pokemon.app"` 可切换到打包后端、内置运行时、原生程序和页面。脚本在临时目录注入窗口操作与下载流，依次退出、重启、确认安装、发起并取消官方登录、卸载。不会打开系统浏览器。通过 `SPM_UI_SCREEN_DIR` 收集图片，测试驱动不进入应用。
- 可选的联网验收用 `npm run test:tools-download -- "$SPM_DIST_DIR/super-pokemon.app"`。使用打包后的私有 Node、正式下载 URL 和独立临时资料库，下载约 294 MB。安装、更新、回退、卸载后再验签应用。此检查不会登录或启动模型，不包含在默认测试中。
- 接入相关变更还要跑 `npm run test:ui-sessions`、`npm run test:ui-codex`。后者需要已安装兼容的官方程序，使用临时配置和回环服务。全量用例若因主机负载出现超时，可用 `node --test --test-concurrency=2 test/*.test.mjs` 复查，保留原断言和时限。
- 更新 [固定清单](../src/tool-install.mjs) 前核实官方主包的可选依赖、平台包大小、SHA-512、文件布局、每个 Mach-O 的 SHA-256、团队 ID、签名链及最低系统要求。逐版核对 App Server 类型、取消、工作区沙箱和会话恢复。保留可升级的旧版本记录。不可使用动态 latest、自动执行包脚本或关闭校验。

### 运行时来源与校验

- `scripts/bundle-runtime.mjs` 使用 [Node.js 24.24.0 LTS 官方发布记录和摘要](https://nodejs.org/en/blog/release/v24.24.0)。按架构固定 macOS 归档、未重签的可执行文件和许可证三份 SHA-256。首次构建通过 HTTPS 获取官方压缩包并缓存到 `.build/runtime/`。离线构建可设置 `SPM_NODE_ARCHIVE=/绝对路径/node-v24.24.0-darwin-arm64.tar.xz`。任何来源都先校验私有副本，再解压指定的两个文件。校验失败时停止，不改用本机可执行文件。
- 验证原始签名的 Apple 信任链、标识 `node` 和团队 `HX7739G8FX`。用 `lipo`、`vtool`、`otool` 检查架构、最低版本及系统动态库。只打包 Node 可执行文件和[完整许可及第三方声明](https://raw.githubusercontent.com/nodejs/node/v24.24.0/LICENSE)，不带 npm、工具账号或用户配置。升级运行时时重新核实来源、签名团队、架构、最低系统版本与许可，并复跑离线验收。
- 内部程序位于 `Contents/MacOS/spm-runtime`。复用现有 ES 模块、SQLite、工作线程和子进程模型，代价是更大的应用包。启动器、私有运行时和 dsh 预编译组件分别签名。仅运行时启用 JIT 权限，不继承原 Node 的调试等额外权限。先签嵌套代码，记录重签后的摘要，再签应用。深度校验只用于验签。参见 [Apple 对应用内代码位置的说明](https://developer.apple.com/documentation/xcode/embedding-nonstandard-code-structures-in-a-bundle)。
- `Contents/Resources/runtime.json` 记录来源、上游摘要、内置摘要和实测 SQLite 版本。应用内和 ZIP 顶层都附有 `Node-LICENSE.txt`。打包后运行 `super-pokemon.app/Contents/MacOS/SuperPokemon --check-runtime`，无须启动后台即可验证 SHA-256、Node 版本及 SQLite。打包探针还实际读写中文、提交事务并创建工作线程。

### 签名和后续公证

默认本机构建为 ad hoc 签名，启用 Hardened Runtime。具备发布资格的构建机可用 `SPM_SIGN_IDENTITY` 传入完整的 Developer ID Application 证书名，脚本会请求安全时间戳。未提供身份时不会自行查找和使用个人证书。构建命令不会提交公证或对外发布。

公开分发前需要在证书环境核对团队、时间戳、嵌套程序及权限，按 [Apple 公证流程](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) 单独提交并检查结果，装订并验证票据。重新制作含已装订应用的 ZIP，更新校验和。使用带下载隔离标记的真实下载件，在全新账号和最低受支持系统验收 Gatekeeper、首次打开、离线重启和插件。还需单独审查插件压缩包中的预编译程序。当前验证情况见 [M1 记录](verification-m1.md)。

## 1.0.0 开发入口

先看[编排决策与数据模型](superagent-design.md)、[源码分工](architecture.md#100-可恢复的工作流)和[计划约束](workflows.md)。只用临时项目、独立 HOME 和本机测试服务。涉及分发或模型的手工操作要核实目标和费用。新增自动化检查不需要生产服务器或付费模型。Node.js 24，Git 2.40+。原生界面与受限模型联调使用 macOS。SSH 测试使用开发依赖中的私有对端，Docker 测试需要本机已有的受信 Alpine 镜像。

```sh
npm run test:syntax
npm test
npm run test:missions
npm run test:workflows
npm run test:handoffs
npm run test:workflow-recovery
npm run test:mission-scale
npm run test:mission-soak
npm run test:superagent
npm run test:ui-missions
```

- `npm test` 收集 `test/*.test.mjs`。四个按功能过滤的专项入口方便定位。它们与全量及彼此有交集，不要把次数相加。`test:ui-sessions` 和完整 UI 套件也有重叠。
- `test:mission-scale` 在临时 SQLite 建立历史、长图与提议，检查空闲写入次数和读取开销。另有 `test:mission-soak`，使用两个数据库连接、强制 GC 采样与真实的 15 秒定期核对，额外运行十分钟。计时仅是本机样本。
- `test:workflow-recovery` 除了故障注入和进程中断，还限制临时 SQLite 的 `max_page_count`，让接收端发布后的回执事务实际遇到 `SQLITE_FULL`。只限制本次测试的连接，无需填满主机磁盘。恢复阶段禁止再次应用同批补丁，检查原接收回执和数据库完整性。
- `test:superagent` 串联五条完整流程及 `test:ssh-handoffs`。后者把交接逻辑用例切换到私有 OpenSSH 传输。五条流程可单跑 `test:mission-agents`（规划、原生审批、开发、验证、审查）、`test:mission-compare-agents`（同基线双实现和独立测试）、`test:mission-rework-agents`（原生会话内返工）、`test:mission-mixed`（跨节点二进制补丁）与 `test:mission-live-mixed`（本机规划与两个 Harness 经 SSH Runner 和 Docker 接力）。Codex、Claude Code 必须已安装。模型内容由回环服务返回。测试驱动只在隔离会话中回答已核实的预期文件请求。
- `test:ui-missions` 自动操作真正的 macOS 工作台。第一段用隔离演示，第二段用非演示数据库、临时 Git 项目、自定义 CLI 夹具及 Node 实测，最后建立 64 步的人工计划，操作依赖跳转和最小窗口。需要截图时先指定独立的 `SPM_UI_SCREEN_DIR`。避免并发运行多个前台界面套件。
- `test/mission-examples.test.mjs` 和 `scripts/release-mission.mjs` 共用 CLI 旅程。验证声明文件、节点策略和三步实际交付。版本修改时同步 `package.json` 与 `sessionClientVersion`，核对插件、握手、CLI 及两个 Info.plist 版本字段。本地测试不会上传或发布。

```sh
npm run build
npm run pack:plugin
npm run test:desktop
npm run test:release
```

`scripts/release-files.mjs` 维护输出位置、必需模块、手册与示例。`scripts/manual-links.mjs` 检查本地链接。ZIP 中的实现链接指向应用内源码。修改手册或截图后也要重新打包及解包核实。基线结果见[1.0.0 验证记录](verification-1.0.0.md)。

## 各层职责

| 入口 | 责任 |
| --- | --- |
| `src/onboarding.mjs`、`web/onboarding.js`、`web/onboarding.css` | 首帧判断、工具状态、选定目录与确认、任务草稿 |
| `src/demo.mjs`、`src/practice.mjs`、`web/practice.js` | 独立临时库、固定来源与版本、拒绝和一次性写入、清理 |
| `scripts/bundle-runtime.mjs`、`scripts/check-bundle.mjs` | 上游校验、嵌套签名、解压复核和损坏样本 |
| `cordis.patch.yml`、`src/plugin.mjs` | dsh bundle、全局会话观察、斜杠命令、工作区工具 |
| `src/events.mjs` | 接收通知、飞书白名单和去重、dsh 状态、可扩展的提议入口 |
| `src/store.mjs`、`src/jobs.mjs` | SQLite WAL、状态迁移、原子认领、授权、反馈 |
| `src/spaces.mjs`、`src/memory.mjs` | 目录边界、文档摘录、Markdown、索引和资料检查 |
| `src/router.mjs`、`src/scheduler.mjs` | 工作区评分、执行器推荐、路径与共享资源互斥、待核实占用 |
| `src/targets.mjs`、`web/targets.js` | 目标校验、旧字段兼容、独立配置节点和运行环境、核实现场 |
| `src/semantic.mjs`、`web/routing.js` | 授权范围、候选预览、语义推荐、取消及提交前复核 |
| `src/bubbles.mjs`、`web/bubbles.js`、`web/pet.js` | 气泡场景与语气、离线组合、可选模型生成、预览、保存和展示 |
| `src/records.mjs`、`src/monitor.mjs` | 执行时间、并发占用、排队原因、近期结果及详情查询 |
| `web/monitor.js`、`web/timeline.js`、`web/monitor.css` | 监控页面、分发记录、增量活动、计时与异常定位 |
| `src/plans.mjs` | 在独立临时目录规划，校验结构化回复，事务性创建提议 |
| `src/harness.mjs`、`src/protocol.mjs` | 适配器、能力选择、启动参数、JSONL 生命周期与最终答案提取 |
| `src/sessions.mjs`、`session-schema.mjs`、`session-ledger.mjs` | 本机可信请求、关系约束、幂等和通过验证的轮次投影 |
| `src/session-spec.mjs`、`session-worker.mjs`、`session-driver.mjs`、`session-wire.mjs` | 准入、启动、原生上下文绑定、双向通信、进程回收 |
| `src/session-codex.mjs`、`session-acp.mjs`、`session-cli.mjs` | Codex App Server、DSH 与通用 ACP、Pi RPC 和 Claude stream-json |
| `src/session-interaction.mjs`、`session-permissions.mjs`、`runner-sessions.mjs` | 有界状态、真实权限请求、决定时效、节点原执行及命令回执 |
| `web/sessions.js`、`web/sessions.css`、`src/session-demo.mjs` | 会话、审批、阅读位置和隔离演示 |
| `src/agent-events.mjs`、`src/activity.mjs` | 安全字段、展示文案、执行尝试、批量写入、游标查询和保留策略 |
| `src/runner-contract.mjs`、`runner-wire.mjs`、`runner-client.mjs`、`runner-checks.mjs` | 校验固定目标、请求指纹、帧和证据，严格 SSH 通道、许可顺序与主动检查缓存 |
| `src/runner-service.mjs`、`runner-runtime.mjs`、`runner-worker.mjs`、`runner-store.mjs` | 节点策略、私有套接字、双库登记、监督进程、取消回执和活动窗口 |
| `src/runner-sync.mjs` | 主动探测、只查原回执、连续前缀导入、持久确认与终态交付 |
| `src/execution.mjs`、`src/process.mjs`、`src/transport.mjs` | 目标检查、SSH 与 Docker 组合、输入许可、进程组、退出证据、超时和输出上限 |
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

## Harness 能力矩阵

下表记录自 0.6.0 起的单次普通任务适配能力。单次任务的 Runner 实测见[下文](#remote-runner-验证)。于 2026-12-21 在 macOS、Node.js 24.21.0 上对照 CLI 帮助、随包协议与官方资料，用临时 HOME、假凭据和本机回环响应测试。`spm doctor` 中的 `agents[id].capabilities` 描述本项目开放的接口，不能推断其他机器、容器上的程序版本或凭据有效性。

| 适配器与本机版本 | 普通任务附加参数 | 流式 / 结构化 | 工具 / 用量 | 已核对的行为 |
| --- | --- | --- | --- | --- |
| Codex 0.179.0 | `exec --json` | 是 / 是 | 是 / 是 | [JSONL](https://developers.openai.com/codex/noninteractive/) 的 thread、turn、item，按[事件定义](https://github.com/openai/codex/blob/main/codex-rs/exec/src/exec_events.rs)处理命令、文件变更、MCP 和用量。只选已结束的 `agent_message`，有 phase 时要求 `final_answer`，还需 `turn.completed`。无 phase 的消息之后若还有工具活动，需等新回答 |
| Claude Code 2.1.282 | `-p --output-format stream-json --verbose --include-partial-messages` | 是 / 是 | 是 / 是 | [非交互参数](https://code.claude.com/docs/en/headless#stream-responses)及[部分消息](https://code.claude.com/docs/en/agent-sdk/streaming-output)。`stream_event` 只表明文本在生成，`assistant.tool_use` 与 `user.tool_result` 按 ID 配对，最终取顶层 `result` 的成功文本，必须同时满足 `subtype=success`、`is_error=false` |
| Pi 0.87.0 | `-p --mode json` | 是 / 是 | 是 / 是 | [JSON 事件](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/json.md)。`message_update` 只取文本状态，`tool_execution_start/end` 关联工具。取最后一轮完整 assistant 文本，避免拼接 `turn_end`、`agent_end` 的重复历史。检查 `agent_settled`、中止与重试结局 |
| DSH 0.2.1-rc.3 | `--profile headless --json` | 是 / 是 | 是 / 是 | [headless](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.md) 的 session、status、tool_call、tool_result、final。本机 `turn_end.reason.kind` 必须完成，`final.text` 给出答案。新版若给出 `final.reason`，也检查它。忽略 thinking。步骤用量可能缺失 |
| ZCode 0.18.4 | 保留 `--prompt` | 否 / 否 | 否 / 否 | [新版自动化说明](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/usage/13-automation.md)提到流式模式。本机帮助只有 `--json`，回环得到一个带 `response` 的多行对象，继续使用已验证的文本调用 |
| Qoder / qodercli 未安装 | 保留 `-p` | 否 / 否 | 否 / 否 | [脚本说明](https://docs.qoder.com/cli/run-in-scripts)列出 `stream-json`，由宿主处理确认请求的行为需单独验证。未在本机验证二进制 |
| 自定义及同名覆盖 | 用户配置的固定参数 | 否 / 否 | 否 / 否 | stdin 输入、stdout 文本交付。不会因输出长得像 JSON 就启用适配器 |

列名分别对应 `streaming`、`structuredEvents`、`toolEvents` 和 `usage`。所有适配器在此版本均为 `interactive=false`、`approvals=false`、`sessionResume=false`。`cancellation=true` 只表示本机可请求停止执行进程或连接，远端停止仍须独立证据。实现不对不支持的协议自动回退重跑。`--output text` 在分发前选用旧文本契约，工作区权限参数不变。规划、语义路由和智能气泡始终按已有分析契约工作。

核对 DSH 时同时检查了本机 `@deepseek-ai/dsh-acp`、`dsh-sdk-app`、`dsh-sdk-jsonrpc-server`、`dsh-sdk-protocol` 和 `dsh-sdk-minimal` 0.2.1-rc.3 的说明及 `dsh --profile acp --help`、`dsh --profile sdk --help`。[ACP 实现](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md)支持 `session/resume`，缺少 `session/load` 和历史更新重放，断开会清理。[SDK 服务](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/server/README.md)另有 stdio JSON-RPC 接口。单次任务保留 headless，0.8.0 的多轮场景单独使用 ACP。

### 扩展结构化适配器

1. 确认安装版本的帮助、权限参数、消息及退出协议。用一次性隔离目录、固定回环响应与虚构身份取得样本，先去除原始路径、密钥、会话标识和正文，再维护 `test/fixtures` 中的脱敏 JSONL。夹具包含合成的并行、失败和隐私探针，不能当成真实会话日志。
2. 在 `harness.mjs` 显式登记内置程序、权限参数、结构化开关和真实支持的能力。为新 ID 同步更新 `agentIds`、必要的本机环境变量白名单及显示名称。自定义覆盖、文本兼容、本机分析三条路径要分别验证。不要为探测版本提交第二次任务。
3. 在 `protocol.mjs` 为一次执行建立独立解码状态。按真实字段处理起止、工具 ID、是否重试和失败条件，分开保存候选答案与可展示的事件。若使用新动作或用量字段，在 `agent-events.mjs` 增加受限映射，保持摘要来自固定词汇。不要把原生事件对象直接传给存储层。
4. 验证 `runProcess` 的 `onEvent` 在输入许可之后、进程退出之前可见，检查 `beforeSend`、权限、预检、退出证据、取消与超时不变。至少覆盖分片、并行、重复、错误尾部、过长行、缺少终态和脱敏。再用私有 SSH、已有镜像及原生界面做集成回归。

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

## 一次性直连执行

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
4. `cancel` 记录意图。直连的 `settle` 仅处理仍在运行的任务。Runner 还可用原执行的可靠停止证据结算待核实任务。确认未发出或有可靠终态时可释放。SSH 和容器缺少退出证据、本机进程组未确认停止、派发后后台崩溃均进入 `unverified`。`recover` 保留该状态，禁止重放。只有本机 `verify` 显式确认目标已停止才可手动解除。待核实不计入并发，不可重试。批处理文本和本机分析仍限制 stdout 为 2,000,000 字节，结构化流按下文的独立上限处理。最终结果过长时只保留首尾约 4.8 万字符。
5. `SUPER_POKEMON_NOTE {"kind":"knowledge","body":"结论和依据"}` 仅在回答末行解析一条。`kind` 还可以是 `memory`。凭据检测和格式校验通过后成为候选，最多 1600 字。用户审核后才写入 Markdown。

### SQLite v2–v6 升至 v7

`store.mjs` 使用 SQLite WAL 和 `synchronous=FULL`。迁移在写事务内重新读取 `user_version`，与后台争用同一个锁。旧版后台在线时中止升级。从 v2 升级时先按原 `kind` 将 `target` 拆到 `ssh` 或 `container`，保留工作区 ID 和外键。重建 `single_writer` 使其覆盖 `running` 和 `unverified`，创建 `job_dispatch`。随后与 v3 一样创建 `execution_runs`、`execution_events` 和索引，为 `spaces` 增加默认为 `auto` 的 `output`。在 v4 基础上添加 `spaces.runner/runnerId/agentVersion`、`runner_keys`、`runner_runs`、`runner_checks` 及 `execution_events.remote_seq` 唯一索引。既有工作区保持直连，快照继续用 `version: 3`，仅显式文本模式添加 `output`。Runner 授权额外绑定实例、版本、适配器摘要、已知的物理身份和执行超时。提交前执行 `foreign_key_check`。异常回滚，退出迁移时恢复外键约束。旧版查询不得将新占用当成空闲，禁止手动降低结构版本。

从 v5 升级时执行 `sessionSchema`。原有 `sessions` 仅保存外部 dsh 状态，新增 `managed_sessions`、`session_turns`、`session_messages`、`session_requests`、`session_commands`，并扩展 `runner_runs` 的交互游标。原连接若尝试将会话变为普通提议会被触发器拒绝。测试检查全新库、版本链、旧库写锁、外键、旧版执行现场和模拟记录隔离。节点系统独立离线升级，见[操作顺序](runner.md#升级与启用交互会话)。

v7 到 v8 追加工作流表、事件、操作、证据与授权。既有分工不转换，不授予执行或交接权限。Runner 两个库 v1–v3 单独离线升级到 v4，在改表前核对原始运行、占用、环境和成果登记。严禁混用备份。步骤见[升级和故障恢复](upgrade-1.0.0.md)。

v6 到 v7 追加 `environment_controller`、`environments`、`environment_operations` 和 `artifacts`，在任务和受管会话上增加可空的环境引用，`spaces.environmentAgents` 保存 Runner 宿主可选的独立环境 Agent 及精确版本，旧记录默认为空表。先保留直接任务的 `single_writer`，再增加 `copy_writer`、副本唯一身份和会话绑定索引，领取触发器校验环境意图。旧任务没有环境，旧工作区不自动迁入新模式。节点服务另行从双库 v1/v2 离线升到 v3，新增相同的环境表和登记簿摘要。检查正式环境前先停用旧写入进程并整体备份，不能修改 `user_version` 绕过迁移。

迁移前检查活动任务的工作区、目标类型、权限和引用格式。缺少派发记录的旧版运行中任务视为未知，后台恢复时进入待核实。旧快照必须精确匹配原授权字段且未增加跨环境组合、固定 ID 或资源映射。旧授权没有摘录指纹，沿用当时的资料范围，但预检期间实际摘录发生变化仍要重新确认。旧历史不补造执行时间或目标端终态。

并发首次打开时原子创建默认配置，切换 WAL 遇到短暂写锁可重试。旧连接即使在迁移前已打开，缺少解除依据的恢复更新也会被 `require_dispatch_release` 拒绝。任务和规划的结果落库遇到 `SQLITE_BUSY` 时只重试数据库事务，不再次调用执行器。

### 执行事件与数据保留

一次普通任务可对应多个 `execution_runs`。`job` 外键关联逻辑任务，`run_id` 唯一，`finished IS NULL` 的部分索引限制每个任务最多一个活动尝试。`execution_events` 使用 `(run_id, seq)` 主键，清理尝试会级联删除其活动。事件对外返回 `id = runId + ":" + seq`、`jobId`、`runId`、`seq`、本机毫秒 `timestamp`、`agent`、`type`、`status`、`summary` 与可空的 `toolCallId`、`durationMs`、`metadata`。演示标志保存在尝试上，分页响应和跟随输出均标注 `simulated`。

| 来源 | 类型 | 含义 |
| --- | --- | --- |
| Runner 同步 | `runner_waiting`、`runner_found`、`runner_reconnected`、`runner_gap` | 节点容量等待、找回已有登记、跟随原执行、超过远端保留窗口的具体区间。上游活动另带 `remoteSeq`，`seq` 仍由本机分配 |
| 本机任务事务 | `run_started`、`input_permitted` | 已领取、已通过最后一次授权和目标检查 |
| Harness | `session_started`、`turn_started`、`step_started`、`step_completed`、`turn_completed` | 已观察的会话、轮次与步骤边界。缺少数据时省略 |
| Harness | `message_delta`、`message_completed`、`agent_completed` | 一段生成状态、收到消息、已有答案但尚未完成进程结算。活动不保存消息正文 |
| Harness | `tool_started`、`tool_completed`、`file_changed` | 以本次执行内的 `t1` 等编号配对并行工具。动作与可选路径放在 `metadata.action/path`。优先用协议时长，其次用本机观察的起止间隔，缺少依据时省略。未知的工具结局标为 `warning`，不据此生成文件变更 |
| Harness | `usage_updated` | 只收非负安全整数 `inputTokens`、`outputTokens`、`cacheReadTokens`、`cacheWriteTokens`。按原生粒度展示，不跨步骤累加 |
| 适配器和缓冲区 | `warning`、`error` | 已分类诊断、损坏行或有损压缩提示，禁止原样显示异常字符串 |
| 本机任务事务 | `run_completed`、`run_unverified`、`run_verified` | 有结算依据的终态或退回确认、未确认停止、用户已核实。人工核实不改变原始断开时间 |

- 按 LF 字节分帧，完整行才严格解码 UTF-8，接受 CRLF 和末行无换行。每行至多 1 MiB，超长时丢至下个换行并给出受限提示。单次至多 256 MiB、50 万行，超过即停止本机进程或连接。缺少可靠答案、未完成或损坏尾部不可成功。保留最多 8,192 个近期事件标识及 4,096 个工具标识，指纹、命令、搜索词、工具结果和推理不进入活动库。
- `message_delta` 每段只记录一次生成状态。直连执行内存缓冲最多 256 条，约 200 ms 合并写入一次。写锁繁忙时延后，缓冲过载时淘汰较早活动并提示。尾批与终态同事务提交。事件顺序反映本机观察次序，不能还原未上报的时刻或完整日志。
- 每次最多保留 512 条，按序清理前缀。普通已结束尝试只留最近 200 次，daemon 每分钟至多清理 8 次超过 30 天的记录。运行中、待核实的尝试单独保留。清理不影响 `jobs`、`execution_records`、`job_dispatch`、通知、记忆或反馈。
- `executionEvents` 接收 `{id,runId?,after?,before?,limit?}`。不带游标时取末页，`after` 向后、`before` 向前，均排除游标，单页默认 50、上限 100，按序号升序返回。用 `firstSeq`、`lastSeq`、`nextSeq`、`hasEarlier`、`hasMore` 和 `truncated` 判断保留窗口与翻页。`status` 属于任务，`runStatus` 属于尝试。`issueSeq` 优先指向保留范围内最近的工具异常、协议错误或待核实记录。读取历史不触发状态迁移或调度。
- 详情先取最近 40 条，打开时按增量刷新。跟随最新时保留约 100 条，主动回看至多保留 512 条。行按执行序号复用，折叠、向上滚动、前翻、跨页定位异常与快速抵达终态均需回归。桌宠只接收聚合计数和经过选择的短句。

### 监控数据

`job_routes` 随任务提交写入原推荐、初次选择，记录后续编辑和配置复核次数。任务表的 `space`、`agent` 始终表示当前选择。`execution_records` 用 `(kind, ref)` 区分任务与规划，在相同事务中保存入队、开始、结束时间和本次超时上限。反馈、取消请求和下游重试都会更新 `updated`，不能用它计算历史耗时。

| 本机命令 | JSON 内容 |
| --- | --- |
| `spm monitor` | `online`、`blocked`、`paused`、`limit` 和 `running`、`queued`、`unverified`、`recent`。排队项的 `reasons` 可同时含多条限制，`job` 或 `plan` 指向占用者。待核实项含目标、风险和核实命令 |
| `spm job N` | `route` 区分 `recommendation`、`initial`、`selected`，另有 `promptEdited` 和 `reviews`。确认时补做的语义判断保存在 `followup`。`execution` 保存计时，`destination` 为目标，`dispatch` 记录派发、连接、终态与解除。`activity` 提供最近活动，`attempts` 列出保留的执行尝试 |
| `spm events N` | 指定任务的执行活动页，`--run-id` 可选择一次尝试，`--follow` 输出逐行 JSON。无任务号时仍读取通知表 |
| `spm plan-show N` | `execution` 是规划本身的执行记录。返回的每个步骤仍由用户单独确认 |

`dispatch` 的 `dispatched` 记录放行输入前的提交，`cancelRequested` 记录取消意图，`connection` 与 `disconnected` 记录本机观察到的连接状态及时间。`outcome` 可为 `unknown`，`containerId` 记录实际容器。`released`、`basis`、`reason` 区分未发送、目标退出、本机退出、用户核实。核实后执行耗时截至本机断开或发现中断，核实时间另记。

时间戳使用 Unix 毫秒，`timeoutSeconds` 使用秒。配置不可读时 `monitor` 仍可查队列，返回 `blocked: true`、`limit: null`。仍可在本机查看详情、取消或核实。单项详情含任务正文和结果，本地 CLI 的 `job` 还保留兼容字段 `plan`，可能含路径和自定义参数。对外分享前请检查内容。工作台不会把这些字段透传给桌宠。

## 交互协议和真实 CLI 验证

2026-12-22 在 macOS、Node.js 24.21.0 上核对本机程序、官方文档、随包类型和源码。产品矩阵和准入条件见[会话指南](sessions.md#harness-能力)。新增适配器应先捕获隔离测试的最小收发样本，再实现版本限制、握手、恢复失败、并发请求、真实权限和退出验证。不要把原始协议流存入仓库或数据库。

### 为什么这样接入

- **Codex 0.179.0**。对照 [App Server 文档](https://developers.openai.com/codex/app-server/)、[服务端接口说明](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md) 和 `codex app-server generate-ts` 生成的 v2 类型。stdio 按行传 JSON，省略 `jsonrpc` 字段。必须先 `initialize` / `initialized`。新建非临时 thread，续聊先 `thread/read` 核实目录、身份和状态，再 `thread/resume`，不要求返回历史。核实实际 sandbox 和审批策略后才 `turn/start`。追加绑定 `expectedTurnId`，中断使用 `turn/interrupt`。按 item、turn 生命周期区分可见消息和最终结果。命令及文件请求与普通工具事件分开。工作台不开启实验性 API。该版本默认模式明确拒绝 `request_user_input`。仅在隔离测试的临时配置开启开发中的 `features.default_mode_request_user_input`，实测 `item/tool/requestUserInput` 与中文答复。工作台动态识别这种提问，不覆盖用户配置。
- **DSH 0.2.1-rc.3**。本机 `dsh --profile acp` 对应 [ACP 说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md)和[服务实现](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/src/index.ts)。协议 v1 的 `agentInfo.version` 为 0.0.1，不能当作 CLI 版本。支持 list、resume、close，无 load 和历史重放。断开后实现会取消和清理工作。保存的历史、有效的 provider 与模型凭据都是继续工作的条件。`session/request_permission` 可能仅提供 toolCallId，要与同一会话的工具更新核对。原生 [SDK 服务](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/server/README.md)与[协议](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/protocol/README.md)另有提交回执、等待和持久事件，不能直接套用 ACP 请求或把恢复当作接管进程。宿主 [Session API](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/session/session/README.md) 依赖当前插件进程，插件继续只观察外部状态。
- **通用 ACP**。依照[初始化](https://agentclientprotocol.com/protocol/v1/initialization)、[会话建立](https://agentclientprotocol.com/protocol/v1/session-setup)、[提示轮次](https://agentclientprotocol.com/protocol/v1/prompt-turn)与[工具授权](https://agentclientprotocol.com/protocol/v1/tool-calls)。只接受已授权本机程序，声明空客户端能力，要求 v1 和明确的恢复能力。new 或 resume/load 后发 prompt，接收 update，取消使用通知，close 按协商调用。重放阶段不收录新回答或处理审批。未知版本、选项冲突或工具参数改变时不放行。Gemini CLI 需按[当前入口](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/cli-reference.md)另验。
- **Pi 0.87.0**。核对 [RPC 说明](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md)与[实现](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/modes/rpc/rpc-mode.ts)。`--mode rpc` 的响应需同时对应 id 和 command。`get_state` 验证文件、原始 UUID 和会话状态，`--session` 恢复。`prompt` 应答和 `agent_settled` 要分别等待。`steer`、`follow_up`、`abort` 对应三种不同意图。扩展 UI 选择和输入按普通提问处理，confirm 不授权。
- **Claude Code 2.1.282**。根据[CLI 参数](https://code.claude.com/docs/en/cli-reference)、[SDK 流式输入](https://platform.claude.com/docs/en/agent-sdk/streaming-vs-single-mode)、[权限回调](https://platform.claude.com/docs/en/agent-sdk/user-input)、[会话恢复](https://platform.claude.com/docs/en/agent-sdk/sessions)及[官方 Python SDK 控制协议实现](https://github.com/anthropics/claude-agent-sdk-python/blob/main/src/claude_agent_sdk/_internal/query.py)复核。使用双向 stream-json、stdio 权限回调与 `--resume`。适配器只允许已验证的控制帧与受限工具集。版本不符时禁用交互。运行中输入采用本机排队，未把 SDK 流式输入等同于可核实的当前轮次追加。
- **依赖取舍**。SDK 提供类型和生命周期封装，维护控制帧的成本更低。[TypeScript SDK 安装说明](https://platform.claude.com/docs/en/agent-sdk/typescript)涉及可选平台二进制，[许可证](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/LICENSE.md)指向商业使用条款。本版复用已有 CLI，避免再次分发二进制、增加离线包和引入运行依赖。代价是必须固定已验证版本，升级要复跑真实控制和拒绝测试。

### 测试证据和限制

| 命令 | 内容 |
| --- | --- |
| `npm run test:sessions` | 可重复的协议夹具、临时数据库和真实进程。分片、背压、迟到帧、崩溃、幂等、作用域、并发决定、拒绝、过期、身份变更、清理、旧库和节点断线恢复 |
| `npm run test:session-agents` | 本机已装的四个 CLI。临时 HOME、假凭据、macOS 沙箱只允许回环服务。校验分两次启动时第二次模型请求带有第一轮上下文。通过临时 Unix 套接字上的 Runner 再验证四种两轮调用。另测 Codex 提权 `pwd` 的允许和拒绝、Claude 实际写入临时文件与拒绝、DSH 越界写入只能拒绝、Claude `AskUserQuestion` 和 Codex 实验提问的中文答复抵达回环服务。再经 Runner 允许 Codex 和 Claude 的原生请求，检查实际工具返回或文件内容 |
| `npm run test:session-files` | `test:session-agents` 包含此组。四个 CLI 在临时目录真实写入，核对文件内容和 `file_changed`。Codex 通过补丁触发 `item/fileChange/requestApproval`，验证允许、拒绝后没有文件及节点批准路径 |
| `npm run test:session-controls` | `test:session-agents` 包含此组。四种 plan 两轮、Codex 和 Pi 的实时追加、Pi follow_up、四种原生中断和不存在的历史。中断检查请求已写出及进程组退出。历史丢失时检查未发新提示 |
| `npm run test:ui-codex` | 真实 WKWebView → 本机后台 → 真实 Codex App Server → 固定回环模型。验证批准、原生文件变更、临时目录实际内容和重启 CLI 后第二轮的模型上下文。核实补丁正文没有进入交互历史 |
| `npm run test:ui-sessions` | 在实际 WKWebView 中验证演示和独立节点两组会话。自动操作包含中文组合输入事件、错误、空状态、最小窗口、跟随和阅读位置、重复发送、切换页面和 Agent、独立草稿、无 steer 的排队、审批和提问。真实监听与监督进程配合模拟 SSH 传输及 CLI，主动丢弃查询与审批回执 |
| `npm run test:ssh`、`npm run test:docker`、`npm run test:docker -- --ssh` | 私有 SSH 测试端及本机已有隔离镜像，使用模拟 App Server 验证节点双向通道、实际进程退出和跨进程恢复。容器中还会在审批期间替换物理目录并验证拒绝 |

未访问实际远程主机、生产凭据或付费模型。上述测试不会证明在线模型会发起某个请求。Pi 扩展对话框、通用 ACP 扩展能力等只用协议夹具覆盖。DSH 未验证真实可允许的一次性扩权。没有在容器中安装真实 Harness。

## Remote Runner 验证

部署、限制和恢复见[操作说明](runner.md)。进程边界与两端提交顺序见[架构](architecture.md#remote-runner-的两端事务)。本机和节点最低 Node.js 24。以下命令从源码根目录执行。

```sh
npm run test:runner
node --test test/runner-service.test.mjs
node --test test/runner.test.mjs
node --test test/runner-recovery.test.mjs
npm run test:ui -- --runner
```

| 覆盖面 | 如何验证 |
| --- | --- |
| 服务和监督进程 | 使用临时目录、私有 Unix 套接字和模拟程序。覆盖空策略、参数漂移、容量竞争、重复请求、截断或多余帧、指纹冲突、登记后崩溃、强杀监督进程、超时和后台子进程。持有数据库写锁时插入取消或替换程序，在容器就绪前模拟同 ID 重启，检查正文发送、启动次数和停止证据 |
| 两端存储 | 以 `VACUUM INTO` 分别保留已排队和已领取但还没放行的快照。验证登记找回及与取消同时发生的情况。已领取快照即使没有原资料库，也只能发送 `lookup` 查原登记。校验错误不得连接，查无记录不得释放。注入登记簿回退、结果不一致、丢行、单库缺失、游标变化、写事务失败和保留窗口过期。断言不重复启动、不越过缺口确认 |
| CLI 与后台 | 临时 PATH 中的桥严格匹配固定命令。使用真实进程分别强制结束本机后台和节点监听服务，再按不同顺序重启。核对未决锁、独立工作、离线取消、回执、候选和通知。损坏配置后重启仍能取回原结果，修复前没有新派发 |
| 真实 CLI | 2026-12-22 在 macOS 与 Node 24.21.0 上，用 `test:agents` 的临时 HOME、固定回环模型和网络隔离，验证 Codex 0.179.0、Claude 2.1.282、Pi 0.87.0、DSH 0.2.1-rc.3 的 Runner 版本探测、帮助参数、结构化事件、回答及进程组退出。DSH 必须查 `--profile headless --help`。ZCode 仅测直连，未测 Qoder 实例 |
| 私有 SSH 和真实容器 | `test:ssh` 使用临时 ssh2 端、生成的测试密钥、真实 OpenSSH 和模拟 CLI。它还会还原领取时的快照并强制终止监听，验证离线占用、重启后只读找回、逐页接收和最终确认。`test:docker` 仅使用已有 Alpine 的 BusyBox，验证固定完整 ID 与非零 UID、组内取消及遗留子进程，包括进程名含换行的情况。加 `--ssh` 联合验证两层。没有使用外部主机、真实登录或付费模型 |
| 工作台 | 在临时正式模式实例操作表单、检查连接和预览。主动丢弃登记回执并断开查询，看到待核实后请求取消。恢复查询，分别观察节点回执与停止证据。测试程序只使用本地桥 |

协议修改要同时更新客户端、服务、监督进程与负面测试。禁止从 Agent 字段推断进程状态。SSH 客户端收到的每一帧都要校验大小、字段和身份。滚动升级前核实未决执行，v1 单次命令保持兼容，交互按扩展 v2 单独协商，不协商降级。`status`、`verify` 仅供节点本地管理员使用，桥只支持受限探测、登记与放行、只读找回登记、查询、请求取消、会话协商及本执行的控制消息。

## 0.9.0 专项验证

[0.9.0 验证记录](verification-0.9.0.md)列出实际版本、执行结果和未验证范围。

本版本继续使用 Node.js 24、ES Modules、内置 SQLite 和 worker_threads。新增生产代码不需要 npm SDK。工作副本测试只操作本次临时创建的 Git 仓库。模板示例见[本机配置](../examples/environment-config.json)与[节点策略](../examples/runner-environments.json)。运行前核对 `git --version`、可信的本机 Docker Unix 端点、已有 Linux `alpine:latest` 镜像和测试工具。无需正式项目、外部节点或模型密钥。

| 命令 | 真实部分与替身 |
| --- | --- |
| `npm run test:environments` | 临时工作区与 SQLite、真实 Git、并发 Node 子进程、审批、断点恢复、环境 CLI、模拟演示、私有 Runner 进程和策略交集 |
| `npm run test:worktrees` | Git 物理路径、特殊状态、原始编辑和未跟踪内容、别名、链接、配置与并行副本 |
| `npm run test:artifacts` | Git 对象、快照、二进制补丁、索引与提交视图、SHA-256 仓库、报告、超限与损坏档案 |
| `npm run test:managed-docker` | 模板负例和 CLI 故障替身，再用本机已有 Alpine 走本机与私有 Runner 生命周期。真实引擎上注入创建、启动、停止与删除回执丢失，验证同名替换、只读挂载和到期回收 |
| `npm run test:environment-scale` | 在临时演示库生成 10、100、500、1,000 条已回收记录，对照完整列表与实时页的查询、校验及序列化时间和字节数，翻完全部页后逐条比较 |
| `npm run test:environments-mixed` | 从两份示例配置开始，替换临时路径、实例、镜像和本机 UID。在同一 Git 基线上并行运行本机编辑、私有 OpenSSH 节点的模拟 Codex 审批会话和同节点真实断网容器，核对三份成果与回收 |
| `npm run test:docker-references` | 本机及 Runner 模板显式使用 bridge，只注入虚拟的已授权引用，固定检查程序不访问网络。核对普通日志、SQLite、WAL 和归档均无引用值 |
| `npm run test:docker-sessions` | 从本机 Alpine 和测试脚本离线派生本次专用匿名镜像，只清理精确测试 ID。本机和 Runner 均使用真实容器与模拟 Codex 协议，检查两轮历史、授权范围与增量成果 |
| `npm run test:ssh-environments` | OpenSSH、临时密钥、管道内私有测试端与独立 Runner，含真实 Git 和 Docker。要求参照下文安装 SSH 测试端依赖 |
| `npm run test:runner-worktree-agents` | 真实 Codex 和 Claude Code、固定回环模型、私有 OpenSSH 与 Runner、两轮独立工作树、授权导出和回收 |
| `npm run test:parallel-worktrees` | 同时启动真实 Codex 和 Claude Code，要求两边都在等待原生审批后再逐个批准。在同仓库的两个副本分别写入同名文件，核对独立内容、第二轮上下文、成果与清理 |
| `npm run test:runner-copy-agents` | 真实 Pi 和 DSH、固定回环模型、私有 OpenSSH 与 Runner、两轮无 `.git` 的独立源码副本、工作区内写入、原端归档与回收 |
| `npm run test:ui-environments` | macOS 原生 WKWebView，分别运行演示和真实 Git + 固定 Node 程序。检查 780 × 580 布局、侧栏、历史分页、大型内容、异常文件名、二进制、验收与回收 |
| `npm run test:ui-managed-docker` | 同一工作台与本机真实 Docker，运行断网 BusyBox 检查，保留档案后分项回收 |
| `npm run test:ui-runner-environments` | 工作台通过私有 OpenSSH 操作真实 Git 与 Runner，模拟执行程序。节点仅授权副本，首次与重新进入成果页均需单独授权 |
| `npm run test:codex-worktree` | 临时隔离的真实 Codex CLI 和回环模型。单次 exec 不能代答交互审批时验证未写入，App Server 通过真实工作台同意后写入并复用第二轮 |

工作台测试可设置 `SPM_UI_SCREEN_DIR` 指向本次私有目录。各原生 UI 测试顺序运行，避免互相遮挡。不要将故障注入指向正式服务。测试镜像不从外网拉取。托管 Docker 测试只挂载本次专用的目录，不得使用宿主 HOME、Docker Socket、真实登录数据或其他容器。测试中的 Runner 在本机独立目录运行，不代表已验证异地 Linux、网络分区中的真实生产节点、Rootless 或公共模型认证。

开发时先读[设计依据](environment-design.md)和[生命周期不变量](architecture.md#操作恢复和并发不变量)。新增 Provider 要复用同一确认、证据、停止、收集和回收机制，不能让协议输入直接指定 Docker 参数或管理路径。

## 复现测试

```sh
npm run test:syntax
npm test
npm run test:sessions
npm run test:session-agents
npm run test:ui-codex
npm run test:runner
npm run test:dsh
npm run test:ui
npm run test:agents
npm run pack:plugin
npm run test:desktop
npm run test:release
```

- `npm test` 使用临时目录和 Node 自带测试器，覆盖消息格式、重连和重放、反馈、索引与迁移、任务状态、路由追踪、并发与排队原因、旧库兼容、子进程、规划和独立后台的完整循环。
- `node --test test/{protocol,activity,transport}.test.mjs` 验证四套结构化协议、恶意和损坏帧、2 MB 以上的真实子进程输出、CLI 跟随、跨客户端读取、v3 迁移、写锁与清理。收到完整答案但缺少远端退出回报时，仍须保留共享资源且不得提取记忆。
- `node --test test/{dispatch,jobs,store,targets,transport}.test.mjs` 回归 0.5.0 的执行保护。可控执行器覆盖取消、超时、截断输入、断线、重启和迟到结果。真实临时 SQLite 覆盖 v2 迁移、回滚、并发打开与领取。临时 SSH 和 Docker 程序覆盖四种组合。独立后台测试在本机或模拟容器收到输入后强制退出并重启，验证共享目录继续等待、无关任务可运行。
- `test:dsh` 用本机终端 dsh 临时 profile 离线安装并加载插件。`test:desktop` 用 Desktop 自带的 CLI 与临时 profile，检查正式 tgz 的命令、工具、图标、会话事件与 `/spm open`。不调用真实模型。
- `test:ui` 在 macOS 打开隔离工作台。先验证演示与节点交互会话，再验证普通任务的 Runner。气泡实例使用仅含测试程序的 PATH，走正式模式的气泡生成、超时和异常回退。三个演示实例覆盖首次使用、SSH + Docker 配置、预览、跨挂载等待、核实后恢复、监控与改派、长时间线增量更新、向前翻页时保持阅读位置、跨页异常定位、结果纯文本渲染、语义授权与推荐、待确认任务、气泡生成和点击跳转。实际点击 WKWebView 页面，检查最小窗口和两种桌宠尺寸，保存 `.build/screens` 截图。测试结束会关闭窗口。
- `test:agents` 使用本机 CLI、临时 HOME、假登录信息和只允许本机回环端口的固定响应服务器。检查普通任务、工具、规划、语义路由和气泡生成。工具用例可单独运行。未安装的 CLI 会标注跳过。Qoder 另用 `npm run test:qoder -- /path/to/qoder` 在禁网环境核对参数，预期止于登录。
  - `node scripts/smoke-agents.mjs --tools` 检查读取。Claude Code、Pi、DSH 均能读回随机标记。Codex 的命令在外层网络隔离下遇到嵌套沙箱错误 71，验证了真实失败关联。单次执行的成功命令与补丁使用协议夹具验证。会话测试另用真实 App Server 验证了 `pwd` 和补丁。
  - `node scripts/smoke-agents.mjs --mcp` 在临时配置中登记本机 [Codex MCP](https://developers.openai.com/codex/mcp/) 测试服务。该服务只提供一个[只读工具](https://modelcontextprotocol.io/specification/latest/server/tools)，不能指定路径。Codex 成功读回标记，开始与结束正确配对。活动不含原始工具名及文件正文。
  - `node scripts/smoke-agents.mjs --write` 使用工作模式，让 Claude Code、Pi、DSH 分别在临时目录写入新文件。对照文件实际内容与 `file_changed` 的相对路径和工具编号，检查标记未进入活动。
- `test:release` 需要 Git 2.40+。两种解包目录分别使用独立的临时数据、真实 Git 工作树和固定 Node 程序，从 CLI 派发任务给后台，验证原暂存区和草稿不变、报告计数、补丁摘要、干净基线上的 `git apply --check`、验收和回收后的读取。
- `test:release` 还检查校验和与可执行入口，从解包后的插件和应用分别离线验证会话与审批 CLI、环境创建与成果回收闭环、节点升级入口、智能气泡生成与保存、语义推荐、防重复提交，以及 SSH + Docker 任务的容器身份记录、中断恢复和手动核实。有 dsh Desktop 时用空白的临时 desktop 配置验证安装与卸载命令。解压 ZIP 后验证签名、应用启动、重复唤起、单实例与退出。本地打包和验收命令只产生本地文件。

以下集成测试可按需运行。SSH 测试单独的开发依赖不会进入生产包。已有容器直连测试使用本机已经存在的 `alpine:latest`，不拉取镜像，不挂载目录，完成后关闭临时容器。

```sh
npm --prefix test/ssh ci --ignore-scripts
npm run test:ssh
npm run test:docker
npm run test:docker -- --ssh
```

SSH 测试使用真实 OpenSSH 客户端与通过私有管道连接的临时 ssh2 服务端，密钥在临时目录生成。目标端使用模拟 CLI 和模拟 Docker，检查 JSONL、目标替换、目录错误、远程引擎和丢失主机密钥。

已有容器直连测试固定本机 Unix 端点和已有镜像 ID，显式设置 `--pull=never`、只读、禁网与非特权用户。加上 `--ssh` 时，私有 SSH 服务端会调用真实的 Docker CLI，在同一个隔离容器中验证身份、目录和多行输入。结构化部分让容器内的 shell 发出固定 JSONL，容器内没有安装模型 CLI。测试还会在容器里运行 `sleep`，用 `docker top` 观察取消客户端后的进程状态，确认相关任务仍在等待、无关任务可以领取。仅在停止该测试容器并验证后才核实解除。无需真实远程主机、模型账号或真实工作区。

飞书按官方字段映射模拟事件、就绪、断开和重连，没有接入你的租户。登录项只在临时目录测试写入、语法和移除，不在真实用户环境注册。
