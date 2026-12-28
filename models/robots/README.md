# 机器人建模与编译

每款车使用一个数字目录，目录名与 `rmuc.toml` 的 `[rules]` 表中 `slot` 值一致。内置车以 MJCF 为主。批量编译时，每个数字目录只能放一份源文件，文件名为 `robot.xml` 或 `robot.urdf`。两种格式共用一套降维和检录流程。

建议从结构最接近的样例开始。四轮车可对照 [4 号 MJCF](4/robot.xml)、[4 号参数](4/rmuc.toml) 和 [同款 URDF](../../tools/robot-compiler/examples/urdf/robot.urdf)。轮足车参考 [305 串联腿](305/robot.xml) 和 [304 五连杆](304/robot.xml)，双臂重装参考 [2712](2712/robot.xml)，机库参考 [2761](2761/robot.xml)。

## 从源文件构建

以下命令在仓库根目录执行。改完车型后，先生成两个赛季的配置和各车的中间文件，再重新编译原生引擎。

```sh
.venv/bin/python scripts/configure_rmuc2027.py
cargo build --locked --release --manifest-path simulation/Cargo.toml
```

- `config/rules.json` 中的 `robot_designs` 供模拟器和 SDK 使用。构建脚本还会补齐赛季合规性和装甲检录信息。
- `build/robot-models/<id>/ir.json` 包含统一运动学树 `model` 和带显式几何与电机的 `hardware`。同目录的 `robot-<id>-envelope.json` 记录质量、质心、惯量、装甲下沿和采样包络。
- `.venv/bin/python scripts/configure_rmuc2027.py --check` 只核对已提交配置。模型解析发生在离线构建期，比赛和回放不读取 XML。本次只支持离线导入，在线部署没有自定义物理车型上传入口。

单车调试时可直接调用编译器。默认读取源文件旁的 `rmuc.toml`，也可用 `--sidecar` 指定。省略 `--out` 时结果写到标准输出。

```sh
cargo run --locked --manifest-path tools/robot-compiler/Cargo.toml -- \
  compile models/robots/4/robot.xml --out build/4.json \
  --ir build/4-ir.json --report build/4-envelope.json
cargo run --locked --manifest-path tools/robot-compiler/Cargo.toml -- \
  compile tools/robot-compiler/examples/urdf/robot.urdf --out build/4-urdf.json
cargo run --locked --manifest-path tools/robot-compiler/Cargo.toml -- \
  catalog models/robots --compact --artifacts build/robot-models --out build/catalog.json
```

`--compact` 省略与模拟器兼容默认值相同的字段。单独运行 `catalog` 只生成车型表和指定的中间文件。发布前仍需运行完整配置脚本。

## 坐标、尺寸与语义

长度用米，质量用千克，惯量用 kg·m²。底盘局部坐标为 +X 向前、+Y 向左、+Z 向上。每个连杆位姿相对于父连杆，根名为 `chassis`。MJCF 建议明确写 `<compiler angle="radian"/>`，缺省按度处理。四元数顺序为 `w x y z`，URDF 的 `origin rpy` 用弧度。IR 统一保存弧度与四元数。电机 `user` 中关节速率使用 rad/s 或 m/s，收纳值使用 rad 或 m。

| 内容 | MJCF | URDF |
| --- | --- | --- |
| 运动树 | `worldbody` 下一个根，子 `body` 无关节时固定，每段最多一个 `hinge` 或 `slide` | `fixed`、`continuous`、`revolute`、`prismatic`，每个子连杆恰好一个父关节 |
| 惯量 | `inertial` 给出质量、质心和 `diaginertia` 或 `fullinertia` | `inertial` 内给出 `origin`、`mass` 及对称惯量矩阵 |
| 盒、圆柱和胶囊 | `box.size` 为三轴半长，圆柱和胶囊用半径、半长，支持 `fromto` | 盒用全长，圆柱和胶囊用 `radius` 与全长 `length` |
| 碰撞 | `geom class="collision"`，盒的正 `margin` 编为圆角半径 | `collision`，可在 `[collisions.名称]` 中给 `margin` |
| 特征点 | 有名的 `site` | 名为 `site_名称` 的固定空叶子连杆，半尺寸在 `[sites.名称].size` |
| 执行器 | `motor` 以 `joint` 绑定，`gear` 为标量，`user` 按下文排列 | 关节速率读 `limit.velocity`，弹簧刚度在 `[joints.关节名].stiffness`，电机参数在 `[actuators.关节名]` |

