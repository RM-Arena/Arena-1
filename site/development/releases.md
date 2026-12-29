# 构建与发布

Arena-1 有三条独立的发布路径。先确认需要更新的内容，再选择构建方式。

| 改了什么 | 产物 | 用户从哪里拿到 |
| --- | --- | --- |
| 引擎、界面、桌面运行时或内置队伍 | 各平台的应用和安装包 | [GitHub Releases](https://github.com/RM-Arena/Arena-1/releases) 或应用内更新 |
| 独立策略及其战术展示 | 策略目录、清单和校验过的压缩包 | [Arena-Strategies](https://github.com/RM-Arena/Arena-Strategies) 和客户端策略库 |
| 使用手册与实战演示 | 静态文档网站 | [Arena-1 文档](https://rm-arena.github.io/Arena-1/) |

文档站可以先介绍源码版的新功能。例如 v0.8.1 安装包里没有「LLM 指挥官」，更新策略库也不会为这个版本增加指挥官入口。写发布说明或截图注释时，请标清对应版本。

## 在本机检查桌面包 {#build}

先完成[源码环境准备](/guide/development)，在仓库根目录执行。

```sh
bun run desktop:prepare
bun run desktop:pack
```

`desktop:prepare` 构建 Rust 引擎与前端，下载独立的 Python 运行时，按 `uv.lock` 安装依赖，并把运行所需的文件收集到 `build/desktop-runtime/`。`resources.sha256.json` 记录资源指纹。新增模块、策略或文件后要检查它是否被收进运行包。

`desktop:pack` 在 `dist/desktop/` 下生成可以直接启动的应用。需要安装程序时再运行以下命令。

```sh
bun run desktop:dist
uv run --locked python scripts/desktop/collect.py
```

检查 `dist/installers/` 中的目标平台文件和校验值。Python 运行时和 Rust 引擎必须匹配目标系统与处理器架构。

### 测试安装后的行为

- 在没有开发工具的环境启动，检查默认对战、训练目录、策略加载、自由对战、手动驾驶和退出清理。
- 用一个固定种子录制回放，验证可导入并逐帧复算。另测 MP4 录制、音频与导出。
- 改动模型功能时，检查未配置密钥时的提示、超时接管、两侧独立配置和回放定位。请勿把真实密钥、私人工作区或未授权对局写入发布包。
- 运行[回归检查](/guide/development#tests)，逐平台记录实际结果。准备发布时还要核对许可证、第三方声明和版本文件。

## 版本号与自动构建 {#release}

桌面版和 API 使用 SemVer。正式标签形如 `vX.Y.Z`，测试版形如 `vX.Y.Z-beta.N`。Python 包按 PEP 440 写版本，例如桌面端的 `0.8.0-beta.2` 对应 Python 的 `0.8.0b2`。

1. 核对标签与 `package.json` 中的版本，准备同名的 `docs/releases/<tag>.md`。
2. 确认同一提交的 [Checks](https://github.com/RM-Arena/Arena-1/blob/main/.github/workflows/ci.yml) 已通过。它在三个桌面系统运行原生测试，Linux 另测 Docker 隔离。
3. [Desktop installers](https://github.com/RM-Arena/Arena-1/blob/main/.github/workflows/desktop.yml) 支持手动构建和 `v*` 标签构建。它打包 macOS arm64、Windows x64 和 Linux x64，收集安装包与校验值，并启动打包后的应用做自检。
4. 标签构建会在打包与同提交检查通过后创建 Release。测试版标记为预发布。手动构建可用于检查产物。

::: info macOS
v0.8.1 是最后一个提供 Intel Mac 和 macOS 12 支持的版本。当前工作流为 Apple Silicon 构建，要求 macOS 13 或更高版本。
:::

macOS 使用临时签名。CI 在收集安装包前执行 `codesign --verify --deep --strict`。临时签名不能证明发布者身份，下载后的放行步骤见[安装排查](/guide/faq#macos-damaged)。使用 Developer ID 签名和公证还需要配置 hardened runtime、entitlements 与签名凭据。私钥不得进入仓库。

## 桌面端如何更新 {#updates}

安装版启动约 5 秒后检查更新，此后每 6 小时检查一次。也可以点「帮助 → 检查更新」。正式版跟踪正式发布，Beta 版检查所有已发布版本，包括更高的 Beta。源码运行不会自动替换源码。

点「下载更新」后可以查看进度、取消或重试。客户端核对文件名、大小和 GitHub 发布资产的 SHA-256。核对通过后可选择「重启并更新」，也可点「稍后」，在本次运行期间从「帮助」继续。旧版若只能跳转到浏览器，需要先手动安装一次。

| 平台 | 更新器使用的文件与操作 |
| --- | --- |
| macOS | 读取 arm64 ZIP，检查版本、架构和签名。应用目录需可写。旧进程退出后替换应用，启动失败时尝试恢复旧版 |
| Windows | 安装版通过 EXE 更新并重启。免安装版打开安装向导，可另选安装位置 |
| Linux | AppImage 替换原文件。DEB 交给系统安装工具，可能需要管理员授权 |

更新器按文件名寻找安装包，发布时保留上述标准命名。用户数据单独存放。升级后首次打开主页时，应用会显示本版本的发布说明。首次安装不显示。已读状态保存在用户数据目录的 `.arena_data/release-notes.json`。

**发布说明的排版也影响桌面弹窗。** 使用标题、短横线列表、加粗、行内代码和 HTTPS 链接，避免表格、代码块、引用和图片。可以用 `bun test scripts/release_notes.test.cjs` 检查当前版本。

## 独立更新策略 {#strategies}

独立策略由 [Arena-Strategies](https://github.com/RM-Arena/Arena-Strategies) 管理。修改 `strategies/<名称>/` 后，用提交工具重建 manifest。需要新版引擎、规则或 SDK 时，提高 `library.json` 的 `min_client_version`。该仓库的发布工作流会生成 `catalog.json` 和 `bundles/<sha256>.zip`，无需为每份策略发布桌面安装包。

客户端启动时检查一次，之后每 15 分钟检查一次。下载后校验大小、哈希、路径、语法、版本、规则和展示文件。全部通过后才切换，断网或校验失败时沿用现有版本。缓存位于用户数据目录的 `.arena_data/strategy-library/`。设置 `RMUC_STRATEGY_UPDATES=0` 可关闭检查。遇到内置、下载和本地同名策略时，见[策略库与排行榜](/guide/library)。

::: details 首次从主仓库导出策略包
准备一个尚不存在的输出目录。导出器只收集版本控制中的示例文件。

```sh
uv run --locked python scripts/strategies/export.py --output build/strategy-export
```
:::

## 文档网站 {#docs}

```sh
bun run docs:dev
bun run docs:build
bun run docs:preview
```

开发服务器用于实时预览。生产构建先把 `docs/media/` 复制到 `site/public/media/`，再由 VitePress 生成 `site/.vitepress/dist/`。本机预览时保留路径前缀 `/Arena-1/`，检查桌面和手机上的导航、图片、视频与标题锚点。

[Documentation 工作流](https://github.com/RM-Arena/Arena-1/blob/main/.github/workflows/pages.yml)在 `main` 上的相关路径变更时构建并部署文档，也可手动运行。页面、导航、规则数据与参赛手册的维护入口见[修改规则、示例和文档](/guide/development#generators)。
