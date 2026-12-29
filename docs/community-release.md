# 社区发行

Ateam 的社区仓库发布桌面、服务端、Host、CLI、可选飞书连接器和官网。源码发行应保留 `LICENSE` 及适用的独立素材说明。见 [COMMUNITY.md](../COMMUNITY.md)。

## 本机验证

在 Apple Silicon Mac 上安装 Node.js 22.13+（22.x）、pnpm 10.32.1、Rust 1.99.0 和 Xcode Command Line Tools。在拟发行的源码目录执行以下命令。

```sh
pnpm install --frozen-lockfile
./scripts/package.sh --output-dir release-validation
ateam_package_version="$(node -p 'require("./apps/desktop/package.json").version')"
hdiutil verify "apps/desktop/release-validation/Ateam-$ateam_package_version-arm64.dmg"
codesign --verify --deep --strict apps/desktop/release-validation/mac-arm64/Ateam.app
```

打包脚本从 `apps/desktop/package.json` 读取版本，每次构建验证应用版本、Host 程序和最终签名。要检查首次启动，先把 DMG 中的 `.app` 拷贝到本地测试目录，再使用独立的 `ATEAM_DATA_DIR` 启动。注册测试用户并确认团队和任务界面可打开。

### 本地更新与钥匙串

同一台 Mac 上反复构建时，可用仓库级配置固定已安装的 Developer ID Application 身份。先运行 `security find-identity -v -p codesigning`，将证书名称中类型前缀之后的名称和团队 ID 完整填入。

```sh
git config --local ateam.macSignIdentity 'Your Team Name (TEAMID1234)'
pnpm package:dir
```

各个工作树共用该设置。`ATEAM_MAC_SIGN_IDENTITY` 优先于本地配置，带更新源的正式发行必须显式提供身份。指定证书缺失或成品身份不匹配会中止打包。未配置时仍可用临时签名本地开发，更新后 macOS 可能再次确认钥匙串访问。更换身份后的首次授权仍由系统决定。详见 [Electron 的 safeStorage 说明](https://www.electronjs.org/docs/latest/api/safe-storage)。

已有飞书绑定默认手动恢复。在对应 Agent 或群聊的「接入飞书」中选择「恢复连接」。连接成功后可单独开启「启动时自动连接」。此设置仅影响当前账号在本机的该项绑定，关闭不会断开当前连接。拒绝系统授权后可单独重试。不要将签名私钥、钥匙串密码或机器人密钥写入仓库。

## GitHub Release

`Build Ateam macOS installer` 工作流可手动运行，构建的 DMG 和 SHA-256 校验文件在 Actions 制品中。推送与 `apps/desktop/package.json` 版本一致的 `v<版本>` 标签，会在校验完成后创建 GitHub Release 草稿。重试已有标签时，从 `main` 手动运行工作流并填写 `release_tag`。测试完安装包并核对签名、公证状态后，编辑发行说明并发布。默认构建使用 ad-hoc 签名，发行说明应明确记录。

## 应用内更新

在仓库 Variables 中设置 `ATEAM_MAC_SIGN_IDENTITY`，填写 Developer ID Application 证书名称和 Team ID，省略证书类型前缀。在 Actions Secrets 中放入 `ATEAM_MAC_CERTIFICATE_BASE64`、`ATEAM_MAC_CERTIFICATE_PASSWORD`、`ATEAM_NOTARY_KEY_BASE64`、`ATEAM_NOTARY_KEY_ID`、`ATEAM_NOTARY_ISSUER`。证书和 App Store Connect 的 `.p8` 文件分别使用 Base64 编码；证书文件是带私钥的 `.p12`。

配置后，带版本标签的工作流会签名和公证应用，并将 DMG、ZIP 和 `latest-mac.yml` 一起放进同一个发行草稿。用 DMG 安装第一版带更新源的签名应用，再用下一版签名测试应用内检查、下载和重启安装。两个版本使用相同的应用标识和 Apple Team ID。更新通过后再发布正式版本。此前手动分发的版本需要用签名 DMG 覆盖安装一次。

## GitHub Pages

在 GitHub 仓库 **Settings → Pages → Build and deployment** 选择 **GitHub Actions**。`Deploy Ateam website` 工作流把 `website/` 作为静态站发布。从 `main` 更新该目录，或在 `main` 手动运行工作流，即可更新页面。

可以先只推送发行标签，让安装包工作流创建草稿。安装包公开发布后，从 Release 地址下载 DMG 和校验文件，核对 SHA-256、字节大小及应用的实际签名状态。将对应版本、仓库名和验证结果写入 `website/release.json`，随官网内容推送到 `main`。Pages 部署前会核对桌面版本、公开下载地址和校验文件。部署后确认 `/ateam/` 可以加载静态资源，下载文件的 SHA-256 与 Release 一致。
