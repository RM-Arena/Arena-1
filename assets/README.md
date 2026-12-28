# 3D 资产

`blender/build_assets.py` 读取 `config/rules.json`，为两个赛季生成内置机器人、建筑和场地。项目保留 Blender 原生文件，并把运行时 GLB 导出到 `frontend/public/assets/`。

```bash
blender --background --factory-startup --disable-autoexec --python assets/blender/build_assets.py
```

macOS 已安装 Blender 时也可以使用 `/Applications/Blender.app/Contents/MacOS/Blender`。

- 单位为米，机器人前方为 +X。Blender 的 Z 高度在 glTF 导出后成为 Three.js 的 Y。
- `Chassis`、`Turret`、`GunPitch`、`Wheel_*`、`Rotor_*` 和 `ArmorRotor` 是观战端控制的动画节点。
- `TeamPrimary`、`TeamGlow` 材质由前端根据红蓝阵营着色。
- 静态几何体按材质合并，保留动画节点，降低 draw call 数量。
- 地图掩体、坡道和高台读取与 Rust 相同的尺寸；外围设施位于可通行区域之外。
- 原始模型由项目中的 Blender 程序生成，未使用外部下载的角色或地图模型。

内置车的物理参数和机构位姿来自 [MJCF 或 URDF](../models/robots/README.md)。先运行 `python scripts/configure_rmuc2027.py` 生成两季规则、完整 IR 和独立的运动学包络报告，再启动 Blender。构建器读取 `build/robot-models/<id>/ir.json`，以显式轮位、装甲面、枪口和机械臂参数驱动精细模型。没有中间文件的旧工作区仍可用平面配置重建。

修改模型后重新导出，再运行 `bun run build`。修改地图规则还需重新编译 Rust；后端会拒绝使用规则指纹过期的二进制。

当前第四章版本的布局在 `scripts/chapter4_layout.py`，精细模型源在 `blender/chapter4.py`。输出为 `map-rmuc2026-ch4v3.glb`（`ch4v2` 保留给旧回放）、`base-ch4.glb`、`outpost-ch4.glb`、`rune-ch4v2.glb` 和 `tech-core-ch4v2.glb`；帧中的 `arena.asset` 与 `structure_assets` 决定加载哪一版模型，历史回放继续使用旧资产。尺寸来源和未标注部分的处理见 `docs/RULES_IMPLEMENTATION_AUDIT.md`。

新版采用 `spec2026v5`、`spec2027v2` 文件名，旧 GLB 留给历史回放。29 款内置整机和 3 款独立无人机由 `blender/robot_specs.py`、`blender/season2027.py` 和共享构建脚本生成。配置中的 `robot_designs[*].asset` 指向对局加载的 GLB。[2027 检录说明](../docs/ROBOT_INSPECTION_2027.md) 列出对应条款、尺寸和检查边界。

增量构建可指定 `RMUC_ASSETS=robots,structures,map`。机器人可用 `RMUC_ROBOTS=2,3` 筛选。`RMUC_ASSETS=roles` 单独生成按兵种加载的通用模型。省略变量时执行完整构建。历史回放仍按文件中记录的路径读取旧版 GLB。

- 工程和重装的机械臂由 `ArmSlew`、三级 `ArmMastStage`、`ArmLift`、四级 `ArmSlide_*`、`ArmReach`、`ArmWristYaw/Pitch/Roll` 和 `GripperJaw_0/1` 驱动。第二只臂使用 `Aux_` 前缀。`GraspDatum` 标出实际工具末端。
- 双轮足：`LegRF/RB/LF/LB_Upper/Lower` 和 `Wheel_0/1`；五连杆几何保存在 GLB 的 `leg_geometry` extras 中，前端按腿长解算。
- 305 与 2772 使用 `LegR/L_Thigh`、`LegR/L_Shank` 和 `Wheel_0/1`。前端按每侧的 `serial_leg_joints` 和 `wheel_angles` 显示实际姿态，旧快照沿用腿长和 `hip_angle` 解算。髋关节可整周旋转。
- 能量机关在共同轴线两侧各 0.35 m 处各有一个 `RuneFace`。`RuneRotor`、`RuneArm_0..4`、箭头、靶区和激活环分别驱动。灯效使用比赛时间，暂停、倍速与回放定位保持一致。
- 科技核心：`CoreCarriage/Lift/Yaw/Pitch/Roll` 对应装配坐标系的位姿，`CoreUnit` 显示插入的能量单元。

