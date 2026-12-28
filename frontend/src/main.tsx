import {createRoot} from 'react-dom/client';
import {Suspense} from 'react';
import './theme.css';
import {App,OnlineArena} from './App';
import './style.css';
createRoot(document.getElementById('root')!).render(
  ['/online','/online/'].includes(location.pathname)
    ? <Suspense fallback={<div className="loading-app">加载在线对战…</div>}><OnlineArena/></Suspense>
    : <App/>
);
