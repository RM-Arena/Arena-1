# 系统架构

桌面版是一个 Electron 窗口，里面是和浏览器版相同的 React 界面。它启动一个本机 Python 服务，服务再管理 Rust 仿真进程和策略进程。

```text
Electron 桌面窗口
  └─ React / Three.js / WebGL 2
       └─ HTTP + WebSocket → 本机 Python / FastAPI
                               ├─ Rust / Rapier 仿真进程
                               ├─ Python 策略进程（或 Docker 容器）
                               └─ 用户数据目录
```

桌面版直接使用浏览器版的生产构建，画质没有区别。

## 仿真节奏 {#timing}

| 环节 | 频率 |
| --- | --- |
| 物理内部步进 | 120 Hz |
| 对外状态 | 20 Hz，每 0.05 秒一帧 |
| 策略决策 | 10 Hz，每两帧一次 |

种子、规则指纹和引擎指纹随回放保存。不同平台的构建要通过 CI 和同轨迹对比验证，不能只凭种子相同就认定结果逐字节一致。

机器人的物理模型由机构配置决定。引擎读取 `config/rules.json` 时，先转换成有类型的硬件配置，臂数、关节顺序、限位或质量有误会直接报错。带串联腿的 305 和 2772 共用一套腿部动力学，带机械臂的工程和重型共用一套机械臂动力学。

## 在线房间 {#online}

[云端大厅](https://arena-1-match.sergiudm.chatgpt.site/)使用 RMUC 2027。房间服务只管理席位、开赛时间和有序的操作输入，**每个浏览器各自**在工作线程里运行相同版本的 Rust / WebAssembly 仿真和 Python 策略。重连时先补齐缺失的操作，再继续驾驶。

每一方可以选 Gemini 4 Neon、闪击、Astra Persistent 整队指挥，或者逐台使用单机策略卡。录像在各自的浏览器里合成并下载，房间服务不保存视频，也不提供策略上传和训练。

自建的 `rmuc-arena online` 不一样，它在服务器端运行仿真，通过 WebSocket 同步，和云端房间相互独立。见[在线对战部署说明](https://github.com/RM-Arena/Arena-1/blob/main/docs/ONLINE.md)。

## 两个赛季 {#seasons}

`rmuc_arena/seasons.py` 读取同一份 `config/rules.json`。赛季决定地图、位置、兵种、合法型号、默认阵容和策略的规则标识。

- 界面按赛季过滤策略和型号。
- 任务生成器按赛季输出规则、SDK 数据和硬件说明。
- 服务端和引擎会再检查一次阵容，2027 还限制每队最多一套空中系统。
- 回放保存比赛当时的场景，不随界面的赛季改变。

2027 不是 2026 换张地图，重型、哨兵、机库、控制点和判胜都有自己的规则，见[两季对照](/guide/seasons)。

## 桌面进程 {#desktop}

Electron 启动打包好的 Python，后者先占用一个空闲的本机端口，再初始化服务。父进程核对实例标识和健康状态后才加载界面，避免误连到别的服务。退出时通过标准输入通知后端结束，父进程断开也会触发后端退出。

桌面版默认使用可信本地模式，也能切换到 Docker 隔离，两者不会悄悄互相替换。各系统的差异由后端处理：

- 引擎响应通过读取线程和队列传递，兼容 Windows 子进程管道。
- 注册表用 POSIX flock 或 Windows 字节范围锁，防止多个进程互相覆盖。
- 策略退出时，按各系统的方式清理整棵进程树。

## 目录

| 目录 | 内容 |
| --- | --- |
| `rmuc_arena` | 服务、策略执行、训练、提交、回放和命令行 |
| `simulation` | Rust 仿真和物理测试 |
| `frontend` | React / Three.js 界面和资源 |
| `desktop` | Electron 窗口、菜单、更新和后端生命周期 |
| `config` | 规则、场地和机器人参数 |
| `examples` | 三支内置策略和训练示例 |
| `models` | MJCF / URDF 机器人源模型 |
| `assets` | Blender 模型、音频和字体的生成源 |
| `sandbox` | Docker 隔离镜像 |
| `deploy/edge` | 云端 WebAssembly 仿真和房间服务 |
| `deploy/online` | 自建联机服务的部署配置 |
| `scripts` | 构建、生成、验证和跨平台命令 |
| `tests` · `benchmarks` | 回归测试和评测记录 |
| `docs` · `site` | 手册与审计文档，以及这个网站 |
