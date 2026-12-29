<script setup lang="ts">
import {computed,ref} from 'vue';
import {withBase} from 'vitepress';
import {data} from './rules.data';
import {sections} from '../navigation';
const LOBBY='https://arena-1-match.sergiudm.chatgpt.site/',REPO='https://github.com/RM-Arena/Arena-1';
const ways=[
  {title:'代码策略',caption:'代码每 0.1 秒读取一次观测',text:'编程 Agent 可以在赛前修改和测试代码。开赛后 Python 根据战况下令，无需模型服务。',link:'/guide/strategies',go:'写第一份策略',image:'/media/current/blitz-plan.jpg',alt:'策略库里展示闪击策略的阶段目标和行进路线'},
  {title:'单层指挥',caption:'一个模型决定三台机器人的分工',text:'基地遇袭时，谁回防，谁继续前压？模型给步兵和哨兵分配任务，Astra 脚本执行移动、瞄准和补给。',link:'/guide/commanders#single',go:'查看可选任务',image:'/media/commanders/single.jpg',alt:'红方 4 号收复前哨，7 号守高地，3 号侧袭基地'},
  {title:'双层指挥',caption:'全局模型定目标，战术模型调兵',text:'红方在第 10.9 秒改为收复己方前哨。到第 14.1 秒，前线收到第二版战略下的分工。两次决策之间，机器人照常行动。',link:'/guide/commanders#dual',go:'对照两层决策',image:'/media/commanders/dual.jpg',alt:'红方 Sol 与 Luna 的战略、战术和机位任务记录'},
  {title:'端到端实时',caption:'模型直接操作五个机位',text:'模型可以读取紧凑的数值或一张战术图，逐台输出移动、瞄准、开火和飞行指令。程序收到完整的一行就能交给引擎采样。',link:'/guide/commanders#realtime',go:'看模型收到的画面',image:'/media/commanders/vision.jpg',alt:'红方视觉模型直接操作五个机位，右侧列出每条操作的耗时'},
  {title:'多智能体',caption:'五个会话，各看各的视野',text:'一台机器人发现敌情，发出求援或推进信号。队友在下一轮收到消息，再根据自己的视野决定是否支援。',link:'/guide/commanders#multi',go:'了解队内通信',image:'/media/commanders/multi.jpg',alt:'蓝方五个智能体各自下令，右侧按机位列出收到和发出的信号'},
  {title:'混合控制',caption:'让模型和脚本一起上场',text:'这场比赛里，模型直控 3 号步兵和 7 号哨兵，其他三台交给脚本。某台直控机器人的指令过期时，脚本接手该机位。',link:'/guide/commanders#hybrid',go:'选择直控机位',image:'/media/commanders/hybrid.jpg',alt:'右侧控制来源分别显示模型和脚本，3、7 号由模型直控'},
];
const active=ref(2);
const way=computed(()=>ways[active.value]);
const WORK:Record<string,[string,string]>={'1':['重型','取件、装配科技核心，发射器装好并解锁后能发射 42 mm 弹丸。'],'3':['步兵','抢点、交火，能登上高地台阶。'],'4':['步兵','折叠后可以穿过低矮隧道。'],'6':['空中系统','一座机库放飞 2 到 4 架飞行器，靠撞击拆前哨和基地。'],'7':['哨兵','在进攻、防御和移动姿态间切换，支援交火或回防。']};
const team=computed(()=>Object.entries(data.lineup['2027']).map(([slot,model])=>({slot,robot:data.robots.find(r=>r.slot===model)!,work:WORK[slot]})));
</script>

