import {defineConfig} from 'vite';
import {localizedReact} from './vite.locale.mjs';
import path from 'node:path';

export default defineConfig({
  root:path.resolve('frontend'),plugins:localizedReact,publicDir:false,
  build:{
    outDir:path.resolve('build/online/web'),emptyOutDir:true,
    rollupOptions:{input:path.resolve('frontend/online.html')},
  },
});
