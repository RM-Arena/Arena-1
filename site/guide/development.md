# 从源码运行

想用主分支的最新内容、修改仿真或界面，就从源码运行。

## 准备环境

| 工具 | 版本 |
| --- | --- |
| Python | 3.12，最低 3.10 |
| uv | 当前稳定版 |
| Node.js | 22.13 以上 |
| Bun | 1.3.14 以上 |
| Rust / Cargo | 1.90 以上 |

Windows 使用 PowerShell、原生 Python 和 MSVC 工具链，要安装 Visual Studio C++ Build Tools。Linux 打开桌面窗口需要图形桌面和 Electron 的系统库。

```sh
git clone https://github.com/RM-Arena/Arena-1.git
cd Arena-1
python scripts/project.py setup
python scripts/project.py desktop
```

系统里的解释器叫 `python3` 时，把命令中的 `python` 换掉。第一次准备要联网下载依赖并编译引擎，之后不用重新编译。

## 在浏览器里开发

```sh
python scripts/project.py run
```

打开 [127.0.0.1:8765](http://127.0.0.1:8765)。改前端时，另开一个终端运行 `bun run dev`，Vite 会热更新，并把 API 转发给 Python 服务。

端口被占用时换一个：`python scripts/project.py run --port 8800`。Windows 上输入法和 Hyper-V 的端口保留都可能占用 8765。

源码运行的比赛和策略数据写在仓库目录里，可以用环境变量 `RMUC_USER_DATA` 改到别处。

## 用命令行跑一局

```sh
# 2027，双方用内置策略
uv run --locked python -m rmuc_arena match --trusted-local --duration 30

# 2026，先从在线策略库下载
uv run --locked python -m rmuc_arena strategies sync
uv run --locked python -m rmuc_arena match --trusted-local --map rmuc2026 --duration 30 \
  --red claude_opus55_xhigh_team --blue claude_opus55_xhigh_hold --output replays/match-2026.json
```

批量评测和训练环境见[命令行与强化学习](./cli)。

## 修改规则、示例和文档 {#generators}

很多文件是生成的，直接改 JSON 会在下次生成时被覆盖。改源头，再运行生成器：

```sh
python scripts/configure_rmuc2027.py                # 规则和场地
uv run python scripts/build_examples_2027.py        # 示例策略
uv run python scripts/build_robot_presets.py        # 预置策略
uv run python scripts/build_agent_guides.py         # 参赛手册
python scripts/build_doc_diagrams.py                # 文档示意图
```

- 规则和场地布局在 `configure_rmuc2026.py`、`configure_rmuc2027.py`、`chapter4_layout.py` 和 `chapter4_2027_layout.py`。
- 型号合规检查在 `rmuc_arena/robot_compliance.py`。
- 改完引擎或规则要重新编译。
- 示例和预置策略默认写到 `build/strategy-repository/strategies`。主仓库只随包发布两支内置策略，新策略请提交到 [Arena-Strategies](https://github.com/RM-Arena/Arena-Strategies)。

### 文档网站

页面在 `site/`，主题在 `site/.vitepress/theme/`。截图和视频在 `docs/media/current/`，示意图在 `docs/media/`，构建时由 `scripts/prepare-site.cjs` 复制过去。[机器人型号](./robots)页直接读取 `config/rules.json`，不用手改。

```sh
bun run docs:dev      # 本地预览
bun run docs:build    # 构建，同时检查站内链接
```

`docs/agent_guides` 是给策略开发者的完整接口手册，和这里的入门文档分开维护。

## 验证 {#tests}

完整回归要用独立策略仓库里的固定样例，第一次运行前按 [tests/README.md](https://github.com/RM-Arena/Arena-1/blob/main/tests/README.md) 准备。日常对局用不到它们。

```sh
python scripts/project.py test
bun run test:desktop
bun run build
bun run docs:build
uv run python scripts/configure_rmuc2027.py --check
uv run python scripts/build_agent_guides.py --check
python scripts/build_doc_diagrams.py --check
uv run python scripts/check_release.py
```

- `project.py test` 不包含桌面更新器，它在 `bun run test:desktop` 里。
- Docker 隔离测试要先构建镜像，再设置 `RMUC_DOCKER_TESTS=1`。
- 不要提交 `node_modules`、虚拟环境、构建目录、比赛数据、令牌或个人策略工作区。

### 性能测试 {#benchmark}

```sh
bun run build && node scripts/benchmark_spectator.cjs    # 观战画面
uv run python scripts/benchmark_strategy.py              # 长局策略表现
```

观战测试在临时目录里启动一个隐藏窗口，用种子 42 跑 2027 双 Astra 对局，输出开局帧间隔、超过 33.3 毫秒的帧数，以及切镜头后 250 毫秒内的最长帧。前后对比时，用同一台设备和同样的电源模式。

长局策略测试也能在 Actions 里手动运行 `Strategy outcome benchmark`。它衡量策略表现，不代表应用在各平台能否正常工作。

### 复测物理引擎 {#physics}

桌面端和网页端共用 `simulation/` 里的 Rapier 0.36.1 双精度核心。更新依赖后，要同时更新两份 Cargo 锁文件并重新构建两端。

```sh
cargo build --locked --release --manifest-path simulation/Cargo.toml
uv run --locked python scripts/benchmark_physics.py \
  --trace-dir build/physics-traces --frames-dir build/physics-frames
```

它对两个赛季各重放两次相同操作，检查每一帧和最终摘要。第一次运行会用内置的 Astra 生成 2027 操作序列。比较新旧引擎时，复用同一份序列，并分开输出目录。

网页端可以用[网页物理基准](https://github.com/RM-Arena/Arena-1/blob/main/deploy/edge/README.md)和桌面端逐帧对照。旧版 v3、v4 回放仍然能播放，要重新计算，请保留录制时的引擎。

## 手册来源

规则来源已经固定在 `config/rules.json`，生成和测试都不需要原版 PDF。想用自己持有的 2026 V1.0.0 手册核对，设置 `RMUC_RULES_PDF` 或 `RMUC_CONSTRUCTION_PDF`，脚本会检查文件指纹。原始 PDF 不随仓库分发。

2027 的来源和歧义处理见[规则对应与适配说明](https://github.com/RM-Arena/Arena-1/blob/main/docs/RULES_2027_IMPLEMENTATION.md)。
