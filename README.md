# Super Pokémon（超级精灵）

**P2 · M5 本地体验版 · 基于 1.0.0**。在 Mac 上打开「工作概览」，先看哪些事需要你确认，哪些修改还缺测试，再回到原来的任务或会话。项目分散在不同目录也可以一起看。进展查询、下一步建议和工作报告都在本机生成，无需模型账号或网络。

[工作概览与周报](docs/progress-guide.md) · [三项目协作示例](examples/m5-collaboration.md) · [M5 设计](docs/m5-design.md) · [实窗与验收结果](docs/verification-m5.md)

[按任务选工具与交接](docs/harness-guide.md) · [兼容性与能力来源](docs/harness-capabilities.md) · [M4 设计](docs/m4-design.md) · [实窗走查](docs/p0-review-m4.md) · [M4 验收](docs/verification-m4.md)

[首项任务与第二次使用](docs/first-task.md) · [P0 联合验收](docs/verification-m3.md) · [首次使用图解](docs/onboarding.md) · [使用手册](docs/guide.md) · [批量找回项目](docs/discovery-guide.md) · [工具选型](docs/harness-selection.md) · [发现能力矩阵](docs/project-discovery.md) · [M2B 验收记录](docs/verification-m2b.md) · [升级与恢复](docs/upgrade-1.0.0.md) · [变更记录](CHANGELOG.md)

## 第一次打开

**想先看 M5 的完整流程**　双击套件的「启动演示.command」，点 **工作概览 → 练习三项目协作**。跟随[订单接口练习](examples/m5-collaboration.md)选择授权摘要，再给运营后台和移动端分别安排开发、测试和审查。这个入口使用临时库与固定演示数据，无需工具账号或 Git。退出演示后台后清理。

