# 自定义作战接口

如果你只想让现成模型带队，直接看 [LLM 指挥官](./commanders)。当你需要自己的规划器、神经网络、记忆模块，或想用另一个语言写控制器时，可以把它们放进一个持续运行的程序，也就是 Agent Harness。

Arena 管理时钟、视野、控制权、队内通信和裁判。你的程序有两条独立的数据流，一条接收观测，一条发送动作。一次观测可以对应零次、一次或多次发送。**等待模型回复时，比赛仍在继续。**

| 手上已有的代码 | 从哪里接入 |
| --- | --- |
| 一份 `act(observation, state)` 策略 | 继续使用[代码策略接口](./strategies)，也可以直接作为 Harness 的对手 |
| Python 异步函数或模型客户端 | [创建 CombatSession 会话](#python) |
| 独立的可执行程序 | [实现 JSONL 协议 v1](#wire) |
| 需要自己决定何时推进仿真的训练程序 | [使用 ArenaEnv 和并行环境](./cli#env) |

## 无需密钥的第一场对局 {#quick-start}

在[准备好源码环境](./development)的仓库根目录运行。红方示例用本地规则模拟一次耗时半秒的战术规划。等待期间，驾驶任务继续读取新观测，控制两台步兵和哨兵。蓝方使用内置 Neon。

```sh
uv run --locked python -m rmuc_arena combat --trusted-local --duration 10 \
  --red-harness '["python", "scripts/combat_demo.py"]' \
  --blue examples/2027/gemini4_neon --output replays/combat-demo.json

uv run --locked python -m rmuc_arena replay verify replays/combat-demo.json
```

先看结果里的 `policy_errors` 和 `combat.teams.red.applied`。正常情况下前者为 0，后者大于 0。验证 10 秒完整对局时应看到 `verified_ticks` 为 200。再次运行请更换输出文件名，省略 `--output` 则不保存回放。

打开 [scripts/combat_demo.py](https://github.com/RM-Arena/Arena-1/blob/main/scripts/combat_demo.py)，可以先替换 `plan()`。接收任务 `receive()` 持续更新战况，`commander()` 在后台重算目标，`pilot()` 把目标和当前观测转为机器人动作。换成自己的模型时，保留这三个任务间的分工即可。

::: warning 运行边界
`combat` 要求 `--trusted-local`。同场所有程序都以本机权限运行，外部进程也会继承启动环境。只运行可信程序，不要在策略名、错误文本和日志里写密钥。普通代码策略仍可按[开发指南](./development)在 Docker 中隔离运行。
:::

## Python 接入 {#python}

把下面的代码保存到仓库根目录的 `push.py`，执行 `uv run --locked python push.py`。接收任务只保存最新观测，发送任务每 50 ms 有一次发送机会。没有新观测时，示例不会重复发送同一个动作。

```python
import asyncio

from rmuc_arena.combat import CombatSession, Harness
from rmuc_arena.runner import Battle


async def run(session: CombatSession):
    latest = None
    finished = asyncio.Event()

    async def receive():
        nonlocal latest
        async for obs in session.observations():
            latest = obs
        finished.set()

    async def drive():
        previous = -1
        while not finished.is_set():
            obs = latest
            if obs is not None and obs["tick"] > previous:
                previous = obs["tick"]
                dx = 0.5 if session.team == "red" else -0.5
                actions = {
                    slot: {"move": [dx, 0], "fire": False}
                    for slot in obs["controlled_ids"] if slot in ("3", "4")
                }
                await session.send(actions, seq=previous, based_on_tick=previous)
            await asyncio.sleep(0.05)

    await asyncio.gather(receive(), drive())


with Battle(Harness(run, name="Push"), "examples/2027/gemini4_neon",
            sandbox="trusted-local", duration=5) as battle:
    result = battle.run()
    print(result["winner"], battle.metadata["combat"]["teams"]["red"])
```

`Battle` 的两个位置分别是红方和蓝方。每一方都可以是已提交策略的目录或 `Harness`。两边都用 Harness 时，默认使用 2027，传 `map_name="rmuc2026"` 可切换到 2026。自定义接口用于标准对战，不支持自由卡组或联机房间。五种[内置模型模式](./commanders#modes)只支持 2027。

### 整队与单机

- `Harness(run)` 每队启动一个会话。全队可共享记忆，可以在同一批动作里调整多个机位。
- `Harness(run, mode="distributed")` 为每个机位单独调用一次 `run`。各自只能给被分配的机位发令，敌情按本机视野过滤。把每局、每机的状态放在 `run` 内。Python 回调共用进程地址空间，独立事件循环不提供安全隔离。
- 依赖特定硬件时，可用 `Harness(run, team_lineup=...)` 绑定该队的完整型号表。键为机位字符串，值为型号整数。
- 已有异步应用可以用 `await asyncio.to_thread(battle.run)` 避免阻塞自身事件循环。通过 `from rmuc_arena.combat_stdio import stdio_harness` 导入适配器，还可以把 `stdio_harness(["python", "scripts/combat_demo.py"])` 直接传给 `Battle`。

### 会话生命周期

`session.team`、`controlled_ids`、`season`、`seed`、`dt` 和 `policy_interval` 给出开局参数。用一个协程消费 `session.observations()`，再把最新状态交给其他任务。一次发送的返回值有三种情况。

| 结果 | 含义 | 下一步 |
| --- | --- | --- |
| `True` | 已进入待采样区，还可能被更新的包替换 | 查看统计或回放，确认最终执行情况 |
| `False` | 动作过期、序号倒退、观测太旧或会话已关闭 | 用新观测重新计算，避免原样重发 |
| `ValueError` | 越权、引用未收到的观测、字段或数据格式不合法 | 检查机位、消息与动作内容 |

观测流结束时，取消后台推理并退出。回调提前返回、未处理异常或外部程序提前退出会触发 `policy_error`，结束本地测试对局。阻塞调用若无法协作取消，建议放到独立进程。

## 外部进程协议 v1 {#wire}

`--red-harness` 和 `--blue-harness` 各接收一个 JSON 参数数组。Arena 直接启动指定程序。参数中的相对路径以启动命令时的工作目录为准。加 `--red-harness-mode distributed` 或 `--blue-harness-mode distributed` 可改为每个机位一个进程。

标准输入和标准输出均为 UTF-8 JSONL，每行一个完整对象。每次写完立即刷新缓冲区，日志只写到标准错误。**控制器要能在继续读输入的同时写输出。** 标准输入关闭表示本局结束，请及时退出。

### 读取开局参数

进程启动后，Arena 发来一条 `start`。这个例子是 2027 红方整队。

```json
{"type":"start","protocol":1,"team":"red","controlled_ids":["1","3","4","6","7"],"season":"2027","seed":42,"dt":0.05,"policy_interval":2}
```

`protocol` 指外部进程的封装版本。下面观测里的 `api_version` 指 SDK 数据版本，两者独立演进。

### 持续接收观测

每一帧都包含完整的 [SDK v3 观测](https://github.com/RM-Arena/Arena-1/blob/main/rmuc_arena/sdk.py)，包括地图、己方状态、可见敌人和收件箱。以下只列定位本轮请求所需的字段。

```json
{"type":"observation","observation":{"api_version":3,"tick":12,"team":"red","controlled_ids":["1","3","4","6","7"]}}
```

### 发送完整动作快照

下面的包让 3 号沿世界坐标 X 正向移动、4 号刹车。

```json
{"type":"actions","seq":8,"based_on_tick":12,"valid_until_tick":16,"actions":{"3":{"move":[0.5,0]},"4":{"brake":true}}}
```

| 字段 | 约定 |
| --- | --- |
| `seq` | 会话内严格递增的非负整数，可跳号。多个发送任务共用同一序列 |
| `based_on_tick` | 实际收到的观测帧号。允许多次引用同一帧，不可回退到比已接收动作更旧的观测 |
| `valid_until_tick` | 可省略，默认 `based_on_tick + 4`。这是允许首次采纳的最后一帧，含该帧 |
| `actions` | 当前会话所有机位的完整动作快照。键必须属于 `controlled_ids`，只接受 [动作协议](https://github.com/RM-Arena/Arena-1/blob/main/rmuc_arena/action_protocol.py) 中的字段 |

三个数字字段都用整数，取值范围为 0 至 2⁶³−1。外部程序写出的动作行最多 32 KiB，读入的观测行可能更长。整队动作合计最多 16 KiB，单机动作最多 1 KiB。每台机器人每轮最多发 4 条消息，单条数据最多 512 字节。2027 还会根据基地损失下调带宽，超出当时限制的消息会被丢弃。

**后一个包会整体替换前一个包。** 假设 `seq=8` 同时给 3、4 号发令，在采样前又收到只包含 4 号的 `seq=9`，这一轮就只有 4 号的新命令。若两个机位需要同时行动，请在发送端先合并。`{}` 是主动清空，和没有新包时的短暂续行不同。

## 从仿真时间看延迟 {#timing}

竞技场对外每 50 ms 推进一个 tick，每 2 个 tick 发布一次观测并采样动作。含 Harness 的 `Battle.run()` 按 1 倍速运行。手动调用 `Battle.step()` 时由外部程序安排节拍，结束后调用 `finish_diagnostics()`。

例如，控制器收到第 12 帧观测时，比赛已经过了 0.6 仿真秒。若动作包使用默认有效期，最迟可以在第 16 帧被采纳。

| 动作到达时刻 | 处理 |
| --- | --- |
| 第 12 帧采样前 | 可以当轮执行 |
| 第 12 帧采样后、第 14 帧采样前 | 最早第 14 帧执行 |
| 第 14 帧采样后、第 16 帧采样前 | 仍可在第 16 帧执行，前提是没有更新的包覆盖它 |
| 第 16 帧采样后 | 已错过有效期，丢弃 |

每个方向只保留最新一份待处理数据。慢读者可能跳过中间观测，短暂出现的队内消息应尽快保存。建议让较慢的规划器更新目标，再由控制器根据最新观测生成动作。不能把旧动作的帧号改新来延长有效期。

缺包时，移动和瞄准等连续控制会短暂保持，随后地面机器人刹车。开火、购买、复活和消息不会因缺包跨决策轮重复执行。人工接管优先于程序。内置模型的[战术有效期和实时动作保持时间](./commanders#budget)由其内部控制器另行管理。

## 读懂统计和回放 {#journal}

控制器端口、模型请求和引擎动作是三个不同层级。它们的计数无法直接互换。

| 位置 | 字段 | 能回答的问题 |
| --- | --- | --- |
| 结果 `combat.teams.red` 或回放 `metadata.combat.teams.red` | `observations`、`delivered` | 竞技场发布了多少观测，控制器取走了多少 |
| 同一位置 | `accepted`、`replaced`、`stale`、`applied` | 提交的动作包中有多少获接收、被覆盖、过期或被采样 |
| 回放 `metadata.commanders.red` | `calls`、`failed`、`applied`、`events` | 模型发起了几次请求，实际采纳了几次战术或机位动作 |
| 桌面回放 `metadata.commanders.red.learning`（可选） | `calls`、`applied`、`review_calls`、`lessons`、`post_match` | 练习调用数、动作数、复盘请求数、开局携带的经验和赛后建议 |
| 回放 `metadata.commanders.red.strategy.events` | `applied` 事件中的 `revision` | 哪一版全局战略在何时生效 |
| 回放顶层 `actions` | 每个 tick 的红蓝方动作和通信记录 | 人工接管覆盖了哪些指令，最终送给引擎的动作是什么 |

蓝方对应字段为 `blue`。命令行模型汇总在结果的 `commanders` 中，完整事件随回放保存。用 `basis_tick` 找到决策使用的观测，`tick` 找到它的生效或失效时刻。双层和混合模式用 `strategy_revision` 关联全局战略。空版本表示当时独立研判。

桌面端的[赛前练习与跨局记忆](./commanders#practice)由内置控制器管理。练习使用独立的仿真，正式比赛的动作序列从本局第 0 帧开始。分析服务用量时，除了正式局的 `calls` 和全局层的 `strategy.calls`，还要算上 `learning.calls` 和 `learning.review_calls`。自定义 Harness 的 JSONL v1 协议保持不变。

`tasks` 记录任务变化，`pilots` 记录人工接管和交还。实时模型每次可以输出多个机位的动作，`completed.first_ms` 统计请求到首条合法指令的耗时，`completed.latency_ms` 统计整轮耗时，`rejected` 记录被拒绝行的错误码。模型已经发出操作，不代表引擎判定命中。

```sh
uv run --locked python -m rmuc_arena replay verify replays/combat-demo.json
```

实时推理的延迟会改变采样结果。验证回放时，使用匹配的引擎和规则逐帧执行已记录的动作，无需重跑模型。交换回放请保留原始 JSON 文件，避免解析后重新序列化改变数值表示。

## 内置控制器的实现 {#adapters}

<span id="commander"></span>
<span id="desktop"></span><span id="dual"></span><span id="commander-cli"></span>

[模型指挥指南](./commanders)介绍了五种模式。可以直接看[桌面设置](./commanders#desktop)、[双层指挥](./commanders#dual)和[命令行模型参数](./commanders#commander-cli)。

- [Astra Commander](https://github.com/RM-Arena/Arena-1/blob/main/rmuc_arena/commander.py) 的战术规划器接收一份战况字典，返回 `plan` 和 `orders`。调用 `astra_commander(planner)` 会得到可传给 `Battle` 的 Harness。
- **双层指挥**再传一个 `strategy_planner`。它只返回 `plan`、`objective`、`risk`。战术层在 `global_plan` 收到有效战略和版本号，再给 3、4、7 号分配任务。两层分别设置间隔和调用上限。
- [实时控制器](https://github.com/RM-Arena/Arena-1/blob/main/rmuc_arena/realtime.py) 通过 `realtime_commander(planner, mode=...)` 支持 `realtime`、`multi`、`hybrid`。它在本地把模型输出转换为 SDK 动作。混合模式还需提供全局规划器。

以下是双层指挥的构造示例。将 `agent` 传给 `Battle` 并开始比赛后才会调用服务。请先在运行环境设置 `OPENAI_API_KEY`。示例中的 `events.append` 只把日志保存在内存里。桌面端和命令行会自动写入 `metadata.commanders`，直接使用 Python 时需要自行保存这份日志。

```python
from rmuc_arena.commander import astra_commander
from rmuc_arena.commander_api import ChatPlanner, OPENAI_BASE_URL

events = []
agent = astra_commander(
    ChatPlanner("gpt-6-luna", base_url=OPENAI_BASE_URL),
    interval_s=2, max_calls=8,
    strategy_planner=ChatPlanner("gpt-6.2-sol", base_url=OPENAI_BASE_URL, strategic=True),
    strategy_interval_s=12, strategy_max_calls=2,
    on_event=events.append,
)
```

### 实时模型的紧凑指令 {#realtime}

自定义进程只需实现上面的 [JSONL 协议](#wire)。这里的逐行文本是 Arena 内置实时模型的输出格式，便于开发者检查动作解码。面向玩家的设置见[端到端实时](./commanders#realtime)。

```text
3 9 0 0 2 b push
6 170 36 16 push
7 0 0 -15 3 f hold
```

| 对象 | 一行的字段 | 示例含义 |
| --- | --- | --- |
| 地面机器人 | 机位、X 和 Y 平移分量、方位角、俯仰角、动作标记、信号 | 3 号向前移动并申请本地购弹，7 号刹车并请求射击 |
| 6 号机库 | `6 X Y Z 信号` 或 `6 dock 信号` | 让所有无人机飞向同一航点，或返航 |

平移分量是 −9 到 9 的整数。方位角为 −180° 至 180°，俯仰角为 −30° 至 55°。航点用分米表示，范围为 X 0–280、Y 0–150、Z 5–22。紧凑指令将己方基地置于左侧，解码器为蓝方转换坐标。SDK 的 `move` 则始终使用世界坐标。

动作标记包括开火 `f`、跳跃 `j`（仅 3、4、7 号）、购弹 `b`、复活 `r`、回血 `h`，重型还可取件 `p`、安装发射器 `i` 和请求 1 级装配 `a`。没有操作时用 `-`。多智能体可以通过 `push`、`hold`、`help`、`retreat` 发送队内信号。完整范围和权限检查见[解码器](https://github.com/RM-Arena/Arena-1/blob/main/rmuc_arena/realtime_codec.py)。精细的机械臂关节和逐架无人机轨迹可直接使用 SDK。

### 延迟来自哪里 {#latency}

参考 CMU 的 [FlashCUA](https://cmu-l3.github.io/blog/2026/flashcua/)，内置直控模式减少每条指令的字段，复用 HTTP 连接，允许相邻请求重叠，并在整轮生成结束前处理已经完整的行。图像模式发送压缩的俯视图，每个请求都能独立解读。实际响应仍受模型和网络影响。

一次桌面短局中，整队视觉模型的 6 次请求都返回了五台机器人的动作。首条合法指令耗时中位数为 **0.97 秒**，整轮完成为 **1.27 秒**。这两个数来自同一局 GPT-6 Luna 的回放，不包含后续的采样等待。它们可用来理解逐行执行能省下哪一段等待，不能用作服务延迟保证或不同模型的胜率排名。
