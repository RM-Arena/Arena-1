# 从源码运行

想试用当前源码的三支内置队伍、[实时指挥官](./commanders#desktop)或[自定义作战接口](./combat#quick-start)，可以从这里开始。只想安装并看一场比赛，直接用 [v0.8.1 桌面版](./getting-started)。安装包只内置 Astra Persistent，未包含实时指挥功能。

## 准备环境

| 工具 | 建议版本与用途 |
| --- | --- |
| Git、Python、uv | Python 建议 3.12，项目最低 3.10。uv 按 `uv.lock` 安装 Python 环境 |
| Node.js、Bun | 建议 Node.js 22.13 以上、Bun 1.3.14 以上，用于界面、桌面启动器和文档 |
| Rust、Cargo | 建议使用稳定版 1.90 以上，编译原生仿真引擎 |
| Docker | 运行不熟悉的代码策略时使用。只运行可信示例可先跳过 |

Windows 请使用原生 Python、PowerShell 和 MSVC 工具链，并安装 Visual Studio C++ Build Tools。Linux 启动 Electron 窗口需要图形桌面和相应的系统库。3D 画面需要 WebGL 2。

```sh
git clone https://github.com/RM-Arena/Arena-1.git
cd Arena-1
python scripts/project.py setup
uv run --locked rmuc-arena doctor
```

已有源码时，从仓库根目录执行最后两行。系统命令是 `python3` 时，将 `python scripts/project.py` 中的解释器名换成 `python3`。

`setup` 依次同步 Python 依赖、安装 Bun 依赖、编译 Rust release 引擎并构建前端。首次下载和编译需要网络及时间。`doctor` 返回的 `engine` 应指向 `simulation/target/release/` 下的可执行文件。

## 选择启动入口

### 桌面窗口

```sh
python scripts/project.py desktop
```

Electron 启动自己的本机服务并自动选择端口。它读取已构建的 `frontend/dist/`，默认使用可信本地模式。改完前端后先运行 `bun run build`，再重开窗口。

### 在浏览器里开发

```sh
python scripts/project.py run
```

打开 [127.0.0.1:8765](http://127.0.0.1:8765/)。这个快捷命令会加上 `--trusted-local`，只运行可信代码。想在开发时热更新前端，保持后端运行，另开终端执行 `bun run dev`，访问 [127.0.0.1:5173](http://127.0.0.1:5173/)。

8765 无法绑定时，试用 `python scripts/project.py run --port 8800`。Vite 的 `/api` 代理默认仍指向 8765，换端口需同步调整 `frontend/vite.config.ts`，或直接使用 8800 上已构建的界面。

### 需要 Docker 隔离时

先启动 Docker。首次准备和后续启动分别使用下面两条命令。

```sh
python scripts/project.py setup --docker
python scripts/project.py run --docker
```

已经完成普通 `setup` 时，也可以[单独构建策略镜像](./getting-started#execution)。修改容器内的运行程序、SDK 或规则后需重建镜像。Docker 模式适用于代码策略，当前源码的实时模型与自定义程序使用本机权限。

### 只用命令行

```sh
uv run --locked rmuc-arena match --trusted-local --duration 30 --output replays/smoke.json
uv run --locked rmuc-arena replay verify replays/smoke.json
```

这两条命令不依赖正在运行的桌面窗口或网页服务。输出文件名要未被使用。2026 默认队伍来自在线策略库，需先运行 `uv run --locked rmuc-arena strategies sync`。批量对战、卡组和训练环境见[命令行与强化学习](./cli)。

### 数据放在哪里

直接启动的源码服务默认把用户数据写到仓库根目录，可以用 `RMUC_USER_DATA` 指定其他目录。Electron 有独立的用户数据目录，启动前可用 `RMUC_DESKTOP_DATA` 指向测试目录。开发计时任务时，创建任务的命令和练习服务需要共用同一份工作区登记文件。

## 修改规则、示例和文档 {#generators}

先找生成源，避免下次生成覆盖手改结果。下表中的命令均在仓库根目录执行。

| 修改对象 | 源文件 | 更新命令 |
| --- | --- | --- |
| 两季规则与场地 | `scripts/configure_rmuc2026.py`、`configure_rmuc2027.py`、`chapter4_layout.py`、`chapter4_2027_layout.py` | `uv run --locked python scripts/configure_rmuc2027.py` |
| 机器人动力学与机构 | `models/robots/` 下的 MJCF、URDF 和 `tools/robot-compiler/` | 同一条规则生成命令会调用模型编译器 |
| 中英文参赛手册 | `docs/agent_guides/source/` 和规则数据 | `uv run --locked python scripts/build_agent_guides.py` |
| 站内示意图 | `scripts/build_doc_diagrams.py` | `uv run --locked python scripts/build_doc_diagrams.py` |
| 历史策略与单机预置 | `scripts/robot_policy_2027.py` 和生成模板 | `scripts/build_examples_2027.py`、`scripts/build_robot_presets.py` |

### 规则、引擎和外观

规则生成器写入 `config/rules.json` 和 `build/robot-models/`。型号合规检查在 `scripts/robot_compliance.py`。规则或 Rust 源码变更后，重新编译并重启后端。若服务提示引擎含有旧规则，通常也可以这样解决。

```sh
cargo build --locked --release --manifest-path simulation/Cargo.toml
```

内置外观由 `assets/blender/` 中的程序生成。改动三维几何时按 [3D 资产说明](https://github.com/RM-Arena/Arena-1/blob/main/assets/README.md)导出 GLB，再构建前端。保留历史回放引用的旧资产。分发前核对[许可证和素材来源](/license)。

### 策略目录

`examples/2027/` 只保存三支随包队伍。历史策略生成器默认把结果写到 `build/strategy-repository/strategies/`。单机预置还需要独立策略仓库里的 2026 模板，先按[下节](#tests)准备。

```sh
uv run --locked python scripts/build_examples_2027.py
uv run --locked python scripts/build_robot_presets.py
```

`RMUC_STRATEGY_OUTPUT` 可指定输出位置。若设置了 `RMUC_TEST_STRATEGIES`，生成器会优先使用该目录。复测固定样本时只运行 `--check`，避免覆盖样本。新策略和更新请提交到 [Arena-Strategies](https://github.com/RM-Arena/Arena-Strategies)。

### 文档网站

编辑 `site/` 下的 Markdown 和 `site/.vitepress/theme/` 中的主题。`scripts/prepare-site.cjs` 将 `docs/media/` 复制到 `site/public/media/`，请在源目录更新截图和示意图。[机器人型号](./robots)页直接读取规则数据。

```sh
bun run docs:dev
bun run docs:build
bun run docs:preview
```

`docs:dev` 启动开发服务器。提交前用 `docs:build` 构建并检查链接，再用 `docs:preview` 查看构建结果。参赛者工作区里的 `AGENT_GUIDE.md` 由单独的手册生成器维护。

## 验证 {#tests}

日常对战只需主仓库。完整回归还依赖固定版本的历史策略，首次准备时在仓库根目录运行以下命令。已有独立检出目录时，可按 [tests/README.md](https://github.com/RM-Arena/Arena-1/blob/main/tests/README.md) 设置 `ARENA_STRATEGIES_SOURCE`。

```sh
git clone https://github.com/RM-Arena/Arena-Strategies.git .arena_data/strategy-tests
git -C .arena_data/strategy-tests checkout a2ee3ca3971e368a3ee8d598a0d90aa108539d66
```

```sh
python scripts/project.py test
bun run test:desktop
bun run build
bun run docs:build
uv run --locked python scripts/check_release.py
```

`project.py test` 包含 Rust、Python、前端脚本测试和桌面后端测试。`test:desktop` 还会检查桌面更新器。需要验证 Docker 时，先构建镜像并设置 `RMUC_DOCKER_TESTS=1`。检查桌面启动和退出可用 `bun run desktop:dev --smoke-test`。

改过规则、机器人或手册时，再核对生成结果。

```sh
cargo test --locked --manifest-path tools/robot-compiler/Cargo.toml
uv run --locked python scripts/configure_rmuc2027.py --check
uv run --locked python scripts/build_agent_guides.py --check
uv run --locked python scripts/build_doc_diagrams.py --check
```

请勿提交访问凭证、工作区、比赛数据、虚拟环境、`node_modules` 或构建输出。打包清单和版本要求见[构建与发布](/development/releases)。

### 性能测试 {#benchmark}

```sh
bun run build
node scripts/benchmark_spectator.cjs
uv run --locked python scripts/benchmark_strategy.py
```

观战测试在独立的临时 Electron 配置中，以种子 42 运行双 Astra，统计帧间隔和切镜头时的长帧。前后对比要固定设备和电源模式。

长局策略测试检查坡道、隧道、高地和重型装配等实际结果，依赖上面的历史策略。也可以手动运行 `Strategy outcome benchmark` 工作流。不同平台可能得到不同轨迹，报告时请注明平台和版本。

### 复测物理引擎 {#physics}

桌面原生引擎与网页 WebAssembly 引擎共用双精度 Rapier 0.36.1。升级依赖时同步检查 `simulation/Cargo.lock` 和 `deploy/edge/engine/Cargo.lock`，并分别构建。

```sh
uv run --locked python scripts/benchmark_physics.py --trace-dir build/physics-traces --frames-dir build/physics-frames
```

默认对每个赛季的 600 步操作重复仿真，核对逐帧状态与最终摘要。第一次会用内置 Astra 生成 2027 轨迹。跨版本比较时复用 `--trace-dir`，用 `--binary` 指定另一份引擎，`--frames-dir` 每次选新目录。与网页端对照的方法见[网页物理基准](https://github.com/RM-Arena/Arena-1/blob/main/deploy/edge/README.md)。

## 手册来源

规则来源记录在 `config/rules.json`。生成和测试无需原版 PDF。如需用自己持有的 2026 V1.0.0 手册核对，可以设置 `RMUC_RULES_PDF` 和 `RMUC_CONSTRUCTION_PDF`，脚本会核对对应文件的指纹。原始 PDF 不随仓库分发。2027 的规则来源和歧义处理见[规则对应与适配说明](https://github.com/RM-Arena/Arena-1/blob/main/docs/RULES_2027_IMPLEMENTATION.md)。
