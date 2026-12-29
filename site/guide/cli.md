# 命令行与强化学习

在[准备好的源码环境](./development)中，从仓库根目录运行本页命令。`uv run --locked rmuc-arena` 与 `uv run --locked python -m rmuc_arena` 使用同一入口。已激活项目虚拟环境时，可直接运行 `rmuc-arena`。

| 目标 | 入口 | 时间由谁推进 |
| --- | --- | --- |
| 跑一局代码策略，保存回放 | [`match`](#match) | 仿真循环 |
| 换边、多种子或并行评测 | [`run`、`batch`](#batch) | 各局独立推进 |
| 在比赛中调用模型或自定义程序 | [`combat`](#combat) | 实时比赛时钟 |
| 用自己的训练器提供动作 | [`env`、`VectorArena`](#env) | 训练器调用 `step` |

这些命令不会更新桌面排行榜。当前源码提供 `combat` 和三支内置 2027 队伍。已发布的桌面版 v0.8.1 只内置 Astra Persistent，没有 `combat`。

```sh
uv run --locked rmuc-arena --help
uv run --locked rmuc-arena doctor
```

`doctor` 以 JSON 列出 Python、仿真引擎、Docker 可执行文件、MP4 编码器和赛季信息。若 `engine` 为空，先[编译仿真引擎](./development#generators)。

::: warning 先确定代码来源
`match`、`run`、`batch` 及训练环境中的已保存对手默认使用 [Docker 隔离](./getting-started#execution)。下文标有 `--trusted-local` 的示例会以本机权限执行代码，只用于你信任的策略和程序。
:::

## 跑一局并验证回放 {#match}

```sh
uv run --locked rmuc-arena match --trusted-local --duration 30 --seed 42 --output replays/match-30s.json
uv run --locked rmuc-arena replay info replays/match-30s.json
uv run --locked rmuc-arena replay verify replays/match-30s.json
```

默认赛季为 2027，红方 Gemini 4 Neon 对蓝方 Claude Opus 5.6 · 闪击。用 `--red gpt63_astra_persistent` 可更换红方。短局适合检查启动、观测和错误。比较后期表现时，请保留默认的 420 秒时长。

第一条命令打印本局结果，另存 `replays/match-30s.json` 和同名的 `replays/match-30s.run/` 任务目录。结果里先看 `reason` 和 `policy_errors`，再看 `winner`。最后一条命令在匹配的引擎上逐帧复算，成功后返回 `verified_ticks` 和 `digest`，详见[验证回放](./replays#verify)。

`match` 或 `headless` 单局默认写到 `replays/match.json`。要重跑，请换一个未使用的文件名或目录。`.json` 输出只允许一局且必须录制。用 `--no-replay` 时指定目录。

## 多种子和换边评测 {#batch}

下面让 Neon 和闪击各打三次红方、三次蓝方。示例中的反斜线用于 Bash 或 Zsh 续行。在 PowerShell 中可合并为一行，去掉续行符。

```sh
uv run --locked rmuc-arena batch --trusted-local \
  --red gemini4_neon --blue claude_opus56_blitz \
  --seeds 11 23 47 --swap-sides -j 2 --progress \
  --replays errors --output replays/paired
```

**换边后，A 仍是原红方 Neon。** `outcome` 按 A 的视角报告 `win`、`loss` 或 `draw`。`winner` 按该局实际颜色记录，查看时同时核对 `swapped`。

| 参数 | 用法与默认值 |
| --- | --- |
| `--games`、`--seed` | 从种子 42 起连续取值。`batch` 默认 4 个种子，其他命令默认 1 个 |
| `--seeds` | 直接列出有符号 32 位整数，与 `--games` 二选一 |
| `--swap-sides` | 同种子换边再打一局，展开后整批最多 10,000 局 |
| `-j`、`--workers` | 并发 1 到 128 局。`match` 默认 1，其余默认取 CPU 逻辑核数与 4 中的较小值 |
| `--timeout` | 每次代码策略决策的硬超时，默认 0.2 秒，可设 0.01 到 5 秒 |
| `--match-timeout` | 单局真实时间上限，含启动。默认不设，指定时须大于 0 且不超过 86,400 秒 |
| `--replays` | 目录输出默认 `none`。`all` 保存全部，`errors` 只保留能生成回放的异常局 |
| `--fail-fast` | 出现失败或策略错误后停止分配新任务 |
| `--progress` | 将进度提示写到标准错误，标准输出仍是 JSONL |

每个并发任务都要运行仿真与策略进程。单局正常、并行时频繁超时，先减小 `--workers`，再检查策略本身。

### 怎样读结果

| 文件 | 用途 |
| --- | --- |
| `run.json` | 查看任务清单、策略来源与版本、规则、引擎、SDK 和运行参数指纹 |
| `results.jsonl` | 按完成顺序逐局追加。用 `index` 还原调度顺序，用 `job_id` 对应录制文件 |
| `summary.json` | 先核对 `games`、`valid_games`、`failed` 和 `policy_errors`，再比较 `strategy_a_wins`、`strategy_b_wins` 和 `draws` |
| `replays/000000.json` | 若启用录制，按六位任务编号保存 |

只有 `status="ok"` 且没有策略错误的对局才计入汇总胜负。`run` 和 `batch` 在逐局结果后还会打印汇总。失败、超时或任务未完成时，命令会返回非零退出码。

### 中断后继续

```sh
uv run --locked rmuc-arena run --games 32 --seed 100 -j 4 --trusted-local --output replays/eval-001
```

按 Ctrl+C 中断后保留结果目录。续跑时可以降低并发数。

```sh
uv run --locked rmuc-arena run --games 32 --seed 100 -j 2 --trusted-local --output replays/eval-001 --resume
```

`--resume` 跳过成功的任务，重试失败或未完成的任务。同一编号可能留下多行记录，汇总使用最后一条。若改变策略、种子、规则、引擎、SDK、录制选项或单局时限导致指纹不符，请用新目录。

### 混合任务清单 {#jobs}

将下面的数组保存为 `jobs.json`。第一项打两个方向，第二项只打一局，合计 3 局。

```json
[
  {"seed": 11, "duration": 30, "swap_sides": true},
  {"seed": 12, "duration": 30, "red": "gpt63_astra_persistent"}
]
```

```sh
uv run --locked rmuc-arena run --jobs jobs.json -j 2 --trusted-local --output replays/mixed
```

各项可覆盖策略、赛季、地图、时长、阵容、战场设置、卡组、`timeout` 和 `trusted_local`。使用外部清单前务必检查代码来源和执行权限。清单里的相对文件路径按清单所在目录解析。`--jobs` 不能与 `--games` 或 `--seeds` 合用。

## 阵容、战场参数和卡组 {#settings}

```sh
uv run --locked rmuc-arena models --season 2027 --role infantry
uv run --locked rmuc-arena models --season 2027 --model 305
uv run --locked rmuc-arena settings --season 2027 --schema
uv run --locked rmuc-arena settings --season 2027 --output battle.json
```

按 `--schema` 的范围修改 `battle.json`，或使用[战场设置](./settings#params)导出的参数。`--settings` 接受 JSON 对象或文件路径。

```sh
uv run --locked rmuc-arena run --games 4 -j 2 --settings battle.json --trusted-local --output replays/custom
```

标准对局中，策略注册的阵容优先。`--lineup` 只为没有声明阵容的一方提供位置到型号的映射。省略地图时按所选策略推断赛季。显式指定 `--season` 和 `--map` 时，两者及双方策略必须匹配。

自由对战需要两份 `adaptive` 卡组，可以重复型号，双方数量可以不同。先[同步策略库](#strategies)，确认下面的键可用。以下示例保留 Docker 默认隔离。

```sh
uv run --locked rmuc-arena strategies list --mode adaptive --season 2027
uv run --locked rmuc-arena run --mode deck --season 2027 --duration 30 \
  --red-deck '["claude_opus55_xhigh_2027_adaptive_2731","claude_opus55_xhigh_2027_adaptive_2771"]' \
  --blue-deck '["claude_opus55_xhigh_2027_adaptive_2732"]' \
  --output replays/free-eval
```

`--mode deck` 不能同时指定 `--lineup`。默认每张卡独立决策。用 `--red-control team --red-team-strategy 策略键` 可改由整队程序控制红方，蓝方使用对应的 `--blue-` 参数。整队程序要能处理卡组实际分配的编号。

## 查找与校验策略 {#strategies}

```sh
uv run --locked rmuc-arena strategies list --source bundled --season 2027
uv run --locked rmuc-arena strategies list --mode team --search astra
uv run --locked rmuc-arena strategies show gpt63_astra_persistent
uv run --locked rmuc-arena validate gpt63_astra_persistent
```

可以传提交目录或策略键。同名时用 `bundled:`、`remote:`、`local:` 限定来源。`validate` 检查清单和源码校验值，运行行为还需通过对局验证。

上述命令和批量评测只读取本机文件。要下载在线队伍、单机卡或 2026 默认策略，显式运行同步命令。若用 `sync --cache 目录` 下载到别处，运行时传具体提交目录。

```sh
uv run --locked rmuc-arena strategies sync
uv run --locked rmuc-arena strategies list --source remote --season 2026
```

计时开发、单机组队和提交见[开发第一份策略](./strategies#cli)。

## 比赛中接入模型或自定义程序 {#combat}

`combat` 一次运行一局，要求显式选择 `--trusted-local`。代码策略的批量评测参数如 `--games` 和 `--resume` 不适用于它。

```sh
uv run --locked rmuc-arena combat --help
```

- [本机示例](./combat#quick-start)使用脚本模拟慢速规划器，无需模型服务。
- 自定义程序可以接入 [Python 接口](./combat#python)或[外部进程协议](./combat#wire)。动作如何过期见[采样时序](./combat#timing)。
- 单层指挥、双层指挥、端到端实时、多智能体和混合控制见[模型命令行配置](./commanders#commander-cli)。远程推理可能产生费用，先确定调用上限。

## 强化学习环境 {#env}

外部训练器每次提交一批动作，等环境返回结果后再决定下一步。推理期间仿真不会自行推进。默认由训练器控制双方，也可指定已保存的对手。先运行不更新模型权重的采样示例。

```sh
uv run --locked python examples/rl_rollout.py --envs 4 --steps 200 --duration 10
uv run --locked python examples/rl_rollout.py --envs 4 --steps 200 --opponent gpt63_astra_persistent --trusted-local
```

### Python

单局使用 `rmuc_arena.env.ArenaEnv`，多个环境使用 `VectorArena`。把下面的代码存成 `rollout.py`，用 `uv run --locked python rollout.py` 执行。多进程使用 `spawn`，需保留主入口保护。

```python
from rmuc_arena.vector_env import VectorArena


if __name__ == "__main__":
    with VectorArena(2, season="2027", duration=5, compact=True) as envs:
        states = envs.reset(seeds=[11, 12])
        for step in range(100):
            batch = [{side: {} for side in s["info"]["external_teams"]} for s in states]
            states = envs.step(batch)
            done = [i for i, s in enumerate(states) if s["terminated"] or s["truncated"]]
            if done:
                for i in done:
                    print(i, states[i]["info"]["winner"], states[i]["rewards"])
                fresh = envs.reset(seeds=[1000 + 2 * step + i for i in done], env_ids=done)
                for i, state in zip(done, fresh):
                    states[i] = state
```

把 `batch` 中的空动作替换为学习器输出。单个环境的动作按队伍和位置组织，例如 `{"red":{"3":{"move":[1,0]}}}`。只给 `info.external_teams` 中的队伍下令。训练器可以拿到双方观测，实际提供给策略时要分别限制在各自视野内。

| 返回字段 | 训练器怎么用 |
| --- | --- |
| `observations.red`、`observations.blue` | 读取各方 SDK 观测和消息。`compact=True` 时缓存 `reset` 返回的场地、规则与仿真假设 |
| `rewards` | 零和奖励。正常结束时胜方 +1、负方 −1、平局 0。`reward="score"` 额外计入双方攻击伤害增量之差乘 `score_scale`，默认系数 0.001 |
| `terminated`、`truncated` | 前者含正常到时，后者表示提前截断。环境不会自动重置，先处理终局观测 |
| `info` | 含种子、回合、tick、事件、胜负、进程和错误计数。`full_state=True` 增加完整状态，仅供中心化训练或调试 |

`reset` 复用存活的 Rust 进程，清空策略状态。要练习特定起点，可以对单个环境局部重置，以下语句放在上面的 `with` 块中。

```python
states[0] = envs.reset(
    seeds=[13], env_ids=[0],
    scenarios=[{"robots": {"red-3": {"x": 4.7, "y": 5.1, "heading": 0, "ammo": 200}}}],
)[0]
```

位置须在场内，还可以指定 `aim` 和 `pitch`。角度用弧度，弹量为 0 到 5000 的整数。录制时会保存初始条件。训练框架和张量编码由调用者选择，分层 PPO 示例见 [Arena-RL](https://github.com/RM-Arena/Arena-RL)。

### JSONL 协议 {#jsonl}

其他语言可以启动常驻进程，通过标准输入输出逐行通信。

```sh
uv run --locked rmuc-arena env --num-envs 2 --season 2027 --compact --record
```

启动成功后收到 `type="ready"` 和 `protocol="arena-env-v1"`。依次发送以下五行，每发一行读一次响应。单行请求上限为 16 MiB。

```jsonl
{"id":"a","op":"reset","seeds":[11,12]}
{"id":"b","op":"step","actions":[{"red":{},"blue":{}},{"red":{},"blue":{}}]}
{"id":"c","op":"save_replay","env_ids":[0],"paths":["replays/env-0.json"]}
{"id":"d","op":"reset","env_ids":[1],"seeds":[13]}
{"id":"e","op":"close"}
```

响应带 `id`、`type` 和 `ok`。批量操作的 `results` 按 `env_ids` 顺序排列，每项含 `env_id`、`ok` 以及 `result` 或 `error`。一个环境报错时，其他环境可能已前进一步。先检查每项结果，再决定重试范围。Python 接口的 `VectorEnvError.responses` 保留这批响应。

| 参数 | 作用 |
| --- | --- |
| `--num-envs`、`-n` | 环境数 1 到 128，默认 1 |
| `--action-repeat` | 学习侧动作保持的仿真 tick 数，取 2 到 200 的偶数，默认 2 即 0.1 秒。代码对手仍每 2 tick 决策 |
| `--opponent`、`--team` | 指定已保存的对手和学习侧，默认学习侧为红方。标准对局阵容需与对手一致 |
| `--reward score`、`--score-scale` | 开启过程奖励并设置系数。默认 `terminal` 只给终局奖励 |
| `--max-steps` | 按学习侧决策次数截断。截断不给胜负奖励 |
| `--lineups` | 自由阵容，如 `{"red":[{"slot":1,"model":2731}],"blue":[{"slot":1,"model":2771}]}`。与 `--lineup` 互斥，已保存的对手须为 `team` |
| `--compact`、`--full-state` | 分别减少静态数据重传和额外返回 `info.state` |
| `--record` | 允许显式调用 `save_replay`。请在下一次重置前保存 |
| `--rpc-timeout` | 环境启动和批量请求的真实时间上限，默认 60 秒。学习器在两次请求间的推理不计入该时限 |

发送 `close`、关闭标准输入或按 Ctrl+C 可以退出并回收环境。代码对手仍受 `--timeout` 限制。

## 自建在线大厅

`uv run --locked rmuc-arena online` 默认在 `127.0.0.1:8766` 启动独立房间服务，`--max-games` 默认 4。调整 `--host`、`--port` 或并发局数前，先看[在线对战部署说明](./online)。
