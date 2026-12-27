import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  publicDir:false,plugins:[react()],build:{outDir:'dist/client',emptyOutDir:true},
  resolve:{dedupe:['react','react-dom','three']},
});
