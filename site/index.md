---
layout: home
title: Arena-1 机器人策略对战
description: 用 v0.8.0 实战画面认识 RMUC 2027 和 2026。在线开房，接管机器人，或编写 Python 策略指挥整队。
hero:
  name: Arena-1
  text: 亲自驾驶，或指挥整队
  tagline: v0.8.0 正式版 · 和朋友在线打 5v5，也可以在桌面端训练 Python 策略、离线对战和复盘。
  image:
    src: /media/v0.8.0/skirmish.jpg
    alt: RMUC 2027 中央高地上，红方 4 号步兵和蓝方 7 号哨兵近距离交火
  actions:
    - theme: brand
      text: 打开在线大厅
      link: https://arena-1-match.sergiudm.chatgpt.site/
    - theme: alt
      text: 下载桌面版
      link: https://github.com/RM-Arena/Arena-1/releases/tag/v0.8.0
    - theme: alt
      text: 观看实战片段
      link: /demo
features:
  - title: 第一次看比赛
    details: 从基地、前哨站和控制点入手，看懂 2027 的胜负判定。
    link: /guide/what-is-arena
    linkText: 认识比赛
  - title: 邀请好友对打
    details: 分享 6 位房间码，选定驾驶席，让 Astra 或单机策略卡接管空位。
    link: /guide/features#online
    linkText: 创建房间
  - title: 让 Agent 开发策略
    details: 从任务目录写出第一份策略，再通过练习、对战和回放改进打法。
    link: /guide/strategies
    linkText: 开始训练
---

## 先看一场 2027 对战

下图左边是红方基地，右边是蓝方基地。先看两边的前哨站，再观察中央高地。开场时，步兵和哨兵抢占卡片，重型机器人前往资源点取件，空中机器人从机库出发。

[![v0.8.0 的 RMUC 2027 场地全景，包含基地、中央高地、前哨与装配区](/media/v0.8.0/field.jpg)](/guide/rules-2027)

**想亲自试一局？** 进入桌面版「RM 对战」，保留默认的 Astra Persistent 阵容，选择是否录像，再点「仅观战」。按 **F** 全屏，开赛后按 **P** 可选机驾驶。[安装与第一场比赛](/guide/getting-started)

## 从房间到复盘

<div class="arena-previews">

[![在线大厅中红方由 Astra 指挥，蓝方使用单机策略卡](/media/v0.8.0/room.jpg)](/guide/features#online)

[![第一视角驾驶红方 3 号，蓝方前哨站被摧毁](/media/v0.8.0/pilot.jpg)](/guide/features#pilot)

</div>

在线大厅支持 RMUC 2027。桌面版还支持 2026、自由对战、训练和赛后回放。2027 到时先比较控制度，2026 到时先比较基地血量。详见[两季对照](/guide/seasons)、[赛后高光](/guide/features#highlights)和[术语速查](/guide/glossary)。

## 开发与反馈

- 想修改场地、仿真或界面，可以从[源码运行](/guide/development)，再看[系统架构](/development/architecture)。
- 想分享策略，请提交到 [Arena-Strategies](https://github.com/RM-Arena/Arena-Strategies)。应用问题可在 [GitHub Issues](https://github.com/RM-Arena/Arena-1/issues) 反馈。

Arena-1 按固定版本的比赛规则进行仿真，未实现飞镖、雷达与电子对抗，2026 的哨兵位置按步兵运行。**禁止商用，仅供非商业学习与教学使用。** 详见[许可证与素材说明](/license)。

<style>
.VPHome .VPHero .image-container {
  width:100%; max-width:590px; height:auto; aspect-ratio:16/9; transform:none;
  border-radius:14px; overflow:hidden;
  box-shadow:0 14px 38px rgba(13,24,47,.17),0 0 0 1px rgba(121,144,166,.25)
}
.VPHome .VPHero .image-container .image-src {width:100%;height:100%;max-width:none;max-height:none;object-fit:cover}
.VPHome .VPHero .image {margin:0 auto 24px;width:100%;align-items:center}
.VPHome .VPHero.has-image .tagline {font-size:18px;line-height:1.65}
.VPHome .arena-previews {display:grid;grid-template-columns:1fr 1fr;gap:18px}
.VPHome .arena-previews p {margin:0}
.VPHome .vp-doc img {border-radius:9px;width:100%}
@media(min-width:960px){
  .VPHome .VPHero.has-image .main {width:47%;max-width:none;padding-right:24px;align-self:center}
  .VPHome .VPHero .image {width:53%;margin:0}
  .VPHome .VPHero.has-image .text {font-size:clamp(29px,3.05vw,41px);line-height:1.3;margin-top:6px}
  .VPHome .VPHero.has-image .name {font-size:clamp(46px,5vw,64px);line-height:1.1}
}
@media(max-width:680px){
  .VPHome .arena-previews {grid-template-columns:1fr}
  .VPHome .VPHero.has-image .tagline {font-size:16px}
}
</style>
