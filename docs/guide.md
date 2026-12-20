# super-pokemon 使用手册

下文用 `sprout` 代表仓库中的 `node bin/sprout.mjs`，安装命令后也可用 `spm`。直接从源码使用不需要全局安装。应用、dsh 插件和 CLI 默认共用 `~/.sprout-agent`。如果设置了 `SPROUT_HOME`，三个入口必须指向同一个路径，否则看到的是不同的队列。独立目录必须由当前用户拥有，权限为 700。

## 1. 先看值守状态

```sh
node bin/sprout.mjs doctor
node bin/sprout.mjs status
node bin/sprout.mjs open
```

`doctor` 检查程序路径和本地状态，不验证模型登录。独立应用、`/spm open` 和 `sprout open` 都能启动桌宠。后台已经运行时会复用原来的进程。`sprout start --headless` 可以在不打开桌宠的情况下运行，适合终端或无桌面的机器。macOS 上后续调用 `open` 可以为运行中的后台打开桌宠。

- **桌宠提示**。执行中、等待确认、完成和出错时，桌宠会切换相应动作。未读数显示在桌宠和菜单栏。点击气泡打开最近未读项。收件箱保留近期事件。
- **免打扰**。关闭气泡和未读角标一小时，事件仍然入库，任务继续。隐藏桌宠也不停止值守。
- **暂停分发**。暂停开始新的任务与规划。已运行的进程会继续，可在任务详情单独取消。队列保存在 SQLite 里。
- **登录时启动**。先把应用放在固定目录，再在设置中开启。生成用户级 `~/Library/LaunchAgents/local.sprout.superagent.plist`，下次登录生效。移动应用、切换 Node 版本或升级本地插件后，建议关掉再开启以更新路径。不会让休眠中的电脑自动唤醒。
- **终端管理**。如需立即交给 launchd 管理，先退出手动运行的 super-pokemon，再执行 `sprout service install`，纯后台可加 `--headless`。用 `sprout service print` 检查内容，用 `sprout service status` 检查加载情况。`sprout service restart` 会中断当前运行，先确认队列。日志在数据目录的 `service.log`。
- **停止**。菜单栏的「退出super-pokemon与后台」或 `sprout stop` 会请求停止当前实例。运行中的任务可能已有部分改动，重新执行前先检查实际现场。

## 2. 登记执行目标

| 类型 | 工作区应填内容 | 环境条件 |
| --- | --- | --- |
| 本地 | 已有绝对路径，可用选择目录按钮 | 在本机配置对应 CLI |
| SSH | OpenSSH 配置别名或 `user@host`，以及远端绝对路径 | 先在终端手动核对主机身份，准备非交互登录和远端 PATH |
| Docker | 正在运行的容器名、容器内绝对路径 | 本机 Docker Unix 套接字，容器中安装对应 CLI |

工作区 ID 以小写英文字母开头，允许小写字母、数字、下划线和短横线，长度不超过 40。`personal` 保留给个人空间。工作区绑定后不能直接改目标，避免旧资料被传给另一台机器。默认在分析模式。排队或运行时不能编辑该工作区的配置。

```sh
node bin/sprout.mjs space add api "$PWD" --agent codex --mode plan --ref AGENTS.md --ref README.md
node bin/sprout.mjs space add notes /srv/handbook --ssh studio --agent claude --ref docs/index.md
node bin/sprout.mjs space add lab /work --docker lab-dev --agent pi --policy vault
node bin/sprout.mjs space edit api --summary '维护用户检索 API 和离线缓存' --keywords '搜索,离线,分页'
node bin/sprout.mjs space edit api --personal
node bin/sprout.mjs space edit api --no-personal
```

SSH 走固定的 `ssh -T`、`BatchMode=yes`、`StrictHostKeyChecking=yes`，禁用代理转发和额外端口转发。自定义端口、密钥、跳板等使用自己的 SSH 配置。默认需要兼容 POSIX 命令的远端登录 shell。Docker 采用 `docker exec -i --workdir`，先确认当前上下文解析到本地 Unix 套接字，不创建容器或挂载目录。

远端需要自己的账号或凭据。工作区内的文档引用以路径交给远端 Agent，super-pokemon 不自动把远端文件取回本机。你批准的任务、选中的笔记和工作区说明会发送给对应目标，结果会回到本机。取消与超时主要终止本地进程组，远端或容器里的进程及其所做的修改仍需核对。

## 3. 运行任务与智能分工

![分发前的目标和资料预览](screens/dispatch.png)

普通任务先在本地按关键词、目录和已认可的相似任务推荐去向。匹配分数不足或第一名并列时，手动指定工作区。预览时可以修改任务、工作区和 Agent。工作台在确认时比对预览和当前资料，变更后会要求再次确认。排队期间如果切换资料库或改动适配器，会退回待确认。执行开始时重新读取允许的原文，文件可能与确认时不同。

