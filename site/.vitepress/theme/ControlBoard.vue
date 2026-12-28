<script setup lang="ts">
import {computed,ref} from 'vue';
import {data} from './rules.data';
type Side='red'|'blue';
type Point={id:string;kind:'base'|'outpost';owner:Side;holder:Side;full:boolean};
const NAME={red:'红方',blue:'蓝方'} as const,other=(s:Side):Side=>s==='red'?'blue':'red';
const start=():Point[]=>[{id:'rb',kind:'base',owner:'red',holder:'red',full:true},{id:'ro',kind:'outpost',owner:'red',holder:'red',full:true},{id:'bo',kind:'outpost',owner:'blue',holder:'blue',full:true},{id:'bb',kind:'base',owner:'blue',holder:'blue',full:true}];
const points=ref(start());
// The order a contested point really moves through. A base can only ever be fully held by its own side.
function next(p:Point){
  if(p.kind==='base'){if(p.holder===p.owner){p.holder=other(p.owner);p.full=false;}else{p.holder=p.owner;p.full=true;}return;}
  if(p.full){p.holder=other(p.holder);p.full=false;}else p.full=true;
}
const presets:[string,()=>void][]=[
  ['开局',()=>{points.value=start();}],
  ['红方夺下蓝方前哨点',()=>{const p=start();p[2].holder='red';p[2].full=false;points.value=p;}],
  ['红方再占蓝方基地点',()=>{const p=start();p[2].holder='red';p[2].full=false;p[3].holder='red';p[3].full=false;points.value=p;}],
];
const rate=(s:Side)=>{const held=(kind:string)=>points.value.filter(p=>p.kind===kind).every(p=>p.holder===s);return (held('outpost')?data.control.outposts:0)+(held('base')?data.control.bases:0);};
const immune=(s:Side)=>points.value.some(p=>p.kind==='outpost'&&p.owner===s&&p.holder===s&&p.full);
const sides=computed(()=>(['red','blue'] as const).map(s=>({s,name:NAME[s],rate:rate(s),immune:immune(s)})));
</script>

<template>
  <div class="board">
    <div class="board-presets" role="group" aria-label="示例局面"><button v-for="[label,set] in presets" :key="label" type="button" @click="set">{{label}}</button></div>
    <div class="board-line">
      <button v-for="p in points" :key="p.id" type="button" :class="['point',p.holder,{full:p.full}]" :aria-label="`${NAME[p.owner]}${p.kind==='base'?'基地':'前哨'}控制点，${NAME[p.holder]}${p.full?'完全':'临时'}控制，点按切换`" @click="next(p)">
        <span class="point-name">{{NAME[p.owner]}}{{p.kind==='base'?'基地':'前哨'}}控制点</span>
        <strong>{{NAME[p.holder]}}<br>{{p.full?'完全控制':'临时控制'}}</strong>
        <small>{{p.kind==='base'?'基地卡或堡垒卡':'前哨卡或中央高地卡'}}</small>
      </button>
    </div>
    <dl class="board-out" aria-live="polite">
      <div v-for="t in sides" :key="t.s" :class="t.s"><dt>{{t.name}}控制度</dt><dd><b :class="{zero:!t.rate}">+{{t.rate}}</b> 每秒</dd><dt>{{t.name}}基地</dt><dd>{{t.immune?'无敌，打不掉血':'可以受到伤害'}}</dd></div>
    </dl>
    <p class="board-hint">点任意一个控制点切换归属，看两队的控制度和基地状态怎样变化。</p>
  </div>
</template>

<style scoped>
.board{margin:28px 0;padding:20px;background:var(--panel)}
.board-presets{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:18px}
.board-presets button{padding:8px 14px;font-size:14px;color:var(--vp-c-text-2);background:var(--veil)}
.board-presets button:hover{color:var(--strong);background:var(--veil-2)}
.board-line{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.point{--c:var(--red);display:grid;align-content:space-between;gap:10px;min-height:156px;padding:16px 18px;text-align:left;color:var(--vp-c-text-1);background:linear-gradient(var(--c),var(--c)) left center/4px 34% no-repeat,linear-gradient(var(--c),var(--c)) right center/4px 34% no-repeat,var(--veil);transition:background-size var(--mid) var(--ease),background-color var(--fast)}
.point.blue{--c:var(--blue)}.point.full{background-size:4px 100%,4px 100%,auto}
.point:hover{background-color:var(--veil-2)}
.point-name{font-size:13px;color:var(--vp-c-text-2)}
.point strong{font-size:20px;line-height:1.35;font-weight:600;color:var(--strong)}
.point small{font-size:13px;line-height:1.5;color:var(--vp-c-text-3)}
.board-out{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:8px 0 0}
.board-out>div{display:grid;grid-template-columns:auto 1fr;gap:4px 16px;align-items:baseline;padding:14px 18px;background:var(--veil)}
.board-out dt{font-size:14px;color:var(--vp-c-text-2)}.board-out dd{margin:0;font-size:15px;color:var(--vp-c-text-1)}
.board-out b{font:700 28px/1.1 var(--plate);color:var(--red-text)}.board-out .blue b{color:var(--blue-text)}.board-out b.zero{color:var(--vp-c-text-3)}
.board-hint{margin:14px 0 0!important;font-size:14px;color:var(--vp-c-text-3)}
@media(max-width:640px){.board{margin-inline:-24px;padding:20px 16px}.board-line{grid-template-columns:1fr 1fr}.point{min-height:136px;padding:14px}.point strong{font-size:18px}.board-out{grid-template-columns:1fr}}
</style>