尺寸校验属于采样姿态检查；碰撞体使用低复杂度组合形状。机器人部件与未标注场地细节是本项目的工程设计，未作为赛事完整 CAD 复刻。

## RMUC 2027

### 前哨站与能量机关

`blender/mechanisms2027.py` 生成 `outpost-2027` 和 `rune-2027` 的 Blender 工程与 GLB。观战端按赛季加载这两份模型，2026 仍使用原资产。模型更新不改变比赛规则、碰撞代理或旧回放记录的命中面。

- **前哨站**按图 4-13、4-34 制作。相对中央高地的顶高为 1578 mm，地图已含 100 mm 底座。三块中部装甲共用 `ArmorRotor`，转轴夹角 120°。图纸的 550 mm 节圆用于安装架，面板中心按引擎保留在 296.5 mm 半径及 1116、1216、1316 mm 高度。外壳折边、支架和紧固件按图估计。
- **能量机关**按图 4-31 至 4-33、5-17 至 5-22 制作。五个圆靶绕轴半径 700 mm，靶盘直径 308 mm，有效检测直径 300 mm。每臂的箭头、可击打标记、命中外环、激活中心环和进度灯使用独立材质。由比赛状态决定哪个灯组亮起，红蓝两面互不影响。

只重建这两个模型时运行以下命令。

```sh
RMUC_ASSETS=mechanisms2027 blender --background --factory-startup --disable-autoexec --python assets/blender/build_assets.py
bun test scripts/mechanisms_2027.test.cjs
```

2027 资产源程序为 `blender/season2027.py`（由 `build_assets.py` 加载，复用第四章与制作规范模型的构建函数）。`RMUC_ASSETS=season2027` 只构建 2027 资产，`robots2027`、`map2027` 分别只构建机器人或地图，可再用 `RMUC_ROBOTS=2711,2761` 筛选；不会重新导出 2026 资产。完整构建时，`robots` 与 `map` 也会把 `season` 为 2027 的型号和地图交给这些构建函数。

```bash
RMUC_ASSETS=season2027 blender --background --factory-startup --disable-autoexec --python assets/blender/build_assets.py
```

