<script setup lang="ts">
import {computed,ref} from 'vue';
// The free revive bar and the buy-back price of the 2027 rules, for any moment of a match.
const left=ref(120),paid=ref(0),base=ref(10000),level=ref(3);
const elapsed=computed(()=>420-left.value),lambda=computed(()=>1-(10000-base.value)/20000);
const bar=computed(()=>Math.round((10+elapsed.value/10+20*paid.value)/lambda.value));
const wait=computed(()=>base.value<4000?bar.value/4:bar.value);
const price=computed(()=>Math.ceil(elapsed.value/60)*80+level.value*20);
const clock=(s:number)=>`${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;
</script>

<template>
  <div class="revive">
    <div class="revive-in">
      <label><span>战亡时剩余时间 <output>{{clock(left)}}</output></span><input v-model.number="left" type="range" min="0" max="420" step="10"></label>
      <label><span>此前买活次数 <output>{{paid}}</output></span><input v-model.number="paid" type="range" min="0" max="5"></label>
      <label><span>己方基地血量 <output>{{base}}</output></span><input v-model.number="base" type="range" min="500" max="10000" step="100"></label>
      <label><span>机器人等级 <output>{{level}}</output></span><input v-model.number="level" type="range" min="1" max="10"></label>
    </div>
    <dl aria-live="polite">
      <div><dt>免费复活读条</dt><dd><b>{{bar}}</b></dd></div>
      <div><dt>不回补给区时等待</dt><dd><b>{{Math.ceil(wait)}}</b> 秒</dd></div>
      <div class="coin"><dt>立即买活费用</dt><dd><b>{{price}}</b> 金币</dd></div>
    </dl>
  </div>
</template>

<style scoped>
.revive{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:28px;margin:28px 0;padding:24px;background:var(--panel)}
.revive-in{display:grid;gap:14px}
.revive label{display:grid;gap:4px;font-size:14px;color:var(--vp-c-text-2)}
.revive label span{display:flex;justify-content:space-between;align-items:baseline}
.revive output{font:600 18px/1 var(--plate);color:var(--strong)}
.revive input{appearance:none;width:100%;height:22px;margin:0;background:transparent;cursor:pointer}
.revive input::-webkit-slider-runnable-track{height:3px;background:var(--vp-c-border)}
.revive input::-moz-range-track{height:3px;background:var(--vp-c-border)}
.revive input::-webkit-slider-thumb{appearance:none;width:9px;height:20px;margin-top:-8.5px;border:0;border-radius:1px;background:var(--strong)}
.revive input::-moz-range-thumb{width:9px;height:20px;border:0;border-radius:1px;background:var(--strong)}
.revive dl{display:grid;align-content:center;gap:4px;margin:0}
.revive dl>div{display:flex;justify-content:space-between;align-items:baseline;gap:12px;padding:8px 0;border-bottom:1px solid var(--vp-c-divider)}
.revive dl>div:last-child{border:0}
.revive dt{font-size:14px;color:var(--vp-c-text-2)}.revive dd{margin:0;font-size:14px;color:var(--vp-c-text-2);white-space:nowrap}
.revive b{font:700 32px/1.1 var(--plate);color:var(--strong)}.revive .coin b{color:var(--coin-text)}
@media(max-width:640px){.revive{grid-template-columns:1fr;gap:16px;margin-inline:-24px;padding:20px 24px}}
</style>
