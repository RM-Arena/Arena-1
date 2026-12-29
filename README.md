<p align="center">
  <img src="assets/branding/arena-1.png" width="230" alt="Arena-1" />
</p>

<p align="center"><strong>简体中文</strong> · <a href="README.en.md">English</a></p>

<p align="center"><strong>同一支机器人战队，换一种指挥方式，比赛会怎么打？</strong></p>

<p align="center">
  <a href="https://arena-1-match.sergiudm.chatgpt.site/"><strong>在线对战</strong></a> ·
  <a href="https://github.com/RM-Arena/Arena-1/releases/latest">下载桌面版</a> ·
  <a href="https://rm-arena.github.io/Arena-1/">使用文档</a> ·
  <a href="https://www.bilibili.com/video/BV1112KzfEph/">1.0 视频（B 站）</a> ·
  <a href="https://rm-arena.github.io/Arena-1/demo">实战视频</a> ·
  <a href="https://github.com/RM-Arena/Arena-Strategies">策略仓库</a> ·
  <a href="#微信交流群">微信交流群</a>
</p>

**Arena-1** 是改编自 RoboMaster 超级对抗赛（RMUC）的机器人对战平台。你可以开一台步兵和队友抢高地，写一份 Python 策略指挥整队，或让模型在战斗中观察局势、分配任务，甚至直接控制机器人。

<p align="center">
  <a href="https://rm-arena.github.io/Arena-1/demo"><img src="docs/media/current/opening.webp" width="100%" alt="红方无人机撞击蓝方前哨，双方步兵在中央高地交火，红方 4 号绕到蓝方基地侧面" /></a>
</p>

