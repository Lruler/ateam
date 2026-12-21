# Chrome Cookie 导入：开源浏览器源码对照

调研日期：2026-12-17。目标是核对浏览器产品如何迁移 Chrome 登录状态，并据此审视 Ateam 的 Electron 实现。

本次阅读了浏览器导入入口、迁移代码、后续修复和测试。Meridian 以 Chromium 补丁集发布；将涉及 `arc_logins`、`arc_data`、`import_source` 的 19 个补丁按顺序应用到临时目录，核对最终代码，而非只看最初的 Cookie 补丁。没有构建或运行这些第三方浏览器；下文的测试结果仅属于 Ateam。

## 结论

Meridian 的 macOS Cookie 迁移同样采用「系统钥匙串 → Chrome SQLite → 解密 → 目标浏览器 CookieManager」。当前 Ateam 的解密主线有浏览器产品实现作为依据。

Meridian 更完整的部分在于原生钥匙串交互、后台执行、迁移错误分类，以及 Cookie 之外的 localStorage 和 IndexedDB。后两类存储可能包含登录状态，因此「迁移 Cookie」与「完整迁移网站登录环境」应明确区分。其更大的迁移范围不能直接套到 Ateam 按所选网站授权的模型中。

## 阅读的项目与版本

| 项目                                   | 固定版本                                   | 当前源码中核实的范围                                                                                                      |
| -------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| [Undermove/meridian-browser][meridian] | `dc2757be06ed194bb25eebe8f166a82f39c067b1` | Chromium 浏览器；Chrome/Arc Cookie、资料映射、站点存储、平台差异及失败反馈，是本次主要参考。                              |
| [deta/surf][surf]                      | `5e36a177faf550a680934c577a94f7e8e9ca3099` | Electron 浏览器；当前导入入口与类型仅列出历史和书签，不能据此声称支持 Chrome 登录态迁移。                                 |
| [Brave][brave]                         | `1a9411a36414c03d24809fe53804411b98af2c79` | Chrome importer 的 `StartImport` 分派历史、书签；host 另处理扩展和符合条件的密码导入，这条链路未提供 Chrome Cookie 导入。 |
| [Firefox][firefox]                     | `d1465cfe71183d702a80ed5c2897b87b83e9f5ba` | `ChromeProfileMigrator.getResources` 列出书签、历史、表单、扩展及平台支持的密码/支付信息，没有注册 Cookie 迁移资源。      |

另核对了同名的 [Muvels/Meridian][old-meridian]，版本 `a5eef371edd6e861b677d049301fb083d62aacf0`。这是较早的 Electron/React 项目；在其主进程代码中没有找到 Chrome Cookie 迁移入口。本次所说的 Meridian 方案指上表中的 Chromium 项目。

## Meridian 的具体做法

### 数据源与资料映射

[补丁 0186][m-chrome] 将 Arc 迁移抽象成 `ImportSource`，其中包含浏览器数据目录、钥匙串 service/account、目标资料前缀等。Chrome 对应 `Chrome Safe Storage` / `Chrome`；一个 Chrome 资料对应一个目标资料，避免不同账号的 Cookie 混在一起。后续补丁扩展到其他浏览器。

最初的补丁 0016 曾把多个 Arc 资料合并；后续资料隔离补丁已经改变了该行为，因此不能把初版注释当成当前设计。Ateam 保持用户明确选择一个 Chrome 资料，再映射到一个独立的工作资料。

### 钥匙串、解密与写入

[补丁 0016][m-cookies] 的 `arc_logins_mac.mm` 使用 Chromium 的 `crypto::apple::KeychainV2::FindGenericPassword` 直接调用 macOS Keychain。它能区分钥匙串条目不存在与用户拒绝，并清除密码缓冲区。

其 macOS `v10` 格式为 PBKDF2-HMAC-SHA1，盐 `saltysalt`，1003 次迭代，16 字节密钥，再以 16 个空格作为 IV 做 AES-128-CBC 解密。数据库版本 24 起先验证 `SHA256(host_key)`，然后取 Cookie 值。Ateam 的算法、域名校验和密钥缓冲区清理与之相符。