`[rules]` 保存兵种、底盘类型、性能分支、电源、摩擦与效率、检录上限等。MJCF 的 `custom/numeric` 和 `custom/text` 也会合入此表，同名字段只能出现一次。关节名用于选择求解器，建模时沿用样例命名，显式填写关键属性。编译器只实现这里用到的子集，不展开 MuJoCo 默认属性继承、外部包含或插件。

例如 4 号右后悬架使用 60 mm 行程，轮心在车体坐标中高 80 mm，悬挂射线锚点高 170 mm。下列片段位于 `chassis` 下，完整轮组见 [源文件](4/robot.xml)。

```xml
<site name="wheel_mount_rr" pos="-0.18 -0.215 0.17" size="0.001"/>
<body name="suspension_rr" pos="-0.18 -0.215 0.08">
  <joint name="suspension_rr" type="slide" axis="0 0 1"
         range="-0.06 0" stiffness="1867.404" damping="89.233"/>
  <!-- 此处接 wheel_rr，舵轮车中间再接 steer_rr -->
</body>
```

## 机构如何映射到求解器

### 底盘质量与惯量

编译器按关节零位把固定件、轮组和云台的惯量旋转到车体系，用平行轴定理合并，保留车体 X、Y、Z 轴上的对角分量。`childclass="referee"` 标记的裁判模块质量会单独统计。臂连杆的独立质量也参与锁定总量的合成，碰撞体留在运动链上，物理初始化时按收纳姿态扣除，再单独安装每条臂的八段连杆。

首轮迁移时旧目录只提供锁定状态下的整车惯量。迁移时为缺少分件数据的活动轴估算 20 mm 惯性半径，每轴分配 5 g，带臂车因垂向惯量预算较小，分配 0.5 g，同时从根刚体中扣除相应的质量与惯量。这样迁移前后的总量保持一致。新版地面车已在这些初值上按电池盒、轮组、驱动和框架重新分配质量。直接编辑各车的 XML，勿用一次性迁移工具覆盖这些分件数据。

### 行走机构

- **四轮车**按 `rr, rl, fr, fl`（右后、左后、右前、左前）读 `wheel_mount_*`。每支依次为 `suspension_*` 沿 +Z 滑动、可选的 `steer_*` 绕 +Z 转动、`wheel_*` 绕 +Y 转动。轮胎用轴向为 Y 的 `class="wheel"` 圆柱。轮毂角速度与轮半径的乘积决定参考车速。保持射线悬挂，四轮共用行程、刚度和阻尼。
- **串联腿**的 `hip_r → knee_r → wheel_r` 均绕 +Y，连杆沿局部 −Z，左侧用 `_l`。髋、膝和轮毂的 `motor.user` 依次为速率、收纳角、输出侧惯量、堵转力矩、空载角速度、功率和效率。
- **五连杆**用 `hip_rf/knee_rf` 与 `hip_rb/knee_rb` 两条支链共用右轮，左侧用 `lf/lb`。两条支链在采样时按同一轮轴位置求解。

### 机械臂与夹爪

主臂前缀 `arm_`，副臂 `arm2_`。依次为 `slew` 转 Z、`lift` 移 Z、`reach` 移 X、`wrist_yaw` 转 Z、`wrist_pitch` 转 Y、`wrist_roll` 转 X。每段连杆给独立惯量和一个碰撞原语。肩轴对齐 `arm_base`，腕端沿 +X 放置 `arm_grasp_datum`。

