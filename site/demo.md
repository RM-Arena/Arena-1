<script setup>
import {withBase} from 'vitepress';
</script>

# 实战画面与操作演示

以下画面来自主分支的最新版本，v0.8.1 安装包仍是上一版界面和场地。两段无声视频由演示对局的回放数据和游戏 3D 渲染器生成。镜头经过选取和剪辑，游戏内的整场 MP4 录像还会包含转播界面和游戏声音。

## 2027 · 从抢高地到攻基地 {#rmuc2027}

<video aria-label="RMUC 2027 默认对局剪辑，红方闪击策略对蓝方 Astra Persistent" controls playsinline preload="none" :src="withBase('/media/current/battle-2027.mp4')" :poster="withBase('/media/current/poster-2027.jpg')"></video>

<a :href="withBase('/media/current/battle-2027.mp4')" download>下载 2027 片段（15 秒，MP4）</a>

这是默认对局。红方使用 **Claude Opus 5.6 · 闪击**，蓝方使用 **GPT63 · Astra Persistent**。开场先跟住红方 3 号，随后无人机击毁蓝方前哨站，步兵在中央高地交火，红方 4 号绕到蓝方基地旁开火。比赛在 26.7 秒结束，红方摧毁了蓝方基地。

![比赛进行中的对战页，右侧数据面板显示所选机器人和红方各机体的血量与金币](/media/current/battle.jpg)

策略在开赛前从画面下方选择。比赛中，中央是战场，右侧工具栏可以打开数据、镜头和录制面板。看 2027 比赛时，先看控制度，再看伤害。只有比赛打满时间才需要比较控制度。[查看 2027 判胜规则](/guide/rules-2027)

## 基地护甲和重型机器人 {#base}

<div class="demo-pair">
  <figure><img loading="lazy" :src="withBase('/media/current/base-closed.jpg')" alt="红方基地模型的六片外壳闭合" /><figcaption>护甲闭合</figcaption></figure>
  <figure><img loading="lazy" :src="withBase('/media/current/base-open.jpg')" alt="红方基地外壳展开、下部装甲露出" /><figcaption>护甲展开</figcaption></figure>
</div>

以上两张是同一机位的模型检视，用于比较护甲的两种状态。切换到[场地位置图](/media/field-2027-guide.svg)，可以对照基地、堡垒和中央装配区的位置。

![红方 1 号双臂重型在资源点取件](/media/current/mining.jpg)

重型把能量单元运往中央装配区。装配解锁发射机构后，它还要回工作台装炮。想看具体装配操作，可查阅[重型驾驶说明](/guide/features#pilot)。

## 从驾驶席看买活与击毁 {#combat}

![红方 7 号哨兵的驾驶视角，自动瞄准锁定蓝方基地装甲](/media/current/pilot.jpg)

第一视角下，准星、血量、弹量和小地图同时可见。观战时按 **4** 可跟随所选机体的视角。要自己驾驶，开赛后按 **P**，选择 **驾驶一台机器人** 与机体。

![红方 3 号花费 180 金币买活，出现光环和返场提示](/media/current/buyback.jpg)

这次红方 3 号在比赛开始后约 15 秒买活，机体上方显示本次花费。费用会随对局变化。回放里可以暂停查看返场位置，再看它几秒后能否继续争点。

## 看完比赛，回到同一个交战点 {#review}

![红方摧毁对方基地后，赛后面板列出两队控制度、击毁数和伤害](/media/current/results.jpg)

在数据面板点「查看对局高光」回看关键交战。MVP 页可以返回数据面板，也可以点「回到战场」准备下一场。完整数据保存在「比赛与回放」。

<div class="demo-pair">
  <figure><img loading="lazy" :src="withBase('/media/current/highlight.jpg')" alt="本场高光片段和交战标记" /><figcaption>对局高光</figcaption></figure>
  <figure><img loading="lazy" :src="withBase('/media/current/mvp.jpg')" alt="红方 7 号哨兵的 MVP 数据卡" /><figcaption>本局 MVP</figcaption></figure>
</div>

## 2026 · 英雄、工程与三台步兵 {#rmuc2026}

<video aria-label="RMUC 2026 对战片段，展示英雄、工程、能量机关与步兵交火" controls playsinline preload="none" :src="withBase('/media/current/battle-2026.mp4')" :poster="withBase('/media/current/poster-2026.jpg')"></video>

<a :href="withBase('/media/current/battle-2026.mp4')" download>下载 2026 片段（10 秒，MP4）</a>

切换到 RMUC 2026 后，每队出战六台。片段中能看到英雄出发、工程取件、无人机激活小能量机关和步兵交战。2026 到时先比较基地血量。详见[两季对照](/guide/seasons)。

[安装桌面版](/guide/getting-started) · [和朋友开房](/guide/features#online) · [开发策略](/guide/strategies)

<style scoped>
video {display:block;width:100%;aspect-ratio:16/9;background:#0b1118;border-radius:10px;margin:20px 0 10px}
.demo-pair {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin:20px 0}
.demo-pair figure {margin:0}
.demo-pair img {border-radius:7px}
.demo-pair figcaption {font-size:14px;color:var(--vp-c-text-2);margin-top:6px;text-align:center}
@media(max-width:600px){.demo-pair{grid-template-columns:1fr}}
</style>
