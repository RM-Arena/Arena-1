<script setup lang="ts">
import {computed,ref} from 'vue';
import {withBase} from 'vitepress';
import {data} from './rules.data';
const LOBBY='https://arena-1-match.sergiudm.chatgpt.site/',REPO='https://github.com/RM-Arena/Arena-1';
const ways=[
  {title:'看一局 AI 对战',text:'装好桌面版，保留默认的两支策略，点「开始对战」。不用写代码，也不用准备硬件。',link:'/guide/getting-started',go:'安装与第一场比赛',image:'/media/current/battle.jpg',alt:'比赛进行中，右侧面板列出红方各机体的血量和金币'},
  {title:'和朋友打 5v5',text:'在浏览器里开房，把 6 位房间码发给朋友。每人开一台地面机器人，空位交给策略。',link:'/guide/online',go:'开房与入座',image:'/media/current/room.jpg',alt:'在线房间，红蓝两队的席位、型号和准备状态'},
  {title:'自己下场开一台',text:'开赛后按 P 接管。鼠标转云台，右键辅助瞄准，队友继续按策略行动。',link:'/guide/pilot',go:'键位与驾驶',image:'/media/current/pilot.jpg',alt:'第一视角驾驶哨兵，准星锁定蓝方基地'},
  {title:'写一份策略',text:'训练页会生成完整的任务目录，交给 Agent 或自己动手。程序每 0.1 秒看一次场上情况，再给出动作。',link:'/guide/strategies',go:'开发第一份策略',image:'/media/current/blitz-plan.jpg',alt:'策略库里闪击策略的比赛节奏、路线与分工'},
];
const active=ref(0);
const WORK:Record<string,[string,string]>={'1':['重型','搬运能量单元、装配科技核心，解锁后换上 42 mm 炮。'],'3':['步兵','抢点、交火，能登上高地台阶。'],'4':['步兵','折叠后可以穿过低矮隧道。'],'6':['空中系统','一座机库放飞 2 到 4 架飞行器，靠撞击拆前哨和基地。'],'7':['哨兵','全自动，在进攻、防御、移动三种姿态间切换。']};
const team=computed(()=>Object.entries(data.lineup['2027']).map(([slot,model])=>({slot,robot:data.robots.find(r=>r.slot===model)!,work:WORK[slot]})));
const map=[
  ['认识比赛',[['从零认识 Arena-1','/guide/what-is-arena'],['2027 规则图解','/guide/rules-2027'],['2027 与 2026 对照','/guide/seasons'],['机器人型号','/guide/robots'],['术语速查','/guide/glossary']]],
  ['使用指南',[['安装与第一场比赛','/guide/getting-started'],['在线对战','/guide/online'],['对战与观战','/guide/matches'],['第一视角驾驶','/guide/pilot'],['录像、回放与复盘','/guide/replays'],['常见问题','/guide/faq']]],
  ['策略开发',[['开发第一份策略','/guide/strategies'],['策略库与排行榜','/guide/library'],['命令行与强化学习','/guide/cli']]],
  ['参与开发',[['从源码运行','/guide/development'],['系统架构','/development/architecture'],['构建与发布','/development/releases'],['许可证与素材','/license']]],
] as const;
</script>

