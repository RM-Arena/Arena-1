# Arena-1 网页联机版

[在线大厅](https://arena-1-match.sergiudm.chatgpt.site/)使用独立的房间服务。离线桌面版和原生 WebSocket 服务器仍可单独使用，玩家说明见[在线对战](../../docs/ONLINE.md)。

## 构建与本地验证

在仓库根目录运行。需要 Python 3.12、支持内置 SQLite 的 Node 22.13 或更高版本、Bun，以及带 WebAssembly 目标的 Rust 工具链。使用 rustup 时，先确认命令行中的 cargo 和 rustc 来自该工具链。

```sh
uv sync --locked
bun install --frozen-lockfile
npm ci --prefix deploy/edge
rustup target add wasm32-unknown-unknown
cargo build --release --locked --manifest-path deploy/edge/engine/Cargo.toml --target wasm32-unknown-unknown
uv run --locked python deploy/edge/build.py
npm --prefix deploy/edge run check
```

如设置了 CARGO_TARGET_DIR，构建引擎和运行 build.py 时须指向相同的绝对路径。首次预览先在 **deploy/edge** 目录执行本地迁移，再启动服务。

```sh
cd deploy/edge
npx wrangler d1 migrations apply DB --local
npm run preview
```

在另一个终端回到仓库根目录执行多人测试。浏览器需要已安装的 Playwright Chromium 或通过 CHROME_EXECUTABLE 指定 Chromium。修改数据库结构时同步更新 db 与 drizzle 下的迁移文件。

```sh
node scripts/online_e2e.cjs http://127.0.0.1:18767
ARENA_TEST_COLD_START=1 ARENA_TEST_OUTAGE=1 node scripts/online_e2e.cjs http://127.0.0.1:18767
ARENA_TEST_ASTRA=red node scripts/online_e2e.cjs http://127.0.0.1:18767
ARENA_TEST_ASTRA=both ARENA_TEST_RECORD=1 node scripts/online_e2e.cjs http://127.0.0.1:18767
ARENA_TEST_ASTRA=watch node scripts/online_e2e.cjs http://127.0.0.1:18767
ARENA_TEST_ASTRA=both ARENA_TEST_FULL_MATCH=1 ARENA_TEST_OUTAGE=1 node scripts/online_e2e.cjs http://127.0.0.1:18767
```

`ARENA_TEST_ASTRA` 可选 `red`、`blue`、`both` 或 `watch`，依次表示红方整队、蓝方整队、双整队有真人、双整队纯观战。省略时测试原单机卡流程。

设置 `ARENA_TEST_RECORD=1` 让房主选择录像，另一位玩家选择不录。测试检查只有房主下载了 WebM 文件，并确认「本机录像」提供再次下载的按钮。整局测试还会检查下一局是否重新询问。

整局测试仅用于网页云端版本。第二个独立浏览器使用房主复制的邀请链接加入，测试会实际等待断线、托管、重连和比赛结束。它比较双方同时收到的基地和前哨站血量、控制度，以及完整终局状态，随后检查两人能否返回同一房间。完整一局约需八分钟。

## 房间与同步

- room.mjs 通过数据库版本号处理并发抢座，连接凭据仅发给本人。服务端给每条指令分配时间步，按连接代数和序号丢弃迟到输入。只下发已经结束的时间步。分页恢复时以本页最后一条指令所属时间步为上限，防止执行不完整的指令组。
- transport.mjs 处理建房、邀请、操作、断线重试和恢复。客户端只请求游戏数据。云端服务没有桌面管理、模型上传、训练或任意脚本执行接口。
- simulation.mjs 按完整的时间步推进本地 Rust 引擎。cards.mjs 在独立线程运行内置 Python 策略，以 10 Hz 决策。纯单机卡模式提前计算下一步。整队比赛在当前决策步排除真人席位后，按队调用同一份已校验的 Astra 策略，每队状态独立。手动操作在每个物理帧生效。网页端仿真具有完整状态，只适用于好友对战。
- 每支队伍在 `teamStrategies` 中选择 `cards` 或 `gpt63_astra_persistent`。房主切换时，服务端根据内置清单设置机型、编号和出生位，原卡组保存在房间内。旧客户端需要刷新后重新建房。
- 构建脚本对引擎、策略和运行时资源统一计算版本。大厅在进入时核对版本，静态资源按版本分目录。对局只允许同一组规则和代码。
- 生产部署只导出允许公开的资源、生成的服务代码、运行时依赖与数据库迁移。site_export.py 仅用于独立的站点源码目录，传入参数必须为该站点的工作副本。桌面目录、缓存的策略库、用户录制、工作区和登录凭据不进入网页包。
