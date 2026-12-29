---
aside: false
---

<script setup>
import {withBase} from 'vitepress';
</script>

# 实战演示

红方在比赛第 **26.7 秒**就击毁了蓝方基地。这时距离堡垒开放还有两分多钟，基地的大装甲也没打开。看第一段视频时，留意蓝方前哨站和红方两台步兵的去向，就能看懂这场快攻。

两段无声短片都用对局回放和游戏渲染器制作，剪掉了部分过程。文中的秒数按比赛开始后经过的时间计算。画面来自源码版本，v0.8.1 安装包的界面和场地有所不同。

## 2027 从抢高地到攻基地 {#rmuc2027}

<video aria-label="RMUC 2027 对局剪辑，红方闪击策略对蓝方 Astra Persistent" controls playsinline preload="none" :src="withBase('/media/current/battle-2027.mp4')" :poster="withBase('/media/current/poster-2027.jpg')"></video>

<a :href="withBase('/media/current/battle-2027.mp4')" download>下载这段视频（约 15 秒，MP4）</a>

这局由两份**代码策略**交手，红方是 Claude Opus 5.6 · 闪击，蓝方是 GPT63 · Astra Persistent。要在当前源码里试同样的对阵，请在「RM 对战」中手动选好两队。

1. **跟住红方 3 号。** 步兵往中央高地推进，空中的飞行器冲向蓝方前哨站。
2. **看蓝方基地的保护状态。** 前哨站被撞毁后，蓝方失去对己方前哨控制点的完全控制，基地不再免伤。
3. **找红方 4 号。** 其他机器人还在高地交火时，它已经绕到蓝方基地旁。基地上层三块装甲一直露在外面，进攻方此时就能瞄准射击。

![比赛进行中的对战页，右侧数据面板显示所选机器人和红方各机体的血量与金币](/media/current/battle.jpg)

*在自己的对局里打开右侧「数据」，点选机器人，结合顶部双方基地血量，看哪一轮攻击打出了伤害。*

## 驾驶和买活 {#combat}

![红方 7 号哨兵的驾驶视角，自动瞄准锁定蓝方基地装甲](/media/current/pilot.jpg)

*换到红方 7 号的驾驶视角，准星正锁定蓝方基地装甲。开赛后按 <kbd>P</kbd> 可以接管一台地面机器人。键位见[第一视角驾驶](/guide/pilot)。*

![红方 3 号花费 180 金币买活，出现光环和返场提示](/media/current/buyback.jpg)

*第 15 秒，红方 3 号花 180 金币满血返场。跟随机体的光环、箭头和扣款数字说明它选择了买活。*

这笔钱花得值吗？从 3 号阵亡到蓝方基地被毁，只剩约 12 秒。把当时的等级和基地血量代入[复活计算器](/guide/rules-2027#buyback)，可以比较等待免费复活和买活后还能打多久。

## 基地和重型 {#base}

<div class="pair">

![红方基地模型的六片外壳闭合](/media/current/base-closed.jpg)

*大装甲合拢，上层装甲仍露在外面*

![红方基地外壳展开、下部装甲露出](/media/current/base-open.jpg)

*外壳展开，下部三块大装甲也可以命中*

</div>

这场快攻没有等到右图的阶段。比赛进行到 180 秒后，控制着敌方前哨控制点的一方才可以激活敌方堡垒卡，累计占领 10 秒打开大装甲。此后基地能否受到伤害仍取决于前哨控制点，见[怎样打掉基地](/guide/rules-2027#base)。

![红方 1 号双臂重型在资源点取件](/media/current/mining.jpg)

*1 号重型在资源岛取能量单元。如果比赛持续到中后期，完成 3 级装配可以提前解锁 42 mm 发射机构。*

## 赛后 {#review}

![红方摧毁对方基地后，赛后面板列出两队控制度、击毁数和伤害](/media/current/results.jpg)

先看结算原因。基地被摧毁时比赛直接结束，控制度排在前面的一方也可能输。再看双方伤害和击毁数，找出哪段交火改变了局面。

<div class="pair">

![本场高光片段和交战标记](/media/current/highlight.jpg)

*用高光找到关键交火*

![红方 7 号哨兵的 MVP 数据卡](/media/current/mvp.jpg)

*从 MVP 卡片看单机贡献*

</div>

想追踪 4 号是怎么绕过去的，在桌面端「比赛与回放」打开自己录下的[比赛数据](/guide/replays)，把时间线拖到前哨站被毁前，切成俯视或跟随镜头。开启了 [LLM 指挥官](/guide/commanders#desktop)的本机比赛，还可以在「指挥」面板点选历史记录，回到模型改变部署或下发动作的那一刻。

## 2026 英雄、工程和三台步兵 {#rmuc2026}

<video aria-label="RMUC 2026 对战片段，展示英雄、工程、能量机关与步兵交火" controls playsinline preload="none" :src="withBase('/media/current/battle-2026.mp4')" :poster="withBase('/media/current/poster-2026.jpg')"></video>

<a :href="withBase('/media/current/battle-2026.mp4')" download>下载这段视频（约 10 秒，MP4）</a>

这一季每队多一个位置。留意 1 号英雄出发时，2 号工程如何独立取件。空中机器人能开火，片段里它激活了小能量机关。地面交火的三台步兵中，7 号也按步兵规则行动。

2026 到时先比基地剩余血量。想知道两边基地血量相同时为什么要回看前哨有没有被毁过，见[两季对照](/guide/seasons)。
