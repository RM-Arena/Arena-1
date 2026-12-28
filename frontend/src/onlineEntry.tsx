import {createRoot} from 'react-dom/client';
import './theme.css';
import {OnlineArena} from './OnlineArena';
import './arena.css';
import './style.css';

// A public cloud build has no route to the desktop control plane.
createRoot(document.getElementById('root')!).render(<OnlineArena/>);