Meridian 将解密结果转换成 `net::CanonicalCookie`，通过 `CookieManager::SetCanonicalCookie` 写入目标资料，并按浏览器实际接受的结果计数。它还能设置 priority、creation/access time、source scheme/port 等 Chromium 内部字段。Ateam 使用 Electron `session.cookies.set()`；当前 Electron 44 的公开接口没有暴露这些内部字段，因此不能宣称完整复制所有 Cookie 元数据。

两者都跳过分区 Cookie（CHIPS）。Meridian 的实现也没有把 CHIPS 转成普通 Cookie。

### 数据库与执行线程

Meridian 的 `OpenCopy` 将数据库及存在的 `-wal`、`-journal` 复制到私有临时目录，在副本上读取，结束后清理。读取和解密通过 `ThreadPool::PostTaskAndReplyWithResult` 执行，完成后检查目标 Profile 的 WeakPtr，再写入浏览器。

Ateam 通过只读连接和 SQLite 读事务查询，并在取得密文后关闭数据库，再等待钥匙串。这样能通过 SQLite 处理已提交 WAL 和一致性快照，不会在用户等待授权期间持有读事务。不能把依次复制数据库和 WAL 自动等同于原子快照，因此没有机械替换成文件复制。

SQLite 查询、PBKDF2/AES 解密和钥匙串子进程现在都在独立的 `worker_threads` 中执行（`chrome-cookie-worker.ts`），与 Meridian 的 ThreadPool 边界一致，避免 10,000 条上限内的同步计算阻塞 Electron 主进程 IPC。worker 由 `scripts/build-chrome-cookie-worker.mjs` 用 esbuild 打成**自包含 CJS** `out/main/chrome-cookie-worker.cjs`：不能直接把它作为 electron-vite/rolldown 的第二个主入口，因为多入口代码分割会让 worker 入口依赖含 `require("electron")` 的主 chunk，破坏 worker 的无 Electron 依赖图。打包时该文件通过 `electron-builder.yml` 的 `asarUnpack` 放到 `app.asar.unpacked/out/main/`，worker 按真实路径加载。`chrome-cookie-reader.ts` 负责定位 dev/打包/`ATEAM_CHROME_COOKIE_WORKER`（测试与 E2E 注入）路径；单测环境、缺少产物或 worker **引导加载失败**时回退到同一套进程内实现，而受控的解密/钥匙串错误以 `{ ok: false }` 消息回传，不会触发回退重复弹钥匙串。写入仍回到主进程的 `session.cookies.set()`。

### 失败必须有明确含义

[补丁 0492][m-errors] 专门处理「有密钥但解不开数据」：统计解密成功和失败数；成功数乘以 20 仍小于失败数时，清空待导入结果并返回 `decrypt`。它将这一情况与 `denied`、`not-found`、`busy`、`read`、`app-bound` 分开，避免用户看到模糊的导入完成提示。

本次据此修正 Ateam：如果所选的可识别加密 Cookie 全部解密失败，返回明确错误，任何 Cookie 都不写入，也不提交工作资料变更。可读的明文 Cookie 不会掩盖该错误。部分加密 Cookie 能正确解密时，仍保留逐条失败计数。Ateam 使用全失败条件，不直接照搬约 5% 的阈值，避免把有有效域名哈希的少量成功记录一并判为密钥失效。

Ateam 仍通过系统 `/usr/bin/security` 读取固定的 Chrome 钥匙串条目，而非原生 Keychain API。系统提示中的请求方可能体现为该命令，这一提示身份差异仍在。错误分类已按 Security 框架状态码细化：实测条目不存在时 `security` 退出码为 44（`errSecItemNotFound = -25300` 的低 8 位），用户取消为 128（`errSecUserCanceled`），认证失败为 51（`errSecAuthFailed = -25293` 的低 8 位），并结合 stderr 文案兜底，分别返回 `chrome_cookies_keychain_not_found`、`chrome_cookies_keychain_denied` 和通用 `chrome_cookies_keychain`，界面给出不同的中文/英文引导。stderr 只用于分类、不外显，随后与 stdout 密钥缓冲一并清零。若要做到 Meridian 级别的授权交互（原生弹窗归属、稳定的 not-found/denied 枚举），仍应采用由应用签名、随包分发的原生 Keychain 桥接，并在正式签名安装包上验收；仅更换提示文案不能消除这项差异。

