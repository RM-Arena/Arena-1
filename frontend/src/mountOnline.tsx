import {createRoot} from 'react-dom/client';
import './theme.css';
import {OnlineArena} from './OnlineArena';
import type {OpenConnection} from './onlineConnection';
import './style.css';

// Both public builds use the desktop lobby and cockpit without loading the
// desktop control plane. Only their connection to the room service differs.
export function mountOnline(openConnection?:OpenConnection){
  createRoot(document.getElementById('root')!).render(<OnlineArena openConnection={openConnection}/>);
}