```sh
node bin/sprout.mjs suggest '排查分页重复'
node bin/sprout.mjs preview api '排查分页重复'
node bin/sprout.mjs ask '排查分页重复' --space api --agent codex
node bin/sprout.mjs approve 1
node bin/sprout.mjs job 1
node bin/sprout.mjs feedback 1 useful
```

若结果需要修正，用「补充要求」产生一条新的待确认任务，或者用 `sprout feedback 1 revise` 和 `sprout retry 1 "补上失败用例"`。执行中可 `sprout cancel 1`。退出码为零且有正文表示 CLI 返回成功，结果仍需你验收。只有标记「有帮助」后才会成为正反馈。

**多工作区目标** 可在「智能分工」中选择 1 至 12 个候选工作区，或执行以下命令。

```sh
node bin/sprout.mjs plan '核对搜索接口兼容性并更新手册' --space api,notes --agent codex
node bin/sprout.mjs plans
node bin/sprout.mjs plan-show 1
```

生成建议本身需要调用本机模型。规划器在临时目录中运行。插件只把目标、选中工作区的 ID、名称、类型、概要、关键词以及默认或推荐的 Agent 写进规划提示。模型自身的全局设置、工具权限和上下文由该 CLI 管理。规划输出最多 6 步。出现未选择的目标、非法前置关系、重复步骤或格式错误时，整份建议作废。可用 `sprout plan-cancel 1` 取消进行中的规划。已经生成的步骤按普通任务分别处理。

![逐步验收的分工示例](screens/plan.png)

「建议先验收」是人工交接提醒。建议先核对上游结果，再把下游需要的最少信息摘录进下一步。步骤之间不自动复制文件、消息或执行结果。手动重试会在原分工里跟踪新的任务号，原结果仍可在工作台查询。

### 执行监控

打开左侧「执行监控」，顶部显示正在使用的并发名额和上限。普通任务与生成分工建议共用名额，规划同时最多运行一项。待确认任务和 dsh 会话不占名额。

![两项任务正在执行，第三项同时在等目录和并发名额](screens/monitor.png)

- **等待分发** 会列出当前所有限制。图中的 #7 等待 #4 释放目录，同时也在等并发名额。点开 #7，再点提示里的 #4 就能检查占用者。同一目标的父目录和子目录也会互相等待。独立目录只要有空位就能先运行。
- **正在执行** 显示工作区、Agent、已用时间和本次超时上限。计时按分、秒显示，满一小时后增加小时。暂停分发只拦住新工作，已有进程继续运行。需要停止某一项时，在它的详情中取消。
- **最近执行** 按结束时间列出最近 50 条。可按任务号、标题、工作区、Agent 或错误摘要搜索，选择「异常」查看失败、超时和中断。先检查本地或远端是否已有改动。任务重试会创建关联的新提议，确认后才执行。

### 分发记录

从监控页打开任务，会展开「分发记录」。图中的任务 #5 因关键词和概况匹配获得 13 分，推荐溪流 API 和 Codex。保存草稿后改派到数据实验室和 pi，最终按确认的选择执行。

![从溪流 API 手动改派到数据实验室，原始依据和时间仍可见](screens/routing.png)

匹配分表示规则累加值，领先分是与下一候选的分差，只有一个候选时以零分作比较。最高分不足 2 或并列时需要自己选工作区。指定目标、智能分工和重试会注明各自的来源。修改已提交的任务正文后，原始依据仍对应提交时的内容。

入队、开始和结束时间分别记录。给结果补评价不会改变耗时。后台异常退出时，中断的结束时间按下次启动发现中断的时刻记录。旧任务缺少的时间和评分不会补算。

在终端可单独读取监控、任务详情和规划详情。把下面两个编号换成各自的实际编号。`monitor` 也可在后台停止时查看，不会启动任务。

```sh
node bin/sprout.mjs monitor
node bin/sprout.mjs job 5
node bin/sprout.mjs plan-show 1
```

## 4. 接入飞书