### Windows 与完整站点存储

Meridian 支持读取 Windows 传统的 DPAPI 包装密钥和 AES-GCM Cookie，但对 Chrome 的 `v20` App-Bound 数据给出 `app-bound`，提示用户重新登录。其 [Chrome 导入测试][m-tests] 明确覆盖这一情况。该项目不能作为「Chrome 在所有平台都能直接迁移登录」的依据；Ateam 仍明确限定 macOS。

[补丁 0100][m-storage] 还实现了：

- 从私有 LevelDB 副本读取 localStorage，按站点解析并通过 Chromium 存储接口写入。
- 将目标资料尚未拥有的 IndexedDB 目录及 blob 暂存，在目标资料下次启动前接入。
- 对已有目标存储采用保留策略，跳过分区站点存储。

这是 Meridian 与本次 Ateam Cookie 导入的实质范围差异。若后续目标变为「尽量完整迁移登录环境」，应单独设计所选 origin 的 localStorage/IndexedDB 迁移、来源与目标 Chromium 版本兼容、已存在数据冲突和离线导入时机。不能直接把源浏览器的存储目录覆盖到正在运行的 Electron 分区。

## 其他浏览器给出的约束

Surf 的 [`importer.types.ts`][surf-types] 将支持能力明确建模为 `history`、`bookmarks`；[`importer.ts`][surf-importer] 和服务层沿这两个类别分派。可参考其分项结果，但它没有提供本次需要的 Cookie 解密实现。

Brave 的 [`ChromeImporter::StartImport`][brave] 仅分派历史和书签。其 [import host][brave-host] 对密码单独建模，并说明 macOS/Linux 的这条自动密码导入仅适用于共享钥匙串条目的 Brave-to-Brave。浏览器有「导入」菜单，并不代表该菜单迁移 Chrome 的所有登录信息。

Firefox 的 [资源注册代码][firefox] 使用 `Promise.allSettled` 隔离损坏的导入资源，值得借鉴分项容错。文件中虽然在最后使用时间推断里出现 `Cookies` 文件名，但并没有相应的 Cookie 迁移资源，不能仅凭字符串搜索判断支持能力。

## 本次落实与验证

保留 macOS 本地解密、所选网站范围、每资料独立分区、实际写入计数和 CHIPS 跳过策略。在第一版基础上补充：

1. 全部解密失败时，在写入前终止；界面明确说明密钥变化或数据损坏的可能性和重试路径。
2. 空钥匙串结果作为访问失败处理；钥匙串错误进一步细分为条目缺失（退出码 44）、用户拒绝/认证失败（128/51 及 stderr 兜底）和通用失败，并配中英文引导。
3. SQLite 查询与解密移入 `worker_threads` 自包含包，主进程不再被同步解密阻塞；worker 引导失败可回退同一实现，单测与 E2E 通过 `VITEST`/`ATEAM_CHROME_COOKIE_WORKER` 控制。
4. 增加混有明文 Cookie 时也不能绕过解密失败的测试，以及钥匙串状态码分类和 worker 请求处理器测试（`chrome-cookies.test.ts` 共 17 项）。
5. Electron 测试加入真实 `v10` 加密数据 → 解密 → Cookie store → HTTPS 请求 → 服务端确认登录 Cookie 的链路，并在重启后再次确认；该 E2E 额外用 esbuild 打包真实 worker 并经 `ATEAM_CHROME_COOKIE_WORKER` 注入，主流程的导入实际运行在 worker 中。另用构建产物 `out/main/chrome-cookie-worker.cjs` 直接启动 `Worker` 做了独立冒烟。
6. 交互默认收敛为「一键导入登录状态」：单资料只展示资料名，多资料先选择 Profile；点击主按钮后在同一操作中完成 `preview_import(cookies:true)` 与 `import`，自动合并 Cookie 站点、启动页和书签并按 128 个上限截断，默认不携带 Agent 授权。原站点多选、历史记录、打开站点和 Agent 读写授权保留在「自定义选择」中。一键预览不经过自定义向导的预览 effect，避免旧的 `cookies:false` 预览覆盖主进程暂存预览后引发 `preview_expired`。没有任何可导入 Cookie 时返回并映射独立的 `chrome_cookies_empty` 提示，引导改用自定义模式。
7. 导入完成后默认关闭面板并回到 Ateam 搜索首页，不再自动打开第一个检测到 Cookie 的站点；自定义模式仍可显式选择导入后打开的站点。首页参考 Chromium 新标签页、Firefox 新标签页和 Min 的极简布局：搜索框居中作为唯一主入口，不展示快捷站点磁贴或「更多站点」入口，已导入网站统一在工作资料的「导入的网站」中查看和打开。相关设计参考：[Chromium 新标签页][chromium-ntp]、[Firefox 新标签页][firefox-ntp]、[Min][min]。