**26.7 秒的快攻。** 红方「闪击」先用无人机拆前哨，4 号步兵随后绕到蓝方基地侧面。蓝方是 Astra Persistent。这一局双方都运行赛前写好的程序，全程没有调用模型。[看这场快攻的剪辑](https://rm-arena.github.io/Arena-1/demo)

**游戏语言**　点右上角的 **EN** 切换到英文，点 **中文** 切回。游戏会在本机记住你的选择。

## 从哪里开始

| 想做什么 | 入口 |
| --- | --- |
| 和朋友打一局 | [打开在线大厅](https://arena-1-match.sergiudm.chatgpt.site/)，把邀请链接或 6 位房间码发给朋友。留在席位外即可观战 |
| 看 AI 对战或亲自驾驶 | [下载桌面版](https://github.com/RM-Arena/Arena-1/releases/latest)，进入「RM 对战」，保留默认策略开赛。按 **P** 打开驾驶菜单，选择一台地面机器人 |
| 让模型临场指挥 | 在桌面版「RM 对战」选 2027，在红方或蓝方策略区点 [LLM 指挥官](site/guide/commanders.md) |
| 让编程 Agent 练习 | 在「训练」生成工作区，把 `AGENT_TASK.md` 交给 Agent。它可以练习、查看回放、改代码，再提交参赛版本 |
| 接入自己的控制器 | [跑通异步作战示例](site/guide/combat.md)，用 Python 协程或独立进程接收观测、发送动作 |

> **[Arena-1 v1.0.0](docs/releases/v1.0.0.md)** 已内置三支 2027 队伍和五种模型控制模式。普通代码策略开赛无需 API Key。macOS 版需要 Apple Silicon 和 macOS 13 或更高版本。Intel Mac 或 macOS 12 用户请保留 [v0.8.1](https://github.com/RM-Arena/Arena-1/releases/tag/v0.8.1)。

## 六种指挥方式

两边可以用不同的控制器。比如让红方在战中调用模型，蓝方运行原版 Astra，保持阵容和随机种子一致，再交换红蓝复测。

| 方式 | 谁做决策 | 谁操作机器人 |
| --- | --- | --- |
| 代码策略 | 人或编程 Agent 赛前编写、迭代和提交策略 | 比赛时运行固定的 Python 程序，程序可根据观测改变打法 |
| 单层指挥 | 一个模型分配 3、4 号步兵和 7 号哨兵的任务 | Astra 脚本负责全队的移动、瞄准、补给等操作 |
| 双层指挥 | 全局模型定目标，战术模型根据最新战况调兵 | Astra 脚本按 10 Hz 执行 |
| 端到端实时 | 一个模型看全队可见的战况 | 模型直接给五个位置发移动、瞄准、射击或飞行指令 |
| 多智能体 | 五个模型会话各有自己的视野和记忆，通过队内消息协作 | 每个会话只控制一台机器人 |
| 混合控制 | 全局模型定目标，实时模型直控选中的 3、4、7 号机位 | 其他机位由脚本控制，直控指令过期时脚本接手 |

![双层指挥回放。顶部是五台机器人的任务，右侧可以对照全局战略、战术分工和生效时间](docs/media/commanders/dual.jpg)

图中红方全局模型在 **10.9 秒**把目标改为收复前哨。**14.1 秒**，战术模型依据第二版战略，让 4 号收复前哨，3 号支援前场，7 号驻守高地。打开右侧「指挥」，点一条历史决策就能跳回它生效的时刻。

五种模型模式用于 **RMUC 2027 可信本地标准对战**，不计 Elo。它们共享 Astra 的出战型号。使用云端 API 会发送战况摘要或战术画面，并可能产生费用。建议先把单局调用上限调低。[选择模型、设置预算和查看回放](site/guide/commanders.md)

<a id="quick-start"></a>
## 快速开始

### 从源码启动桌面端

准备 Python、uv、Node.js、Bun 和 Rust。平台要求和常见安装问题见[开发指南](site/guide/development.md)。

```sh
git clone https://github.com/RM-Arena/Arena-1.git
cd Arena-1
python scripts/project.py setup
python scripts/project.py desktop
```

若已在仓库根目录，直接从 `setup` 开始。也可以运行 `python scripts/project.py run`，在浏览器打开 [127.0.0.1:8765](http://127.0.0.1:8765/)。

![备战界面，红方为 Gemini 4 Neon，蓝方为闪击，两边均可单独配置指挥官](docs/media/commanders/lobby.jpg)

### 不用密钥，先跑一场

以下命令让两支内置策略对战 10 秒，并按实际动作逐帧复算。再次运行请换一个新的输出文件名。`--trusted-local` 会以本机权限运行代码，只用于可信策略。

```sh
uv run --locked python -m rmuc_arena match --trusted-local --duration 10 --output replays/first.json
uv run --locked python -m rmuc_arena replay verify replays/first.json
```

### 让模型加入战斗

打开桌面版，进入「RM 对战 → RMUC 2027 → LLM 指挥官」。选「双层指挥」即可分别设置全局和战术模型。可以在窗口中填写密钥、在已设置 `OPENAI_API_KEY` 的终端启动，或接入本地模型服务。

**想让模型先练一局？** 选「端到端实时」「多智能体」或「混合控制」，设置练习时长和调用上限。模型会先和内置 Astra 单独对练，复盘后带着经验上场。勾选「保留跨局记忆」可在本机积累经验。两项默认关闭，练习与复盘会额外调用模型。[赛前练习与跨局记忆](site/guide/commanders.md)

以下命令让红方 Sol 和 Luna 合作，蓝方使用原版 Astra。**会调用付费 API**，全局最多 2 次，战术最多 8 次。

```sh
uv run --locked python -m rmuc_arena combat --trusted-local --duration 20 \
  --red-commander --strategy-model gpt-6.2-sol --model gpt-6-luna \
  --strategy-max-calls 2 --max-calls 8 --blue gpt63_astra_persistent \
  --output replays/dual.json
```

[模型指挥指南](site/guide/commanders.md) · [自定义作战接口](site/guide/combat.md) · [批量评测与强化学习](site/guide/cli.md)

## 赛场与联机

标准赛每局最多 7 分钟。基地被摧毁会提前结束。打到时间上限，2027 的 5v5 先比控制度，2026 的 6v6 先比基地血量。[两季对照](site/guide/seasons.md) · [2027 规则图解](site/guide/rules-2027.md)

| 在线约战 | 第一视角驾驶 |
| --- | --- |
| ![房间中红方用整队策略，蓝方逐台配卡](docs/media/current/room.jpg) | ![驾驶 7 号哨兵锁定蓝方基地装甲](docs/media/current/pilot.jpg) |
| 云端大厅使用 2027 赛制。房主可以给每方选整队策略或逐台配卡，断线时由策略托管。 | **WASD** 移动，鼠标瞄准，左键开火。按 **P** 打开菜单，再选「退出驾驶」或联机的「交还策略托管」。 |

[云端大厅](https://arena-1-match.sergiudm.chatgpt.site/)和[自建联机服务](docs/ONLINE.md)的房间码不互通。联机录像保存为本机 WebM。桌面端可以另录 MP4，即使选择「不录像」，仍可在「比赛与回放」里换镜头复盘。[录像与回放](site/guide/replays.md)

## 策略开发

桌面版默认红方为 **Gemini 4 Neon**，蓝方为 **Claude Opus 5.6 · 闪击**。下列三支内置队伍都能离线对战。

| 策略源码 | 观战时留意 | 技术说明 |
| --- | --- | --- |
| [Gemini 4 Neon](examples/2027/gemini4_neon) | 四架无人机冲击前哨，双步兵抢占高地、压制对方哨兵 | [路线与验收](docs/NEON_2027.md) |
| [Claude Opus 5.6 · 闪击](examples/2027/claude_opus56_blitz) | 集火速拆基地。对手也抢高地时，先激活能量机关、清掉哨兵再推进 | [快攻与对照测试](docs/BLITZ_2027.md) |
| [GPT63 · Astra Persistent](examples/2027/gpt63_astra_persistent) | 三机机库配合地面占点，留人回防，为重型装配争取时间 | [战术与换边测试](docs/ASTRA_2027.md) |

新策略和已有策略的更新请提交到 [Arena-Strategies](https://github.com/RM-Arena/Arena-Strategies)。主仓库保留三支内置整队策略。[开发第一份策略](site/guide/strategies.md) · [车型编译](models/robots/README.md) · [机器人检录](docs/ROBOT_INSPECTION_2027.md)

## 微信交流群

用微信扫码加入 **RM-Arena 交流群**，找队友约战、分享策略或讨论回放。二维码有效期至 1 月 5 日，点击图片可查看原图。

<p align="center">
  <a href="docs/media/rm-arena-wechat.jpg"><img src="docs/media/rm-arena-wechat.jpg" width="322" alt="RM-Arena 交流群微信二维码" /></a>
</p>

## 文档与反馈

[文档索引](docs/README.md) · [常见问题](site/guide/faq.md) · [贡献指南](CONTRIBUTING.md) · [更新记录](CHANGELOG.md) · [往期视频](https://www.bilibili.com/video/BV1rJJD6cEfG/)

反馈问题请到 [GitHub Issues](https://github.com/RM-Arena/Arena-1/issues)，注明版本、赛季、作战方式和出错时间。分享回放或日志前请检查其中的个人信息和战术内容。

**仅供非商业学习与教学使用，禁止商用。** 详见 [LICENSE](LICENSE) 与[第三方素材说明](THIRD_PARTY_NOTICES.md)。本项目独立开发，不代表赛事方或商标权利人。