两个夹爪子连杆 `jaw_0/1` 同接末腕，初始 Y 偏移为 +28/−28 mm，沿 +Y 对称滑动。仅驱动第一指，第二指用 `equality/joint` 的 `polycoef="0 -1 0 0 0"` 或 URDF `mimic multiplier="-1"` 耦合。臂电机的 `gear` 是传动比，`user` 依次为速率、收纳值、转子惯量、阻尼、速度环增益和电流上限。夹爪控制量归一化到 0–1。

### 云台、装甲与空中系统

- **云台**的 `turret_yaw` 绕 +Z，`gun_pitch` 绕 −Y，`gun_elevator` 沿 +Z。炮口 `muzzle` 的中立位 X、Z 给出前伸和高度。相机点 `camera` 相对中立炮轴定位，工程车使用底盘坐标。读卡点 `rfid` 使用底盘坐标。
- **装甲**的 `armor_0..3` 依次指向 +X、+Y、−X、−Y，原点在受击面中心。局部 X 为外法向，Y、Z 为板面两轴，`size` 后两项为半宽和半高。
- **2026 空中机器人**使用四个或六个 `rotor_*` 和 `rope_anchor`。2027 机库以 `drone_bay_*` 标出停机位，从独立的 `drone_template` 读取单机质量及 `drone_guard` 圆柱尺寸。

## 检录与预览

编译器拒绝非正质量、非正定惯量和网格碰撞。车体最多 32 个碰撞原语，只用盒、圆角盒、球、圆柱或胶囊。装甲法向与 +Z 的夹角为 75°，下沿必须高于地面且不超过 400 mm，四面高差不超过 100 mm。

检录无需 Blender。正向运动学会采样收纳姿态、腿长、云台和臂的工作姿态，并检查质心及赛季包络。报告只覆盖采样姿态和原语，外观网格不参与尺寸测量。精细模型仍需单独检查。视觉网格在 MJCF 中使用 `class="visual"`，在 URDF 中放入 `<visual>`。文件路径相对于模型目录，支持二进制 STL、OBJ 几何和自包含 GLB。

```sh
blender --background --factory-startup --disable-autoexec --python-exit-code 1 \
  --python assets/blender/pack_robot_ir.py -- build/4-ir.json build/4.glb --mesh-root models/robots/4
```

## 复现一次性迁移

以下命令以旧版平面车型表为输入，从模拟器的默认参数补齐显式几何和电机，导出到独立目录。可在末尾加 `4 305 2712` 只导出试点。脚本默认保护已有文件，日常改车直接编辑模型源。

```sh
cargo run --locked --manifest-path tools/robot-compiler/Cargo.toml -- \
  defaults config/rules.json --out build/legacy-defaults.json
.venv/bin/python scripts/export_robot_models.py --defaults build/legacy-defaults.json \
  --output build/migration
```

## 核对编译结果

```sh
cargo test --locked --manifest-path tools/robot-compiler/Cargo.toml
node tools/robot-compiler/tests/rig.cjs
cargo build --release --locked --manifest-path deploy/edge/engine/Cargo.toml --target wasm32-unknown-unknown
node tools/robot-compiler/tests/trajectory.mjs
```

`rig.cjs` 需要 Blender、前端依赖和上文生成的 IR。`trajectory.mjs` 默认比较原生与网页端的完整帧。可追加旧版 `rmuc-sim` 和 `arena_web.wasm` 的路径，比对迁移前后的轨迹与体积。跨构建比较仅排除引擎源码指纹，同一构建的两端必须连指纹也一致。

规则文件的有效内容保持一致时，生成器沿用原数值表示与键顺序。源码改动会更新 `engine_hash`。历史回放可直接观看，严格复验仍需与记录匹配的引擎和规则。可通过 `RMUC_SIM_BINARY` 指向存档引擎。
