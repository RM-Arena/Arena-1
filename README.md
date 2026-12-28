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

<p align="center">
  <a href="https://rm-arena.github.io/Arena-1/demo"><img src="docs/media/current/opening.webp" width="100%" alt="RMUC 2027 默认对局片段：无人机击毁蓝方前哨站，步兵在高地交火，红方 4 号绕到蓝方基地旁开火" /></a>
</p>

<p align="center">RMUC 2027 默认对局 · 红方 Claude Opus 5.6 · 闪击，蓝方 GPT63 · Astra Persistent　<a href="https://rm-arena.github.io/Arena-1/demo">观看两季实战片段</a></p>

> **v0.8.1 正式版** · [发布说明](docs/releases/v0.8.1.md) · [更新记录](CHANGELOG.md)
>
> 本页画面来自主分支，从源码运行即可看到。v0.8.1 安装包仍是上一版界面和场地，也还没有内置「Gemini 4 Neon」与「闪击」策略。

| 想做什么 | 从这里开始 |
| --- | --- |
| 和朋友打 5v5 | [打开云端大厅](https://arena-1-match.sergiudm.chatgpt.site/)，创建房间，发送邀请链接或 6 位房间码 |
| 看 AI 对战 | [安装桌面版](https://github.com/RM-Arena/Arena-1/releases/latest)，进入「RM 对战」，点「开始对战」，选择是否录像，再点「仅观战」 |
| 训练自己的策略 | 进入「训练」生成任务，把 `AGENT_TASK.md` 交给 Agent，按[策略开发指南](https://rm-arena.github.io/Arena-1/guide/strategies)练习与提交 |

![主页，左侧选择 RM 对战、自由对战或在线对战，右侧展示 I27-W 登阶轮足步兵](docs/media/current/home.jpg)

## 在线对战

房主可以分别为红蓝两队选择整队策略或单机策略卡。内置整队策略有 Gemini 4 Neon、Claude Opus 5.6 · 闪击和 Astra Persistent。图中红方由闪击策略指挥，蓝方逐台配卡。点开放席位的「加入」即可驾驶，留在席位外可以观战。

![联机房间，红方整队策略与蓝方单机卡同场，红方选手在 3 号位，蓝方选手已准备](docs/media/current/room.jpg)

- **接管与托管**　每名玩家驾驶一台地面机器人。整队策略统一指挥其余机体，单机卡则各自决策。断线后策略接手，重连可继续驾驶。
- **录像**　每人独立选择。联机 WebM 下载到自己的设备，不上传到房间。
- **加入同一大厅**　桌面版选择「在线对战 → 打开云端大厅」。自建服务与云端的房间码不互通，详见[开房和部署指南](docs/ONLINE.md)。

## 场地与对战

桌面版支持 **RMUC 2027（默认 5v5）** 和 **RMUC 2026（6v6）**。2027 到时先比较控制度，2026 到时先比较基地血量。两季均可离线对战，详见[两季对照](https://rm-arena.github.io/Arena-1/guide/seasons)。

![RMUC 2027 场地全景，红蓝基地位于两端，中央高地设有前哨站与科技核心装配区](docs/media/current/field.jpg)

对战页下方选两队策略，右侧工具栏收着本局设置、比赛数据、镜头和录制，用到时再展开。

| 备战 | 观战 |
| --- | --- |
| ![对战页备战状态，画面下方是红蓝双方的策略、阵容和开始对战按钮](docs/media/current/battle-setup.jpg) | ![比赛进行中，右侧展开数据面板，查看所选机器人和红方的血量、金币](docs/media/current/battle.jpg) |
| 点策略名直接切换，点「浏览策略」可以先比较再选。 | 数字键 **1–5** 切换镜头，**F** 切换全屏。 |

| 赛前战术展示 | 驾驶与交火 |
| --- | --- |
| ![赛前展示红方整体战术，沙盘上画出五台机器人的路线，下方是五个阶段](docs/media/current/intro-tactics.jpg) | ![第一视角驾驶红方 7 号哨兵，自动瞄准锁定蓝方基地装甲](docs/media/current/pilot.jpg) |
| 先看两队的整体战术，再逐台介绍机器人。不想看可以点「跳过」。 | 开赛后按 **P** 选机接管，使用 WASD 移动、鼠标瞄准、左键开火。 |

<details>
<summary>查看基地护甲和机器人机构特写</summary>

| 基地护甲闭合 | 护甲展开，露出下装甲 |
| --- | --- |
| ![基地模型检视，护甲闭合](docs/media/current/base-closed.jpg) | ![同一机位展示六片护甲展开状态](docs/media/current/base-open.jpg) |
| ![2712 型双臂重型在赛前展示中演示抬升和夹取](docs/media/current/heavy.jpg) | ![2761 型四机机库，四架飞行器编队起飞](docs/media/current/drones.jpg) |
| 1 号重型负责取件与装配，解锁后可安装 42 mm 发射机构。 | 6 号机库只占一个出战位置，多架飞行器可以协同撞击建筑装甲。 |

[MJCF / URDF 车型编译](models/robots/README.md) · [机器人模型检录](docs/ROBOT_INSPECTION_2027.md) · [控制点与规则图解](https://rm-arena.github.io/Arena-1/guide/rules-2027)

</details>

## 从买活看到赛后复盘

下面几张图来自同一局默认对战。第 15 秒，红方 3 号被击毁，花 180 金币立刻返场。光环和扣款标记会跟随机体，普通复活没有这组提示。

![红方 3 号买活，机体上方的标记显示扣款 180 金币](docs/media/current/buyback.jpg)

第 27 秒，蓝方基地被摧毁，比赛提前结束。结算页先列双方数据，再回放关键交战。

桌面开赛前选「录制本局」可保存整场 MP4。选「不录像」也会保存对局数据，可以在「比赛与回放」里换镜头复盘。结算后点「回到战场」即可用原阵容准备下一局。

| 关键交战回放 | 赛后数据 |
| --- | --- |
| ![自动选出的对局高光，红方哨兵连续命中蓝方基地](docs/media/current/highlight.jpg) | ![红方摧毁蓝方基地后的双方数据对比](docs/media/current/results.jpg) |

## 策略开发

2027 内置三支整队策略，默认红方为 Gemini 4 Neon、蓝方为 Claude Opus 5.6 · 闪击。三支队伍都使用 1 号双臂重型、3 号和 4 号轮足步兵、7 号哨兵，区别在 6 号机库。打开「策略库」可以查看成员分工和路线。

- 红方 [Gemini 4 Neon](examples/2027/gemini4_neon)　四机机库破前哨，全员吃满高地 25% 防御增益，双步兵精准猎杀敌方高地哨兵并锁死前哨控制权，兼顾极速侧翼拆家与重型接力。[查看战术与验收结果](docs/NEON_2027.md)
- 蓝方 [Claude Opus 5.6 · 闪击](examples/2027/claude_opus56_blitz)　四机机库先破前哨，全队集中拆基地，追求最快结束比赛。[查看战术与验收结果](docs/BLITZ_2027.md)
- 内置 [GPT63 · Astra Persistent](examples/2027/gpt63_astra_persistent)　三机机库，兼顾占点、回防和重型接力。[查看战术与换边测试](docs/ASTRA_2027.md)

![策略库中闪击策略的比赛节奏、五台机器人的路线与分工](docs/media/current/blitz-plan.jpg)

| 自由对战 | 策略训练 |
| --- | --- |
| ![阵容工坊，红方六台对蓝方五台，每台机器人各配一份策略](docs/media/current/free-battle.jpg) | ![训练页面中的赛季、开发方式和任务设置](docs/media/current/training.jpg) |

「战场设置」里可以修改弹丸散布、机械臂和发射机构等参数。弹丸散布自带 3D 靶场，拖动滑块就能看到弹着点和上靶率。使用自定义参数的对局不计 Elo。

![战场设置中的 3D 实弹靶场，机器人向 15 米外的靶机射击，右上角是靶面特写](docs/media/current/range.jpg)

**新增或更新策略请提交到 [Arena-Strategies](https://github.com/RM-Arena/Arena-Strategies)。** 主仓库的 `examples/` 只保留上面三支内置整队策略。其他策略可通过客户端策略库获取。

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
