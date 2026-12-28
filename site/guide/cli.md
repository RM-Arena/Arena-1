# 命令行与强化学习

`rmuc-arena` 可以不开界面跑比赛、批量评测策略，也能作为持续运行的训练环境。它不依赖浏览器和桌面应用，也不影响本机的 Elo。

安装项目后直接用 `rmuc-arena`。从源码运行时，把它换成 `uv run --locked python -m rmuc_arena`。

```sh
rmuc-arena --help
rmuc-arena doctor     # 以 JSON 报告运行路径和可用后端
```

::: warning 对局命令默认使用 Docker
不加参数时，策略在 Docker 里隔离运行，要先[构建镜像](./getting-started#execution)。只跑内置策略或你信任的代码时，加 `--trusted-local`。更新源码后，记得重新构建镜像。
:::

## 跑一局 {#match}

```sh
rmuc-arena match --trusted-local --duration 30
```

默认是 2027 赛季，红方 [Gemini 4 Neon](https://github.com/RM-Arena/Arena-1/tree/main/examples/2027/gemini4_neon) 对蓝方[闪击](https://github.com/RM-Arena/Arena-1/tree/main/examples/2027/claude_opus56_blitz)（第三支内置策略为 [Astra Persistent](https://github.com/RM-Arena/Arena-1/tree/main/examples/2027/gpt63_astra_persistent)）。结果以 JSON 打印，回放写到 `replays/match.json`。文件已存在时会拒绝覆盖，用 `--output` 换个名字。

30 秒只够检查能不能跑起来，评价胜负要用完整的 420 秒。

## 批量跑比赛 {#batch}

```sh
# 32 个连续种子，最多 4 局同时运行
rmuc-arena run --games 32 --seed 100 --workers 4 --trusted-local --output replays/eval-001

# 指定种子并换边，把蓝方换成你的策略
rmuc-arena batch --red gemini4_neon --blue claude_opus56_blitz \
  --seeds 11 23 47 --swap-sides --workers 4 --trusted-local \
  --output replays/eval-002 --progress

# 接着上次没跑完的继续
rmuc-arena run --games 32 --seed 100 --workers 2 --trusted-local \
  --output replays/eval-001 --resume
```

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `--games` | `batch` 是 4，其余是 1 | 连续种子的个数，和 `--seeds` 二选一 |
| `--seed` | 42 | `--games` 的起始种子 |
| `--workers` / `-j` | `match` 是 1，其余最多 4 | 同时运行的局数，上限 128 |
| `--swap-sides` | 关 | 每个种子红蓝互换再打一局，总局数翻倍 |
| `--timeout` | 0.2 | 每次决策的秒数上限，可设 0.01 到 5 |
| `--match-timeout` | | 单局的真实时间上限，包含策略启动 |
| `--replays` | `none` | `all` 全部保存，`errors` 只留异常比赛 |
| `--fail-fast` | 关 | 出现失败或策略错误后不再安排新比赛 |

每局有自己的 Python、Rust 仿真和策略进程。同时跑太多会争抢 CPU，造成策略超时。出现超时就减小 `--workers`，不要直接照着逻辑核数填。

续跑时会核对策略版本、引擎、规则、SDK、种子和配置。改了 `--replays`、`--match-timeout`，或者升级过客户端，都要换一个新目录。按 Ctrl+C 会停止正在运行的比赛，已写入的结果会保留。

### 输出文件

| 文件 | 内容 |
| --- | --- |
| `run.json` | 任务清单、策略版本、引擎 / 规则 / SDK 指纹和配置 |
| `results.jsonl` | 每局一行，按完成顺序写入，`index` 和 `job_id` 保留原顺序 |
| `summary.json` | 有效比赛的胜负、错误数、完成数、耗时和并发数 |
| `replays/000000.json` | 开启录制时才有 |

每局结果含 `seed`、`swapped`、`status`、`outcome`、最终状态摘要和 digest。`outcome` 始终相对策略 A，也就是换边前的红方。策略出错、失败或中断的比赛不计入胜负。

标准输出逐行打印每局结果。`run` 和 `batch` 最后还会多打一行汇总，进度信息只写到 stderr。

### 不同配置混在一起跑 {#jobs}

`--jobs` 接受一个 JSON 数组，每个元素是一局，可以覆盖策略、种子、时长、赛季、地图、阵容、参数、卡组和 `swap_sides`。文件里的相对路径以它所在的目录为准。

```json
[
  {"seed": 11, "season": "2027", "duration": 30, "swap_sides": true},
  {"seed": 12, "season": "2026", "duration": 30}
]
```

```sh
rmuc-arena strategies sync     # 2026 的默认策略要先下载
rmuc-arena run --jobs jobs.json -j 3 --trusted-local --output replays/mixed
```

## 阵容和战场参数 {#settings}

```sh
rmuc-arena models --season 2027 --role infantry       # 查看型号
rmuc-arena settings --season 2027 --output battle.json # 导出默认参数
rmuc-arena settings --season 2027 --schema             # 查看可调范围
rmuc-arena run --games 16 -j 4 --settings battle.json --trusted-local --output replays/custom
```

`--settings` 也能直接用[战场设置](./settings#params)页导出的文件。标准对局里，双方各用自己策略锁定的阵容，`--lineup` 只给没有声明阵容的一方使用。省略地图时按策略的赛季推断，2026 和 2027 不能混用。

自由对战使用单机策略组成的卡组：

```sh
rmuc-arena strategies list --mode adaptive --season 2027
rmuc-arena run --mode deck --season 2027 --games 8 -j 4 --trusted-local \
  --red-deck '["claude_opus55_xhigh_2027_adaptive_2731","claude_opus55_xhigh_2027_adaptive_2771"]' \
  --blue-deck '["claude_opus55_xhigh_2027_adaptive_2732"]' \
  --output replays/free-eval
```

某一方改用全队控制时，加 `--red-control team --red-team-strategy <key>`，蓝方同理。

## 策略管理 {#strategies}

```sh
rmuc-arena strategies sync                          # 下载并校验在线策略
rmuc-arena strategies list --season 2027 --mode team
rmuc-arena strategies list --search astra --source bundled
rmuc-arena strategies show gpt63_astra_persistent
rmuc-arena validate gpt63_astra_persistent
```

指定策略时可以用目录路径或策略 key。同名时加前缀区分来源：`bundled:<key>`、`remote:<key>`、`local:<key>`。`list` 和 `run` 只读默认缓存，不会自己联网。`sync --cache` 下载到别处的策略，要用目录路径引用。

创建和提交策略的命令见[开发第一份策略](./strategies#cli)。

## 强化学习环境 {#env}

`env` 让环境进程持续运行，每次 `reset` 复用同一个 Rust 进程。默认同时控制双方，适合自博弈，也可以给另一方指定一份已保存的策略。

### Python

```python
from rmuc_arena.vector_env import VectorArena

if __name__ == "__main__":     # multiprocessing 的 spawn 需要这一行
    with VectorArena(4, duration=30, compact=True) as envs:
        states = envs.reset(seeds=[100, 101, 102, 103])
        for _ in range(100):
            actions = [{"red": {}, "blue": {}} for _ in states]
            states = envs.step(actions)
            ended = [i for i, s in enumerate(states)
                     if s["terminated"] or s["truncated"]]
            if ended:
                resets = envs.reset(seeds=[1000 + i for i in ended], env_ids=ended)
                for i, reset in zip(ended, resets):
                    states[i] = reset
```

动作和策略 SDK 相同，例如 `{"red": {"3": {"move": [1, 0], "fire": true}}}`。未知字段和越权控制会被拒绝。

`--action-repeat` 默认是 2 个仿真 tick，也就是 0.1 秒。它可以取 2 到 200 之间的偶数，让学习侧隔更久决策一次，作为对手的策略仍然每 2 tick 决策。

每一步返回：

| 字段 | 内容 |
| --- | --- |
| `observations.red` / `.blue` | 和策略看到的一样，包含队内消息 |
| `rewards.red` / `.blue` | 零和奖励。正常结束时胜 +1、负 −1、平 0。`reward="score"` 再加上双方伤害增量差乘 `score_scale`（默认 0.001） |
| `terminated` | 比赛按规则结束，包括时间到 |
| `truncated` | 被 `max_steps` 提前截断，不发胜负奖励 |
| `info` | 种子、局数、tick、事件、胜负、策略错误数和进程信息 |

环境不会自动 reset，终局观测会保留，只重置其中几个不影响其他环境。`compact=True` 只在 reset 时发送静态场地和规则数据。`full_state=True` 额外返回完整状态，只该用于中心化训练，不能当作策略的实战观测。

单个环境用 `ArenaEnv`。两者都不规定张量形状和训练框架，编码方式由你决定。分层 PPO 等训练代码在独立的 [Arena-RL](https://github.com/RM-Arena/Arena-RL) 仓库。

**自定义起点。** reset 时可以指定初始位置、朝向和弹量，做课程学习：

```python
states = envs.reset(
    [11], env_ids=[0],
    scenarios=[{"robots": {"red-3": {"x": 4.7, "y": 5.1, "heading": 0, "ammo": 200}}}],
)
```

还可以设置 `aim` 和 `pitch`，`ammo` 最多 5000。位置不能超出场地。初始条件会写进回放，验证时从同一起点开始。

学习侧的推理不受 200 毫秒限制，作为对手的策略仍然受限。跑一个完整示例：

```sh
uv run --locked python examples/rl_rollout.py --envs 4 --steps 200 --duration 10
uv run --locked python examples/rl_rollout.py --envs 4 --steps 200 \
  --opponent gpt63_astra_persistent --trusted-local
```

### JSONL 协议 {#jsonl}

其他语言可以直接用标准输入输出通信：

```sh
rmuc-arena env --num-envs 2 --season 2027 --compact
rmuc-arena env --num-envs 4 --opponent gpt63_astra_persistent --trusted-local
```

启动后先输出 `{"type":"ready","protocol":"arena-env-v1",...}`，之后一行请求对应一行响应，单行上限 16 MiB：

```json
{"id":"reset-1","op":"reset","seeds":[11,12]}
{"id":"step-1","op":"step","actions":[{"red":{},"blue":{}},{"red":{},"blue":{}}]}
{"id":"reset-one","op":"reset","env_ids":[1],"seeds":[13]}
{"id":"close","op":"close"}
```

响应带有原来的 `id`、`ok`、`type`，以及按 `env_ids` 顺序排列的 `results`，每个环境各有 `ok`、`result` 或 `error`。一个环境的非法动作不会停掉其他环境，但这不是事务：部分报错时，其余环境可能已经前进了一步，要分别检查。Python 接口这时会抛出 `VectorEnvError`，完整响应在 `.responses` 里。

- `--record` 开启后，可以发送 `{"op":"save_replay","env_ids":[0],"paths":["replays/episode.json"]}` 保存回放。
- `--rpc-timeout` 默认 60 秒，用来发现卡死的环境，和模型推理时间无关。
- `--lineups` 设置双方的自由阵容，格式是 `{"red":[{"slot":1,"model":2731}],"blue":[{"slot":1,"model":2771}]}`，不能和 `--lineup` 同时使用。

EOF、`close` 或 Ctrl+C 都会回收环境和它的子进程。

## 在线大厅服务

`rmuc-arena online` 启动自建大厅，默认端口 8766，可以用 `--host`、`--port` 和 `--max-games` 调整，见[在线对战](./online#自建服务)。
