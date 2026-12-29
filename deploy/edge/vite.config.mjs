import {defineConfig} from 'vite';
import {localizedReact} from '../../frontend/vite.locale.mjs';
export default defineConfig({
  publicDir:false,plugins:localizedReact,build:{outDir:'dist/client',emptyOutDir:true},
  resolve:{dedupe:['react','react-dom','three']},
});
