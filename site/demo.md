---
aside: false
---

<script setup>
import {withBase} from 'vitepress';
</script>

# 实战演示

画面来自主分支的最新版本。v0.8.1 安装包还是上一版界面和场地。两段无声视频由对局的回放数据和游戏渲染器生成，经过选镜头和剪辑。

## 2027：从抢高地到攻基地 {#rmuc2027}

<video aria-label="RMUC 2027 对局剪辑，红方闪击策略对蓝方 Astra Persistent" controls playsinline preload="none" :src="withBase('/media/current/battle-2027.mp4')" :poster="withBase('/media/current/poster-2027.jpg')"></video>

<a :href="withBase('/media/current/battle-2027.mp4')" download>下载这段视频（15 秒，MP4）</a>

红方是 Claude Opus 5.6 · 闪击，蓝方是 GPT63 · Astra Persistent。先跟住红方 3 号。无人机随后击毁蓝方前哨站，步兵在中央高地交火，红方 4 号绕到蓝方基地旁开火。第 26.7 秒，蓝方基地被摧毁。

![比赛进行中的对战页，右侧数据面板显示所选机器人和红方各机体的血量与金币](/media/current/battle.jpg)

*中央是战场，右侧工具栏打开数据、镜头和录制面板。*

## 驾驶和买活 {#combat}

![红方 7 号哨兵的驾驶视角，自动瞄准锁定蓝方基地装甲](/media/current/pilot.jpg)

*第一视角里能看到准星、血量、弹量和小地图。开赛后按 P 接管一台，见[第一视角驾驶](/guide/pilot)。*

![红方 3 号花费 180 金币买活，出现光环和返场提示](/media/current/buyback.jpg)

*第 15 秒，红方 3 号花 180 金币立刻返场。费用随时间和等级上涨。*

## 基地和重型 {#base}

<div class="pair">

![红方基地模型的六片外壳闭合](/media/current/base-closed.jpg)

*大装甲合拢*

![红方基地外壳展开、下部装甲露出](/media/current/base-open.jpg)

*大装甲打开*

</div>

在敌方堡垒里停留 10 秒，才能打开对方基地的大装甲，见[怎样打掉基地](/guide/rules-2027#base)。

![红方 1 号双臂重型在资源点取件](/media/current/mining.jpg)

*重型在资源岛取能量单元，再运去装配。装配到 3 级后，42 mm 发射机构解锁。*

## 赛后 {#review}

![红方摧毁对方基地后，赛后面板列出两队控制度、击毁数和伤害](/media/current/results.jpg)

<div class="pair">

![本场高光片段和交战标记](/media/current/highlight.jpg)

*对局高光*

![红方 7 号哨兵的 MVP 数据卡](/media/current/mvp.jpg)

*本局 MVP*

</div>

## 2026：英雄、工程和三台步兵 {#rmuc2026}

<video aria-label="RMUC 2026 对战片段，展示英雄、工程、能量机关与步兵交火" controls playsinline preload="none" :src="withBase('/media/current/battle-2026.mp4')" :poster="withBase('/media/current/poster-2026.jpg')"></video>

<a :href="withBase('/media/current/battle-2026.mp4')" download>下载这段视频（10 秒，MP4）</a>

2026 每队六台。片段里有英雄出发、工程取件、无人机激活小能量机关和步兵交战。到时先比基地血量，见[两季对照](/guide/seasons)。