1. 准备企业自建应用及机器人能力，按 [Lark CLI 官方项目](https://github.com/larksuite/cli)完成本机机器人身份配置。凭据交给 `lark-cli`，无需填写到 super-pokemon 的 JSON、任务或笔记中。
2. 在应用后台选择长连接接收事件，订阅 `im.message.receive_v1`。单聊检查 `im:message.p2p_msg:readonly`，群内 @机器人检查 `im:message.group_at_msg:readonly`，按实际范围启用并确认应用版本生效。参考 [飞书的接收消息事件](https://open.feishu.cn/document/server-docs/im-v1/message/events/receive) 与 [机器人权限说明](https://open.feishu.cn/document/develop-robots/add-bot-to-external-group?lang=zh-CN)。
3. 用 `lark-cli event schema im.message.receive_v1 --json` 核对本机支持。确保该机器上没有其他进程占用同一应用的不兼容连接。参见 [官方事件消费手册](https://github.com/larksuite/cli/blob/main/skills/lark-event/SKILL.md)。
4. 在「设置 → 飞书消息」填入可信发送人的 `ou_…`。会话列表为空时只收这些用户的私信。填写 `oc_…` 后，群聊和私信都必须同时命中发送人和会话。启用后查看状态是否变为「已连接」。
5. 可以向自己的机器人发送一条普通测试消息，核对收件箱。再试 `/spm #api @codex 整理搜索接口变更`。群里可先 @ 机器人。应看到一条待确认任务，仍需在本机批准。

后台调用 `lark-cli event consume im.message.receive_v1 --as bot`，保持 stdin 打开，等到 stderr 的就绪标志后处理逐行 JSON。按消息 ID 去重，断线后退避重连。长连接不保证离线补发，若提示丢失，回飞书查看原消息。非文本只做提醒，不下载附件。未提供自动回复、代发或远程审批。

## 5. 工作区记忆、知识与 Obsidian

在「设置 → 记忆库」中选择 Obsidian 库的**根目录**。也可用 `sprout init --vault "/绝对路径/My Vault"`。目标应不存在同名「芽巡」目录或目录为空。切换会复制受管理的 Markdown 并重建索引，旧库继续保留。请另外备份个人附件。服务会读取新目录，离线时不回退到旧副本。

在「记忆库 → 索引与原文」选择个人索引、个人笔记或具体工作区。确认笔记可以直接用 Obsidian 修改，下一次召回会读取新正文。用「检查资料」检查断链、外部修改、同范围重复和长期未使用的笔记。更多示例见 [记忆设计](memory.md)。

## 6. 桌宠外观

新配置默认显示皮卡丘。可在「设置」中改名、改大小、减少动态效果，或者按本地时间轮换。轮换使用三个时段，早上 6 点为青柚，下午 2 点为杏仁，晚上 8 点为星莓。手动选择会关闭轮换。

<img alt="皮卡丘" src="screens/pet-wait.png" width="165"> <img alt="青柚" src="screens/pet-skin-1.png" width="165"> <img alt="杏仁" src="screens/pet-skin-2.png" width="165"> <img alt="星莓" src="screens/pet-skin-3.png" width="165">

可导入一张有使用权限的 PNG、GIF 或一整个文件夹。单图使用文件名作为外观名。多状态素材文件名如下，扩展名可为 `.png` 或 `.gif`。

| 文件名 | `idle` | `busy` | `waiting` | `success` | `error` | `sleep` | `happy` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 状态 | 默认，必需 | 执行中 | 等待回应 | 成功 | 错误 | 免打扰 | 点击 |

每张最多 2 MB，单套最多 6 MB，边长不超过 2048 像素。缺少状态时沿用 `idle`，气泡和未读数仍有效。导入后会复制到私有数据目录下的 `skins`。减少动态效果只针对内置动画，已导入 GIF 仍可能播放。

## 7. 排障和卸载

| 现象 | 优先检查 |
| --- | --- |
| 找不到 `/spm` 或 `/sprout` | 是否安装到当前使用的 profile，安装后是否完整重启 dsh |
| 工作台没有收到会话事件 | 同一 `SPROUT_HOME`、插件已加载、新事件来自主会话，原审批在原会话处理 |
| 分发一直排队 | 在「执行监控」或 `sprout monitor` 查看排队原因。检查暂停、后台、配置、目录占用和并发名额 |
| 目标找不到程序 | `doctor` 检测本机。SSH 非交互 PATH 与交互终端可能不同。检查目标上的 CLI 登录和 PATH |
| vault 同步失败 | 检查卷是否在线、文件权限、同名文件和手改过的生成看板。先备份或改名，再刷新索引 |
| 飞书不在线 | 检查机器人身份、权限和订阅、白名单、CLI 所在目录和已有长连接 |
| 消息已读仍显示待确认 | 阅读消息不会批准或取消任务，请在任务详情中处理 |

如已启用登录值守，先关闭该选项或运行 `sprout service uninstall`。退出 super-pokemon 与 DeepSeek Harness 后，使用安装时对应的 profile 卸载。

```sh
harness='/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
"$harness" plugin --profile desktop remove super-pokemon-dsh
```

卸载插件或删除应用不删除 `~/.sprout-agent` 和外部 Obsidian 库。若要清理，请在停用后先备份需要的内容。数据库含历史任务、消息、旧版笔记正文和反馈，归档或从 Markdown 中删除正文不会抹除数据库中的历史。
