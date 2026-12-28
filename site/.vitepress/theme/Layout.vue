<script setup lang="ts">
import {onBeforeUnmount,onMounted,ref} from 'vue';
import {useData} from 'vitepress';
import DefaultTheme from 'vitepress/theme-without-fonts';
const {frontmatter}=useData();
// Any picture in a page opens full size; the browser's own dialog handles focus and Escape.
const viewer=ref<HTMLDialogElement>(),shown=ref({src:'',alt:''});
function open(target:EventTarget|null){
  const image=target instanceof Element?target.closest<HTMLImageElement>('.vp-doc figure img'):null;
  if(!image||image.closest('a'))return false;
  shown.value={src:image.currentSrc||image.src,alt:image.alt};viewer.value?.showModal();return true;
}
const click=(e:MouseEvent)=>open(e.target);
onMounted(()=>document.addEventListener('click',click));
onBeforeUnmount(()=>document.removeEventListener('click',click));
</script>

<template>
  <DefaultTheme.Layout>
    <template #nav-bar-title-before><span class="mark bars on">ARENA<em>-1</em></span></template>
    <template #doc-after>
      <p v-if="frontmatter.layout!=='home'" class="doc-rights">仅限非商业学习与教学使用，商业用途需事先取得书面授权。本项目独立开发，不代表赛事方。</p>
    </template>
  </DefaultTheme.Layout>
  <dialog ref="viewer" class="viewer" aria-label="查看大图" @click="viewer?.close()"><img v-if="shown.src" :src="shown.src" :alt="shown.alt"><button type="button">关闭</button></dialog>
</template>
