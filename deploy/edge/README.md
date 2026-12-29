# Arena-1 网页联机版

[在线大厅](https://arena-1-match.sergiudm.chatgpt.site/)从 ChatGPT Sites 加载页面、模型和仿真引擎，浏览器通过 WebSocket 直连 [Cloudflare 房间服务](https://arena-1-match-realtime.sergiudm.workers.dev/api/health)。云端和自建网页版通过 `frontend/src/mountOnline.tsx` 共用桌面版的大厅与驾驶界面。玩家说明见[在线对战](../../docs/ONLINE.md)。

## 构建与本地验证

在仓库根目录运行。需要 Python 3.12、支持内置 SQLite 的 Node 22.13 或更高版本、Bun，以及带 WebAssembly 目标的 Rust 1.90 或更高版本。使用 rustup 时，先确认命令行中的 cargo 和 rustc 来自该工具链。网页端和桌面端分别使用 `deploy/edge/engine/Cargo.lock` 和 `simulation/Cargo.lock`，更新 Rapier 时应同步更新这两份锁文件。

```sh
uv sync --locked
bun install --frozen-lockfile
npm ci --prefix deploy/edge
rustup target add wasm32-unknown-unknown
cargo build --release --locked --manifest-path deploy/edge/engine/Cargo.toml --target wasm32-unknown-unknown
uv run --locked python deploy/edge/build.py
npm --prefix deploy/edge run check
```

如设置了 CARGO_TARGET_DIR，构建引擎和运行 build.py 时须指向相同的绝对路径。

### 复测网页物理引擎

先在仓库根目录用桌面版生成固定操作序列，再运行已构建的网页引擎。第一次生成时会在本机运行项目自带的 Astra 策略。测试默认读取网页构建产物，也可以用 `--wasm 路径` 指定模块。加上 `--baseline 旧版路径` 可在每个时间步交替运行新旧模块，减少机器负载变化的影响。多次复测时核对输入文件的 `traceSha256`。

```sh
uv run --locked python scripts/benchmark_physics.py --trace-dir build/physics-traces --frames-dir build/physics-frames
node deploy/edge/benchmark_physics.mjs --trace build/physics-traces/rmuc2027-600.json --native-frames build/physics-frames/rmuc2027.jsonl
```

默认先预热一轮，再用 3 个独立实例各运行一轮。同一构建的所有实例都要在开局和每个时间步生成逐字节一致的快照。每步耗时包含命令编码、WASM 仿真、动态快照和 JavaScript 解码，不含策略、网络和渲染。

`--native-frames` 可选，用于核对同一版本、同一输入下桌面与网页的快照。首次运行时用新的 `--frames-dir` 目录以免覆盖现有记录。网页基准逐行比较解析后的数据，遇到差异会输出首个时间步、字段和两端取值，并以非零状态退出。600 步全部通过时，`nativeFramesMatched` 为 601（含开局）。该检查只针对当前模块，旧版对照模块可以有不同的物理轨迹。

### 多人预览

默认构建在本地使用同源 WebSocket 和 SQLite Durable Objects。先完成上面的构建，再启动预览。

```sh
cd deploy/edge
npm run preview
```

在另一个终端回到仓库根目录执行多人测试。浏览器需要已安装的 Playwright Chromium 或通过 CHROME_EXECUTABLE 指定 Chromium。

```sh
node scripts/online_e2e.cjs http://127.0.0.1:18767
node scripts/online_controls.cjs http://127.0.0.1:18767
ARENA_TEST_COLD_START=1 ARENA_TEST_OUTAGE=1 node scripts/online_e2e.cjs http://127.0.0.1:18767
ARENA_TEST_ASTRA=red node scripts/online_e2e.cjs http://127.0.0.1:18767
ARENA_TEST_ASTRA=both ARENA_TEST_RECORD=1 node scripts/online_e2e.cjs http://127.0.0.1:18767
ARENA_TEST_ASTRA=watch node scripts/online_e2e.cjs http://127.0.0.1:18767
ARENA_TEST_ASTRA=both ARENA_TEST_FULL_MATCH=1 ARENA_TEST_OUTAGE=1 node scripts/online_e2e.cjs http://127.0.0.1:18767
```

`online_controls.cjs` 使用默认阵容的红方 3 号和蓝方 7 号实测键鼠输入，读取仿真帧核对起跳、弹量、热量、姿态和移动，并在临时目录保存轨迹及截图。它还检查刹车和登阶指令是否到达房间。

`online_e2e.cjs` 的 `ARENA_TEST_ASTRA` 可选 `red`、`blue`、`both` 或 `watch`，依次表示红方整队、蓝方整队、双整队有真人、双整队纯观战。省略时测试原单机卡流程。

设置 `ARENA_TEST_RECORD=1` 让房主选择录像，另一位玩家选择不录。测试检查只有房主下载了 WebM 文件，并确认「本机录像」提供再次下载的按钮。整局测试还会检查下一局是否重新询问。

整局测试仅用于网页云端版本。第二个独立浏览器使用房主复制的邀请链接加入，测试会实际等待断线、托管、重连和比赛结束。它比较双方同时收到的基地和前哨站血量、控制度，以及完整终局状态，随后检查两人能否返回同一房间。完整一局约需八分钟。

## 复测操作延迟

使用 Node 24 运行以下命令。脚本用两个独立客户端新建临时房间，结束时分别离开。先从大厅的 `/api/health` 读取版本和实时地址，按每人约 55 ms 一次的节奏发送有不同瞄准角度的操作，持续 11 秒。

```sh
node scripts/online_latency.mjs http://127.0.0.1:18767 --transport ws
node scripts/online_latency.mjs https://arena-1-match.sergiudm.chatgpt.site --transport ws
```

`total.ownMs` 和 `total.peerMs` 分别计算从发出操作到自己和对方收到服务端确认的操作所用的毫秒数，排除键鼠采样、物理计算和渲染。同一座位在 50 ms 内连续修改瞄准时，服务端会合并同一步的输入。比较中位数和 P95 时一并检查发送数 `sent` 和实际计时数 `n`。

## 分开部署网页和房间服务

在仓库根目录完成构建和测试。首次使用自己的 Cloudflare 账号时，先在 `wrangler.realtime.json` 设置 Worker 名称和允许访问的网页源 `ALLOWED_ORIGIN`，通过 Wrangler 登录。以下命令部署独立 Worker，随后把它的 WSS 地址写进待发布网页。自建时请替换示例中的域名。

```sh
(cd deploy/edge && npx wrangler deploy --config wrangler.realtime.json)
uv run --locked python deploy/edge/build.py --realtime-url wss://arena-1-match-realtime.sergiudm.workers.dev/api/online/ws
npm --prefix deploy/edge run check
```

发布前核对 Worker 的 `/api/health` 和 `dist/client/game/models.json` 中的 `build` 一致。通过 `site_export.py` 导出到独立的 Sites 源码工作副本，按原有站点权限发布。游戏版本由引擎、阵容和策略决定，切换服务地址不会改变该版本。部署期间旧版本房间与新房间互不兼容，玩家应在一局结束后刷新并重新建房。

如需单独复现旧版 HTTP 同步，可用 `build.py --http` 构建，首次预览前在 `deploy/edge` 运行 `npx wrangler d1 migrations apply DB --local`，然后重启预览并使用 `--transport http` 测量。两个模式使用独立的房间，连接中断时保持原模式重连。

## 房间与同步

- realtime.mjs 按房间码路由到单个 Durable Object。所有连接共用 50 ms 计时器，服务端按席位和序号整理操作，每步结束后推送增量。房间快照和有操作的时间步保存在该房间自己的 SQLite 中，无需逐条读写远程 D1。退出最后一个席位时清理房间，无人续约时由闹钟回收。
- room.mjs 共享入房、阵容、席位和输入校验逻辑，同时保留旧版 D1 同步实现。连接凭据只发给本人。刷新时按完整的时间步分批恢复历史，原标签页重连时从已有进度继续。
- transport.mjs 处理建房、邀请、操作、断线重试和恢复。客户端只请求游戏数据。云端服务没有桌面管理、模型上传、训练或任意脚本执行接口。
- simulation.mjs 按完整的时间步推进本地 Rust 引擎。cards.mjs 在独立线程运行内置 Python 策略，以 10 Hz 决策。纯单机卡模式提前计算下一步。整队比赛在当前决策步排除真人席位后，按队调用各自选择的已校验整队策略，每队状态独立。手动操作在每个物理帧生效。网页端仿真具有完整状态，只适用于好友对战。
- 每支队伍在 `teamStrategies` 中选择 `cards`、`gemini4_neon`、`claude_opus56_blitz` 或 `gpt63_astra_persistent`。房主切换时，服务端根据内置清单设置机型、编号和出生位，原卡组保存在房间内。旧客户端需要刷新后重新建房。
- 构建脚本对引擎、策略和运行时资源统一计算版本。大厅在进入时核对版本，静态资源按版本分目录。对局只允许同一组规则和代码。
- 生产部署只导出允许公开的资源、生成的服务代码、运行时依赖与数据库迁移。site_export.py 仅用于独立的站点源码目录，传入参数必须为该站点的工作副本。桌面目录、缓存的策略库、用户录制、工作区和登录凭据不进入网页包。
