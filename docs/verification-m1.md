# M1 本地验收记录

2026-12-23 · Apple Silicon · macOS 26.0.1（25A362）· 基于 1.0.0，未对外发布

**本地结论**　应用自带运行时。通过禁网、隔离 HOME 和屏蔽开发工具，在本机完成首次打开、离线练习、真实目录预览、保存草稿和升级复测。**没有在全新 Mac 上测试**，也没有使用生产模型账号。实际界面见[首次使用图解](onboarding.md)。

## 运行时与分发

| 项目 | 实测结果 |
| --- | --- |
| 运行时 | [Node.js 24.24.0 LTS](https://nodejs.org/en/blog/release/v24.24.0)，darwin-arm64 官方 tar.xz，SHA-256 为 `b44dda7ea8b483f634fc68905757ce3f75f20a52467d748a12dfc364eb605960` |
| 上游身份 | 原文件标识为 `node`，Developer ID Application 属于 Node.js Foundation，团队 `HX7739G8FX`，证书链到 Apple Root CA。打包时先核对原文件签名和哈希 |
| 分发许可 | [Node 许可与第三方声明](https://raw.githubusercontent.com/nodejs/node/v24.24.0/LICENSE)随程序完整保留。应用资源与 ZIP 顶层均有 `Node-LICENSE.txt`，构建时核对原始摘要 |
| 系统能力 | Mach-O 最低 macOS 13.5。启动器和 Node 的链接依赖均为系统库。内置 SQLite 3.54.1，实际通过中文写入、事务、读取和工作线程测试 |
| 应用完整性 | 运行时先签名，内置摘要写入 Info.plist 和 `Contents/Resources/runtime.json`。启用 Hardened Runtime，运行时仅保留 JIT 权限。解压后 `codesign --verify --strict --deep` 通过。删除、替换或链接运行时都会被启动器拒绝 |
| 分发边界 | 本机 ad hoc 签名，未使用 Developer ID，未提交公证。对应用运行 `spctl --assess --type execute` 返回 `rejected`，不能宣称下载到其他 Mac 后可以通过 Gatekeeper |

构建端使用 Node.js 24.21.0、npm 11.19.0、Git 2.55.0 和 Apple Command Line Tools。首次联网构建取得指定官方归档，复建可指定已校验的本地归档。完整流程见[独立应用构建](development.md#独立应用构建)。运行时更新和第三方工具升级相互独立。

## 复现范围

语法检查通过 207 个 JavaScript 文件。全量测试通过 428 项，失败、跳过、取消均为 0。其中 17 项为 M1 专项。另在独立数据目录验证 `npm start -- --headless` 和 `npm run demo -- --headless`，通过 CLI 查询状态、监控及正常退出，进阶演示退出后临时库已删除。

| 验收 | 结果与入口 |
| --- | --- |
| 源码 | `npm run build`、`npm run test:syntax`、`npm test`。另用应用中的 `spm-runtime --test test/*.test.mjs` 执行同一测试集 |
| M1 专项 | `npm run test:onboarding` 覆盖首次状态、跳过后重开、原版服务记录、程序检测、目录归一化、同名目录、过期预览、无工具草稿、文件依据、拒绝后重排任务、一次性许可、文件替换、临时目录清理与错误归档。已包含在全量测试中 |
| 系统启动入口 | 另通过 macOS LaunchServices 分别启动演示和独立应用，使用临时用户目录、精简 PATH 和无效的宿主 Node 选项。工作台就绪，空白资料库处于首次状态，正常停止后演示临时目录已删除 |
| 真实窗口 | `npm run test:ui-onboarding` 驱动 AppKit 和 WKWebView，检查 1100 × 760 及 780 × 580、中文输入组合事件、四个入口、按 Esc 返回、重复练习、桌宠气泡和免打扰。用临时中文路径添加项目并恢复草稿，检测测试程序但不执行 |
| 原有界面 | `test:ui`、`test:ui-sessions`、`test:ui-environments`、`test:ui-runner-environments`、`test:ui-missions`、`test:ui-managed-docker`、`test:ui-codex`。覆盖审批与续聊、监控与路由、真实 Git、私有管道 OpenSSH、离线 Alpine 容器和本机 Codex App Server。模型使用回环固定回复 |
| 升级 | `test:upgrade-onboarding` 用保留的原版 1.0.0 应用模块创建临时资料库，再通过 M1 启动器打开。逐行对照项目、权限、笔记、草稿、路由和执行记录，暂停、桌宠偏好不变，直达工作台，SQLite v8 和 `quick_check` 正常 |
| 插件 | `test:dsh`、`test:desktop` 在临时配置中离线安装、加载并验证命令与事件。`/spm open` 使用预编译桌面组件。插件不捆绑应用运行时 |
| 交付套件 | `pack:plugin`、`test:release`。对照校验和，解包 TGZ 与 ZIP 检查代码、手册、图例、签名及命令行。验证两种包中的任务与后台、演示审批、退出清理、单实例、登录项预览以及不写登录项。应用单独移到带中文和空格的目录也能启动 |

## 如何模拟干净设备

- 新建临时 HOME、CFFIXED_USER_HOME、TMPDIR 和独立数据目录，不导入用户的工具账号、配置和历史。启动时路径只含 `/usr/bin:/bin`，用 macOS `sandbox-exec` 禁止入站和出站网络，屏蔽应用目录、Homebrew、常见开发目录及系统 Git、编译器入口。确认程序查找结果中没有外部 Node、Git 和支持的 AI 工具。
- 使用 ZIP 解压后的真实启动器打开应用与进阶演示，加入故意无效的宿主 Node 启动选项，核对进程就绪和重复唤起。单独搬移应用后禁止改写应用包、读取原包和源码目录。独立应用没有修改系统 PATH、安装程序或写入用户登录项。
- 自动交互使用同一份签名桌面程序、解包的后台与运行时，复制 Web 资源到临时目录后加载测试驱动。测试驱动不进入签名应用。通过路径输入完成选目录流程。未做真人输入法、系统文件选择面板授权提示或多显示器拖动验收。
- 练习数据使用单独的临时演示库。核对真实目录内容、任务、笔记、会话、运行记录及目录残留。确认结果、主动退出、窗口关闭、桌面子进程退出和重新练习均不沿用上一次授权。强制杀死整个后台或系统掉电时，系统临时目录可能留下未清理的示例文件。

**复测说明**　两轮全量复测碰到系统休眠，工作流等有时限的用例发生超时。系统电源记录有两次约 15 分钟的间隔，多项用例记录到约 930 秒。单独重跑首次超时的工作流用例通过。后续用 `caffeinate -i npm test` 在测试进程退出前避免空闲休眠，保持原有超时和断言。

## 仍需验证

1. 在干净的 Apple Silicon Mac 和最低版本 macOS 上，使用标准用户验证离线首启、权限提示、登录后启动及升级。没有验证 Intel Mac 或真实跨机下载。
2. 使用正式证书签名，按 [Apple 要求](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) 完成公证、装订、重新打包及带隔离标记的离线 Gatekeeper 验收。需要连同插件、脚本和现有美术资源单独核实公开分发条件。
3. M1 只核对程序位置。工具版本、账号、地区可用性、真实模型调用和费用没有验证。未安装或托管第三方工具，未读取真实会话历史。
