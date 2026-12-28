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

原来的「训练、对战与回放」拆成了几页，按你要做的事选一页。

<div class="links">

- [在线对战](./online) 开房、选座、托管、重连和联机录像
- [对战与观战](./matches) RM 对战、自由对战、赛前展示、镜头和增益图标
- [第一视角驾驶](./pilot) 键位、补给、重型操作和复活
- [录像、回放与复盘](./replays) 赛后流程、MP4、导入导出回放
- [战场设置与自定义](./settings) 仿真参数、靶场、画质、机器人外观和音乐
- [卡顿与比赛日志](./performance) 排查掉帧、策略超时和停用
- [策略库与排行榜](./library) 战术卡、在线更新、上传和 Elo
- [开发第一份策略](./strategies) 四种训练方式、练习和提交

</div>