从 [GitHub Releases](https://github.com/Jo0OCTsai/super-pokemon/releases) 或 [Actions 构建记录](https://github.com/Jo0OCTsai/super-pokemon/actions/workflows/macos.yml) 选择对应的 macOS 套件。Apple Silicon 下载 `arm64.zip`，Intel 下载 `x64.zip`。解压后双击 **super-pokemon.app**。最低系统版本为 macOS 13.5。初次练习无需 Node.js、Homebrew、Git、开发工具、dsh、模型账号或网络。

当前构建使用临时签名，未经 Developer ID 签名和 Apple 公证，macOS 可能阻止打开。请先[核对来源与 SHA-256](docs/development.md#github-actions-与-macos-发布)。

![首次使用，可批量找回项目，也可练习、接入工具或跳过](docs/screens/m4-after-welcome.png)

- **先描述任务**　先写一句想做的事，按需添加项目或接入工具。可以随时保存，之后回到同一份草稿。
- **找回我使用过的项目**　勾选允许读取的工具位置，或直接多选、拖入文件夹、粘贴多行路径。
- **了解如何使用**　先了解如何描述任务、核对来源和决定权限。
- **打开我的项目**　选一个文件夹，确认名称，再预览任务。没有工具也能保存到「待确认」。不用配置个人记忆或知识库。
- **接入 AI 工具**　查看本机找到的程序，选一个准备任务。账号和调用能力仍需核实，选择不会执行任务。
- **开始免费练习** 或 **先离线体验**　用「周末漫游」的需求和开发计划练习。点开一处依据，拒绝第一次改动，加上验收要求，允许写入临时文件，查看差异并确认。随时可退出或重练。

已有资料的用户可以直接点 **工作台 → 发现项目**。与旧版共用资料库时，先等任务结束并退出旧后台。M5 继续使用 1.0.0 的 v8 数据库。已有项目保留原设置，主动保存工具策略后才参与新版推荐。

## 从三个项目开始

1. 点「发现项目」，选择 **本机、SSH、Docker 或 SSH + Docker**。可以直接查找一个开发目录，也可以勾选 Codex、Claude Code、ZCode、DeepSeek Harness 或 Pi 的记录。Claude Code 无需另装 SDK。
2. 点「补充来源」可继续查找另一台主机或容器。按执行位置和完整路径区分同名目录。只勾选想管理的项目，点「核对项目资料」，可补充一句职责或几个关键词，再批量确认。同一环境中的同一个真实目录只添加一次。
3. 输入一句任务，核对推荐理由，可改选项目。预览会自动更新。没有工具也能保存草稿，选择工具后仍需另行确认才会执行。

![从隔离的 Codex 合成记录找回三个分散项目](docs/screens/m2b-codex.png)

发现和预览不调用模型。读取 SSH 别名不会连接主机。选择外部环境后，可列出运行中的容器，或直接输入目标。按目录查找无需安装 Agent。核对和登记时会重新连接。首次只检查程序，不自动读取历史。允许读取的单位是界面显示的整份位置，同一位置可能含多个账号的记录。Claude Code 会话开头的片段可能含消息，读取器只提取项目线索，不保存或传回正文。工具列表附带的标题、提示词和摘要立即丢弃。工作台只在本轮保存候选，关闭窗口即清空。不会导入外部对话或绑定曾用工具。详见[操作、限制与重试](docs/discovery-guide.md)。

## 从进展继续工作

![工作概览中的筛选、建议和来源](docs/screens/m5-overview.png)

1. 点 **工作概览**，或在新任务里问「帮我看看最近几个项目的进展」。按项目和日期查看，切到「全部当前待办」可找到更早遗留的问题。刚登记的目录没有任务时，可选择单次检查本机 Git。
2. 点 **依据与操作** 回到原任务、会话轮次、工作流或成果。「有帮助」只影响评价。普通任务需另行核对本次要求，超级任务要最终验收，才计入已完成。两者都不代表已发布。
3. 问「继续昨天没有完成的工作」，核对筛选结果后恢复草稿或会话。勾选多条待办可组织为超级任务。修改、测试和独立审查使用原有的副本、计划授权及逐项交接。
4. 点 **工作报告**，调整日期和项目，核对本地来源。准备转发时，先生成分享版并删改内容，再复制 Markdown 或导出到本机。应用不会自动发送。

要核对多个项目的接口，可以问「后端订单接口发生了变化，帮我检查运营后台和移动端是否需要同步调整」。[按示例](examples/m5-collaboration.md)先选三个项目，各自只读分析。由你摘选三段内容交给指定工具比较，修改另开一份可编辑的计划。启动后使用真实工具可能产生费用。

本机 CLI 也可用 `spm ask "上周移动端和后台分别完成了什么？"` 和 `spm ask "今天的工作总结" --space mobile`。工作查询会先于语义推荐返回，`suggest` 只显示识别结果。确实想按普通任务处理时显式加 `--as-task`。dsh 的 `/spm progress` 仍只查询原工作区获准的单个目标。

## 开始使用真实 AI

从练习完成页点「开始真实任务」或「接入 AI 工具」，或点 **工作台 → AI 工具**。选择常用服务，优先复用已有工具。Apple Silicon Mac 还可以在工作台单独管理 Codex。核对来源和费用后下载，使用官方浏览器登录或在系统安全输入框填写 OpenAI API Key。版本与账号检查不调用模型。可选一次单独验证，也可在选择项目、恢复草稿和确认执行后用首次任务验证。

![托管 Codex 的版本和登录方式，真实签名程序与全新账号目录](docs/screens/m2a-account.png)

下载中退出后可从「继续接入」重新确认。外部工具和托管版各自保留原有配置，更新、修复、回退和卸载见[进阶设置](docs/onboarding.md#需要修复或更换时)。仅收到本机回环或未经核实的程序回复时，界面会单独标明。真实账号和云端调用仍需持有人[手动验收](docs/verification-m2a.md#尚需真实用户验收)。

ChatGPT 使用套餐额度，OpenAI API 按量计费。请先核对[支持地区](https://help.openai.com/en/articles/7947663-chatgpt-and-openai-api-supported-countries-and-territories)和[使用费用](https://developers.openai.com/codex/pricing/)。中国大陆未列入当前支持范围。已有 DeepSeek Harness、Pi、Claude Code 或组织指定工具可继续按原有方式使用。没有可用账号仍能离线练习和保存草稿。

## 一个项目，按任务选工具

1. **先看谁能做**　新建普通本机项目默认智能选择。Codex 检查版本和账号，DeepSeek Harness、Pi 和 Claude Code 检查版本，账号和费用仍要在原工具核实。只发现安装或项目历史不会启动执行。
2. **再看为什么**　例如「帮我排查移动端图片加载失败的问题」。一个合格安装直接推荐。并列时请你选择。可以改选、恢复推荐，在「工具策略」限制范围、固定或优先使用某个安装。固定工具不可用时暂停，优先工具不可用时展示替代建议，等你确认。
3. **用过之后**　同项目有帮助的相似任务可以成为下次推荐依据，点任务编号可追溯，在工具策略里可以关闭。要找第二个工具复核，点「交给其他工具」，逐项选择材料，在新任务确认。继续原生会话始终沿用原绑定。

![查看同一个项目中曾获认可的排查任务](docs/screens/m4-history.png)

[比较候选与核对权限](docs/harness-guide.md) · [独立复核预览](docs/screens/m4-review.png) · [策略及数据兼容](docs/m4-design.md)

## 做完第一件事，再问第二个问题

暂时不便使用自己的代码时，可以复制 ZIP 内的 `examples/移动端`，用[随包小项目](docs/first-task.md#先用随包的小项目试一次)核对缓存源码和三个测试。项目内容独立于练习和个人资料。

1. 输入「帮我检查移动端图片缓存和加载逻辑」。任务页会按已知资料提供可编辑的建议。遇到多个合理项目，先选要检查的那一个。手选会保持到你明确要求重新推荐。
2. 核对目录、安装实例、账号、费用和本次修改权限，展开「随任务发送的资料」。没有命中摘录也可以开始。新项目默认分析，实际限制取决于工具。只有点 **确认执行** 才会排队。
3. 在结果页点 **核对原文**，对照当前文件的行号。工具回答、事件记录、工作台传递的摘录和独立验证各有不同用途。「有帮助」只记录反馈。核实后点 **保存为项目知识**，改成准确的一句话再确认。
4. 新建任务问「图片去重有哪些边界条件？」。从理由和摘录核对上次反馈与知识来源。关联文件变化时，知识会暂停召回，需重新核对。也可从结果继续追问，自选要带上的摘录。

![原生工作台核对示例项目的 Swift 行段](docs/screens/m3-evidence-small.png)

[操作、恢复与知识管理](docs/first-task.md) · [本地规则、真实工具回环与真人验收边界](docs/verification-m3.md)

## 从目标到可验收的版本

[超级任务案例](docs/missions.md) · [计划格式与模板](docs/workflows.md) · [成果交接](docs/handoffs.md) · [1.0.0 验收记录](docs/verification-1.0.0.md)

![macOS 工作台里的超级任务，两路分析汇入同一个开发步骤，隔离演示数据](docs/screens/mission-parallel.png)

以「给待办应用加上批量归档，保留未完成事项」为例。

1. 在「超级任务」选择工作区、Agent、机器和预算。请本机规划器建议步骤，或从五种模板开始。编辑依赖图，确认版本和执行范围后启动。
2. Claude Code 与 dsh 分别核对规则。你可以只摘录确认过的结论交给 Codex。每个开发步骤使用独立副本。原生会话里的工具审批仍要由你处理。
3. 查看差异，验收一份累计补丁。把它交给基线一致的全新测试副本，在本机或私有 SSH Runner 的受控环境实测。交接回执、程序退出码、实际运行和代码树互相关联。
4. 首版漏了完成状态检查时，查看失败证据并发起有限返工。新成果重新验收、复测并独立审查。最终报告列出版本、未解决的问题、保留的环境及风险。验收不会合入原项目、提交或推送。

![核实补丁、来源和目标副本后再决定是否交付，隔离演示数据](docs/screens/mission-handoff.png)

| 想做的事 | 从这里开始 |
|---|---|
| 只跑一次任务，或接着聊 | [使用手册](docs/guide.md) · [Codex、Pi、dsh、Claude Code 原生会话](docs/sessions.md) · [审批中心](docs/approvals.md) |
| 比较多种实现，核实指定版本 | [方案对比](docs/missions.md#方案对比与多项目协作) · [成果与导出](docs/artifacts.md) |
| 管理不同机器与环境 | [Runner](docs/runner.md) · [工作树、源码副本和托管 Docker](docs/environments.md) · [授权策略示例](examples/runner-handoff.json) |
| 了解实现与信任边界 | [产品验收](docs/product.md) · [架构](docs/architecture.md) · [调研与设计](docs/superagent-design.md) · [记忆范围](docs/memory.md) |

## 进阶演示与源码启动

- **进阶演示**　双击 ZIP 内的「启动演示.command」，或在仓库根目录执行 `npm run demo`。打开「超级任务 → 新建超级任务」，保留默认案例，点「智能生成」。跟随[图文流程](docs/missions.md#先用隔离演示走一遍)体验并行、交接、断线、失败返工和验收。不会连接真实模型、SSH、Docker 或飞书。退出演示后台后清理临时资料。
- **从源码启动** 时，使用 Node.js 24 或更高版本，执行 `npm start -- --show`。macOS 首次运行源码需要 Swift 编译器和 Command Line Tools。核心、命令行和插件没有生产 npm 依赖。

桌宠单击会回应，双击打开工作台，按住可拖动，右键可暂停分发、免打扰或隐藏。通知气泡可打开最近未读项。关掉工作台窗口，后台仍继续运行。要完全退出，请在菜单栏点闪电尾巴图标，再点「退出超级精灵与后台」。

从源码运行 `npm run pack:plugin` 即可编译 Swift 并制作当前架构的套件，ZIP、应用、离线插件和 `SHA256SUMS` 位于 `dist/1.0.0-m5/`。构建时获取固定的 Node.js 官方归档，也可[指定已下载的归档](docs/development.md#独立应用构建)。需要同时打包两种架构、创建草稿或通过版本标签发布，见 [GitHub Actions 与 macOS 发布](docs/development.md#github-actions-与-macos-发布)。

## 先试两个 Agent 修改同一项目

在演示里打开「执行环境 → 体验并行开发」。等待三个模拟任务完成，选 Codex 查看登录 API 的累计变化，切换到测试报告，继续要求它处理空授权码。再看「本轮变更」，导出补丁、逐份验收、保留或单独回收。演示里还能模拟异常和恢复。

![模拟任务的逐文件差异与操作](docs/screens/env-review.png)

正式使用时，在新建任务或会话里选择执行环境。独立工作树需要执行端的 Git 2.40+ 和仓库顶层目录。指定 HEAD、本地分支或 commit，核对最终 SHA。Git 来源默认排除原目录未提交和未跟踪内容。工作树共享 Git 对象与引用，宿主 Agent 仍有执行账号的权限。托管容器固定镜像 ID，只挂载专用源码与历史目录。离线模板不能调用云模型。在[同一 Runner 来源使用多个 Agent](docs/runner.md#同一来源使用多个-agent)时，分别固定精确版本，并核对各自的节点策略。

```sh
spm env preview --space api --agent codex --copy worktree --base main
spm env create --space api --agent codex --copy worktree --base main --confirm "$STAMP" --env-key login-01
spm session new --space api --environment "$ENV_ID" '实现登录 API 并添加测试'
spm artifacts --environment "$ENV_ID"
spm artifact diff "$ARTIFACT_ID" --file 0
spm artifact export "$ARTIFACT_ID"
```

`spm` 可换成 `node bin/super-pokemon.mjs`。先登记 `api`，按每一步的结果替换指纹和 UUID，运行任务前启动后台。远端成果留在原节点，需[显式授权传输](docs/artifacts.md#远程数据)。不会自动应用补丁、推送代码或创建 PR。

## 在同一会话中继续工作

1. 启动演示，在「交互会话 → 新建会话」选择「溪流 API」和 Codex。输入「帮我实现登录功能」，接着追加「还需要支持 GitHub OAuth」。
2. 在工具运行时点「模拟断线」，等请求出现后恢复连接。在「审批中心」或对话中核实操作，允许本次或拒绝。两处会同时更新。
3. 等这一轮结束，再发「检查登录失败的处理」。按 Shift + Enter 换行。试试改名、关闭、恢复和归档。

正式使用时，先确认目标、权限和模型账号。发送新消息会按所选工作区授权执行，可能修改文件、产生模型费用。Codex 和 Pi 可以在进行中的轮次追加。其他 Agent 按顺序排到下一轮。工具能否请求审批取决于原生协议和策略，普通文本不会生成审批。桌宠、dsh 插件、飞书和模型工具不能批准操作。

终端入口有 `spm sessions`、`spm session show ID`、`spm approvals` 和 `spm approval show ID`。详见[多轮会话示例](docs/sessions.md#用-cli-继续同一对话)和[权限边界](docs/approvals.md#实际授权边界)。

## 看 Agent 正在做什么

启动演示，打开溪流 API 的待确认任务，确认执行后进入「执行监控」。演示会模拟读取 README 和搜索文件。任务结束后仍可展开「执行过程」，单独查看回答、核对来源、审核候选笔记。演示库与正式任务隔离。

![模拟活动，任务详情中有并行工具、用时和异常定位](docs/screens/timeline.png)

Codex、Claude Code、Pi 和 DSH 使用各自的单次执行协议。ZCode、Qoder、自定义程序保留文本模式。目标 CLI 版本不同，支持的参数也可能不同。工作区的「执行输出」可改为「仅文本」，不会自动重跑或放宽权限。[查看命令、兼容性和保留期限](docs/guide.md#查看执行过程)。

## 让已交付的任务在断线后继续

保留原来的四种直连环境。要使用 Runner，先在受信任的节点上[初始化服务并设置允许的目标](docs/runner.md)，核对 SSH 主机密钥。工作区选择「Remote Runner · SSH」，填写节点名、实例 UUID、目录和固定的 Agent 版本。进入已有容器还需完整容器 ID。保存后点「检查 Runner → 检查连接」，此时只核对环境，不发送任务。

在「执行监控 → 任务」展开 Runner，可看到身份、能力、最近确认时间、已保存的远端序号、取消回执与停止依据。未能确认停止时，相关目录和共享资源继续受保护。下图使用临时节点和模拟 Agent。

![失联后重连，节点接收取消并核实进程组停止](docs/screens/runner-stopped.png)

从源码可用 `npm run test:runner` 在临时目录中复现断线、重启和恢复。无需模型账号或 SSH 凭据。已有私有 SSH 测试依赖时，`npm run test:ssh` 还会验证真实 OpenSSH 通道。

## 试试智能气泡

在「设置 → 值守和通知 → 智能气泡生成」点「预览与设置」，选温柔、活泼或简洁，切换场景看看效果。点「启用并保存」，再把鼠标移到桌宠上。点击待确认提示可查看任务列表，点击执行或排队提示可查看执行监控。

![预览分工就绪时的活泼语气](docs/screens/bubbles.png)

默认关闭。直接启用使用内置文案。只有点「生成一组」或「重新生成」才会请 Agent 改写第二行，可能产生模型费用。提示只包含固定场景和语气。显示通知、悬停或点击桌宠都不会调用模型。演示使用模拟短句。

## 没写关键词，怎么推荐工作区

在 `npm run demo` 的工作台新建任务，输入「为首次使用的同事写一份新手入门指南」。点「配置语义路由」，启用[智能语义路由](docs/guide.md#智能语义路由)并勾选三个演示工作区。保存返回后点「语义推荐」，查看为何推荐山野手册。可以改派、存为待确认，或取消。演示使用固定回复，不会连接模型。

![规则没有命中时，演示路由按职责推荐山野手册](docs/screens/semantic.png)

**正式环境默认关闭**。在「设置 → 本机 Agent → 智能语义路由」选择允许发送摘要的工作区。启用后，工作台由你点击请求，终端 `suggest` 和 `ask` 在弱匹配或并列时自动尝试。模型可能收费。可加 `--rules-only` 跳过本次调用。失败或置信度不足时手动选择，执行仍需确认。

## 任务为什么还在排队

打开侧栏「执行监控」。图里两个名额都在使用，任务 #7 还要等 #4 释放目录。即使 #5 先结束，#7 也得继续等。打开 #7，点击占用目录的任务号就能查看 #4。

![执行监控中的并发占用、排队原因和异常记录](docs/screens/monitor.png)

点开任务的「分发记录」，可以核对推荐依据、手动改派的目标、等待和运行时长。查看记录无需调用模型。终端可用 `node bin/super-pokemon.mjs monitor` 查看同一队列。

同一个仓库如果同时出现在主机和容器里，给两边填写同一个「共享资源标识」。[登记执行目标](docs/guide.md#2-登记执行目标)后，两个入口会串行使用这份代码。未登记的挂载和主机别名可能无法自动识别。

**从旧版升级** 前，请等任务和规划结束，核对旧版中断的远端进程，完全退出后台和 dsh，备份整个数据目录及外部笔记库。应用、CLI 和插件需一起更新。1.0.0 首次打开数据库会自动把 SQLite 结构 v2–v7 升至 v8，保留工作区、任务、笔记、授权和历史。旧客户端无法再打开新库。已有 Runner 节点启用新版服务前需单独停服备份并执行 `spm-runner upgrade`，节点双库升至 v4。旧分工仍需逐项确认。详见[升级步骤](docs/upgrade-1.0.0.md)。

## 安装到 dsh Desktop

1. 确认位于 `/Applications` 的 DeepSeek Harness 已经启动过一次，保存工作后用 ⌘Q 完全退出。
2. 保留 `dist/1.0.0-m5` 或 ZIP 解压目录里的插件压缩包，双击 `安装到 dsh Desktop.command`。脚本仅使用 Desktop 自带 CLI 安装独立的 `super-pokemon-dsh`，不会主动打开应用、写登录项或迁移旧版数据。
3. 重新打开 DeepSeek Harness，在 dsh 会话里执行 `/spm status`、`/spm open`。也可以从 Finder 打开超级精灵。两种入口共用同一个本地值守进程。

对应的手动命令在仓库根目录执行。插件由磁盘路径安装，后续更新依赖时可能仍需原路径，请保留压缩包。

```sh
harness='/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
"$harness" plugin --profile desktop add --offline --ignore-scripts "file:$PWD/dist/1.0.0-m5/super-pokemon-dsh-1.0.0.tgz"
```

如果使用终端版 dsh，可在实际使用的配置中单独安装。例如 `dsh plugin --profile web add --offline --ignore-scripts "file:$PWD/dist/1.0.0-m5/super-pokemon-dsh-1.0.0.tgz"`。只监听已加载该插件的进程里的新会话事件。仅启动桌宠不会读取 dsh 历史。要查找已有项目，可在「发现项目」单独授权本机 dsh 列表，或用插件的目录建议。

插件继续使用宿主或外部兼容运行时，随包提供对应架构的预编译桌宠。独立应用使用私有的 Node.js 24.24.0，启动时验证文件摘要。它不会把内部程序加入外部工具的搜索路径。无图形界面的源码环境可用 `node bin/super-pokemon.mjs start --headless`。

## 冷启动建议

先用「上手引导 → 打开我的项目」选择**一个你熟悉、容易核对的文件夹**。默认使用分析模式，个人资料默认关闭。识别只读一小组常见说明文件的开头，不遍历主目录、聊天记录或整个 Obsidian 库。关键词和文档路径可在「工作区」编辑。要限定执行工具，点工作区的策略名称或任务页的「工具策略」。旧命令和工作流的默认工具单独设置。

从尚未登记的目录执行 `/spm open` 时，工作台会提供 10 分钟有效的目录建议。点「预览并添加」才开始识别。忽略这条建议不会创建工作区。

![新建工作区后的起步引导](docs/screens/starter.png)

1. 先填一句职责和几个常用词，例如「搜索后端，负责离线缓存和分页」。角色、服务边界、交付物比目录名更利于推荐。
2. 点「预览首个任务」，展开资料摘录。这里不调用模型。如果你只想试流程，用演示工作区即可。
3. 首次确认时要求返回文件依据和一个可验收的小任务。核对原文，给有用的结果点「有帮助」，不准确的结果点「补充要求」。
4. 在「记忆库」审核一条真正能复用的结论。第二次提交相似任务，检查路由理由、引用来源和实际效果。再增加第二个工作区，尝试「智能分工」。

**智能分工** 会调用你选中的本机 Agent，可能产生模型费用。只向规划提示添加目标和你勾选的工作区名片。生成 1 至 6 步，每步有理由和验收条件。前置关系用于提示，可查看前一步结果，自行摘录跨工作区所需的结论。不会自动提交步骤或跨区转发结果。

## dsh 内能做什么

| 命令 | 效果 |
| --- | --- |
| `/spm open` | 启动或唤起工作台和桌宠 |
| `/spm mission 目标文字` 或 `/spm plan 目标文字` | 提交提议，等本机用户决定是否采纳和请求规划 |
| `/spm progress 12` | 按提议编号查询本机明确分享给同一工作区的阶段和数量 |
| `/spm status` | 检查值守状态及当前工作区的近期任务 |
| `/spm send #api @codex 排查重复请求` | 创建待确认任务，工作区和 Agent 可省略 |
| `/spm recall 分页` | 只查会话所属工作区的笔记和文档 |
| `/spm remember 提交前保留失败用例` | 暂存工作区记忆候选 |
| `/spm result 12` | 查看本工作区的任务结果 |

dsh Agent 还可调用 `spm_recall` 和 `spm_propose`。两个工具按会话目录限定工作区，不提供个人库检索或批准执行能力。会话开始、需要批准、提问、完成和失败会影响桌宠状态。审批与回答仍在原 dsh 会话里处理。

## 工作区、Agent 和消息

- 默认直接执行支持本机、SSH 主机，以及两者上已运行的 Docker 容器。选择独立副本或托管容器前请先核对[目标能力和授权范围](docs/environments.md)。Agent 需安装和登录在**实际执行环境**里。支持 `codex`、`claude`、`pi`、`dsh`、`zcode`、`qoder`，也可配置接收 stdin 的自定义程序。
- 飞书默认关闭。配置本机 `lark-cli` 机器人，订阅 `im.message.receive_v1`，在「设置 → 飞书消息」填写白名单。普通消息进收件箱。用 `/spm` 加空格和任务正文可创建待确认任务。插件不向飞书回发内容。
- 「设置 → 记忆库」可选择已有 Obsidian 库根目录。仅复制超级精灵管理的 Markdown，保留旧库。工作区有各自的记忆和知识，可选引用仓库中的原文。个人库维护工作区概况、任务状态和取用指引。
- 「设置 → 登录时启动」可启用下次登录值守。默认关闭。本机休眠、退出登录或关机期间不派发新任务。已交付给 Runner 的任务由目标节点继续管理。

## 命令行

可先执行 `node bin/super-pokemon.mjs recommend mobile "排查移动端图片加载失败"` 查看本机建议。用 `preview mobile "排查移动端图片加载失败" --instance dsh:external` 核对实际工作区权限，`preview-job 42` 核对已有草稿。执行与批准需要单独发出指令，详见[开发说明](docs/development.md#按任务选择工具)。

在下方示例中用 `node bin/super-pokemon.mjs` 调用本地 CLI。将示例目录、主机名、容器名和任务号换成你自己的值。

```sh
node bin/super-pokemon.mjs --help
node bin/super-pokemon.mjs workflow templates
node bin/super-pokemon.mjs workflow validate examples/workflow.json
node bin/super-pokemon.mjs missions
node bin/super-pokemon.mjs doctor
node bin/super-pokemon.mjs inspect ./my-api
node bin/super-pokemon.mjs space add api ./my-api --keywords '接口,搜索,分页' --agent codex
node bin/super-pokemon.mjs space add handbook /srv/docs --ssh devbox --agent claude
node bin/super-pokemon.mjs space add lab /work --docker lab-dev --agent pi --policy vault
node bin/super-pokemon.mjs space add api-remote /workspace --ssh dev-01 --docker api-dev --resource api-repo --agent codex
node bin/super-pokemon.mjs preview api-remote '核对容器中的分页逻辑'
node bin/super-pokemon.mjs atlas 搜索
node bin/super-pokemon.mjs routing status
node bin/super-pokemon.mjs suggest '写一份新手入门指南' --rules-only
node bin/super-pokemon.mjs preview api '检查分页游标'
node bin/super-pokemon.mjs ask '检查分页游标' --space api
node bin/super-pokemon.mjs jobs
node bin/super-pokemon.mjs environments
node bin/super-pokemon.mjs artifacts
node bin/super-pokemon.mjs monitor
node bin/super-pokemon.mjs job 1
node bin/super-pokemon.mjs events 1 --limit 20
node bin/super-pokemon.mjs events 1 --follow --after 20
node bin/super-pokemon.mjs events
```

`events` 不加任务号时仍显示最近通知。带任务号时返回脱敏活动，`--after` 接受上次读到的序号。`job` 包含最终回答和执行尝试。以上查询不会启动 Agent。

`ask` 默认仅创建提议。用 `node bin/super-pokemon.mjs approve 1` 确认指定任务。也可通过显式指定 `--space api --run` 直接授权该次命令入队。执行、飞书监听和自动同步需要后台运行。

## 资料与边界

- [使用手册](docs/guide.md)涵盖飞书、远程目标、权限、Obsidian、外观、后台和卸载。
- [Remote Runner 部署与恢复](docs/runner.md)包含[节点策略示例](examples/runner-policy.json)、连接核对、保留期限和双端核实流程。
- [记忆设计与社区参考](docs/memory.md)说明冷启动、知识归属、如何让反馈参与推荐，以及如何验证反馈确实有用。
- [开发、扩展与验证](docs/development.md)包含事件输入协议、Agent 适配、测试命令和已验证范围。
- [首次上手与多项目协作路线图](docs/onboarding-roadmap.md)说明如何帮助新用户接入第一个 Agent、从常用工具找回分散项目，以及按任务选择执行者的计划与验收目标。
- [Superagent 调研与路线图](docs/superagent-roadmap.md)记录跨 Agent、SSH 与 Docker 的设计取舍、1.0.0 的实测范围和后续里程碑，附[新会话开发提示词](docs/superagent-prompts.md)。
- [示例配置](examples/config.json)不含密钥。数据默认保存在 `~/.super-pokemon`，可以用 `SUPER_POKEMON_HOME` 明确隔离不同环境。SQLite 和 Markdown 是本机明文，使用同步库前应检查同步范围。
- 插件和应用图标采用指定的 [pikatail.png](https://raw.githubusercontent.com/Jo0OCTsai/pokemon-choose-you/refs/heads/main/public/pikatail.png)，dsh 清单使用同图的 256 像素版本。新配置默认使用用户提供的皮卡丘像素素材，随包包含七种状态动画和静态图。导入本地素材时请确认你具有使用权限。
