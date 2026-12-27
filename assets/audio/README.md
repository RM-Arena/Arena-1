# 广播配乐与击打声

`frontend/src/audioPlaylist.ts` 对应各个播放阶段。每个提示位的主题曲都以项目资产的形式随仓库发布：`<cue>-theme.m4a` 提供 AAC 版本，同一录音再配一份 `.mp3`，供不解码 AAC 的浏览器使用。想在本机替换某个提示位，放 `<cue>-custom.m4a` / `.mp3` 到 `frontend/public/assets/audio/` 即可（该槽位被 `.gitignore` 排除，不会提交）。

| 阶段 | 文件 | 来源 |
| --- | --- | --- |
| 首页/大厅/菜单 | arena-theme.m4a → .mp3 | 原创合成（compose_score.py）：110 BPM，D 小调混合管弦：滤波琶音前奏、弦乐跳弓与圆号主歌、铜管主旋律副歌、钢琴与合唱桥段，尾声收回前奏无缝循环（87 秒） |
| 出战机库 | hangar.m4a | 原创合成（100 BPM，机械感琶音与圆润低音） |
| 选边与选机体 | home.mp3 | 准备阶段音乐 |
| RM 对战赛前展示 | pick-theme.m4a → .mp3 | 用户提供的曲目 |
| 自由对战赛前展示 | intro-free.m4a | 自由对战配乐 |
| 独立倒计时音频（备用） | countdown.m4a | 原创合成（独立五秒渐强，滚奏与低音鼓） |
| 局内开场 | match-theme.m4a → .mp3；放完循环 summoning-glory.m4a → .mp3 | 用户提供的曲目 |
| 胜利动画 | victory.m4a | 原创合成（126 BPM，铜管式合成音与庆祝旋律） |
| 赛后数据 | results-theme.m4a → .mp3 | 用户提供的曲目 |
| MVP | mvp-theme.m4a → .mp3 | 用户提供的曲目 |
| 对局高光 | highlight-theme.m4a → .mp3 | 用户提供的曲目 |

本机选定机体或选择「仅观战」后，赛前展示曲从头播放一遍。RM 对战默认展示约 157 秒，自由对战约 255 秒。除非手动跳过，展示会等配乐结束再进入倒计时。倒计时出现「5」时局内开场曲起播。

首页/大厅主题由 `compose_score.py` 原创合成：弦乐、铜管与合唱为带限锯齿波失谐合奏（合唱经元音共振峰滤波），钢琴为加法合成，钟琴为 FM 合成，鼓与打击乐为物理近似模型，再经合成厅堂混响、母带均衡与限幅，统一到 −18 LUFS、−1.5 dBTP。音符、滤波与混响尾音越过结尾时回绕到开头，循环处无缝。同一母带另出 192 kbps MP3 孪生文件，供不解码 AAC 的浏览器使用。机库、倒计时与胜利仍由 `compose_broadcast.py` 合成（self-check 保留为生成源）。全部非比赛配乐均为原创，没有剪取正式比赛曲。生成源需要 NumPy 与 SciPy，以及 macOS 的 afconvert 或 ffmpeg 编码 AAC、ffmpeg（或项目环境中的 imageio-ffmpeg）编码 MP3，正常启动应用无需这些音频生成依赖。

```bash
python3 assets/audio/compose_score.py
python3 assets/audio/compose_broadcast.py
bun run test:audio
bun run build
```

音频资源随前端构建复制到 `frontend/dist/assets/audio/`。播放器在解码后测量每首曲子的门限 RMS 响度（400 ms 分块，剔除静音与弱段），把所有提示位（赛前、局内、赛后数据、MVP 与高光）统一到同一目标电平（约 −10 dBFS），没有任何提示位再额外加高。因此用户替换的 `-custom` 曲目即使母带更响或更轻，也会被自动压回同一分贝。提示位切换使用约 1.4 秒的交叉淡入淡出，旧曲在新曲解码完成前继续播放，不会出现静音空档。

## 比赛机械音效

对局使用单个 `frontend/public/assets/audio/match-foley.wav` 样本库。PCM 为 32 kHz 单声道，45 个片段的起点和长度由 `frontend/src/foleyCues.ts` 按采样点记录。原始机械、碰撞、打靶和断电素材使用 OpenAI Sound 为本项目独立生成。比赛视频仅作听感和时间参考，没有截用现场声音、解说或音乐。样本库不含观众欢呼和场馆人声。

- 桌面和联机开赛使用逐秒短音与机械闸门声。同一轮的倒计时快照重复送达时，不重复播报。
- 能量机关按裁判判定播放。打中靶面有实体撞击，点亮扇叶会多一层确认声。已经取得进度后重置会触发失败提示。大、小机关激活与普通打靶的力度和时值不同。
- 机体击毁使用近处的结构撞击和不随镜头距离消失的断电提示，保留原有连击播报。前哨站失效、重建、基地护甲展开、发射机构安装与装配完成也分别有反馈。

- `arenaFoley.ts` 按事件选择供弹、不同口径的发射、装甲受击、结构件、落地、碰撞和回弹采样。底盘滚动、电机、云台、机械臂与飞行器的持续声随负载和速度变化。
- 同一机器人短时间内的重复事件按声源去重。第一视角以驾驶位为听音点，其他镜头跟随取景方向，远处声音经过衰减和低通处理。暂停、换局和回放跳转时停止旧声源。
- 背景音乐仍按播放器音量设置播放，实战时降低音乐电平以留出机械声的空间。音效按 Web Audio 时钟播放，和回放、录制共用总线。
- 日常构建直接使用已打包的 WAV。更换素材时，把 `launcher.wav`、`contact.wav`、`steel.wav`、`drive.wav`、`spin.wav`、`tap.wav` 和 `down.wav` 这七条 48 kHz 源文件放入同一目录，按脚本调整裁切范围，用安装了 NumPy、SciPy、SoundFile 的环境运行 `python3 assets/audio/build_match_foley.py <素材目录>`。更新 WAV 与索引后运行 `bun run test:audio`。原始素材不随游戏发布。
