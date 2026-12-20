# Super Pokémon（超级精灵）· 先从这里开始

请把解压后的文件夹放在打算长期保留的位置。可以先运行演示，也可以直接安装插件。

1. **先体验**。双击「启动演示.command」。演示使用临时资料和模拟执行，不连接你的模型或飞书。右键桌宠选择「退出超级精灵与后台」后会清理演示数据。
2. **日常使用**。打开「super-pokemon.app」。点击「添加工作区」，用一个熟悉的目录试试「预览首个任务」。实际分发和智能分工会使用你选择的 Agent 与账号。
3. **接入 dsh**。第一次先运行一次 DeepSeek Harness，然后用 ⌘Q 完全退出。双击「安装到 dsh Desktop.command」。安装后保留同目录的 `super-pokemon-dsh` 插件包。重新打开 dsh 输入 `/spm status` 和 `/spm open`。
4. **值守**。关掉工作台窗口后仍在后台运行。点击菜单栏的闪电尾巴图标可以重新打开或退出。在「设置」中可选登录时启动、飞书长连接、个人 Obsidian 库和外观。

**试用智能气泡**。打开「设置 → 值守和通知 → 智能气泡生成 → 预览与设置」，选一种语气，点「启用并保存」，把鼠标移到桌宠上查看当前状态。也可以先点「生成一组」，核对全部场景再保存。演示使用模拟短句。正式环境仅在主动生成文案时调用本机 Agent，可能产生模型费用。

**试用智能语义路由**。在演示中新建任务「写一份新手入门指南」。点「配置语义路由」，启用并勾选演示工作区，保存后点「语义推荐」。正式环境默认关闭，启用后仅在规则不确定时使用。工作台需要点击请求，终端 `suggest` 和 `ask` 自动尝试，可加 `--rules-only` 跳过。任务和获准的工作区摘要会交给本机 Agent，可能产生模型费用。执行前仍需确认。

任务一直在等时，点侧栏「执行监控」查看并发占用和排队原因。打开任务的「分发记录」可核对推荐、实际选择和耗时。升级前请等待已有任务和规划结束，再完全退出旧后台。新版沿用原工作区和笔记。

此包供 Apple Silicon Mac 本机使用，采用临时签名，未经公证。应用需要 Node.js 24+，支持常见安装位置和兼容的 DeepSeek Harness 运行时。默认形象为皮卡丘，还可选青柚、杏仁、星莓或导入有使用权限的本地 PNG / GIF。

独立应用里的 CLI 入口为 `super-pokemon.app/Contents/Resources/bin/super-pokemon.mjs`。安装 Node 24 后，可在这个文件夹里运行以下命令。

```sh
node "./super-pokemon.app/Contents/Resources/bin/super-pokemon.mjs" doctor
node "./super-pokemon.app/Contents/Resources/bin/super-pokemon.mjs" monitor
```

[使用手册](docs/guide.md)　[记忆设计](docs/memory.md)　[扩展与验证](docs/development.md)
