# 系统架构

要追踪一台机器人为什么在某一帧开火，从它拿到的观测开始，依次检查控制器返回的动作、对战调度器最终采用的指令，以及 Rust 引擎产生的事件。观战画面和回放都使用这条链路的结果。

```text
Electron 窗口或本机浏览器
  React / Three.js / WebGL 2
        │ HTTP 控制与查询，WebSocket 推送状态
        ▼
本机 FastAPI 服务 ───── SQLite 比赛记录、诊断、回放文件
        │
        ▼
Battle 对战调度器 ───── 代码策略进程、实时控制会话、玩家输入
        │ 分队观测 ↑   分机位动作 ↓
        ▼
Rust 仿真进程 ──────── Rapier 物理、视野、规则和判胜
```

当前源码的实时模型与自定义接口都在本机对战链路中接入。已发布的桌面版 v0.8.1 运行代码策略，尚无这两类入口。网页联机的执行位置见[在线房间](#online)。

## 一轮决策如何生效 {#timing}

以 1 倍速为例，以下频率指仿真时间，与屏幕刷新率和模型回复速度分开计算。

| 频率 | 工作 | 主要代码 |
| --- | --- | --- |
| 120 Hz | 每个 tick 做 6 次物理子步，处理接触、驱动和机构 | `simulation/src/physics.rs` |
| 20 Hz | 每 50 ms 推进一个 tick，处理玩家输入，输出场地状态与事件 | `simulation/src/lib.rs`、`rmuc_arena/engine.py` |
| 10 Hz | 每 2 tick 生成策略观测，采样机器人动作并路由队内消息 | `rmuc_arena/runner.py`、`communication.py` |

1. **生成观测。** Rust 按队伍和受控机位筛选相机、视野、遮挡与可见敌人。Python 补进对应的队内收件箱。观战端能看到的完整场地状态不会直接交给参赛策略。
2. **选择动作。** 代码策略通过 `worker.py` 调用 `act(observation, state)`。异步控制器通过 `combat.py` 接收观测和提交动作。`action_protocol.py` 检查动作字段、归属和大小。
3. **应用控制权。** 一轮正常动作保持两帧。玩家接管某台机器人时，手动输入覆盖该机位的动作。队内消息按决策轮投递，第二帧不会重复广播。
4. **推进与记录。** 引擎根据当前朝向、弹量、热量、供电、互锁和裁判状态处理指令。策略请求开火、调度器采纳开火和实际射出弹丸，可能发生在不同时间，也可能只有前两步发生。

实时比赛会限制等待代码策略的时间。错过帧预算时，调度器可以短暂沿用移动和瞄准，随后刹车。单次决策的硬超时另行计算。排查时区分 [`policy_lag` 和 `policy_error`](/guide/performance#match-log)。

### 同一场地上的不同控制器

| 入口 | 运行方式 |
| --- | --- |
| 代码策略 | `team` 共用一个策略进程。`squad`、`distributed` 和独立运行的单机卡按机位分配进程 |
| 单层指挥、双层指挥 | `commander.py` 调度计划，`astra_controller.py` 结合最新观测执行分工 |
| 端到端实时、多智能体、混合控制 | `realtime.py` 接收流式回复，`realtime_codec.py` 按完整指令行解析。可选的 `combat_vision.py` 从公开观测画出战术图 |
| 自定义程序 | `combat.py` 提供 Python 会话，`combat_stdio.py` 通过独立读写的 JSONL 管道连接外部进程 |

实时会话中，观测和动作各保留一份待取数据。较慢的读者可能跳帧，较晚到达的动作也可能在采样前过期。模型的回复耗时与动作真正生效的 tick 要分开看。具体契约见[异步作战接口](/guide/combat#timing)，模式差异见[指挥官配置](/guide/commanders#desktop)。

命令行的 `run` 和 `batch` 将独立比赛分配给多个工作进程。强化学习接口 `ArenaEnv` 和 `VectorArena` 则由训练器显式推进和重置。三者都复用 Rust 引擎，适用的[评测方式](/guide/cli)不同。

## 赛季、机型与场地 {#seasons}

`rmuc_arena/seasons.py` 从 `config/rules.json` 读取赛季、地图、位置、兵种、合法型号和规则标识。界面据此过滤选择，生成器据此制作参赛手册，服务端和引擎还要校验实际阵容。

- **2026** 的标准位置为 1、2、3、4、6、7，包括工程机器人。
- **2027** 的标准位置为 1、3、4、6、7。重型、机库、哨兵、控制点和判胜使用本赛季规则，每队至多一套空中系统。详见[两季对照](/guide/seasons)。

[机器人源模型](https://github.com/RM-Arena/Arena-1/blob/main/models/robots/README.md)在构建时由 `tools/robot-compiler/` 解析。每个型号使用一份 MJCF 或 URDF 和相邻的 `rmuc.toml`。编译器生成机构、质量和限位数据，Rust 运行时读取经过校验的硬件配置。305 和 2772 共用串联腿动力学，工程与重型共用机械臂动力学。

观战端按快照中的关节角和位姿驱动 GLB。上传外观不会改变刚体、碰撞体或装甲命中面。调整物理机型的流程见[规则和模型生成](/guide/development#generators)。

## 桌面进程与存储 {#desktop}

`desktop/backend.cjs` 启动 Python 后端。`rmuc_arena/desktop.py` 绑定本机空闲端口，Electron 核对实例标识和健康状态后加载 `frontend/dist/`。退出窗口时，父进程通过标准输入请求关闭。父进程断开也会触发后端收尾。

- 桌面默认以可信本地模式运行代码策略，可在菜单切换到 Docker。隔离后端不可用时会报错。内置模型控制和自定义程序需要可信本地模式。
- Python 通过读取线程和队列接收引擎输出，兼容 Windows 子进程管道。工作区登记文件使用 POSIX 文件锁或 Windows 字节范围锁进行并发保护。
- `server.py` 接收开赛、暂停和接管请求。WebSocket 先推送场地等静态信息，之后更新动态快照。客户端处理较慢时会跳到最新发布帧。
- `store.py` 在用户数据目录维护 SQLite 比赛与积分记录。回放、日志、训练任务和策略缓存各自存放。位置见[用户数据目录](/guide/getting-started#data)。

### 复盘一次决策

录制时，`FrameLog` 把帧写入临时文件。v4 回放把静态配置、动态帧、逐 tick 动作、诊断和结果分开保存。模型对局还会在 `metadata.commanders` 记录决策事件，实时界面只接收近期记录。

[验证回放](/guide/replays#verify)时，`replays.py` 检查引擎指纹，使用记录的初始条件和动作逐帧复算并比较最终摘要，无需再启动策略或调用模型。重新跑一场实时对战时，推理延迟和调度可能改变动作生效时间。跨平台验证应比较相同的[输入轨迹](/guide/development#physics)。

## 在线房间 {#online}

在线房间只提供 2027 对战。两种部署共用大厅和驾驶界面，运行仿真的位置不同，房间码也各自独立。

| 部署 | 房间服务 | 仿真与策略 |
| --- | --- | --- |
| [云端大厅](https://arena-1-match.sergiudm.chatgpt.site/) | `deploy/edge/` 下的服务收集席位输入，按 50 ms 时间步排序，供各客户端同步 | 每个浏览器在工作线程中运行相同版本的 Rust/WebAssembly 引擎与内置 Python 策略 |
| 自建 `rmuc-arena online` | `online_server.py`、`online.py` 管理连接、房间和席位 | 服务端用 `online_battle.py` 推进比赛，向浏览器推送对局数据 |

云端房间重连时补齐已发生的输入。浏览器有完整仿真能力，适合熟人约战。联机录像由各浏览器本地生成。房间只允许内置整队策略和单机卡，不接收任意策略上传、训练任务或本机模型配置。详见[联机部署说明](https://github.com/RM-Arena/Arena-1/blob/main/docs/ONLINE.md)。

## 目录速查

| 要改什么 | 从哪里开始 |
| --- | --- |
| 本机服务、策略、训练、回放 | `rmuc_arena/` |
| 规则、裁判和物理 | `simulation/`、`config/`、`scripts/` 中的生成器 |
| 机型源文件与编译 | `models/robots/`、`tools/robot-compiler/` |
| 界面与桌面启动器 | `frontend/`、`desktop/` |
| 三维模型、音频与字体来源 | [`assets/`](https://github.com/RM-Arena/Arena-1/tree/main/assets)、[第三方声明](https://github.com/RM-Arena/Arena-1/blob/main/THIRD_PARTY_NOTICES.md) |
| 在线部署 | `deploy/edge/`、`deploy/online/` |
| 随包示例、容器、测试与复测数据 | `examples/`、`sandbox/`、`tests/`、`benchmarks/` |
| 参赛手册、规则说明与使用文档 | `docs/`、`site/` |
