# 执行环境与工作副本 · 0.9.0

要保留原目录中的编辑，同时让两个 Agent 修改同名文件，可以给每个 Agent 单独创建一个环境。一次任务完成后可以继续在同一个环境里工作。要保留模型对话，请从「交互会话」开始。新任务默认沿用已登记的目标直接执行。

[成果与补丁](artifacts.md) · [会话](sessions.md) · [Runner 配置](runner.md) · [技术调研](environment-design.md) · [离线验证](development.md)

## 选择执行方式

| 工作区登记的来源 | 原目标直接执行 | 独立 Git 工作树 | 独立源码副本 | 托管 Docker |
| --- | --- | --- | --- | --- |
| 本机宿主 | 支持 | 支持 | 支持 | 需本机模板与引擎 |
| SSH 宿主 | 支持 | 需改用 Runner | 需改用 Runner | 需改用 Runner |
| 本机或 SSH 上的已有容器 | 支持 | 不支持 | 不支持 | 不支持 |
| 已授权 Runner 宿主 | 依规则，可禁用 | 需 v3 授权 | 需 v3 授权 | 需 v3 授权、节点模板与引擎 |
| Runner 上的已有容器 | 依规则 | 不支持 | 不支持 | 不支持 |

- 表格指一次性任务。多轮会话另需兼容的原生适配器、版本和结构化输出。支持本机宿主、授权 Runner，以及符合条件的托管容器。SSH 直连和本机已有容器仍限单次。自定义 stdin 程序限单次。
- 一个工作区记录固定一个目标。同一 Runner 宿主来源可以[登记多个独立环境 Agent](runner.md#同一来源使用多个-agent)，需要两端分别授权。在不同机器上工作时，请分别登记当地已准备好的仓库与目标，核实各自的 commit。工作台不会克隆代码、转发本机未提交文件或取得另一台机器的凭据。
- 工作树和源码副本分开文件内容。宿主 Agent 仍以执行账号运行，能做什么取决于该账号、Harness 和系统限制。需要限制宿主文件访问时应使用受信模板、专用账号或独立机器。不要在同一账号中运行不可信的宿主代码。
- Docker 模式固定用无 `.git` 的源码副本。容器与 Linux 引擎共享内核。能访问 Docker Socket 的账号本身权限很高。没有开放自定义挂载、宿主命名空间或任意 Docker 参数。

## 从工作台开始

1. 登记 Git 仓库顶层目录。选择「新建任务」或「新建会话」，确定工作区和 Agent。也可在「执行环境」独立准备环境。Runner 目标先检查节点策略。
2. 把「执行环境」改为「独立工作树」「源码副本」或「托管 Docker」。选择本地分支、commit 或 HEAD。展开成果范围与保留设置，按需加上测试报告的相对路径。
3. 点「核对配置」。核实机器、原目录、实际 SHA、原目录改动、排除计数、读写范围和网络。容器另查镜像、用户、凭据引用和资源上限。确认创建后再发送消息或执行任务。仅建好环境不会自动启动模型。
4. 在执行监控和「执行环境」查看准备、检查、执行、收集与异常状态。多个副本能否同时运行还取决于全局并发、节点上限和共享资源。
5. 打开[成果](artifacts.md)，按文件核对差异和报告。要继续修改，回到原会话或用相同环境新建后续任务。要长期保留现场，点「保留」。导出、验收、归档会话、分项回收均需单独操作。

「已回收」可查看历史和仍然保留的成果。工作台每次先展示最近 24 条完成回收的环境，点「加载更早的回收记录」可继续查找。未回收的工作副本以及保留专用 HOME 的环境仍在常规列表。

![并行任务完成后的演示环境列表](screens/env-list.png)

无需模型或 Docker 时运行 `npm run demo`，在「执行环境」启动并行演示。三个模拟任务分别演示登录 API、输入校验和测试。可以体验新建副本、多轮修改、故障与核实、导出、验收及回收。演示库和模拟运行时独立，不接触正式项目。下文 CLI 面向正式工作区。

## 本机 CLI

`spm` 是 `node bin/super-pokemon.mjs` 的简写。以下工作区 `api` 已登记到本机项目。用实际的完整 UUID 和输出的 `stamp` 替换变量。环境指纹只对应当次预览。

```sh
spm env capabilities --space api
spm env preview --space api --agent codex --copy worktree --base main --report-path tests.json
spm env create --space api --agent codex --copy worktree --base main --report-path tests.json \
  --confirm "$PREVIEW_STAMP" --env-key login-api-01
spm env show "$ENV_ID"
spm ask --space api --environment "$ENV_ID" --run '为登录 API 增加异常处理和回归测试'
spm environments --space api
spm artifacts --environment "$ENV_ID"
```

也可将同一组已预览的 `--copy`、`--base`、`--confirm`、`--env-key` 等选项放到 `ask --run`、`approve` 或 `session new` 上。`--environment` 仅复用已有环境，与新建参数互斥。`--env-key` 是控制库内的创建幂等键，建议由调用方每个环境生成一次并持久保存。响应丢失后先查登记，重试同一键和指纹可拿回原记录。新键表示另一次创建，不要用它猜测第一次的结果。该键不为发送消息或新建任务去重。

```sh
spm session new --space api --environment "$ENV_ID" '检查并改进登录 API'
spm env inspect "$ENV_ID"
spm env retain "$ENV_ID"
spm env release "$ENV_ID"
spm env collect "$ENV_ID"
spm env recover "$ENV_ID"
spm env orphans
```

`inspect` 对实际资源进行检查，按需统计副本、归档及容器专用历史占用，统计达到上限时仅作估算。`show` 读取持久记录。`collect` 用于有停止依据后的补收或保存后续手工修改。`recover` 核实原身份和中断操作。`orphans` 逐项核对副本、容器、已有归档的快照目录、回执、变更清单、补丁与报告摘要，也提示未登记的归档和收集中断遗留的临时目录。检查范围限本机，远端由管理员在原节点执行 `spm-runner orphans`。检查不会根据目录名或标签认领、删除资源。

## 基线与复制范围

所有真实独立环境都要求执行端有 Git 2.40+，含非 Git 项目。Git 同时用于本地快照与生成补丁。存储位置要有足够空间，预检在副本与数据所在盘分别要求至少 64 MiB 且不少于源文件量三倍加 16 MiB。预检无法预留空间。

**Git 来源** 支持普通仓库顶层、双向指针匹配的 linked worktree 和 detached HEAD。本地分支可写成 `main` 或 `refs/heads/main`。可指定唯一的本地 commit SHA，建议写全长。最终使用解析出的完整 SHA。预览显示当前分支、HEAD、暂存、未暂存、未跟踪计数。创建时复查身份、基线、状态和范围。合并、变基、摘取、二分查找、挂起的索引锁等会阻止创建。不会自动 stash、清理、重置、切换原目录、下载对象或建立用户分支。

- 独立工作树以随机 ID 命名，使用 detached HEAD，在创建时锁定并写入所有者原因。直接读取 Git 对象，独立初始化索引。不会主动执行 checkout hook、外部过滤器或子模块初始化。共享对象、绝大部分引用与配置，其他同账号进程仍可改动这些资源。不要用分支名或 `git worktree lock` 作为权限边界。
- 独立源码副本和 Docker 只取所选 commit 的允许文件。两种模式均不带 Git 元数据。不会把宿主工作树的 `.git` 指针带入容器。
- Git 子模块、LFS 指针、稀疏检出、部分克隆、alternates、特定外部配置和不安全的指针会被拒绝。遇到这种仓库应另备经过审核的普通目录或完整快照。工作树对疑似凭据、危险链接直接拒绝，源码副本会过滤并在预览说明数量和原因。

**非 Git 来源** 只支持源码副本与托管容器。用当下筛选后的文件计算快照摘要。不接收 Git 仓库的内部子目录和裸仓库。若目录下另有 Git 项目，扫描将跳过整个嵌套仓库，包含其中的已跟踪文件和未提交草稿。排除 `node_modules`、`dist`、`build`、`target`、`.venv`、`.cache`、`.next`、`.tox`、`__pycache__`、IDE 元数据等。常见敏感路径包括 `.env*`、`.ssh`、`.aws`、`.docker`、`.config`、登录目录、私钥、密钥文件和凭据配置。拒绝宿主 HOME、系统根、与管理目录或外置笔记库的 `SuperPokemon` 目录重叠的来源。受管根不能嵌入笔记目录、其他受管根或已登记的工作区。已有副本仍在使用的存储根被替换时，先核实原位置与物理身份。普通文件不得多重硬链接。只接收不含父目录或绝对路径的安全相对符号链接，不读取链接目标。

独立环境使用自定义 Agent 时，请在授权前检查静态程序参数和额外变量名。更换配置后，原环境将拒绝派发。可以恢复原配置，或另行创建新环境。不要在固定参数中写入密码、API 密钥或会话令牌。

两种来源均对文件名、内容、数量和体积设限。启发式过滤可能误报，也无法识别全部秘密。创建前请检查项目的真实内容，尤其是非 Git 来源、仓库内的私有配置及提交过的敏感信息。快照只覆盖允许的文件内容、可执行位和安全链接，不保留空目录、扩展属性、ACL 和任意所有权。

## 托管 Docker 的准备与验证

在实际执行节点上准备 Docker CLI、Linux 引擎、本地 Unix Socket、默认 seccomp、cgroup v2 以及可执行内存、交换、CPU 和 PID 上限的配置。Docker Desktop 使用 Linux 虚拟机及文件共享，路径必须对引擎可见。Linux 的 UID 映射、Rootless、文件系统与 Desktop 可能不同。未满足限制、无法检查或只读挂载不生效时，任务会停止。请勿为绕过检查开启特权模式。

1. 管理员在节点外部流程准备并审核镜像。要求 Linux、无声明卷、包含 `/bin/sh`、`sleep`、常用 POSIX 工具、`setsid`、Agent 本体及所需依赖。Agent 应能在非 root、只读根、独立 HOME、不可执行的 `/tmp` 中工作。镜像里不要预置登录文件、密钥、未审核的启动脚本或环境变量。
2. 查看已有镜像与版本。以下检查在本机进行，只针对已审核的本地镜像。使用其他版本时应按实际值更换参数。

```sh
docker context inspect --format '{{.Endpoints.docker.Host}}'
docker image inspect alpine:latest --format '{{.Id}} {{.Os}} {{json .Config.Volumes}}'
id -u
id -g
```

3. 将[本机片段](../examples/environment-config.json)的模板和自定义检查程序合并进 `~/.super-pokemon/config.json`。保留原有设置和其他 Agent。将占位零串换成步骤 2 的完整本地镜像 ID，填写容器内非零 UID/GID 与实际 BusyBox 版本。仓库 digest 或标签可以作为 `image` 的定位方式，`imageId` 固定用镜像检查得到的本地 ID。程序创建时按 ID 指定 `--pull=never`。Runner 需由管理员按[节点示例](../examples/runner-environments.json)另配，不会接收控制机的任意模板。
4. 默认 `bindAccess: "owner"` 依赖容器用户对副本和专用 HOME 有正确的读写权限。部分 Desktop/Rootless 文件共享把宿主账号映射为 root。如果策略允许，可单独启用 `"private-parent"`。程序仅在权限 0700、未挂载的私有父目录内部，放宽副本与专用 HOME 的容器访问位。不要在共享、可被更换或有额外 ACL 的目录启用。模板变化需重新预览，新模板不能替换原环境身份。
5. 选择允许改动的工作区，在有 README.md 的小项目试跑检查。示例 `audit` 只用于该离线容器，使用管理员固定的参数，忽略任务正文。检查程序会在副本写入 `tests.json`。不要将它选为原目录的直接执行程序。

```sh
spm templates --space api
spm template show offline --space api
spm env preview --space api --agent audit --copy docker --template offline
spm ask --space api --agent audit --copy docker --template offline \
  --confirm "$PREVIEW_STAMP" --env-key audit-01 --run '检查 README'
```

![真实 Docker Desktop 上离线模板的授权范围](screens/env-real-docker-preview.png)

**模板参数** 由配置文件维护。每个模板固定允许的 Agent 与精确版本，工作目录为 `/workspace`、`/work` 或 `/project`。默认 1 CPU、1024 MiB、128 PID，允许 0.25–8 CPU、64–16384 MiB 和 16–1024 PID。模型和仓库无法增加 Docker 参数。需要更大范围时由管理员另建模板并重新授权。

**运行边界** 创建专用容器、检查完整 ID 与挂载，任务派发才启动并实测用户、挂载、能力、seccomp、cgroup 与 Agent 版本。禁止提权，删去全部 capabilities，使用私有 PID/IPC/cgroup 命名空间、只读根、128 MiB 独立 tmpfs。只绑定副本和专用 `/home/agent`，副本遵从工作区的 `plan` 只读或 `work` 可写权限。禁用嵌套绑定、健康脚本、自动重启和引擎日志驱动。没有宿主 HOME、SSH 目录、Docker Socket、设备映射或用户卷。每次执行结束核实停止，再收集副本。继续时只启动同一完整 ID 的容器。临时目录不能用于交付或保存会话。

### 网络与模型凭据

| 需求 | 准备方式 |
| --- | --- |
| 纯离线测试 | `network: "none"` 只保留回环，预装工具与依赖，不交付模型凭据 |
| 云模型访问 | 显式选 `"bridge"`，允许普通 Docker 网络。用节点上保护的服务环境提供模板允许的凭据 |
| 安装依赖 | 优先在可信镜像准备阶段完成。运行时需要网络和可写缓存时必须核对 bridge 与写入范围 |
| 内部服务、指定域名 | 节点管理员另配可验证的网关、防火墙与路由。模板没有域名级白名单，不能满足时应停用联网任务 |

例如，已有经过审核且能读取 API 环境变量的镜像，可将模板的 `agents` 设为 `{"claude":"2.1.282"}`，`network` 设为 `"bridge"`，`credentials` 设为 `["ANTHROPIC_API_KEY"]`。适用的引用还包括 `OPENAI_API_KEY`、`CODEX_API_KEY` 和 `DEEPSEEK_API_KEY` 等，完整列表在 `src/environment-policy.mjs`。实际程序还需支持这种认证方式。使用服务管理器或受保护的节点环境给**实际启动服务和执行预览的进程**注入值，更新后重启相应服务。不要在命令行、配置文件、对话或示例中填密钥。

凭据引用只在联网策略允许时生效。`docker exec --env NAME` 从执行端临时进程环境取值，探测和容器创建不交付实际值。不复制个人 Agent 登录目录。运行中的 Agent、子进程、Docker 管理员仍可能取到密钥，Agent 也可能将输出或凭据持久化到专用 HOME。应使用短期、最小权限、可撤销的凭据，审查镜像、外发内容和报告。没有域名限制或硬件级秘密隔离保证。

## 生命周期、保留与回收

环境有独立 UUID、控制端所有者、节点实例、原始授权摘要和操作记录。工作副本有独立物理身份。请求、准备副本、检查镜像、创建容器、待用或已停止、检查程序、执行、收集、待验收与回收各自有持久状态。审批和用户回答仍属于具体执行。断线或失败时优先核实，不补发执行、不自动另建环境。

- 默认保留并在设定天数后提示检查，默认 7 天，可设 1–365 天，受节点上限约束。手动「保留」阻止回收，解除保留不会启动清理。
- 只有本机托管 Docker 支持到期自动回收。模板需显式 `autoCleanup: true`，创建时还要选择自动回收或两次传入 `--auto-cleanup`。保留期不得短于模板要求。从最后使用和最后验收的较晚时间算起。后台只在无待处理任务、无活跃会话、所有成果已验收且仍完整、实际副本无新增变化、授权与身份一致时分别回收容器和副本。专用 HOME、成果与记录继续保留。
- 正在执行、等待审批或回答、排队、待核实、未归档会话、仍在结算的轮次都会阻止销毁。先检查任务与停止证据，再处理未验收结果。需要继续会话时请保留容器和工作副本。
- 删除副本前核对所有成果以及最新现场摘要。另有未收集修改时应先补收与验收。`--discard` 只适用于工作副本，必须在预览和最终确认都显式填写。它会放弃未交付变更，不能越过身份、运行或会话保护，也不产生验收记录。即使选择放弃，回收前也会复核被过滤目录中的文件元数据及暂存区对象摘要，防止用过期的确认删除后来修改的内容。远端还需节点原始授权。

```sh
# 只有仍在运行、且已经没有活动执行的托管容器才可能需要手动停止
spm env stop "$ENV_ID" --confirm "$ENV_ID"
# 容器、专用原生历史和副本分别核对，每次使用该项最新的 stamp
spm env cleanup "$ENV_ID" --scope container --dry-run
spm env cleanup "$ENV_ID" --scope container --confirm "$CONTAINER_STAMP"
spm env cleanup "$ENV_ID" --scope profile --dry-run
spm env cleanup "$ENV_ID" --scope profile --confirm "$PROFILE_STAMP"
# 宿主工作树与源码副本仅需这一项
spm env cleanup "$ENV_ID" --scope copy --dry-run
spm env cleanup "$ENV_ID" --scope copy --confirm "$COPY_STAMP"
```

容器专用 HOME 位于副本以外，可能包含 Agent 的原生会话和私有文件。成果收集器不读取这个目录。即使先删除容器和副本，工作台仍会提示专用 HOME 保留，可在「可回收」中找到它。单独确认删除前，先备份需要的历史。预览通过目录项的身份、变更时间和大小等元数据核对状态，只返回摘要与估算的磁盘占用。预览后目录有变化时，应重新检查并确认。

工作树只解锁核实过的专属记录，并定向移除匹配的 detached 工作树。以原有分支运行、锁定原因丢失、Git 操作未完成或目录被替换均会阻止移除。不会删除分支、清理其他工作树、全局 prune、删除卷或清除验收历史。清理容器后仍能查看归档，但不能重启该环境接续对话。

![真实托管容器单独回收确认](screens/env-real-docker-remove.png)

## 存储与故障核实

控制端默认数据目录为 `~/.super-pokemon`，可由 `SUPER_POKEMON_HOME` 指定。工作副本根默认取数据目录名追加 `-work`，可通过 `workingCopyRoot` 设为独立、私有、父目录已存在的物理绝对路径。节点使用 `SUPER_POKEMON_RUNNER_HOME` 和策略的 `environments.root`。两端资源各自登记，不要把目录放在原项目、同步笔记库或其他用户可写的路径里。

| 位置 | 内容 |
| --- | --- |
| `<副本根>/<环境 UUID>/work-<环境 UUID>` | 真正的工作目录。父目录中另有 `owner.json` 与可选的 `profile` |
| `<数据目录>/artifacts/<环境 UUID>/` | 私有快照对象、容器创建回执与每份独立成果目录 |
| `<数据目录>/environment-locks/` | 进程间操作锁，不能根据文件存在与否判断有无活动操作 |
| 原仓库 `.git/worktrees/` | Git 关联登记。不要手工删除、移动或重新绑定 |
| SQLite | 授权摘要、操作、关联、停止证据和成果元数据。不会保存整个大型补丁 |

请在停止所有写入后一起备份数据库、工作根、原仓库的 Git 元数据与归档。容器内进程状态无法从这些文件还原。只恢复单个库、只移动工作目录、替换节点实例或在两台机器上同时使用同一份控制库，均可能导致身份不一致。

| 状况 | 下一步 |
| --- | --- |
| 合盖、后台退出、Runner 离线 | 恢复原服务和实例，先核实任务的停止证据。用 `show` 查看登记，再 `inspect` 或 `recover`。远端未核实时不可回收 |
| 工作树丢失、锁或指针变化 | 在原执行节点检查 `git worktree list --porcelain`、目录身份和备份。不要执行全局清理，也不要用同名目录顶替 |
| 创建中断、镜像变更或 Docker 服务重启 | 找回同一引擎、原模板和原 ID。核对创建操作、CID 文件、全部挂载与登记。没有可信回执时仅报告疑点，禁止按名称或标签接管 |
| 结束但收集失败 | 保留副本，排查磁盘、体积上限、文件类型、权限及报告路径，恢复后执行 `collect`。先在原端保护唯一数据 |
| 原容器被外部删除 | 先核实执行已停止，再运行 `env recover`。完整回执、CID 文件、引擎及副本身份均通过，且原引擎确认 ID 已不存在时，可对留下的副本执行 `env collect`。不接管同名容器，不恢复执行，也不再自动到期回收。确认没有其他程序使用挂载后另行验收、回收 |
| 清理中断 | 用 `recover` 核对上次操作的原资源和结果。若仍存在且可归属，重新预览再确认。不要重放旧指纹 |
| 磁盘不足或登记损坏 | 停止新增任务，人工备份并核对本次占用。只回收已核实且无需保留的资源。未解决的孤立目录、同名容器不得批量删除 |
