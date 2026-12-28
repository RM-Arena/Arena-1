# 构建与发布

[v0.8.0](https://github.com/RM-Arena/Arena-1/releases/tag/v0.8.0) 是首个正式版。正式发布采用 `vX.Y.Z` 标签，Beta 预发布采用 `vX.Y.Z-beta.N`。每个标签都要有对应的 `docs/releases/<tag>.md` 发布说明。

桌面版与 API 使用 SemVer，Python 包元数据和 `uv.lock` 使用 PEP 440。正式版统一写作 `0.8.0`。例如上一版桌面端的 `0.8.0-beta.2` 在 Python 包中写作 `0.8.0b2`。

## 本机构建

完成源码环境准备后：

```sh
bun run desktop:prepare
bun run desktop:pack
```

`desktop:prepare` 构建当前与历史 Rust 引擎、生产前端，并下载独立 Python 运行环境。
Python 依赖按 `uv.lock` 的版本与哈希安装。运行时保存在 `build/desktop-runtime/`，
`resources.sha256.json` 记录打包资源指纹。

`desktop:pack` 生成可运行的未压缩应用；`bun run desktop:dist` 生成当前系统的安装包。
不要在不同处理器架构之间复制 Python 或 Rust 二进制。各系统应在对应原生 runner 构建。

## 自动化

- `Checks`：Windows / macOS / Linux 原生测试，另有 Linux Docker 隔离测试。
- `Desktop installers`：手动运行或推送 `v*` 标签，构建 macOS arm64、Windows x64 和 Linux x64 的安装包，并上传安装包和 SHA256。
- 标签构建及同一提交的原生回归检查通过后，创建 GitHub Release 并附上安装包。正式版可从[最新正式版](https://github.com/RM-Arena/Arena-1/releases/latest)获取，Beta 版在[全部发布记录](https://github.com/RM-Arena/Arena-1/releases)中标为预发布。
- `Documentation`：main 分支相关文档改动后构建 VitePress，部署到 GitHub Pages。

macOS 开发构建使用 ad-hoc 签名（`mac.identity: "-"`），封装应用及内嵌二进制的完整性；
CI 在收集安装包前执行 `codesign --verify --deep --strict`，校验失败即停止发布。
ad-hoc 签名不提供 Apple 开发者身份认证，也不等同于公证，浏览器下载后仍可能被 Gatekeeper 拦截。
旧版安装包提示“已损坏”时，参见[macOS 启动问题](../guide/faq#macos-damaged)。

正式面向公众分发且希望免去手动放行时，需要配置 Developer ID Application 签名与 macOS 公证，
并启用相应的 hardened runtime 和 entitlements。私钥和账户凭据仅通过 CI secrets 提供，不能放入仓库。
当前配置未提供 Developer ID 签名或公证。

## 发布核对

确认测试通过、许可证与第三方声明完整，确认运行数据和凭据未进入版本控制，
检查安装后无需开发工具即可启动，退出后没有遗留后台服务。检查画面、音频、策略训练、
标准/自由对战、导入导出、录像与回放，记录每个平台实际验证结果。

## 桌面 App 更新

已安装的桌面版在启动 5 秒后检查 GitHub Releases，运行期间每 6 小时再检查一次。正式版只自动跟踪正式发布。Beta 客户端可以升级到相同主、次、补丁版本号的正式版，例如从 `0.8.0-beta.2` 升级到 `0.8.0`。同一版本每次运行只自动提示一次。后台检查失败不会打断对局。也可以在「帮助 → 检查更新」手动检查。

1. 点击「下载更新」后，应用内显示下载进度和大小。可以取消，网络错误时可以重试。仅主动点击「查看版本说明」会打开浏览器。
2. 下载完成后，客户端比对发布包的文件名、字节数和 GitHub 发布资产的 SHA-256 摘要。校验不通过时不会运行安装程序。如果当前架构缺少可验证的安装包，请等待发布补齐。
3. 保存工作并结束对局后再点「重启并更新」。选「稍后」会保留已下载的文件，本次运行可在「帮助」菜单继续，继续前会再次校验。应用重启后需要重新检查发布信息。用户数据保存在应用目录之外。

| 安装方式 | 重启时的处理 |
| --- | --- |
| macOS | 下载匹配芯片的 ZIP，在应用所在目录准备并检查版本、架构和签名。在旧进程退出后交换应用，新版启动并完成自检后清理旧版。新版提前退出时尝试恢复原版。请从可写的应用程序目录运行。 |
| Windows | 已安装版使用 NSIS 安装器更新并重新启动。免安装版转为安装版时会出现安装向导，请选择单独的安装位置。 |
| Linux | AppImage 更新原文件。DEB 使用系统安装工具，需要管理员授权。 |

发布时请保留标准命名的 Mac ZIP、Windows EXE、Linux AppImage 和 DEB。客户端从本仓库的 `v` 版本标签选择资产，依赖 GitHub 提供的 `digest` 字段。摘要用于检查文件完整性，发布凭据和账号仍需妥善保护。

仍会跳到浏览器的旧客户端需要先安装一次包含新更新器的桌面版。源码开发和打包自检不会自动查询更新，源码开发模式可以检查版本但不会替换源码。

## 策略独立发布

策略分发仓库为 [RM-Arena/Arena-Strategies](https://github.com/RM-Arena/Arena-Strategies)。
支持在线更新的客户端在启动后后台检查，并每 15 分钟自动检查一次；
策略库中的「检查更新」可以立即触发检查。用户无需 Git、GitHub 账号或额外令牌。

客户端先校验下载大小、SHA256、归档路径、源码语法、manifest 版本、规则与展示文件，
全部通过后才切换到新快照。内置的 `claude_opus56_blitz` 和 `gpt63_astra_persistent` 保留原名，同名在线策略加 `remote-` 前缀。用户上传的同名策略单独保留。
下载失败或断网时继续使用缓存与内置策略；运行中的比赛继续读取原版本文件。
缓存保存在用户数据目录下的 `.arena_data/strategy-library/`，不修改安装目录。

维护策略时，在独立仓库修改 `strategies/<名称>/` 并 push 到 `main`；
Actions 自动生成并提交 `catalog.json` 与 `bundles/<sha256>.zip`，无需创建 Release。
代码修改后需要通过原有提交工具重建 manifest 的源码哈希与版本。
如果策略依赖新的引擎、规则或 SDK，提高该仓库 `library.json` 中的 `min_client_version`。

第一次初始化独立仓库时，可从主仓库导出当前已跟踪且兼容的示例：

```sh
uv run --locked python scripts/strategies/export.py --output build/strategy-repository
```

此命令包含独立发布脚本、Actions 工作流、许可和初始策略包，不导出未跟踪的本地实验。
后续策略直接在独立仓库维护。主仓库的 `examples/2027/claude_opus56_blitz/`（默认红方）和
`examples/2027/gpt63_astra_persistent/`（默认蓝方）是桌面版和命令行共用的 2027 默认策略。

**旧安装包需要先升级到支持在线更新的版本一次。** 此后仅策略更新不需要新的安装包；
引擎、UI 或 SDK 更新仍走正常桌面发布流程。需要关闭联网检查时，设置环境变量
`RMUC_STRATEGY_UPDATES=0`，已有缓存仍可使用。

## 文档站

```sh
bun run docs:dev
bun run docs:build
```

站点基路径为 `/Arena-1/`，发布地址为
[rm-arena.github.io/Arena-1](https://rm-arena.github.io/Arena-1/)。
站点展示截图、操作指南与演示录像。在线对战由独立的[云端大厅](https://arena-1-match.sergiudm.chatgpt.site/)提供，离线比赛与训练由桌面应用或本机服务运行。