验证使用临时资料、合成密钥和本机 HTTPS 服务，没有读取真实 Chrome Cookie 或系统钥匙串。`pnpm --filter @ateam/app-ui typecheck`、`pnpm --filter @ateam/desktop typecheck`、`pnpm --filter @ateam/desktop build`、`chrome-cookies.test.ts`（17 项）与 `browser-profiles.test.ts`（4 项，共 21 项）、`node scripts/test-browser-import-ui.mjs`（经 `NODE_PATH` 提供 Playwright，中英文各覆盖自定义向导、失败重试、一键导入、默认不自动打开站点、首页无快捷站点且可从工作资料打开网站）以及 `node scripts/test-work-browser.mjs`（first/restart 两阶段均被 HTTPS 服务确认）均通过。现有 Electron E2E 覆盖主进程 IPC、worker 解密、写入和重启持久化；系统授权弹窗、企业账号、asar.unpacked 打包态 worker 加载和正式签名应用的访问行为仍需在签名安装包上单独实机验收。

[meridian]: https://github.com/Undermove/meridian-browser/tree/dc2757be06ed194bb25eebe8f166a82f39c067b1
[m-cookies]: https://github.com/Undermove/meridian-browser/blob/dc2757be06ed194bb25eebe8f166a82f39c067b1/chromium/patches/0016-Meridian-import-Arc-s-sign-ins-cookies-with-the-keyc.patch
[m-chrome]: https://github.com/Undermove/meridian-browser/blob/dc2757be06ed194bb25eebe8f166a82f39c067b1/chromium/patches/0186-Meridian-import-from-Google-Chrome.patch
[m-storage]: https://github.com/Undermove/meridian-browser/blob/dc2757be06ed194bb25eebe8f166a82f39c067b1/chromium/patches/0100-The-rest-of-Arc-comes-over-history-forms-addresses-c.patch
[m-errors]: https://github.com/Undermove/meridian-browser/blob/dc2757be06ed194bb25eebe8f166a82f39c067b1/chromium/patches/0492-Meridian-Arc-import-says-what-it-couldn-t-bring.patch
[m-tests]: https://github.com/Undermove/meridian-browser/blob/dc2757be06ed194bb25eebe8f166a82f39c067b1/chromium/tests/chrome_import.test.mjs
[old-meridian]: https://github.com/Muvels/Meridian/tree/a5eef371edd6e861b677d049301fb083d62aacf0/src/main
[surf]: https://github.com/deta/surf/tree/5e36a177faf550a680934c577a94f7e8e9ca3099
[surf-types]: https://github.com/deta/surf/blob/5e36a177faf550a680934c577a94f7e8e9ca3099/packages/types/src/importer.types.ts
[surf-importer]: https://github.com/deta/surf/blob/5e36a177faf550a680934c577a94f7e8e9ca3099/app/src/main/importer.ts
[brave]: https://github.com/brave/brave-core/blob/1a9411a36414c03d24809fe53804411b98af2c79/utility/importer/chrome_importer.cc
[brave-host]: https://github.com/brave/brave-core/blob/1a9411a36414c03d24809fe53804411b98af2c79/browser/importer/brave_external_process_importer_host.cc
[firefox]: https://github.com/mozilla-firefox/firefox/blob/d1465cfe71183d702a80ed5c2897b87b83e9f5ba/browser/components/migration/ChromeProfileMigrator.sys.mjs
[chromium-ntp]: https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/resources/new_tab_page/
[firefox-ntp]: https://github.com/mozilla-firefox/firefox/tree/main/browser/components/newtab
[min]: https://github.com/minbrowser/min
