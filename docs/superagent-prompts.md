# Superagent 新会话开发提示词

在 super-pokemon 仓库中开启新会话，复制下面第一段即可。版本范围见[调研与路线图](superagent-roadmap.md)。

## 0.8.0 交互会话与统一审批回归检查

```text
请在 super-pokemon 仓库复核 0.8.0。先读 README.md、docs/sessions.md、approvals.md、runner.md、architecture.md、development.md 和路线图，检查 git status、代码与测试。保留用户改动，不提交、推送或发布。只用临时库、隔离配置、回环模型、私有 SSH 测试端和本机已有镜像。不要访问真实主机、凭据或付费模型。

1. 对照当前安装版本、官方文档与协议实现，验证 Codex App Server、DSH ACP、通用 ACP、Pi RPC 和 Claude 双向接口。分别记录握手、原生 ID、两次进程的上下文、追加与排队、中断、退出和缺失历史。
2. 检查服务端请求、可见消息和工具活动互不冒充。覆盖计划模式、目标替换、过期、撤回、重复答复、多进程竞争和回执丢失。审批仅由本机可信入口处理。核对数据库、桌宠和笔记隐私。
3. 验证 SQLite v2–v5 到 v6 及 Runner 双库 v1 到 v2。断开连接、分别重启、强制终止监督进程，确保控制消息不重投、重连不重发输入、未知状态不解锁。保留四种直连及旧单次任务。
4. 运行 npm run test:syntax、npm test、npm run test:sessions、npm run test:runner、可用的 test:session-agents、test:agents、test:ssh、test:docker、test:ui、test:ui-codex、test:dsh。实际检查正常和最小窗口，核对审批中心与会话同步、中文输入法、恢复异常、空状态、归档和演示隔离。
5. 说明真实 CLI、模拟协议、私有节点和容器的验证范围，复现并修复发现的问题，更新测试与使用说明。
```

## 0.7.0 Remote Runner 回归检查

```text
请在当前 super-pokemon 仓库复核 0.7.0 Remote Runner。先读 README.md、docs/runner.md、superagent-roadmap、architecture、product、development 和 guide，核对代码、git status 与测试，保留现有改动。先简述检查顺序，继续完成验证和必要修复，不提交、推送或发布。

1. 回归原四种直连、显式 Runner、SSH 主机和节点实例校验、策略与权限、固定版本和容器、目录身份及节点容量。使用临时目录、模拟 Agent、私有 SSH 测试端和已有隔离镜像。禁止使用外部主机、真实凭据和付费模型。
2. 复现放行与登记前后崩溃、回执丢失、本机队列恢复、两端分别重启、监督进程丢失与磁盘不一致。核对同一执行只启动一次、不可推测未执行，未核实占用仍阻塞共享目录，独立工作可继续。
3. 检查本机 seq、remoteSeq、持久确认、重连补发、过期缺口、取消回执和停止证据。验证不会重复交付、通知、记忆或泄露隐私。通过实际工作台和 CLI 复核，回归 SQLite v2 至 v5 升至 v6。
4. 运行 npm run test:syntax、npm test 与可用的 test:agents、test:ssh、test:docker、test:ui。说明真实与模拟覆盖范围、限制、升级和复现步骤。保留已接入的 ACP 与双向审批，托管容器和多 Agent 自动接力留给后续版本。
```

## 0.6.0 回归检查

```text
请检查 0.6.0 的结构化事件与实时执行监控。先复核四套脱敏夹具、本机帮助和目标版本差异。重现长输出、分片、重复、工具并行、提前回答、目标回报缺失、取消、超时、重启、锁竞争与迟到回调。核对执行活动无原始正文，结果和记忆只采纳可靠交付。通过真实工作台检查折叠、分页、向上阅读时增量刷新、异常定位和最小窗口。保留演示隔离。仅修复发现的本版问题，补测试与文档，明确实测与模拟的边界，保留现有 Runner 路径，不提交、推送或发布。
```

## 后续版本复用

把下文的「目标版本」替换为路线表中的单个版本号。若上一阶段缺少必要能力，先说明影响并补齐本次依赖。

```text
请在 super-pokemon 仓库实现【目标版本】。先读 docs/superagent-roadmap.md 对应行、相关设计和 docs/development.md，检查当前代码、测试与用户未提交的改动。以实际实现为准，明确本次可验证的用户流程和完成条件，再直接完成开发、回归测试和文档更新。只做目标版本及必要依赖，保留已有数据、授权、队列恢复、远端资源互斥和桌宠隐私边界。优先用隔离的本地测试验证成功、拒绝、取消、断线与重启路径。运行 npm run test:syntax、npm test 和相关集成测试。最后列出实际验证结果、未覆盖场景和可复现的使用示例。不要自行提交、推送或发布。
```
