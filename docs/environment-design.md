# 托管执行环境的调研与设计决策

从 0.9.0 起使用同一套 Node.js 24 模块在本机和受信 Runner 上管理环境。范围是单用户工作台与本人管理的节点。操作说明见[环境](environments.md)、[成果](artifacts.md)和[Runner](runner.md)。

## 1.0.0 的接收环境

延续原端拥有副本和归档的设计。新建步骤不直接修改用户的工作目录。交接在保留的快照基线上验证累计补丁和清单，先用独立索引检查后再写入全新的接收副本。写入前保存目标树意图。遇到中断时，对照真实文件核实是否能补登回执。任务从目标登记、物理副本与已批准输入共同核对执行资格。

交接会写入目标端的私有暂存目录。节点允许传输与接收才可使用。清理中断、操作未知或仍有活跃引用时先保留现场。详细说明见[交接](handoffs.md)和[编排设计](superagent-design.md)。

## Git 工作树与源码快照

[Git worktree 手册](https://git-scm.com/docs/git-worktree)和[内置命令源码](https://github.com/git/git/blob/master/builtin/worktree.c)说明了主工作树、linked worktree 和公共目录的关系。每个工作树有自己的工作目录、HEAD 和索引，普通引用、对象库与大部分配置共享。某些引用与 worktree 配置有例外。`lock` 用于阻止意外清除登记，不能阻止同账号程序访问其他目录。`prune` 影响范围可能超出本次任务，产品不调用它。

- 用 `worktree list --porcelain -z` 核实登记与反向指针。创建时用 `add --detach --lock --reason … --no-checkout`，基线是已验证的完整本地 commit。独立分支便于共享提交，却需要额外的命名、归属和删除授权。首版选 detached HEAD，把交付物放在独立档案中。
- 根据 [Git 属性与过滤器](https://git-scm.com/docs/gitattributes)和[对象读取协议](https://git-scm.com/docs/git-cat-file)，准备阶段不运行项目定义的 checkout、smudge 或 LFS 下载。校验危险仓库配置，读取原始对象，按安全文件名及模式写入。管理命令使用受控环境、固定参数、禁用外部 hook 和协议。宿主 Agent 自己发起的 Git 操作仍取决于它的权限。
- 容器无法通过一个仅在宿主成立的 `.git` 指针安全地使用公共目录。为避免把整个仓库或共享元数据可写挂入容器，统一提供明确基线的普通文件副本。需要完整 Git 元数据的容器任务留待独立仓库方案。
- 单独的 `git diff` 无法同时呈现已提交、暂存、未暂存和未跟踪结果。通过[独立索引](https://git-scm.com/docs/git-update-index)保存快照树，再用 [Git 差异格式](https://git-scm.com/docs/git-diff)生成 NUL 分隔的清单、增删行数和包含二进制的补丁。收集前后复核实际内容，同一轮的档案可在进程中断后核实。

## Docker 引擎与权限

[Engine API](https://docs.docker.com/reference/api/engine/)提供创建、检查和执行接口。现有工程已经有 CLI 进程管理、参数白名单、Docker Socket 检查与监督逻辑。使用 [docker create](https://docs.docker.com/reference/cli/docker/container/create/) 分开登记和启动，再用 [docker exec](https://docs.docker.com/reference/cli/docker/container/exec/) 运行探测与任务，足以覆盖本版需求。没有增加生产 SDK，Docker 也无需暴露 TCP 服务。

| 选择 | 理由与验证 |
| --- | --- |
| 固定本地镜像 ID | 标签可移动，仓库摘要和本地镜像 ID 的用途不同。先解析本机镜像，再按 ID 创建，明确禁止拉取。拒绝隐式卷 |
| 两个 [bind mounts](https://docs.docker.com/engine/storage/bind-mounts/) | 托管副本与专用历史可在停止后核对及留存。拒绝其他挂载、嵌套绑定、宿主 HOME 和 Socket。无需删除用户卷 |
| [Rootless](https://docs.docker.com/engine/security/rootless/) 与 Desktop | 引擎权限、容器用户、宿主文件所有权是不同层次。Linux Rootless 与 Desktop 虚拟机可能需要不同 UID 映射。默认从严检查，显式兼容模式也只放宽未挂载的私有父目录里的文件权限 |
| [seccomp](https://docs.docker.com/engine/security/seccomp/) 与[资源约束](https://docs.docker.com/engine/containers/resource_constraints/) | 同时核对引擎支持、HostConfig 和运行中的内核状态。实测 BusyBox 的可写位检查不足以证明 bind mount 是否只读，增加 mountinfo 核实和实际拒写测试 |
| [none 网络](https://docs.docker.com/engine/network/drivers/none/) 与 bridge | 前者适合已备依赖的离线命令。后者存在出站和内部服务访问风险，需要模板与用户授权。没有将 bridge 标记为域名白名单 |
| 独立停止、核实和删除 | 以节点实例、引擎、操作回执、原始完整 CID、启动时间与挂载等核实所有权。容器名和标签只辅助排查。执行结果和档案不依赖容器继续运行 |

## 工作流参考

| 参考资料 | 在本项目的取舍 |
| --- | --- |
| [OpenAI Symphony 规范](https://github.com/openai/symphony/blob/main/SPEC.md) | 按工作单元分目录，并区分创建、执行和回收。此处目录由系统生成，拒绝仓库提供的自动生命周期脚本 |
| [DeepSeek Superagent 原型的执行设计](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/003-execution.md) | 借鉴 Ticket 持有工作目录与持久流程。任务、原生会话、待验收档案和并发槽各有生命周期 |
| [Dev Containers 规范](https://github.com/devcontainers/spec/blob/main/docs/specs/devcontainerjson-reference.md) | 将工作目录、运行用户与宿主准备区分。只接受受控模板，不自动执行仓库中的安装或构建指令 |
| [OpenHands](https://docs.openhands.dev/openhands/usage/agent-canvas/overview) | 将用户工作界面与实际运行端解耦。控制端保留可追溯的远端摘要，节点实施本地策略 |
| [Docker Sandboxes](https://docs.docker.com/sandboxes/) | 独立虚拟机可提供更强的宿主边界。本版不声称普通 Docker 具备同等隔离 |
| [E2B 持久性](https://docs.e2b.dev/sandbox/persistence)与 [Daytona Sandbox 生命周期](https://www.daytona.io/docs/sandboxes) | 区分进程、文件、保留周期与删除。工作台复用文件和原生历史，不承诺恢复进程内存 |

## 持久性与信任模型

控制库 v8 负责用户确认、工作区与本地任务。Runner 双库 v4 负责原端授权、执行和登记复核。实际大文件留在执行端。通过同一环境、操作标识和摘要核实两端状态，没有跨机器分布式事务。对未收到回执的操作，检查原节点与原记录，不能根据超时推断资源存在或不存在。

对象摘要、SQLite 约束和重复检查帮助发现异常、并发冲突和不一致。能完全控制本机账号、数据库或 Docker 服务的人也可以修改这些记录。产品信任管理员、执行账号、节点配置和允许的镜像。针对同账号恶意程序、内核漏洞或刻意竞速替换路径的高风险环境，应进一步隔离账号、使用专用主机或虚拟机。内容过滤和脱敏也无法取代凭据隔离。

后续可将经过核验和验收的成果 ID、视图与摘要作为显式的任务输入引用。下游任务仍需单独授权原端读取、目标环境、传输目的和权限。跨机器复制、合并、依赖编排和故障补偿均不在本版执行范围。
