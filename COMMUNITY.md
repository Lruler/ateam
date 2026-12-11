# 社区发行范围与素材权利

社区源码包含桌面应用、服务端、Host、CLI、三个社区技能、可选的飞书连接器和静态官网。DMG 安装包与校验文件由 GitHub Release 单独发布。

| 内容 | 来源与使用说明 |
| --- | --- |
| Silverhand 代码及 Ateam 的修改 | 保留上游的 [Apache-2.0 许可证](LICENSE) 和 [署名](NOTICE)。部分第三方组件有独立许可。 |
| Ateam 标识及衍生图标 | 以 Ateam 官网的 [标识矢量源文件](website/assets/mark.svg) 生成桌面、网页、浏览器扩展和控制台所用图标。 |
| Agent 角色立绘与头像 | 图鉴包含 Model Muses 角色改绘和 Ateam 原创 CLI 角色。明确适用非商业许可的改绘保留对应使用条件。原作者保留未明确授权的权利。Ateam 原创角色按各自标注的许可提供。各图的作者、源作品、修改和许可见 [逐图记录](website/assets/portraits/credits.json)。安装包的 `portrait-credits.json` 与本文件位于同一目录。 |
| 第三方产品标识及商标 | 用于标识可连接的产品。相关权利归各自权利人，随源码提供不构成额外商标许可。 |
| npm、Rust、Electron 组件 | 各自许可继续适用。构建脚本为打包的 JavaScript 和嵌入式 Rust 服务端生成第三方声明。 |
| 社区技能 | 随源码提供前端开发、服务开发与验收技能，无需安装公司工具。 |

从社区发行源码导出获得的 `SOURCE-SHA256` 可用 `shasum -a 256 -c SOURCE-SHA256` 校验。导出按逐文件清单复制源码、官网和已核对哈希的素材。分发时应保留适用的署名和许可。
