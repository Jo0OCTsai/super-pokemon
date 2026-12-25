# 首个托管 AI 工具选型

决策日期为 2026 年 12 月 23 日。面向 Apple 芯片 Mac 的首轮接入选择 **OpenAI Codex CLI 与同一程序内的 App Server**。两者共用一个安装和账号。默认推荐复用已有安装，另提供按需下载的独立托管版。适用前提是用户所在地区、组织和账号允许使用所选服务。

优先考虑三件事。新用户能否从零安装并在官方界面登录，工作台能否区分取消、已登录和真实调用成功，接入后能否继续使用已有的执行、审批和会话恢复机制。四种本机工具都通过了隔离回环下的单次任务与 Runner 实测。Codex 还提供同一程序内可按 ID 取消的浏览器授权协议、无需额外解释器的官方签名发行件，以及项目已实现的双向审批和恢复驱动。

## 找回项目是独立授权

托管安装的选择不限制可用于项目发现的工具。发现页按实际程序和历史位置分开展示。本机 Codex 和 ZCode 查索引，dsh 协商 ACP 列表能力，Pi 只读 v3 首行，Claude Code 默认从会话开头提取工作目录，无需 SDK。选择工具检查版本、登录或验证调用都不会启动项目发现。参见[发现能力矩阵与协议实测](project-discovery.md)。

## 先区分四个对象

| 概念 | 对接入的影响 | 示例 |
| --- | --- | --- |
| Agent Harness，界面称 AI 工具 | 决定谁在项目中执行、操作文件和维护会话。一个工具可有多份安装 | Codex、DeepSeek Harness、Pi、Claude Code |
| 模型服务商 | 提供接口、决定地区、组织策略和计费方式 | OpenAI、DeepSeek、Anthropic、企业网关 |
| 模型 | 由服务商提供的具体推理能力，可能有独立授权或价格 | 使用工具默认模型或指定模型名 |
| 账号或凭据 | 当前执行环境里的身份和付费主体 | ChatGPT 账号、OpenAI API Key。二者的额度分开核对 |

模型名称不能推断账号，找到程序也不能证明它能访问模型。项目保留自己的上下文和权限。工具选择属于本次任务或会话，不要求建立个人记忆、知识库或知识项目。

## 候选比较

