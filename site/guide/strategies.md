# 开发第一份策略

先做一个能在回放里验证的小任务。让 2027 的 3 号步兵留在出生区，等第一笔金币到账后购买 50 发弹药。换到蓝方再试一次，确认它仍然只买一次。

这条流程适合赛前由人或 Agent 反复改进的**代码策略**。开赛后执行的是已提交的 Python 程序。若想让模型在对局中持续参与决策，见[单层指挥与双层指挥](./commanders#dual)或[端到端实时、多智能体和混合控制](./commanders#realtime)。

![从创建任务到练习、提交、对战和复盘的流程](/media/strategy-workflow.svg)

## 1. 选择赛季和控制范围

本页用 v1.0.0 的 2027 全队任务演示。桌面版 v0.8.1 也能开发代码策略，但没有新版的参考策略开关和实时指挥入口。

| 开发方式 | 修改的文件 | 控制范围 |
| --- | --- | --- |
| 全队统筹 `team` | `strategy.py` | 全队共用一次决策和一份状态，使用任务锁定的阵容 |
| 单机专精 `robot` | `strategy.py` | 负责固定位置，提交后和其他位置组成 `squad` |
| 多机协同 `distributed` | 每个位置一份 `robot_编号.py` | 各机器人独立运行，靠队内消息配合 |
| 自由适配 `adaptive` | `strategy.py` | 绑定型号，每次部署只控制一台，适配重复型号和不同人数 |

2027 标准阵容的位置是 1、3、4、6、7，2026 还有 2 号工程机器人。自由对战按卡组顺序从 1 编号。写策略时用 `controlled_ids` 确定控制权，用 `model_slot` 识别硬件。

## 2. 创建计时任务

![训练页中的赛季、开发方式与任务设置](/media/current/training.jpg)

在「训练」页选择 2027 和「全队统筹」，确认阵容，填写任务名和开发时间。默认 90 分钟，可设 1 至 1440 分钟。选好参考策略权限后，点「创建任务，开始计时」。

**计时从创建成功时开始。** 阅读、编写、练习和提交都算在内，关闭窗口不会重置时钟。截止时，以最后一次成功提交的版本参赛。想先准备工作区、稍后再开始计时，可以用[命令行](#cli)。

### 参考策略权限 {#references}

- **不可见**是默认选项。工作区不附带已有策略。按任务约定，只依据工作区手册、场地、SDK 和自己的练习结果设计程序。
- **可见**会把准许阅读的策略复制到 `reference/`。可以研究、改写并用作练习对手。比赛进程无法引用这个目录，采用的逻辑要写进允许提交的入口文件。

v1.0.0 的 2027 全队、单机专精和多机协同任务提供三支内置整队策略。2026 任务及自由适配任务需要先[同步可用的策略](./library#updates)，自由适配还要匹配型号。参考资料不含其他人的本机提交。

权限随任务固定。「不可见」通过工作区内容和任务约定约束开发过程。同一台机器上的 Agent 仍可能访问其他目录，严格盲测需要另行隔离开发环境。

### 把工作区交给 Agent

把界面显示的 `AGENT_TASK.md` 路径和下面的目标一起交给 Agent。

> 先读任务文件和本赛季手册。跑一次模板自博弈，再让 3 号步兵等金币到账后买 50 发弹药，红蓝换边各验证一次。只修改允许的策略文件和战术卡，练习产物放在 practice/。在截止前提交，并给出版本号、练习编号和购买是否成功的证据。

| 文件 | 用途 |
| --- | --- |
| `AGENT_TASK.md`、`AGENT_GUIDE.md`、`AGENT_GUIDE.en.md` | 任务约定与中英文接口手册 |
| `arena.json`、`sdk.py`、全队任务的 `lineup.json` | 规则和场地、辅助函数、注册阵容 |
| `strategy.py` 或 `robot_*.py` | 允许修改的代码入口 |
| `SHOWCASE.md`、`showcase.json` | 阅读展示规范，提交前创建或填写战术卡 |
| `arena.py`、`agent.json` | 练习客户端和访问凭证，切勿公开令牌 |

其余文件受保护。日志、笔记和回放放进 `practice/`，不要在工作区根目录添加测试脚本或缓存。使用 `python -B` 可以避免生成字节码缓存。

## 3. 先跑一次模板

保持创建任务的本机服务运行，在**任务目录**打开终端。

```sh
python -B arena.py status
python -B arena.py test --opponent self --duration 30 --games 1 --seed 42
```

`status` 返回剩余秒数和提交记录。`test` 拍下当前代码快照，返回 `job_id` 和计划局数。把下面的 `JOB_ID` 换成实际编号。

```sh
python -B arena.py results JOB_ID
python -B arena.py replay JOB_ID --game 0
```

同一任务一次只能跑一批练习。状态为 `queued` 或 `running` 时稍后再查。等 `results` 中已有第 0 局，再把回放下载到 `practice/`。模板默认待命，先确认 `policy_errors` 为 0。

| `--opponent` | 对手 |
| --- | --- |
| `self` | 本次捕获的同一份代码 |
| `baseline` 或省略 | 本赛季的练习基线，通常要先同步策略库 |
| 已提交的版本号 | 这个任务以前成功提交的版本 |
| `reference/` 下的目录名 | 可见任务中指定的参考策略，保留其注册阵容 |

全队任务用 `self` 可以离线练习。单机专精会补齐队友，缺少基线时用待命程序。自由适配练习可能随机补充其他卡片，建议先同步该赛季的单机策略。

## 4. 写一个能验证的动作

在 2027 全队任务的 `strategy.py` 中试用下面的代码。它只演示购买行为，其余机器人待命。

```python
from sdk import action


def act(observation, state):
    commands = {slot: action() for slot in observation["controlled_ids"]}
    if "3" not in commands:
        return commands, state

    robot = next(r for r in observation["robots"] if r["slot"] == 3)
    coins = observation["teams"][observation["team"]]["resources"]
    if state is None and robot["alive"] and robot["ammo"] == 0 and coins >= 50:
        commands["3"] = action(brake=True, buy_ammo={"amount": 50, "remote": False})
        state = {"ordered_at": observation["tick"]}
    return commands, state
```

`act` 每次接收本轮观测和上一轮返回的私有状态。首次调用的 `state` 为 `None`，以后必须能序列化为 JSON。`controlled_ids` 中的动作键是字符串，机器人记录中的 `slot` 是整数。

`ordered_at` 记录发出订单的时间。要确认成交，还需看下一轮的 `ammo` 和剩余金币。这个例子只下单一次，若订单被拒，它不会重试。

### 用同一批种子检查改动

```sh
python -B arena.py test --opponent self --duration 30 --games 2 --seed 42 --swap-sides
```

这批练习用种子 42、43 各跑两个方向。查看每局 `candidate_team`、`diagnostics` 和回放，核对 3 号步兵是否只出现一次 `ammo_purchase`。用本页代码和 2027 默认阵容复测时，红蓝双方都在第 22 个 tick 买到 50 发弹药。若出现 `ammo_refused`，先看拒绝原因。

自博弈适合查行为。比较新旧强弱时，把 `self` 换成旧版本号，使用 420 秒完整对局。

### 下一步接入 SDK

| 目标 | 可用接口 |
| --- | --- |
| 导航到增益卡 | `zone_center(arena, zone_id)` 取点，`navigate(robot, point, arena)` 算方向，再传给 `action(move=...)`。地面移动使用世界坐标，各轴分量在 −1 到 1 之间 |
| 跟踪可见目标 | 从 `observation["enemies"]` 中选目标，结合 `nearest_enemy`、`aim_at` 和 `aim_pitch`。遮挡和相机视野会改变可见列表 |
| 交换情报 | 3 号可用 `action(messages=[message(data, to="4")])` 发给 4 号，队友在下一决策轮读取 `messages`。全队策略还可按 `message_inboxes[slot]` 读取 |
| 操作专用机构 | 2027 机库通过 `drones` 下令，重型要满足[安装和解锁条件](./rules-2027#launcher)。优先查本任务的手册 |

多机协同的每个入口只获得自身相机可见的敌方信息，不能直接读取队友的私有状态。每台每轮最多发 4 条消息，单条数据上限 512 字节，仍要计入动作总大小。2027 还受[后勤带宽](./rules-2027#logistics)影响。

## 5. 填写战术卡并提交

按 `SHOWCASE.md` 写好 UTF-8 格式的 `showcase.json`，文件最多 64 KiB。写清已经实现的阶段、路线、决策条件和局限。全队策略的路线和分工还会用于[赛前展示](./matches#intro)。

v1.0.0 的计时任务要求填写 `generated_by.model`。让编写代码的 Agent 如实填写模型名和版本，最多 64 个字符。借鉴了参考策略时，也要描述自己的改动和实际执行逻辑。

```sh
python -B arena.py submit
python -B arena.py status
```

保存返回的 `version` 和 `entry`，确认 `last_submission` 与版本一致。修改代码后要重新提交。只更新战术卡可以沿用原代码版本。赛后在[策略库](./library#cards)和[回放](./replays#review)核对说明与实际表现。

## 时间和资源限制 {#limits}

| 项目 | 代码策略的限制 |
| --- | --- |
| 决策 | 每 2 个仿真 tick 一次，正常速度下为 10 Hz。单次硬超时默认 200 ms |
| 源码与私有状态 | 每份 Python 源码 512 KiB，每个策略进程的状态 256 KiB |
| 动作 | 每个进程每轮合计 16 KiB，单台 1 KiB |
| Docker | 每个策略容器 1 GiB 内存、1 个 CPU、单进程、无网络、只读根目录 |

实时观战还受每帧等待预算限制。1 倍速下，迟于约 50 ms 的结果可能已被放弃，即使没有触及 200 ms 硬超时。连续 3 次硬超时会停用该策略进程。程序异常、越权、返回非法数值或超出协议大小限制，可能在首次发生时就被停用。排查时先看[比赛日志](./performance#match-log)中的延迟和错误。

## 用命令行创建任务 {#cli}

[准备源码环境](./development)后，在仓库根目录打开两个终端。第一个终端启动本机服务，下面的快捷命令只用于可信代码。

```sh
python scripts/project.py run
```

第二个终端创建工作区。目录必须尚不存在。`new-agent` 只创建任务，`start-training` 开始计时，启动后不能重置。

```sh
uv run --locked rmuc-arena new-agent workspaces/my-first-2027 --mode team --season 2027 --minutes 90
uv run --locked rmuc-arena start-training workspaces/my-first-2027
cd workspaces/my-first-2027
python -B arena.py status
```

默认参考权限为 `hidden`，需要公开样例时在创建命令加 `--references visible`。单机专精用 `--mode robot --robot 3` 指定位置，自由适配用 `--mode adaptive --robot 305` 指定型号。服务端口改变时，在创建命令中用 `--training-url http://127.0.0.1:8800` 指定相同地址。两个终端应使用相同的数据目录。

`arena.py submit` 会更新计时任务的参赛版本。仓库命令 `rmuc-arena submit 工作区 新目录` 只把已通过校验的代码和展示文件导出到指定目录。要将 2027 的单机专精提交组队，可在仓库根目录按位置顺序传入五个已保存的目录。

```sh
uv run --locked rmuc-arena assemble submissions/my-squad submissions/slot1 submissions/slot3 submissions/slot4 submissions/slot6 submissions/slot7
```

2026 需要六份，按 1、2、3、4、6、7 排列。每份必须属于同一赛季，且与相应位置匹配。

## 完整参考

[2027 参赛手册](https://github.com/RM-Arena/Arena-1/tree/main/docs/agent_guides/zh/2027) · [2026 参赛手册](https://github.com/RM-Arena/Arena-1/tree/main/docs/agent_guides/zh) · [战术卡规范](https://github.com/RM-Arena/Arena-1/blob/main/docs/STRATEGY_SHOWCASE.md) · [内置示例与归属](https://github.com/RM-Arena/Arena-1/blob/main/examples/README.md)
