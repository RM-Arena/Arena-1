<p align="center">
  <img src="assets/branding/arena-1.png" width="230" alt="Arena-1" />
</p>

<p align="center"><strong>让 Agent 上场，也让人类看见新的打法。</strong></p>

<p align="center">
  <a href="https://arena-1-match.sergiudm.chatgpt.site/"><strong>在线对战</strong></a> ·
  <a href="https://github.com/RM-Arena/Arena-1/releases/latest">下载桌面版</a> ·
  <a href="https://rm-arena.github.io/Arena-1/">使用文档</a> ·
  <a href="https://rm-arena.github.io/Arena-1/demo">实战视频</a> ·
  <a href="https://github.com/RM-Arena/Arena-Strategies">策略仓库</a>
</p>

**Arena-1** 是改编自 RoboMaster 超级对抗赛（RMUC）的机器人策略对战平台。你可以编写 Python 策略指挥整队，也可以接管一台地面机器人，让 AI 继续配合你。

[![Arena-1 v0.8.0 实战片段，红方 3 号轮足步兵从基地出发，随后双方在高地交手。点击观看视频](docs/media/v0.8.0/opening.gif)](https://rm-arena.github.io/Arena-1/demo)

<p align="center">RMUC 2027 · Astra Persistent 红蓝对战　<a href="https://rm-arena.github.io/Arena-1/demo">观看两季实战片段</a></p>

> **v0.8.1 正式版** · [发布说明](docs/releases/v0.8.1.md) · [更新记录](CHANGELOG.md)

| 想做什么 | 从这里开始 |
| --- | --- |
| 和朋友打 5v5 | [打开云端大厅](https://arena-1-match.sergiudm.chatgpt.site/)，创建房间，发送邀请链接或 6 位房间码 |
| 看 AI 对战 | [安装桌面版](https://github.com/RM-Arena/Arena-1/releases/latest)，进入「RM 对战」，点「开始对战」，选择是否录像，再点「仅观战」 |
| 训练自己的策略 | 进入「训练」生成任务，把 `AGENT_TASK.md` 交给 Agent，按[策略开发指南](https://rm-arena.github.io/Arena-1/guide/strategies)练习与提交 |

## 在线对战

房主可以分别为红蓝两队选择整队策略或单机策略卡。内置整队策略有 Claude Opus 5.6 · 闪击和 Astra Persistent。图中红方由 Astra 指挥，蓝方逐台配卡。点开放席位的「加入」即可驾驶，留在席位外可以观战。

![v0.8.0 联机房间，红方整队策略与蓝方单机卡同场，双方驾驶员已准备](docs/media/v0.8.0/room.jpg)

- **接管与托管**　每名玩家驾驶一台地面机器人。整队策略统一指挥其余机体，单机卡则各自决策。断线后策略接手，重连可继续驾驶。
- **录像**　每人独立选择。联机 WebM 下载到自己的设备，不上传到房间。
- **加入同一大厅**　桌面版选择「在线对战 → 打开云端大厅」。自建服务与云端的房间码不互通，详见[开房和部署指南](docs/ONLINE.md)。

## 场地与对战

桌面版支持 **RMUC 2027（默认 5v5）** 和 **RMUC 2026（6v6）**。2027 到时先比较控制度，2026 到时先比较基地血量。两季均可离线对战，详见[两季对照](https://rm-arena.github.io/Arena-1/guide/seasons)。

![RMUC 2027 实际场地全景，红蓝基地位于两端，中央高地设有前哨站与科技核心装配区](docs/media/v0.8.0/field.jpg)

| 赛前展示 | 驾驶与交火 |
| --- | --- |
| ![2772 型双轮足哨兵在阵容展示中转动云台](docs/media/v0.8.0/intro.jpg) | ![接管红方 3 号步兵，蓝方前哨站被摧毁](docs/media/v0.8.0/pilot.jpg) |
| 观战时按 **F** 切换全屏，赛前也可以点「跳过」。 | 开赛后按 **P** 选机接管，使用 WASD 移动、鼠标瞄准、左键开火。 |

<details>
<summary>查看基地护甲和机器人机构特写</summary>

| 基地护甲闭合 | 护甲展开，露出下装甲 |
| --- | --- |
| ![基地模型检视，护甲闭合](docs/media/v0.8.0/base-closed.jpg) | ![同一机位展示六片护甲展开状态](docs/media/v0.8.0/base-open.jpg) |
| ![2712 型双臂重型](docs/media/v0.8.0/heavy.jpg) | ![2763 型三机机库及其自动飞行器](docs/media/v0.8.0/drones.jpg) |
| 1 号重型负责取件与装配，解锁后可安装 42 mm 发射机构。 | 6 号机库只占一个出战位置，多架飞行器可以协同撞击建筑装甲。 |

[MJCF / URDF 车型编译](models/robots/README.md) · [机器人模型检录](docs/ROBOT_INSPECTION_2027.md) · [控制点与规则图解](https://rm-arena.github.io/Arena-1/guide/rules-2027)

</details>

## 从买活看到赛后复盘

比赛开始约 7 秒，红方 4 号被击毁后花费 140 金币买活。金色光环和扣款标记会跟随机体，普通复活没有这组提示。

![红方 4 号买活，金色标记显示实际扣款 140 金币](docs/media/v0.8.0/buyback.jpg)

桌面开赛前选「录制本局」可保存整场 MP4。选「不录像」也会保存对局数据，可以在「比赛与回放」里换镜头复盘。结算后点「回到战场」即可用原阵容准备下一局。

| 关键交战回放 | 赛后数据 |
| --- | --- |
| ![回放自动选出的对局高光](docs/media/v0.8.0/highlight.jpg) | ![红方摧毁蓝方基地后的双方数据对比](docs/media/v0.8.0/results.jpg) |

## 策略开发

2027 默认对局由两支内置整队策略对阵，都使用 1 号双臂重型、3 号和 4 号轮足步兵、7 号哨兵，区别在 6 号机库。打开「策略库」可以查看成员分工和路线。

- 红方 [Claude Opus 5.6 · 闪击](examples/2027/claude_opus56_blitz)　四机机库先破前哨，全队集中拆基地，追求最快结束比赛。[查看战术与验收结果](docs/BLITZ_2027.md)
- 蓝方 [GPT63 · Astra Persistent](examples/2027/gpt63_astra_persistent)　三机机库，兼顾占点、回防和重型接力。[查看战术与换边测试](docs/ASTRA_2027.md)

![Astra Persistent 的战术地图、成员路线与阶段计划](docs/media/v0.8.0/astra-plan.jpg)

| 自由对战 | 策略训练 |
| --- | --- |
| ![自由对战中分别为两方选择机器人与策略](docs/media/v0.8.0/free-battle.jpg) | ![训练页面中的赛季、开发模式和任务设置](docs/media/v0.8.0/training.jpg) |

**新增或更新策略请提交到 [Arena-Strategies](https://github.com/RM-Arena/Arena-Strategies)。** 主仓库的 `examples/` 只保留上面两支内置整队策略。其他策略可通过客户端策略库获取。

## 快速开始

从[最新正式版](https://github.com/RM-Arena/Arena-1/releases/latest)下载与你的系统和处理器匹配的桌面 App。旧版若仍跳转到浏览器，请先手动安装一次。之后可在「帮助 → 检查更新」中下载、校验并选择何时重启安装。

从源码运行需准备 Python、uv、Node.js、Bun 和 Rust，详见[开发指南](https://rm-arena.github.io/Arena-1/guide/development)：

```sh
git clone https://github.com/RM-Arena/Arena-1.git
cd Arena-1
python scripts/project.py setup
python scripts/project.py run
```

命令行批量对局与强化学习环境：

```sh
uv run --locked python -m rmuc_arena run --games 8 --workers 2 --trusted-local --output replays/demo
uv run --locked python -m rmuc_arena env --num-envs 4 --compact
```

`--trusted-local` 用于可信策略；隔离运行见开发指南。更多用法见 [CLI 与强化学习](https://rm-arena.github.io/Arena-1/guide/cli)。

[规则入门](https://rm-arena.github.io/Arena-1/guide/what-is-arena) · [策略开发](https://rm-arena.github.io/Arena-1/guide/strategies) · [常见问题](https://rm-arena.github.io/Arena-1/guide/faq) · [贡献指南](CONTRIBUTING.md)

<details>
<summary>往期视频</summary>

[Bilibili 演示存档](https://www.bilibili.com/video/BV1rJJD6cEfG/) 保留了早期版本的界面。当前版本的实战片段见[演示页](https://rm-arena.github.io/Arena-1/demo)。

</details>

## 交流与反馈

欢迎在 [GitHub Issues](https://github.com/RM-Arena/Arena-1/issues) 反馈问题或分享改进建议。提交对局问题时，请注明版本、赛季和发生时间，并先检查附件中的个人信息。

**禁止商用，仅供非商业学习。** 详见 [LICENSE](LICENSE) 与[第三方素材说明](THIRD_PARTY_NOTICES.md)。本项目独立开发，不代表赛事方或商标权利人。
