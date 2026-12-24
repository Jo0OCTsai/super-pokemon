# M4 · Harness 能力与兼容性矩阵

2026-12-24 核对。版本取自这台 Apple 芯片 Mac 的真实 `--version` 和 `--help`，临时 HOME，禁止外网、钥匙串和读取用户资料。下表的文档说明上游可做什么。实际选择还取决于超级精灵的启动参数、已检查的安装和当次授权。程序打印版本、握手成功、账号已登录、回环有回答、官方模型调用已验证是不同证据。

| 工具与实见版本 | 官方依据 | 超级精灵单次适配 | 持续交互与恢复 |
| --- | --- | --- | --- |
| Codex CLI 0.180.0-alpha.5.1，外部。另有托管包 0.179.0、0.180.0 | [非交互执行](https://developers.openai.com/codex/noninteractive/)支持 exec、JSON 和沙箱。[App Server](https://developers.openai.com/codex/app-server/)提供账号、线程、审批、追加和中断。[认证](https://developers.openai.com/codex/auth/)区分登录方式 | 临时 exec、只读或工作区写入、结构化工具与用量事件。可在工具自身许可下发起命令。托管和外部目录、登录及结果分别记录 | 0.x 次版本 ≥ 179，App Server。线程恢复、运行中追加、中断、受支持请求的审批。重大能力仍需握手 |
| DeepSeek Harness 命令行 0.2.1-rc.3，桌面内置 0.3.0-rc.4 | [Headless](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.md)提供 JSON 事件。[ACP 适配器](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md)公开会话操作和权限请求。其 authenticate 响应不足以证明模型服务登录 | headless、JSON、按模式传 DSH_PERMISSION_MODE。在 0.2.1-rc.3 的隔离样例中观察到另一次标题生成请求，包含当前任务。不能从账号未知推断免费或登录有效 | 仅 0.2.x 且补丁 ≥ 1，ACP。恢复与重放取决于实际握手。可中断和排队，无运行中插入。桌面内置版本不在当前交互范围 |
| Pi 0.87.0 | [命令行](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/cli.md)支持工具清单。[RPC 命令](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-commands.md)提供 steer、follow_up 和 abort | JSON，不启用扩展。只允许读取、查找和列举，写模式额外开放编辑与写入。未给 bash。不能仅凭工具清单判定 MCP 是否可用，标记未知 | 0.x 次版本 ≥ 87，RPC。会话恢复、追加、轮后消息和中断，无本适配器级审批 |
| Claude Code 2.1.282 | [CLI](https://code.claude.com/docs/en/cli-reference)支持 print、stream-json、resume。[官方工具表](https://code.claude.com/docs/en/tools-reference)列明可用工具。[SDK 权限交互](https://code.claude.com/docs/en/agent-sdk/user-input)说明审批与提问 | 流式 JSON、无会话持久化，plan 或 acceptEdits。不能保证任意命令可执行 | 只适配实测控制协议版本 2.1.282。受限工具表不含 shell，严格 MCP 配置。恢复、审批、提问和中断，其他消息排队 |
| ZCode 0.18.4（应用内脚本通过 Node 查询） | [自动化用法](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/usage/13-automation.md)列出 prompt 和输出格式 | 现有文本适配器固定 plan 或 guarded。输入会短暂出现在进程参数。版本与账号无工作台核验 | 无会话适配 |
| Qoder / qodercli，本机未找到 | [脚本模式](https://docs.qoder.com/cli/run-in-scripts)和[工具列表](https://docs.qoder.com/cli/tools)说明 print、工具与权限 | 文本，读、搜索、目录匹配，写模式加编辑与写入，未给 shell。当前安装能力未知 | 无会话适配 |
| 自定义程序 | [ACP 初始化](https://agentclientprotocol.com/protocol/v1/initialization)在握手中协商能力 | 仅按配置传入参数与标准输入。无法确认文件隔离、账号、工具调用或费用。覆盖内置同名工具会失去该内置协议 | 仅显式配置当前模式 ACP 与确切版本，恢复能力取自协商 |

## 如何读能力

- **官方声明**只提供上游功能及核对链接。上游支持的选项不一定被适配器开启。
- **适配器**来自 `harness.mjs`、`session-spec.mjs` 和实际会话驱动。单次可取消进程，不能恢复原生线程。终止已经派发的工作要等停止证据。写权限只能在工作区和本次确认都允许时使用。模式约束依赖工具的实现。
- **安装证据**分开记录程序存在、版本、最近检查、协议结果和本次响应。有回应不等于已实测所有文件操作、命令、MCP、模型或额度。仅确认版本的外部工具，账号和费用继续标成未知。
- **目标约束**取当前权限与适配器交集。强制要求的能力未知时，不出自动建议。原生会话的恢复、审批与工具扩展以实际握手和授权为准。SSH、容器、独立副本和 Runner 的目标与版本单独判断，本地检查不能替代节点验证。
- **费用与服务**只展示已知服务、模型、登录方式及可能产生费用或消耗额度的提示。回环服务的上游费用未知。当前没有可信的跨工具价目、模型效果或时延比较，不按它们排序。

## 安装与账号能核实到哪一步

- 只有外部和托管 Codex 有账号检查适配。检查结果与原程序能够提供的账号及模型服务标识相关。登录方式、返回的稳定账号标识、可观察的服务、模型或配置变化都需要重新核对。新检查会比对实际配置目录中 `config.toml` 的文件身份、API Key 模式下可观察的账号文件身份和传给程序的服务覆盖。M4 项目批准和新会话还会核对项目的 `.codex/config.toml`。这些检查仅读取文件元数据。托管安装不使用外部安装的配置目录和服务覆盖。对于没有可比标识且只发生在系统钥匙串或服务端的变化，工作台无法保证发现。请在原工具确认实际账号和费用。
- dsh、Pi、Claude Code 通过外部版本检查后可参与本机建议。工作台没有相应账号检查适配。核对程序、配置文件身份、传入的环境和实际回执，仍须用户核对原工具里的账号和服务。一次回环响应只记录本次实际发生的事件。
- ZCode、Qoder 和自定义程序沿用手动命令配置。没有可靠核验时不自动推荐。配置可见的命令与脚本身份用于批准前后比对。外部调用依赖的包装程序、隐式扩展和远端服务并非都可见。
- 此次在隔离 HOME 运行真实 Codex 和 dsh 完成工作台流程。Codex、dsh、Pi、Claude Code 分别实际核对结构化单次任务、原生恢复、中断和停止证据。dsh、Pi、Claude Code 实测读取与写入临时文件。Codex 实测 MCP 回读、会话写入。其单次命令在嵌套沙箱中退出 71，不能据此声称命令运行成功。ZCode 的真实文本批处理配回环响应通过。没有本机 Qoder 结果。
- 托管 Codex 两个版本实际安装、回退和修复，外部已登录的隔离账号与未登录的托管安装共存。两边同时登录不同账号的场景用协议替身覆盖。

真实程序与模拟协议的验收边界见 [M4 验收](verification-m4.md)。