- 地图 `map-rmuc2027.glb` 读取 `maps.rmuc2027`（由 `scripts/chapter4_2027_layout.py` 生成）。包含：0.3 m 中央高地、靠堡垒一侧的 0.2 m 台阶带和 0.4 m 边沿、两端 12° 坡；0.4 m 装配台（每侧四段坡，依次为 14°、12°、46°、12°）和能量机关龙门；龙门立柱外侧的 0.4 m 机库平台（比装配台高 1.2 m，属于地图网格）；0.2 m 梯形高地和 23° 细阶坡；0.8 m 制高点及其两侧楼梯、0.4 m 转角平台和护墙；0.2 m 公路、11°/15° 坡、起伏路段（70 mm 高，240 mm 间距）；每侧三条隧道（侧墙和顶板）；0.15 m 堡垒、0.2 m 基地台、0.4 m 前哨站台；补给区的工作台（0.75×0.45 m，顶面 0.40 m）和资源岛（6 个能量单元，Ø0.454 m 环，中心高 0.70 m）；飞镖站只作布景。地形顶面在中线处按 1.5° 屋脊式地板分割，高度与引擎地形一致；23° 坡的视觉细阶与 2026 版相同，物理仍为平滑坡。涂装包括队伍色的边界、出发区和增益卡轮廓，以及白色通行标识。资源岛中心待取的能量单元是 `AvailableUnit_<team>`，被抓起时由观战端隐藏。
- 2711、2712、2713 的 `LauncherModule` 包含快拆座、俯仰支架、发射机构、测速模块、弹仓和相机。2711、2712 的外形约为 378 × 303 × 255 mm，轻量 2713 为 378 × 303 × 239 mm，安装前及检录时隐藏。底盘、定位支架和裸云台座保留。臂和云台互锁逻辑见 `simulation/src/interlocks.rs`。
- 重装机器人 2711/2712/2713 的底盘速度参考值均为 2.5 m/s，输入功率仍由物理引擎独立限幅。三个重装型号都带 `turn_speed_loss_per_rad_s: 0.6`：转向时驱动合力按 `1/(1+0.6·|ω|)` 折减，所以边走边转要真的掉速（实测 50 W 直行 1.85 m/s、0.8 rad/s 转向 1.51 m/s、2.0 rad/s 转向 1.24 m/s，约 -33%），其他型号没有这个参数、行为不变。
- 2731、2732、2771、2772 分别复用 304、301、303、305 的驱动构型。哨兵使用加高弹仓。编号由 `ArmorNumber` 显示，运行时按对局席位绘制。前后与左右装甲分开记录安装半径，轮足侧支架只在检录和比赛之间切换。
- 2761、2762、2763 的机库带主控、电源和图传，朝场内为 +X。前侧为镜头，后侧红外端朝向立柱。`DroneBay_<k>` 标出停机坪，`centre_z_m` 给出单机中心高度。机库和无人机分别加载。
- 三款无人机的边长分别为 141、95、120 mm，螺旋桨有上下格栅和连续周壁。`Rotor_0..3` 保留转向。`NavigationBoard` 使用中心一颗和外围六颗 `TeamNavigation` 灯珠，材质独立于装甲和裁判灯条。
- `robot-<型号>-envelope.json` 为逐顶点测量结果。云台按 15° 步进，轮足检查极限行程和收腿翻转，重装收纳时排除快拆发射模块。构建失败会报告超限。机库的检录视图读取同一份报告。
- `referee_hardware.py` 生成裁判模块和仓储姿态，`running_gear.py` 生成轮毂、滚子及悬挂，`robot_bodywork.py` 生成机架和外壳。`robot_surfaces.py` 在刚性组件内部烘焙近场遮蔽。调整造型时可用 `RMUC_ROBOT_AO_SAMPLES=0` 加速预览，正式导出使用默认值 9。
- 2027 中央高地的碰撞网格和外观都沿场地中心脊线切分。装配台顶面、各坡和金属收边共用顶点坐标，高地表面按收边轮廓开孔。堡垒斜坡仍按各边法线等距内缩。
- `blender/gantry2027.py` 生成图 4-27 至 4-30 的装配区边线、龙门、滑台、支撑球铰和机库平台。修改球铰位置时需要一起核对 `frontend/src/CoreStrut.tsx` 的固定端。活动端跟随科技核心升降柱。
- `blender/highpoint2027.py` 按图 4-17 生成八角制高点、两侧楼梯口和变高度护墙。
- `blender/roadway2027.py` 将高地每侧的连续护边、前哨站底座和公路隧道门架连成一个封闭网格，同时生成相邻隧道和坡脚盖板。跨板宽 350 mm，护墙与饰条均在 800 mm 通道以外。用 `bun test scripts/gantry_2027.test.cjs scripts/highpoint_2027.test.cjs scripts/roadway_2027.test.cjs` 检查导出的 GLB。

### 2027 场地与基地校对

- 规则手册图 4-8 至 4-13 分别用于核对安装方向和零件尺寸。底座 1873 × 1609 × 200 mm，772 mm 短面朝场内。底座主轮廓来自 `scripts/chapter4_2027_layout.py`，由 `blender/field2027.py` 生成护边、托翼、检修盖、低位回收口等外观。托翼和紧固件不参与单独碰撞计算。
- `blender/base2027.py` 生成 `base-2027.blend` 和 `base-2027.glb`。顶高 1181 mm，横梁宽 980 mm，检测器倾角 27.5°，引导灯直径 55 mm。三对活动护甲沿局部轴开合。上、下装甲位置对齐引擎，手册没有给出的铰轴、连杆和细节轮廓按图估计。原 2026 基地仍为 `base-ch4.glb`。
- 2026 全国赛第九十三场实拍的步兵近景（04:05）、全场（09:01）和基地（33:45）用于对照表面反光、灯带与装甲配色。地胶和高台贴图由程序生成，纹理通道分别储存高度、粗糙度和明暗。纹理不含实拍画面。
- 地图和基地的 Blender 构建分别可用 `RMUC_ASSETS=map2027` 和 `RMUC_ASSETS=base2027`。改动地形配置后需重建 Rust。实体尺寸与命中验证见 `scripts/base_2027.test.cjs`。

```sh
RMUC_ASSETS=map2027,base2027 blender --background --factory-startup --disable-autoexec --python assets/blender/build_assets.py
node scripts/build_field_surfaces.mjs
bun run build
bun test scripts/base_2027.test.cjs
```

[场地全景](../docs/media/rmuc2027-court-v3.jpg) · [护甲闭合](../docs/media/rmuc2027-base-closed.jpg) · [护甲展开](../docs/media/rmuc2027-base-open.jpg) · [步兵近景](../docs/media/rmuc2027-infantry-v4.jpg)
