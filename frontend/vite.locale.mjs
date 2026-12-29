import {fileURLToPath} from 'node:url';
import react from '@vitejs/plugin-react';

// Share the same presentation layer in the desktop, browser and online builds.
export const localizedReact=[
  react({jsxImportSource:'arena-locale'}),
  {
    name:'arena-locale',
    enforce:'post',
    config(config){
      // plugin-react includes its JSX runtime in the dependency optimizer.
      // Our adapter is application code. Prebundling it would give it a
      // second copy of the language store, breaking live switches in dev.
      const deps=config.optimizeDeps;
      if(deps?.include)deps.include=deps.include.filter(id=>!id.startsWith('arena-locale/'));
      return {
        resolve:{alias:{'arena-locale':fileURLToPath(new URL('./src/i18n',import.meta.url))}},
        optimizeDeps:{include:['react/jsx-runtime','react/jsx-dev-runtime']},
      };
    },
  },
];
