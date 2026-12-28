<script setup lang="ts">
import {computed,ref} from 'vue';
import {withBase} from 'vitepress';
import {data} from './rules.data';
const season=ref('2027');
const ROLES:Record<string,[string,string]>={
  heavy:['重型','1 号位。搬运、装配，解锁后用 42 mm 火力'],hero:['英雄','1 号位。42 mm 火力'],engineer:['工程','2 号位。搬运、装配与救援'],
  infantry:['步兵','3、4 号位，2026 赛季还包括 7 号位。17 mm 机动火力，两季通用'],aerial:['空中系统','6 号位'],sentry:['哨兵','7 号位。全自动，有进攻、防御、移动三种姿态'],
};
const AERIAL:Record<string,string>={'2027':'6 号位。机库带 2 到 4 架自动飞行器，靠撞击拆建筑','2026':'6 号位。带 17 mm 发射机构的多旋翼'};
const groups=computed(()=>Object.entries(ROLES).map(([role,[name,text]])=>({role,name,text:role==='aerial'?AERIAL[season.value]:text,robots:data.robots.filter(r=>r.role===role&&r.seasons.includes(season.value)).sort((a,b)=>a.slot-b.slot)})).filter(g=>g.robots.length));
const usual=computed(()=>new Set(Object.values(data.lineup[season.value]||{})));
</script>

<template>
  <div class="robots">
    <div class="robots-season" role="group" aria-label="赛季"><button v-for="s in ['2027','2026']" :key="s" type="button" class="bars" :aria-pressed="season===s" @click="season=s">RMUC {{s}}</button></div>
    <section v-for="g in groups" :key="g.role">
      <header><h3>{{g.name}}</h3><p>{{g.text}}</p></header>
      <ul>
        <li v-for="r in g.robots" :key="r.slot">
          <img :src="withBase(`/art/robots/${r.slot}.webp`)" :alt="`${r.code} ${r.name}`" loading="lazy" width="280" height="240">
          <h4><b>{{r.code}}</b>{{r.name}}</h4>
          <p>{{r.focus}}</p>
          <dl><div><dt>型号</dt><dd>{{r.slot}}</dd></div><div><dt>底盘</dt><dd class="zh">{{r.chassis}}</dd></div><div><dt>参考速度</dt><dd>{{r.speed.toFixed(1)}}<small> m/s</small></dd></div><div><dt>质量</dt><dd>{{r.mass.toFixed(1)}}<small> kg</small></dd></div></dl>
          <span v-if="usual.has(r.slot)" class="usual">默认阵容</span>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.robots{margin:28px 0 48px}
.robots-season{display:flex;gap:4px;margin-left:-16px}
.robots-season button{height:44px;padding:0 18px;font:600 18px/1 var(--plate);letter-spacing:.03em;color:var(--vp-c-text-3)}
.robots-season button[aria-pressed=true]{color:var(--strong)}
.robots header{display:flex;align-items:baseline;gap:16px;flex-wrap:wrap;margin:36px 0 14px}
.robots h3{margin:0;font-size:22px;letter-spacing:0}.robots header p{margin:0;font-size:14px;line-height:1.6;color:var(--vp-c-text-2)}
.robots ul{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,218px),1fr));gap:8px;margin:0;padding:0;list-style:none}
.robots li{position:relative;display:flex;flex-direction:column;margin:0;padding:14px 18px 18px;background:var(--panel)}
.robots li img{width:100%;height:168px;object-fit:contain;filter:var(--cutout);transition:filter var(--mid)}
.robots li:hover img{filter:none}
.robots h4{display:flex;align-items:baseline;gap:8px;margin:12px 0 0;font-size:15px;font-weight:600;color:var(--strong)}
.robots h4 b{font:700 22px/1 var(--plate);letter-spacing:.02em}
.robots li p{margin:6px 0 14px;font-size:14px;line-height:1.65;color:var(--vp-c-text-2)}
.robots dl{display:grid;grid-template-columns:1fr 1fr;gap:10px 12px;margin:auto 0 0}
.robots dt{font-size:13px;line-height:1.4;color:var(--vp-c-text-3)}
.robots dd{margin:0;font:600 17px/1.3 var(--plate);color:var(--vp-c-text-1)}.robots dd.zh{font:500 14px/1.6 var(--vp-font-family-base)}
.robots dd small{font-size:13px;font-weight:400;color:var(--vp-c-text-3)}
.usual{position:absolute;top:12px;right:12px;padding:2px 8px;font-size:13px;color:var(--vp-c-text-2);background:var(--veil-2)}
</style>