<template>
  <div class="home">
    <section class="hero">
      <picture><source media="(max-width:900px)" :srcset="withBase('/art/duel-tall.webp')" width="1280" height="1080"><img :src="withBase('/art/duel-wide.webp')" alt="红方 3 号轮足步兵与蓝方 1 号双臂重型隔着红蓝灯条对峙" width="2880" height="1480" fetchpriority="high"></picture>
      <div class="hero-text">
        <h1>亲自驾驶，<br>或指挥整队</h1>
        <p>Arena-1 是改编自 RoboMaster 超级对抗赛的机器人对战平台。和朋友在线打 5v5，或者写一份 Python 策略，让五台机器人自己打完七分钟。</p>
        <div class="hero-go"><a class="go" :href="LOBBY" target="_blank" rel="noreferrer">打开在线大厅</a><a class="line" :href="REPO+'/releases/latest'" target="_blank" rel="noreferrer">下载桌面版</a></div>
        <small>v{{data.version}}，支持 macOS、Windows 和 Linux。仅供非商业学习使用。</small>
      </div>
    </section>

    <section class="ways wrap" aria-labelledby="ways">
      <h2 id="ways">从哪里开始</h2>
      <ol>
        <li v-for="(w,i) in ways" :key="w.link" :class="{on:i===active}">
          <a class="way" :href="withBase(w.link)" @mouseenter="active=i" @focus="active=i"><span class="bars" :class="{on:i===active}">{{w.title}}</span></a>
          <div class="way-panel">
            <img :src="withBase(w.image)" :alt="w.alt" width="1920" height="1203" loading="lazy">
            <p>{{w.text}}</p><a class="more" :href="withBase(w.link)" tabindex="-1" aria-hidden="true">{{w.go}}</a>
          </div>
        </li>
      </ol>
    </section>

    <section class="match">
      <video :src="withBase('/media/current/battle-2027.mp4')" :poster="withBase('/media/current/poster-2027.jpg')" controls playsinline muted preload="none" aria-label="RMUC 2027 对局剪辑，闪击策略对 Astra Persistent"></video>
      <div class="wrap match-text">
        <h2>一局 26.7 秒的快攻</h2>
        <p>红方是 Claude Opus 5.6 写的「闪击」，蓝方是 GPT63 写的 Astra Persistent。无人机先撞毁蓝方前哨站，步兵在中央高地交火，红方 4 号绕到蓝方基地旁开火。比赛中没有人操作，也没有调用语言模型，场上运行的是两份写好的 Python 程序。</p>
        <a class="more" :href="withBase('/demo')">更多实战画面</a>
      </div>
    </section>

    <section class="team wrap" aria-labelledby="team">
      <header><h2 id="team">每方五个位置</h2><p>编号是队内身份，每个位置都有几种型号可选。时间到先比控制度，基地被毁立即结束。</p></header>
      <ul>
        <li v-for="t in team" :key="t.slot">
          <img :src="withBase(`/art/robots/${t.robot.slot}.webp`)" :alt="`${t.robot.code} ${t.robot.name}`" width="280" height="240" loading="lazy">
          <h3><b class="bars on red">{{t.slot}}</b>{{t.work[0]}}</h3><p>{{t.work[1]}}</p>
        </li>
      </ul>
      <p class="team-more"><a class="more" :href="withBase('/guide/rules-2027')">看懂 2027 规则</a><a class="more" :href="withBase('/guide/robots')">全部机器人型号</a></p>
    </section>

    <section class="code">
      <div class="wrap">
        <div class="code-text">
          <h2>一个函数，指挥全队</h2>
          <p>策略是一个 Python 函数。引擎每 0.1 秒把允许看到的情况交给它，它返回每台机器人的移动、瞄准和开火。</p>
          <p>在训练页创建任务，把 <code>AGENT_TASK.md</code> 交给 Agent。练习、看回放、改一个问题，再提交，截止前最后一版就是参赛版本。</p>
          <a class="more" :href="withBase('/guide/strategies')">开发第一份策略</a><a class="more" :href="withBase('/guide/cli')">命令行与强化学习</a>
        </div>
        <div class="vp-doc code-block"><slot/></div>
      </div>
    </section>

    <footer class="foot wrap">
      <nav v-for="[title,links] in map" :key="title" :aria-label="title"><h2>{{title}}</h2><a v-for="[text,link] in links" :key="link" :href="withBase(link)">{{text}}</a></nav>
      <p>禁止商用，仅供非商业学习与教学使用。本项目独立开发，不代表赛事方或商标权利人。未实现飞镖、雷达与电子对抗。<br>策略请提交到 <a href="https://github.com/RM-Arena/Arena-Strategies">Arena-Strategies</a>，应用问题请到 <a :href="REPO+'/issues'">GitHub Issues</a> 反馈。</p>
    </footer>
  </div>
</template>

<style scoped>
.home{color:var(--vp-c-text-1)}
.wrap{width:min(1240px,100% - 48px);margin-inline:auto}
h1,h2,h3{color:var(--strong);text-wrap:balance}
h2{font-size:clamp(28px,3vw,40px);font-weight:600;line-height:1.25}
.more{display:inline-block;padding-bottom:2px;font-size:16px;font-weight:500;color:var(--strong);background:linear-gradient(currentColor,currentColor) left bottom/100% 1px no-repeat;transition:background-size var(--mid) var(--ease)}
.more:hover{background-size:0 1px;background-position:right bottom}