| 评估项 | Codex CLI / App Server | DeepSeek Harness | Pi | Claude Code |
| --- | --- | --- | --- | --- |
| 1 安装和更新 | 官网安装器、发行页、npm、Homebrew。固定平台包可独立更换 | 桌面应用、CLI 与仓库发行版。桌面安装和插件分开维护 | 官方安装器、npm、`pi update`。需区分发行代际 | 官方原生安装器和包管理器，原生版本会自行更新 |
| 2 独立托管 | 直接运行签名 Mach-O，可独立设置 `CODEX_HOME` | 可评估独立 CLI，不能把用户的 Desktop 内部程序当作托管副本 | 独立目录可行，需核实运行时、扩展和认证隔离 | 原生工具可自行安装。未确认适合代管固定版本与回退 |
| 3 许可和渠道 | [Apache 2.0](https://github.com/openai/codex/blob/main/LICENSE)，[官方发布](https://github.com/openai/codex/releases/tag/rust-v0.180.0) | [MIT](https://github.com/deepseek-ai/deepseek-harness/blob/master/LICENSE)，[官方发行](https://github.com/deepseek-ai/deepseek-harness/releases) | [MIT](https://github.com/earendil-works/pi/blob/main/LICENSE)，[官方发行](https://github.com/earendil-works/pi/releases/tag/v1.11.0) | [专有许可](https://github.com/anthropics/claude-code/blob/main/LICENSE.md)与[商业及认证条款](https://code.claude.com/docs/en/legal-and-compliance)，本轮只保留外部程序 |
| 4 额外开发环境 | 平台包无需用户安装 Node、npm 或编译工具 | Desktop 自带运行环境，源码开发另需工具链 | npm 路径需要匹配的 Node，安装器可管理依赖。不能把应用私有 Node 暴露给它 | 原生安装无需用户安装 Node，npm 入口另计 |
| 5 身份认证 | 浏览器 ChatGPT、API Key，协议另有设备码入口 | 桌面账号及服务商配置。需按服务、配置和 profile 识别 | `/login`、部分服务 OAuth、各服务 API Key | 官方登录、组织 SSO、Console Key 和受支持的云平台 |
| 6 状态与取消 | `account/read`、`account/login/start`、`completed`、按 `loginId` 取消 | ACP 的 `authenticate` 回执不能证明模型账号有效。尚未核实等价的登录与取消闭环 | 本机版本有 `auth check --provider … --json --no-refresh`。取消推理与取消 OAuth 需分开 | `claude auth status` 输出 JSON。未核实同等的授权 ID 取消接口，第三方登录受限 |
| 7 服务与模型 | 默认 OpenAI，可配置其他服务。本轮只管理标准 OpenAI 登录 | DeepSeek 与可配置服务商，模型按配置选择 | 多服务、多模型，对已有密钥用户有吸引力 | Claude 系列及官方支持的云平台 |
| 8 地区和可达性 | 必须先查官方地区和组织授权，中国大陆未列入支持范围 | 已使用 DeepSeek 的中国用户优先复用已有工具。其他地区需分别核实服务和付款条件 | 取决于所选服务及登录方式，安装成功无法保证可达 | 受 Anthropic 或云平台的地区和组织规则约束 |
| 9 费用与额度 | ChatGPT 套餐限额和 API 按量计费分开。账号接口不保证有余额 | 按 DeepSeek API 或所配服务计费，区分缓存命中和输出 | 随所选服务、订阅或 Key 变化，无统一余额 | 订阅与 Console 或云平台用量分开 |
| 10 权限与工具审批 | 只读、工作区写入、原生按次请求。复核沙箱和审批策略 | 现有适配器设置权限模式，处理 ACP 权限请求 | 当前适配器限制工具列表、关闭扩展。不能等同系统级沙箱或完整审批 | 现有驱动限制工具并处理 `can_use_tool`，需与组织策略共同核实 |
| 11 会话与事件 | JSON 结构化任务，App Server 线程、轮次、中断和恢复 | headless JSON、ACP 事件、会话恢复。不同版本协商 resume 或 load | JSON 与 RPC，原生会话、追加和中断 | stream-json、双向控制、`--resume` |
| 12 现有适配器 | 本机 0.180.0-alpha.5，另验证两个正式包。现有会话要求 0.x 且 minor ≥ 179 | 本机 0.2.1-rc.3，现有会话限 0.2.x 且 patch ≥ 1。上游已见 0.3.0-rc.5 | 本机 0.87.0，现有会话限 0.x 且 minor ≥ 87。上游已见 1.11.0 | 本机 2.1.282，现有交互适配器固定此版本 |
| 13 持续维护 | 中等。跟进签名、逐版校验、账号协议与二进制布局 | 中高。需验证新协议代际、桌面生命周期与账号接口 | 中高。需跨版本回归多家认证与权限模型 | 高。协议版本、自动更新和第三方认证条款都需复核 |

开源仓库的许可不覆盖模型服务条款、商标或所有附带组件。当前应用包和插件不内嵌这些 Harness，不代收模型费用。若要镜像或重新分发二进制，应另核对上游许可、NOTICE、第三方依赖及签名。发行和可用地区均是调研时快照。

## 官方资料与复核依据

- **Codex**　[安装方式](https://github.com/openai/codex/blob/main/README.md)、[App Server 协议](https://developers.openai.com/codex/app-server/)、[凭据存储](https://developers.openai.com/codex/auth/)、[配置](https://developers.openai.com/codex/config-reference/)、[定价与用量](https://developers.openai.com/codex/pricing/)、[支持地区](https://help.openai.com/en/articles/7947663-chatgpt-and-openai-api-supported-countries-and-territories)。`account/rateLimits/read` 只在适用的账号和服务上有意义，本轮不轮询额度，也不用付费请求充当心跳。
- **DeepSeek Harness**　[桌面入口](https://deepseek.com/harness/)、[官方仓库与安装](https://github.com/deepseek-ai/deepseek-harness)、[ACP 适配说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md)、[API 定价](https://api-docs.deepseek.com/quick_start/pricing/)。现有 dsh 插件继续处理用户主动接入的事件。优先研究它的独立登录和取消能力，供下一种托管工具评估。
- **Pi**　[安装和依赖](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/README.md)、[服务商与登录](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/providers.md)、[RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md)。不要把旧版认证命令当成 1.x 稳定契约，也不要请求导出凭据。
- **Claude Code**　[安装](https://code.claude.com/docs/en/setup)、[命令参考](https://code.claude.com/docs/en/cli-reference)、[认证](https://code.claude.com/docs/en/authentication)、[费用](https://code.claude.com/docs/en/costs)、[地区](https://www.anthropic.com/legal/supported-regions)。Anthropic 对第三方产品提供 Claude.ai 登录及代用订阅凭据有明确限制。未将订阅登录嵌入工作台。

### 发行与接口复查

2026 年 12 月 23 日再次对照项目仓库、文档与 npm 发行标签。发行标签随时会变，表中的本机实测版本决定已有适配器的验证范围。

- [Codex 正式包](https://registry.npmjs.org/@openai/codex/latest) 当次为 0.180.0。按[官方账号协议](https://developers.openai.com/codex/app-server/)用 `account/read` 且 `refreshToken=false` 读取状态。对等待中的 ChatGPT 浏览器授权，按 `loginId` 发 `account/login/cancel`。API Key 配置可能同步完成，终止等待不能撤销已存凭据。登录完成后重新读取账号，仍不把登录当作模型验证。
- [dsh 的 npm 标签](https://registry.npmjs.org/-/package/@deepseek-ai/dsh/dist-tags) 当次为 latest 0.3.0-rc.4、next 0.3.0-rc.5，[上游发行页](https://github.com/deepseek-ai/deepseek-harness/releases) 还可见 0.4.0-alpha.1。[ACP 说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md) 中的认证方法直接回成功，无法据此判断服务商身份。对国内已有账号的用户，继续提供原工具入口，后续优先验证该工具的新版本。
- [Pi 1.11.0](https://registry.npmjs.org/@earendil-works/pi-coding-agent/1.11.0) 的[安装说明](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/README.md) 要求 Node.js 22.19 及以上。安装器可以准备运行环境。登录与多服务适配有优势，但现有 0.x 协议实测不能覆盖 1.x，RPC 中断任务也不足以证明能取消指定登录。
- [Claude Code 标签](https://registry.npmjs.org/-/package/@anthropic-ai/claude-code/dist-tags) 当次为 stable 2.1.352、latest 2.1.357。[官方第三方运行条款](https://code.claude.com/docs/en/legal-and-compliance) 涉及适用的商业条款、保持官方程序与认证选项完整、用户自行认证和结算。不能将 Claude.ai 登录嵌入自己的产品或代收订阅凭据。保留用户自装的外部入口，暂不托管。

这些差异决定了首轮优先级。Codex 能沿用受管任务和多轮驱动，同时明确验证安装、授权和取消。地区限制仍须在安装前说明。对不符合条件的用户，优先选择其组织允许的现有工具，或保留草稿。

## 托管发行链

对照 [Codex 官方启动脚本](https://github.com/openai/codex/blob/rust-v0.180.0/codex-cli/bin/codex.js) 与 [npm 主包的可选依赖](https://registry.npmjs.org/@openai/codex/0.180.0)，核实 Apple 芯片别名对应 `@openai/codex@版本-darwin-arm64`。本机直接取 GitHub 附件时出现超时与 HTTP/2 错误。采用同一官方 npm 命名空间的固定平台包，应用不会调用安装脚本，也不会自动换源。

| 平台包元数据 | 压缩字节 | 用途 |
| --- | ---: | --- |
| [0.180.0](https://registry.npmjs.org/@openai/codex/0.180.0-darwin-arm64) | 147801584 | 默认，正式发行 |
| [0.179.0](https://registry.npmjs.org/@openai/codex/0.179.0-darwin-arm64) | 146070789 | 进阶选择、升级和回退验收 |

[安装器](../src/tool-install.mjs) 固定官方 URL、归档 SHA-512 和三个可执行文件的 SHA-256。拒绝重定向、非预期大小、非 arm64 文件和签名不符的内容。实测发行方为 OpenAI OpCo, LLC，团队 `2DC432GLL2`。只安装 `codex`、`codex-code-mode-host` 和 `rg`，用实际版本输出做最后核对。首轮针对本地文本任务与交互会话，未验证完整桌面、浏览器或计算机操作功能。

两个包的三项程序均用 `vtool` 核实最低 macOS 版本为 11.0。工作台受内置运行时约束，仍要求 macOS 13.5。测试用全新托管目录和外部目录分别检查未登录、发起和取消官方授权。外部程序另外接通本机回环，完成单独探测、确认任务和同一会话的两轮消息。

## 实测能证明什么

在隔离 HOME 检查四个工具的版本和命令帮助，用本机模拟模型验收现有直接执行和 Runner。Claude 空配置返回未登录。Codex 额外核对生成的类型、账号读取、登录地址和取消，以及两个签名包的安装切换。官方 API Key 账号摘要没有稳定密钥 ID。只能比较可观察的配置、登录批次和文件元数据，无法可靠发现外部在原钥匙串条目内替换密钥。不会读取密钥来补强识别。

真实用户浏览器完成授权、钥匙串写入、地区网络、组织策略、云端回复与账单都需持有人另行核验。测试没有接触个人账号和真实对话。详见[验收记录](verification-m2a.md)。

## M3 的使用边界

[首项任务](first-task.md)优先使用已选安装。已绑定安装不可用时，原任务保留选择并提示检查。按旧式命令行配置运行的工具仍由用户自行核实服务、账号和权限。外部来源的目录不等于执行方式。任务建议、预览、结果核对及项目知识检索都不需要额外调用推荐模型。此处记录 M3 的边界。

## M4 的工具推荐

[执行能力矩阵](harness-capabilities.md)单独列出本次核对的来源、真实版本和适配限制。M2A 的接入推荐帮助用户找到或安装工具。M4 在项目授权范围内针对当前任务比较已检查的安装。不会因先前下载过某个工具就在本次执行中优先使用它。缺少明确优势时等用户手选，失败后不自动切换。参见[使用手册](harness-guide.md)、[设计](m4-design.md)与[测试结果](verification-m4.md)。
