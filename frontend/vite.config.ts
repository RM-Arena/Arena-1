import {defineConfig} from 'vite';
import {localizedReact} from './vite.locale.mjs';
import path from 'node:path';

export default defineConfig({
  root:path.resolve('frontend'),plugins:localizedReact,publicDir:'public',build:{outDir:'dist',emptyOutDir:true},server:{host:'127.0.0.1',port:5173,proxy:{'/api':{target:'http://127.0.0.1:8765',ws:true}}}});
