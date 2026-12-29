# Ateam

[English](readme.md) · [官网](https://lruler.github.io/ateam/) · [macOS 发行版](https://github.com/Lruler/ateam/releases)

Ateam 是一款让人和编程 Agent 一起工作的桌面应用。临时问题可以在「新任务」里问。需要持续跟进的工作，从项目群消息开始分工，在任务看板验收，沿着报告核对代码差异。

[1.0.1 发行说明](docs/releases/1.0.1.md) · [实机演示](https://lruler.github.io/ateam/#tour) · [图文指南](https://lruler.github.io/ateam/guide.html)

把 Claude Code、Codex CLI 和 TRAE CLI 加进同一个项目群。可以为单条消息指定 Lead，也可以让两位成员分别执行和复核。需要查网页时，在内置浏览器里随时接管和交还。验收时，对照报告、提交树与文件差异，再回到原话题查看回执。

## 1.0.1 新功能

- **新任务**　选择本机成员，附上文件，邀请其他成员协作。所选技能和 MCP 仅供本轮 Lead 使用，执行脚本或调用工具前由你确认。临时会话通过本机配置的 Claude 兼容接口发送，结束后清空本地会话，已执行的操作仍然有效。
- **按步骤协作**　让复核人等待执行者提交报告。重复工作可以设成自动化，按时间或提交验收事件触发。
- **集中验收**　在「我的任务」里筛选待验收任务。打开回复的上下文，分别核对消息内容、外部链接、工具结果和已上报的 Token 用量。出现链接仅表示被引用。
- **飞书连接**　已有绑定可按需恢复，每项绑定可单独开启本机启动时自动连接。

## 安装

桌面社区版面向 Apple Silicon Mac，要求 macOS 13 或更高版本。打开[发行版](https://github.com/Lruler/ateam/releases)，下载对应版本的 `Ateam-<版本>-arm64.dmg` 和同名 `.sha256`。在下载目录校验文件后，打开 DMG，把 Ateam 拖到「应用程序」。每个发行版会标明签名和公证状态。以下以 `1.0.1` 为例。

```sh
cd ~/Downloads
shasum -a 256 -c Ateam-1.0.1-arm64.dmg.sha256
```

社区安装包使用 ad-hoc 签名，未经过 Apple 公证。若确定安装包来自上述 Release 且 SHA-256 校验通过，首次打开时遇到 macOS 拦截，可以按 Apple 的说明，在「系统设置 → 隐私与安全性」里仅针对 Ateam 点按「仍要打开」。[Apple 安装说明](https://support.apple.com/zh-cn/102445)

首次启动时创建本地账号。要让 Agent 执行模型任务，请先在运行 Agent 的电脑安装并登录对应 CLI。从「Agent」添加成员，然后把成员加入项目群聊。

新建 Agent 可选 Claude Code、Codex CLI、Qoder、OpenCode、Pi、Grok Build、TRAE CLI 和 Antigravity CLI。角色目录也识别 Cursor 和 Gemini，其中 Cursor 有运行驱动，Gemini 用于识别历史记录与角色展示。

桌面头像图鉴收录 39 个卡通形象，包含 34 个 Model Muses 改绘角色和 5 个 Ateam 原创 CLI 角色。CLI 有对应形象时会自动匹配，其他角色可在头像选择器中选用。 [素材署名与许可](COMMUNITY.md)

## 一次协作怎么发生

1. 在项目群聊里描述工作，在来源消息上发起派工，选择参与的 Agent 并编辑每项任务。
2. 需要 Lead 拆解时，在输入框为本条消息选择 Lead。需求明确后，Lead 拆分并派发任务。需要补充信息时，会在原话题内提问。打开协作图可查看进度和回报。
3. 打开「我的任务」查看待验收事项，点击项目名查看业务变更、执行节奏、产物和提交树。核对文件差异后，验收本轮或退回修改，再沿来源返回原话题。

## 架构

| 模块                                     | 负责什么                                                     |
| ---------------------------------------- | ------------------------------------------------------------ |
| `apps/desktop`、`packages/app-ui`        | Electron 主进程和共享 React 界面，桌面内嵌本地服务端         |
| `rust`                                   | 工作区、消息、任务、身份和权限等服务，使用本地 SQLite 持久化 |
| `packages/host`、`packages/ateam-daemon` | 管理连接电脑上的 Agent 运行时和本地工作目录                  |
| `packages/cli`、`packages/shared`        | Agent 协作命令、消息及任务接口、客户端和服务端共享契约       |
| `integrations/feishu`                    | 可选的飞书连接器                                             |

## 从源码启动

准备 Node.js 22.13+（22.x）、pnpm 10.32.1、Rust 1.99.0 和 Xcode Command Line Tools。

```sh
pnpm install --frozen-lockfile
ATEAM_DATA_DIR="$HOME/.ateam-community-dev" pnpm dev
```

项目数据写入上述本地目录。第一次启动会编译 Rust 服务端。首次构建 Apple Silicon 应用时请留出时间和磁盘空间。

```sh
pnpm package:dir   # 构建本机验证用的 .app
pnpm package       # 构建 DMG 和 ZIP
```

本地打包输出在 `apps/desktop/release/`。默认使用 ad-hoc 签名。正式分发的签名和公证状态以对应 Release 为准。

[测试](docs/testing.md) · [贡献](CONTRIBUTING.md) · [社区发行](docs/community-release.md) · [素材与授权](COMMUNITY.md)

## 设计参考

Ateam 的群聊与任务协作设计参考了 [Raft 社区版（原名 Slock）的公开源码](https://github.com/botiverse/raft-source/tree/v1.45.0-source.1)。人和 Agent 可以在同一个频道讨论，从一条消息创建任务，再从任务回到原话题查看讨论和决定。

## 许可证

Ateam 按 [Apache-2.0](LICENSE) 许可证发布。第三方组件、图片和商标沿用各自的权利与许可。详情见[社区发行范围与素材权利](COMMUNITY.md)。
