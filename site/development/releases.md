# 构建与发布

正式版用 `vX.Y.Z` 标签，预发布用 `vX.Y.Z-beta.N`。标签必须和 `package.json` 的版本一致，并且要有对应的 `docs/releases/<tag>.md` 发布说明。

桌面版和 API 使用 SemVer，Python 包使用 PEP 440，所以桌面端的 `0.8.0-beta.2` 在 Python 里写作 `0.8.0b2`。

## 本机构建

[准备好源码环境](/guide/development)后：

```sh
bun run desktop:prepare    # 构建引擎和前端，下载独立 Python 运行环境
bun run desktop:pack       # 生成可以直接运行的应用
bun run desktop:dist       # 生成当前系统的安装包
```

Python 依赖按 `uv.lock` 的版本和哈希安装，运行时放在 `build/desktop-runtime/`，`resources.sha256.json` 记录打包资源的指纹。Python 和 Rust 的二进制不能跨处理器架构复制，每个系统都要在自己的环境里构建。

## 自动化

| 工作流 | 做什么 |
| --- | --- |
| `Checks` | Windows、macOS、Linux 原生测试，Linux 另跑 Docker 隔离测试 |
| `Desktop installers` | 手动运行或推送 `v*` 标签时，构建 macOS arm64、Windows x64 和 Linux x64 安装包，附 SHA256，并对打包后的应用做启动自检 |
| `Documentation` | `main` 上的文档改动后，构建并部署这个网站 |

标签的安装包全部构建成功，并且同一提交的 `Checks` 通过后，才会创建 GitHub Release。Beta 会标为预发布。

::: info 支持的平台
v0.8.1 是最后一个支持 Intel Mac 和 macOS 12 的版本。从下一版起，macOS 只提供 Apple Silicon 安装包，需要 macOS 13 以上。
:::

### macOS 签名

安装包使用 ad-hoc 签名，CI 在收集前运行 `codesign --verify --deep --strict`，失败就停止发布。ad-hoc 签名只能保证文件完整，不能证明发布者身份，浏览器下载后仍可能被 Gatekeeper 拦截，处理办法见[常见问题](/guide/faq#macos-damaged)。

要免去手动放行，需要配置 Developer ID Application 签名、公证、hardened runtime 和 entitlements，目前没有配置。私钥和凭据只能放在 CI secrets 里。

## 发布前核对

- 测试通过，许可证和第三方声明完整，运行数据和凭据没有进入版本控制。
- 安装后不需要开发工具就能启动，退出后没有残留的后台进程。
- 画面、音频、训练、标准和自由对战、导入导出、录像、回放都检查过，并记录每个平台的实际结果。

## 桌面版更新 {#updates}

桌面版启动 5 秒后检查 GitHub Releases，之后每 6 小时检查一次，也可以在「帮助 → 检查更新」手动检查。正式版只跟踪正式版。Beta 会跟踪所有已发布版本里最高的一个，包括更新的 Beta。

1. 点「下载更新」，应用内显示进度，可以取消或重试。
2. 下载后核对文件名、大小和 GitHub 发布资产的 SHA-256，不通过就不会安装。
3. 点「重启并更新」安装。选「稍后」会保留下载，本次运行期间都能从「帮助」菜单继续。

用户数据在应用目录之外，更新不会动它。

升级后首次启动时，主页会弹出这一版的 `docs/releases/<tag>.md`，关闭后不再出现，首次安装不显示。看过的版本记在用户数据目录的 `.arena_data/release-notes.json`。弹窗只支持标题、`-` 列表、加粗、行内代码和 `https` 链接，发布说明里不要用表格、代码块、引用和图片，`scripts/release_notes.test.cjs` 会检查当前版本。

| 安装方式 | 更新时发生什么 |
| --- | --- |
| macOS | 下载 arm64 ZIP，检查版本、架构和签名，旧进程退出后替换应用。新版没有启动成功时会尝试恢复旧版。应用要放在可写的目录里 |
| Windows | 已安装的版本用安装程序更新并重启。免安装版会打开安装向导，请选一个单独的位置 |
| Linux | AppImage 替换原文件，DEB 用系统安装工具，需要管理员授权 |

发布时要保留标准命名的 Mac ZIP、Windows EXE、Linux AppImage 和 DEB，更新器按文件名选择。没有应用内更新的旧客户端会打开浏览器，要手动安装一次新版。源码运行时不会自动检查，也不会替换源码。

## 策略独立发布 {#strategies}

在线策略在 [Arena-Strategies](https://github.com/RM-Arena/Arena-Strategies) 仓库，和应用版本分开更新。客户端启动后检查一次，之后每 15 分钟检查一次，不需要 Git 或 GitHub 账号。

下载后先校验大小、SHA256、归档路径、源码语法、版本、规则和展示文件，全部通过才切换。断网或失败时继续用原来的策略，正在进行的比赛也不受影响。在线策略和内置策略同名时，会加 `remote-` 前缀，用户上传的同名策略单独保留。缓存在用户数据目录的 `.arena_data/strategy-library/`。设置 `RMUC_STRATEGY_UPDATES=0` 可以关闭联网检查。

维护策略时，在独立仓库改 `strategies/<名称>/`，推送到 `main`，Actions 会生成 `catalog.json` 和 `bundles/<sha256>.zip`，不需要创建 Release。改过代码要用提交工具重建 manifest。依赖新引擎、规则或 SDK 时，提高 `library.json` 里的 `min_client_version`。

::: details 从主仓库导出初始策略包
第一次建立独立仓库时使用，输出目录不能已经存在。只导出已跟踪的示例，不含本地实验。

```sh
uv run --locked python scripts/strategies/export.py --output build/strategy-export
```
:::

## 文档网站

```sh
bun run docs:dev
bun run docs:build
```

网站部署在 [rm-arena.github.io/Arena-1](https://rm-arena.github.io/Arena-1/)，基路径是 `/Arena-1/`。怎样修改内容见[从源码运行](/guide/development#generators)。