<template>
  <div class="home">
    <section class="hero">
      <picture><source media="(max-width:900px)" :srcset="withBase('/art/duel-tall.webp')" width="1280" height="1080"><img :src="withBase('/art/duel-wide.webp')" alt="红方 3 号轮足步兵与蓝方 1 号双臂重型隔着红蓝灯条对峙" width="2880" height="1480" fetchpriority="high"></picture>
      <div class="hero-text">
        <h1>谁来指挥<br>这支战队？</h1>
        <p>Arena-1 改编自 RoboMaster 超级对抗赛。亲自驾驶一台机器人，或让你写的策略和实时模型同场交手。</p>
        <div class="hero-go"><a class="go" :href="withBase('/guide/getting-started')">开始第一局</a><a class="line" :href="LOBBY" target="_blank" rel="noreferrer">在线约战</a></div>
        <small><a :href="REPO+'/releases/latest'">下载桌面版 v{{data.version}}</a> · <a :href="withBase('/guide/commanders#desktop')">配置 LLM 指挥官</a></small>
      </div>
    </section>

    <section class="ways wrap" aria-labelledby="ways">
      <h2 id="ways">六种指挥方式</h2>
      <p class="lead">红蓝双方可以分别选择。第一次看比赛，直接用内置代码策略，无需 API 密钥。</p>
      <div class="compare">
        <div class="choices" role="group" aria-label="对照六种指挥方式">
          <button v-for="(w,i) in ways" :key="w.link" class="bars" :aria-pressed="active===i" aria-controls="way-preview" @click="active=i">
            <span>{{String(i+1).padStart(2,'0')}}</span>{{w.title}}
          </button>
        </div>
        <div id="way-preview" class="way-panel" aria-live="polite">
          <img :src="withBase(way.image)" :alt="way.alt" width="1580" height="990" loading="lazy">
          <h3>{{way.caption}}</h3>
          <p>{{way.text}}</p><a class="more" :href="withBase(way.link)">{{way.go}}</a>
        </div>
      </div>
    </section>

    <section class="match">
      <video :src="withBase('/media/current/battle-2027.mp4')" :poster="withBase('/media/current/poster-2027.jpg')" controls playsinline muted preload="none" aria-label="RMUC 2027 对局剪辑，闪击策略对 Astra Persistent"></video>
      <div class="wrap match-text">
        <h2>26.7 秒，基地被攻破</h2>
        <p>红方「闪击」的无人机先撞毁蓝方前哨站。蓝方 Astra 还在高地交火，红方 4 号已绕到基地侧面。双方从头到尾都由赛前写好的代码策略控制。</p>
        <a class="more" :href="withBase('/demo')">更多实战画面</a>
      </div>
    </section>

    <section class="team wrap" aria-labelledby="team">
      <header><h2 id="team">2027 赛季的五个位置</h2><p>看机位号就能认出每台机器人的分工。七分钟到时先比控制度，基地被毁则提前结束。</p></header>
      <ul>
        <li v-for="t in team" :key="t.slot">
          <img :src="withBase(`/art/robots/${t.robot.slot}.webp`)" :alt="`${t.robot.code} ${t.robot.name}`" width="280" height="240" loading="lazy">
          <h3><b class="bars on red">{{t.slot}}</b>{{t.work[0]}}</h3><p>{{t.work[1]}}</p>
        </li>
      </ul>
      <p class="team-more"><a class="more" :href="withBase('/guide/rules-2027')">看懂 2027 规则</a><a class="more" :href="withBase('/guide/robots')">全部机器人型号</a><a class="more" :href="withBase('/guide/pilot')">自己驾驶一台</a></p>
    </section>

    <section class="code">
      <div class="wrap">
        <div class="code-text">
          <h2>从一条移动指令开始</h2>
          <p>这份 Python 策略让两台步兵沿场地长边向对方推进。红蓝双方从相反的方向出发，所以先检查自己在哪一侧。</p>
          <p>在「训练」里创建任务，把 <code>AGENT_TASK.md</code> 交给编程 Agent。练习后打开回放，找出第一处偏离计划的动作，改好再试。</p>
          <a class="more" :href="withBase('/guide/strategies')">开发第一份策略</a><a class="more" :href="withBase('/guide/combat')">接入自己的 Agent</a>
        </div>
        <div class="vp-doc code-block"><slot/></div>
      </div>
    </section>

    <footer class="foot wrap">
      <nav v-for="group in sections" :key="group.text" :aria-label="group.text"><h2>{{group.text}}</h2><a v-for="{text,link} in group.items" :key="link" :href="withBase(link)">{{text}}</a></nav>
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

.hero small a:hover{color:#fff;text-decoration:underline;text-underline-offset:4px}
.ways{padding:clamp(60px,7vw,100px) 0}
.ways .lead{margin-top:14px;font-size:17px;color:var(--vp-c-text-2);line-height:1.75}
.compare{display:grid;grid-template-columns:minmax(260px,1fr) minmax(0,2.4fr);gap:5%;align-items:start;margin-top:32px}
.choices{display:grid;gap:2px}
.choices button{display:flex;align-items:center;gap:18px;text-align:left;font-size:clamp(20px,2vw,27px);font-weight:550;line-height:1.4;padding:16px 20px;color:var(--vp-c-text-2);--bar:4px}
.choices button span{font:500 16px var(--plate);color:var(--vp-c-text-3)}
.choices button[aria-pressed=true],.choices button:hover{background-color:var(--panel);color:var(--strong)}
.way-panel{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:baseline;gap:10px 24px}
.way-panel img{grid-column:1/-1;display:block;width:100%;height:auto;aspect-ratio:1580/990;object-fit:contain;background:#08090b}
.way-panel h3{grid-column:1/-1;margin-top:12px;font-size:22px}
.way-panel p{font-size:16px;line-height:1.75;color:var(--vp-c-text-2)}
.way-panel .more{justify-self:start}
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
  .compare{grid-template-columns:minmax(0,1fr);gap:20px;margin-top:22px}
  .choices{grid-template-columns:repeat(3,minmax(0,1fr));gap:4px}
  .choices button{font-size:clamp(13px,3.6vw,18px);justify-content:center;padding:12px 2px;--bar:3px}
  .choices button span{display:none}
  .way-panel{grid-template-columns:1fr}
  .way-panel h3{font-size:20px}
  .match-text,.team header,.code .wrap{grid-template-columns:minmax(0,1fr);gap:16px}.match .more{grid-column:1}
  .code .wrap{gap:32px}
  .team ul{grid-template-columns:1fr 1fr}.team li:first-child{grid-column:1/-1}.team li img{height:150px}.team li:first-child img{height:210px}
  .foot{grid-template-columns:1fr 1fr}
}
</style>
