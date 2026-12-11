# 社区发行

Ateam 的社区仓库发布桌面、服务端、Host、CLI、可选飞书连接器和官网。源码发行应保留 `LICENSE`、`NOTICE` 及适用的独立素材说明。见 [COMMUNITY.md](../COMMUNITY.md)。

## 本机验证

在 Apple Silicon Mac 上安装 Node.js 22.13+（22.x）、pnpm 10.32.1、Rust 1.99.0 和 Xcode Command Line Tools。在拟发行的源码目录执行以下命令。

```sh
pnpm install --frozen-lockfile
./scripts/package.sh --output-dir release-validation
ateam_package_version="$(node -p 'require("./apps/desktop/package.json").version')"
hdiutil verify "apps/desktop/release-validation/Ateam-$ateam_package_version-arm64.dmg"
codesign --verify --deep --strict apps/desktop/release-validation/mac-arm64/Ateam.app
```

打包脚本从 `apps/desktop/package.json` 读取版本，每次构建验证应用版本、Host 程序和最终签名。要检查首次启动，先把 DMG 中的 `.app` 拷贝到本地测试目录，再使用独立的 `DONE_DATA_DIR` 启动。注册测试用户并确认团队和任务界面可打开。

## GitHub Release

`Build Ateam macOS installer` 工作流可手动运行，构建的 DMG 和 SHA-256 校验文件在 Actions 制品中。推送与 `apps/desktop/package.json` 版本一致的 `v<版本>` 标签，会在校验完成后创建 GitHub Release 草稿。重试已有标签时，从 `main` 手动运行工作流并填写 `release_tag`。测试完安装包并核对签名、公证状态后，编辑发行说明并发布。默认构建使用 ad-hoc 签名，发行说明应明确记录。

## GitHub Pages

在 GitHub 仓库 **Settings → Pages → Build and deployment** 选择 **GitHub Actions**。`Deploy Ateam website` 工作流把 `website/` 作为静态站发布。从 `main` 更新该目录，或在 `main` 手动运行工作流，即可更新页面。

在 `website/release.json` 中填写实际发布的版本、仓库名及 DMG 地址、SHA-256 和字节大小。发布后分别打开官网、发行页面和下载地址，验证站点能从 `/ateam/` 加载静态资源，下载文件的 SHA-256 与 Release 一致。
