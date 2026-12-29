---
title: 功能索引
prev: false
next: false
aside: false
---

<script setup>
import {onMounted} from 'vue';
import {useRouter,withBase} from 'vitepress';
// This page used to hold everything below. Links to its old sections still land in the right place.
const moved={'online':'online','pilot':'pilot','highlights':'replays#highlights','match-log':'performance#match-log','performance':'performance','free-battle':'matches#free-battle'};
const router=useRouter();
onMounted(()=>{const to=moved[decodeURIComponent(location.hash.slice(1))];if(to)router.go(withBase('/guide/'+to));});
</script>

# 功能索引

## 开一场比赛

<div class="links">

- [安装与第一场比赛](./getting-started) 用两支内置队伍开赛，熟悉比分和观战镜头
- [对战与观战](./matches) 在 RM 对战选整队策略，在自由对战逐台配卡，查看赛前展示和增益图标
- [第一视角驾驶](./pilot) 接管地面机器人，查键位、补给、装配和复活操作
- [在线对战](./online) 和朋友开房、选座，了解托管、重连和联机录像
- [战场设置与自定义](./settings) 调整仿真参数、靶场、画质、机器人外观和音乐

</div>

## 看懂一场比赛

<div class="links">

- [实战演示](/demo) 通过两段短片认识 2027 和 2026 的打法
- [两季对照](./seasons) 比较阵容、场地和判胜顺序
- [2027 规则图解](./rules-2027) 试算控制度、基地保护和复活费用
- [机器人型号](./robots) 按赛季看底盘、质量和参考速度
- [录像、回放与复盘](./replays) 导出 MP4，播放对局数据，换视角重看关键交火
- [卡顿与比赛日志](./performance) 排查掉帧、策略超时和停用原因

</div>

## 让 AI 参赛

想离线看 AI 对战，选已有的代码策略即可。想让模型在战中决策，需要[从源码运行](./development)。v0.8.1 安装包没有战中模型设置。

<div class="links">

- [策略库与排行榜](./library) 浏览战术卡、更新策略库、上传版本，查看 Elo
- [开发第一份策略](./strategies) 创建任务、练习、看回放，提交代码策略
- [战中模型设置](./commanders#desktop) 为红蓝双方选择模型，调整调用间隔和上限
- [单层指挥与双层指挥](./commanders#dual) 分清全局目标、战术分工与脚本执行
- [实时作战模式](./commanders#realtime) 比较端到端实时、多智能体与混合控制
- [异步作战接口](./combat) 用 Python 协程或外部程序接收观测、发送动作
- [命令行与强化学习](./cli) 跑批量对战和训练环境，检验回放

</div>
