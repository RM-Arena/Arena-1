# 内置代码策略与训练示例

当前源码随包提供三支 2027 整队策略。对战时直接运行各队的 `strategy.py`，无需模型密钥。赛前显示的模型名来自策略署名。已发布的桌面版 v0.8.1 只内置 Astra Persistent。

## 选一支队伍

三队共用 1 号重型 2712、3 号和 4 号步兵 305、7 号哨兵 2772。6 号机库的型号和无人机数量不同。

| 策略目录 | 6 号机库 | 读代码时可以关注 | 复测说明 |
| --- | --- | --- | --- |
| [Gemini 4 Neon](2027/gemini4_neon) | 2761，四机 | 无人机进攻前哨和双步兵夹击 | [Neon](../docs/NEON_2027.md) |
| [Claude Opus 5.6 · 闪击](2027/claude_opus56_blitz) | 2761，四机 | 抢攻基地时如何应对敌方哨兵 | [闪击](../docs/BLITZ_2027.md) |
| [GPT63 · Astra Persistent](2027/gpt63_astra_persistent) | 2763，三机 | 哨兵启动能量机关和双步兵轮换 | [Astra](../docs/ASTRA_2027.md) |

`manifest.json` 声明规则版本、阵容、入口和源码校验值。`profile.json` 保存分类与署名，`showcase.json` 描述打法。修改已提交的入口文件会让校验失败。要做变体，先[创建自己的工作区](../site/guide/strategies.md)。

## 运行示例

[准备好源码环境](../site/guide/development.md)后，在仓库根目录运行。第一条命令使用当前源码的默认对阵，红方 Neon、蓝方闪击。第二条用同一个种子让 Astra 和闪击各打一次红方。

```sh
uv run --locked rmuc-arena match --trusted-local --duration 30 --output replays/neon-blitz.json
uv run --locked rmuc-arena run --trusted-local --red gpt63_astra_persistent --blue claude_opus56_blitz --seed 42 --swap-sides --output replays/astra-blitz
```

[rl_rollout.py](rl_rollout.py) 演示多个环境并行采样、读取终局奖励和单独重置。`policy()` 默认让机器人原地待命，可在这里接入批量推理。示例本身不更新模型权重。

```sh
uv run --locked python examples/rl_rollout.py --envs 4 --steps 200 --duration 10
```

要让模型在对局中参与决策，见[实时指挥与模型控制](../site/guide/commanders.md)。接入自己的程序见[异步作战接口](../site/guide/combat.md)。

## 分享策略

新增和更新的策略请提交到 [Arena-Strategies](https://github.com/RM-Arena/Arena-Strategies) 的 `strategies/<season>/<provider>/<name>/`。主仓库的 `examples/` 仅保留上面三支队伍和训练示例。分享前请核对署名及素材授权，保留适用的[许可证](../LICENSE)和[第三方声明](../THIRD_PARTY_NOTICES.md)，不要提交工作区凭证。
