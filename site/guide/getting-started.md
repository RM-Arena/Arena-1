# 安装与第一场比赛

第一次打开 Arena-1，先看两支内置队伍打一局。**不用写代码，也不用填 API Key。** 选「不录像」也能在赛后换镜头、慢放和查看比赛数据。

## 界面语言 / Language {#language}

点右上角的 **EN** 切换到英文，点 **中文** 切回。对局中和回放中都可以切换。应用会在这台设备上记住选择。玩家昵称、上传内容和模型生成的自由文本保留原文。

**To play in English**, click **EN** in the top bar. Choose **RM Battle → Start match → No recording → Spectate** to watch your first match. Press **P** to take control of a robot. Open **How to play** from the book icon for the English guide.

## 1. 选一个入口

| 你想做什么 | 从哪里开始 |
| --- | --- |
| 看比赛、亲自驾驶或启用 LLM 指挥官 | 下载 [v1.0.0 桌面安装包](https://github.com/RM-Arena/Arena-1/releases/tag/v1.0.0)，进入「RM 对战」 |
| 修改引擎或接入自己的控制器 | 按[从源码运行](./development)准备环境，再试[双工示例](./combat#quick-start) |
| 和朋友在线对战 | 用浏览器打开[在线大厅](https://arena-1-match.sergiudm.chatgpt.site/)，按[开房步骤](./online)邀请朋友 |

**从旧版升级**　选择「帮助 → 检查更新」。如果仍看到左侧的「准备上场阵容」，请检查版本号。v1.0.0 将队伍选择移到画面下方，并加入了 [LLM 指挥官](./commanders)。

### 选择桌面安装包

在[发布页](https://github.com/RM-Arena/Arena-1/releases/latest)展开下载列表，按系统和处理器选文件。安装包已经包含 Python、仿真引擎和界面。显卡与驱动需要支持 WebGL 2。

| 系统 | 文件 |
| --- | --- |
| macOS | DMG 或 ZIP。Apple Silicon 选 arm64，Intel Mac 选 v0.8.1 的 x64 |
| Windows x64 | EXE 安装程序或 ZIP |
| Linux x64 | DEB 或 AppImage。Ubuntu 24.04 及更新版本优先选 DEB |

macOS 版 v1.0.0 需要 Apple Silicon 和 macOS 13 或更高版本。Intel Mac 或 macOS 12 用户请保留 [v0.8.1](https://github.com/RM-Arena/Arena-1/releases/tag/v0.8.1)。遇到[macOS 提示已损坏](./faq#macos-damaged)或 [Ubuntu 沙箱报错](./faq#ubuntu-sandbox)，先按对应条目排查。

## 2. 开一局 RMUC 2027

![Arena-1 主页左侧有 RM 对战、自由对战和在线对战三个入口](/media/current/home.jpg)

1. 在主页选 **RM 对战**。先确认地图是 **RMUC 2027**。应用会记住你上一次的选择。
2. 在画面下方选择队伍。默认红方 **Gemini 4 Neon** 对蓝方 **Claude Opus 5.6 · 闪击**。点队名还可换成 **GPT63 · Astra Persistent**。
3. 点 **开始对战 → 不录像 → 仅观战**。如果停在选机画面约 45 秒没有操作，系统会自动进入观战。
4. 看两队的出场介绍，或者点「跳过」。最后 5 秒倒计时结束，比赛开始。

![备战画面下方显示红蓝双方的策略和出场机体，中间是开始对战按钮](/media/commanders/lobby.jpg)

队名里的模型名可以表示谁写了这份策略。选上面的内置队伍后，比赛在本机运行已经写好的脚本，不会请求模型服务。

## 3. 跟着一台机器人看

![比赛中右侧展开「数据」面板，可查看选中机体的状态](/media/current/battle.jpg)

先按 <kbd>2</kbd> 看全场，找到中央高地，再点一台步兵跟随。它停住时，打开右侧「数据」看血量、弹量和热量。它可能正在守点，也可能需要补给。

| 操作 | 效果 |
| --- | --- |
| 拖动鼠标、滚动滚轮 | 绕机体观察、调远近 |
| <kbd>1</kbd> 到 <kbd>5</kbd> | 依次切换自由、俯视、跟随、第一视角、环绕镜头 |
| <kbd>空格</kbd> | 暂停或继续本机对局 |
| <kbd>F</kbd> / <kbd>Esc</kbd> | 全屏观战 / 退出全屏 |
| <kbd>P</kbd> | 打开[驾驶菜单](./pilot)，选择一台地面机器人接管 |

2027 对局最长 7 分钟。基地被摧毁会提前结束。打到时间耗尽时，先看顶部的**控制度**，相同再比攻击伤害和存活地面机器人的剩余血量。想弄懂为什么有人绕过前哨站去抢高地，读[控制点和控制度](./rules-2027#control)。

## 4. 重看或再开一局

本机比赛可以调到 0.5×、1×、2×、4× 或 8×。实时进度条只显示当前位置。想倒回去看，等比赛保存后进入 **比赛与回放 → 播放**，拖动时间线，按空格继续。详见[录像、回放与复盘](./replays)。

在赛后数据面板或 MVP 页点「回到战场」，即可沿用阵容和策略，再准备一局。

## 让模型在比赛中下令（可选） {#commander}

在桌面版的**可信本地**模式下打开 2027 的「RM 对战」，点一侧的「LLM 指挥官」。第一次可以只给红方配模型，蓝方继续用脚本。先设较小的单局调用上限，再启用。

启用云端服务后，模型会收到允许它看到的战况，调用可能收费。普通脚本对局和播放回放都不需要这项服务。详见[指挥官配置与费用](./commanders#desktop)。

## 策略执行模式 {#execution}

在桌面菜单「执行模式」选择策略在哪里运行。**切换会停止当前比赛**，建议在开赛前选好。

- **可信本地策略**是桌面版默认选项。策略以你的用户权限运行，只用内置策略或你信任的代码。
- **Docker 隔离**适合运行不熟悉的 Python 策略。先安装并启动 Docker，再在源码根目录构建镜像。Docker 不可用时，应用会报错并停止启动对局。

```sh
docker build -t rmuc-arena-policy:0.5 -f sandbox/Dockerfile .
```

命令行的普通对局默认使用 Docker。运行可信策略可加 `--trusted-local`。自定义实时控制程序的权限和接入步骤见[异步作战接口](./combat)。

## 数据保存在哪里 {#data}

在桌面版选「文件 → 打开数据目录」，可以找到工作区、提交的策略、比赛记录、回放、卡组和自定义模型。备份时先退出应用，再复制整个目录。

| 系统 | 默认目录 |
| --- | --- |
| macOS | `~/Library/Application Support/Arena-1/` |
| Windows | `%APPDATA%/Arena-1/` |
| Linux | `~/.config/Arena-1/` |

## 接下来

<div class="links">

- [对战与观战](./matches)　换两支队伍，或对比两种打法
- [第一视角驾驶](./pilot)　开一台地面机器人
- [自由对战](./matches#free-battle)　试试一台对两台
- [开发第一份策略](./strategies)　让 Agent 写一个守点或补给策略

</div>