/* The first screen is always the dark room of the game, whichever theme the pages use. */
.hero{position:relative;height:clamp(600px,51.4vw,900px);margin-top:calc(var(--vp-nav-height)*-1);overflow:hidden;background:#08090b;color:#eceae5}
.hero picture,.hero img{position:absolute;inset:0;width:100%;height:100%}
.hero img{object-fit:cover;object-position:50% 42%}
.hero-text{position:absolute;inset:0;display:grid;align-content:center;justify-items:center;width:min(40vw,660px);margin:auto;padding-top:24px;text-align:center}
.hero h1{font-size:clamp(38px,4.4vw,72px);font-weight:600;line-height:1.16;letter-spacing:.01em;color:#f4f2ed}
.hero p{max-width:29em;margin:22px 0 32px;font-size:clamp(15px,1.25vw,18px);line-height:1.75;color:#c6c6c8;text-wrap:balance}
.hero-go{display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:14px}
.hero-go .line{display:grid;place-items:center;height:60px;padding:0 26px;font-size:17px;font-weight:500;color:#eceae5;background:rgba(255,255,255,.08);transition:background-color var(--fast)}
.hero-go .line:hover{background:rgba(255,255,255,.16)}
.hero small{margin-top:24px;text-wrap:balance;font-size:14px;color:#96989e}

.ways{padding:clamp(72px,8vw,120px) 0;position:relative}
.ways ol{position:relative;display:grid;align-content:center;gap:4px;min-height:min(46vw,560px);margin:16px 0 0;padding:0;list-style:none}
.way{display:inline-block;padding:9px 0;font-weight:600;font-size:clamp(28px,2.9vw,42px);line-height:1.3;color:var(--vp-c-text-3)}
.way .bars{display:inline-block;margin-left:-22px;padding:2px 22px;--bar:5px}
.on>.way{color:var(--strong)}
.way-panel{position:absolute;top:0;right:0;bottom:0;width:56%;display:grid;grid-template-rows:1fr auto;grid-template-columns:1fr auto;gap:16px 28px;align-items:start;opacity:0;visibility:hidden;transition:opacity var(--mid),visibility var(--mid)}
.on>.way-panel{opacity:1;visibility:visible}
.way-panel img{grid-column:1/-1;width:100%;height:100%;min-height:0;object-fit:cover;object-position:50% 0}
.way-panel .more{justify-self:start}
.way-panel p{font-size:16px;line-height:1.75;color:var(--vp-c-text-2);max-width:32em}

.match{background:#08090b;color:#c6c6c8}
.match video{display:block;width:100%;max-height:min(88vh,860px);aspect-ratio:16/9;object-fit:cover;background:#000}
.match-text{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:12px 48px;padding:48px 0 72px}
.match h2,.match .more{color:#f4f2ed}.match p{font-size:17px;line-height:1.8}.match .more{grid-column:2;justify-self:start}

.team{padding:clamp(72px,8vw,120px) 0}
.team header{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:12px 48px;align-items:end}
.team header p{font-size:17px;line-height:1.75;color:var(--vp-c-text-2)}
.team ul{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;margin:36px 0 28px;padding:0;list-style:none}
.team li{padding:22px 18px 24px;background:var(--panel)}
.team li img{width:100%;height:190px;object-fit:contain}
.team h3{display:flex;align-items:center;gap:12px;margin-top:20px;font-size:20px;font-weight:600}
.team h3 b{padding:4px 12px;font:700 26px/1 var(--plate);--bar:3px}
.team li p{margin-top:10px;font-size:15px;line-height:1.7;color:var(--vp-c-text-2)}
.team-more{display:flex;flex-wrap:wrap;gap:12px 32px}

.code{background:var(--panel)}
.code .wrap{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:48px;align-items:center;padding:clamp(64px,7vw,104px) 0}
.code-text{display:grid;gap:16px;justify-items:start}
.code-text p{font-size:17px;line-height:1.8;color:var(--vp-c-text-2)}
.code-text code{padding:2px 6px;font:14px var(--vp-font-family-mono);color:var(--vp-c-text-1);background:var(--veil-2)}
.code-block :deep(div[class*=language-]){margin:0;background:var(--vp-c-bg)}

.foot{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:40px 24px;padding:72px 0 56px}
.foot h2{margin-bottom:14px;font-size:16px}
.foot nav a{display:block;padding:5px 0;font-size:15px;line-height:1.6;color:var(--vp-c-text-2)}.foot nav a:hover{color:var(--strong)}
.foot p{grid-column:1/-1;padding-top:24px;border-top:1px solid var(--vp-c-divider);font-size:14px;line-height:1.9;color:var(--vp-c-text-3)}
.foot p a{color:var(--vp-c-text-2);text-decoration:underline;text-underline-offset:3px}

@media(max-width:900px){
  .hero{display:flex;flex-direction:column-reverse;height:auto;padding-top:calc(var(--vp-nav-height) + 28px)}
  .hero picture,.hero img{position:static;height:auto}.hero picture{margin-top:-28px}
  .hero-text{position:relative;z-index:1;inset:auto;width:min(560px,100% - 48px);padding:0}
  .hero h1{font-size:clamp(38px,10.5vw,60px)}.hero p{margin:16px 0 24px;font-size:16px}
  .hero small{margin-top:18px}
  .ways ol{min-height:0;gap:48px;margin-top:28px}
  .way{padding:0 0 14px;font-size:26px;color:var(--strong)}.way .bars{background-size:4px 58%,4px 58%}
  .way-panel{position:static;width:auto;opacity:1;visibility:visible;grid-template-columns:1fr}.way-panel img{height:auto;aspect-ratio:16/10}
  .match-text,.team header,.code .wrap{grid-template-columns:minmax(0,1fr);gap:16px}.match .more{grid-column:1}
  .code .wrap{gap:32px}
  .team ul{grid-template-columns:1fr 1fr}.team li:first-child{grid-column:1/-1}.team li img{height:150px}.team li:first-child img{height:210px}
  .foot{grid-template-columns:1fr 1fr}
}
</style>
